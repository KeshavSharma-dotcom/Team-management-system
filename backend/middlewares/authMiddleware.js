const jwt = require("jsonwebtoken")
const mongoose = require("mongoose")
const Team = require("../models/team")
const Task = require("../models/task")
const asyncWrapper = require("./asyncWrapper")
const AppError = require("../utils/AppError")

const authenticateUser = async (req, res, next) => {
    const authHeader = req.headers.authorization
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ success: false, message: "Authentication invalid: no token provided" })
    }

    const token = authHeader.split(' ')[1]

    try {
        const payload = jwt.verify(token, process.env.JWT_SECRET)
        req.user = { userId: payload.userId, role: payload.role, userName: payload.userName }
        next()
    } catch (error) {
        return res.status(401).json({ success: false, message: "Authentication invalid: token expired or invalid" })
    }
}

const authorizeRoles = (...roles) => {
    return (req, res, next) => {
        if (!roles.includes(req.user.role)) {
            return res.status(403).json({ success: false, message: "Unauthorized to access this route" })
        }
        next()
    }
}

const authorizeAdmin = (req, res, next) => {
    if (!req.user || req.user.role !== "admin") {
        return next(new AppError("Forbidden: Admin login required", 403))
    }
    next()
}

const verifyTeamAdmin = asyncWrapper(async (req, res, next) => {
    const currentUserId = req.user?.userId
    if (!currentUserId) {
        throw new AppError("Authentication invalid", 401)
    }

    let teamId = req.params.teamId || req.body?.teamId || req.query?.teamId

    if (!teamId && req.params.taskId) {
        if (!mongoose.Types.ObjectId.isValid(req.params.taskId)) {
            throw new AppError("Invalid task ID", 400)
        }
        const task = await Task.findById(req.params.taskId).select("team")
        if (!task) {
            throw new AppError("Task not found", 404)
        }
        teamId = task.team
    }

    if (!teamId) {
        throw new AppError("Team ID is required", 400)
    }

    if (!mongoose.Types.ObjectId.isValid(teamId)) {
        throw new AppError("Invalid team ID", 400)
    }

    const team = await Team.findById(teamId)
    if (!team) {
        throw new AppError("Team not found", 404)
    }

    const member = team.members.find(
        (m) => m.user.toString() === currentUserId.toString()
    )

    if (!member || !["team-admin", "owner"].includes(member.role)) {
        throw new AppError("Access denied: team-admin privileges required for this team", 403)
    }

    req.team = team
    req.teamRole = member.role
    next()
})

module.exports = { authenticateUser, authorizeRoles, authorizeAdmin, verifyTeamAdmin }