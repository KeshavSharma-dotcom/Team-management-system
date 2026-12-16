const teamService = require("../services/teamService")
const Team = require("../models/team")
const User = require("../models/user")
const Message = require("../models/message")
const asyncWrapper = require("../middlewares/asyncWrapper")
const sendResponse = require("../utils/sendResponse")
const AppError = require("../utils/AppError")

const logTeamActivity = (teamId, text, eventType = "chat") =>
    Message.logTeamActivity(teamId, text, eventType)

const formatUserHandle = (user) => `${user.name} (@${user.username || "user"})`

const logApprovedJoin = async (teamId, targetUserId, adminUserId) => {
    const [targetUser, adminUser] = await Promise.all([
        User.findById(targetUserId).select("name username"),
        User.findById(adminUserId).select("name")
    ])
    if (!targetUser || !adminUser) return
    await logTeamActivity(
        teamId,
        `${formatUserHandle(targetUser)} joined the team (request approved by ${adminUser.name})`,
        "join_approved"
    )
}

const escapeRegex = (value = "") => String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

const formatTeamForDiscovery = (team, userIdStr) => {
    const creatorId = team.createdBy?._id || team.createdBy
    const isCreator = creatorId && String(creatorId) === userIdStr
    const isInMembers = Array.isArray(team.members) && team.members.some(
        (m) => String(m.user?._id || m.user) === userIdStr
    )
    const isMember = Boolean(isCreator || isInMembers)
    const hasPendingRequest = Array.isArray(team.joinRequests) && team.joinRequests.some(
        (r) => String(r.user?._id || r.user) === userIdStr && r.status === "pending"
    )

    return {
        ...team,
        isMember,
        alreadyMember: isMember,
        hasPendingRequest
    }
}

const allTeams = asyncWrapper(async (req, res) => {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1)
    const limit = Math.max(1, parseInt(req.query.limit, 10) || 12)
    const skip = (page - 1) * limit
    const userId = req.user.userId
    const userIdStr = String(userId)

    const teamsDocs = await Team.find({
        status: "public",
        hide: { $ne: true },
        createdBy: { $ne: userId },
        "members.user": { $ne: userId }
    })
        .select("-passcode")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean()

    const teams = teamsDocs.map((team) => formatTeamForDiscovery(team, userIdStr))
    sendResponse(res, 200, "Teams retrieved", { count: teams.length, page, limit, teams })
})

const searchTeams = asyncWrapper(async (req, res) => {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1)
    const limit = Math.max(1, parseInt(req.query.limit, 10) || 12)
    const skip = (page - 1) * limit
    const userId = req.user.userId
    const userIdStr = String(userId)
    const rawQuery = String(req.query.code || req.query.q || "").trim()

    if (rawQuery) {
        const exactMatch = await Team.findOne({
            teamCode: rawQuery,
            hide: { $ne: true }
        })
            .select("-passcode")
            .lean()

        if (exactMatch) {
            const formatted = formatTeamForDiscovery(exactMatch, userIdStr)
            return sendResponse(res, 200, "Teams retrieved", {
                count: 1,
                page: 1,
                limit,
                teams: [formatted],
                ...(formatted.alreadyMember
                    ? { alreadyMember: true, teamId: exactMatch._id, teamName: exactMatch.teamName }
                    : {})
            })
        }
    }

    const filter = {
        status: "public",
        hide: { $ne: true },
        createdBy: { $ne: userId },
        "members.user": { $ne: userId }
    }

    if (rawQuery) {
        const regex = new RegExp(escapeRegex(rawQuery), "i")
        filter.$or = [{ teamName: regex }, { teamCode: regex }]
    }

    const teamsDocs = await Team.find(filter)
        .select("-passcode")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean()

    const teams = teamsDocs.map((team) => formatTeamForDiscovery(team, userIdStr))
    sendResponse(res, 200, "Teams retrieved", { count: teams.length, page, limit, teams })
})

const createTeam = asyncWrapper(async (req, res) => {
    if (req.user?.role === "member") {
        throw new AppError("Members are not allowed to create teams. You can join existing teams.", 403)
    }
    const team = await teamService.createTeam(req.user.userId, req.body)
    sendResponse(res, 201, "Team created successfully", { team })
})

const myTeams = asyncWrapper(async (req, res) => {
    const page = parseInt(req.query.page) || 1
    const limit = parseInt(req.query.limit) || 12
    const teams = await teamService.getUserTeams(req.user.userId, page, limit)
    sendResponse(res, 200, "Your teams retrieved", { count: teams.length, page, limit, teams })
})

const joinTeam = asyncWrapper(async (req, res) => {
    const { teamCode, passcode } = req.body || {}
    const result = await teamService.joinTeam(req.user.userId, teamCode, passcode)
    if (result.status === "requires_passcode") {
        return res.status(200).json({ success: true, status: "requires_passcode", message: "This team is private. Enter the passcode." })
    }

    const cleanCode = String(teamCode || "").trim()
    const [joinedTeam, joiningUser] = await Promise.all([
        cleanCode ? Team.findOne({ teamCode: cleanCode }).select("_id status") : Promise.resolve(null),
        User.findById(req.user.userId).select("name username")
    ])

    if (joinedTeam && joiningUser) {
        if (passcode || joinedTeam.status === "private") {
            await logTeamActivity(
                joinedTeam._id,
                `${formatUserHandle(joiningUser)} joined the team via passcode`,
                "join_passcode"
            )
        } else {
            await logTeamActivity(
                joinedTeam._id,
                `${formatUserHandle(joiningUser)} joined the team via team reference code`,
                "join_code"
            )
        }
    }

    sendResponse(res, 200, "Joined team successfully")
})

const getTeamDetails = asyncWrapper(async (req, res) => {
    const team = await teamService.getTeamDetails(req.params.teamId, req.user.userId)
    sendResponse(res, 200, "Team details retrieved", team)
})

const getTeamDiscussions = asyncWrapper(async (req, res) => {
    const team = await teamService.getTeamDetails(req.params.teamId, req.user.userId)
    sendResponse(res, 200, "Team details retrieved", team)
})

const addTeamMessage = asyncWrapper(async (req, res) => {
    await teamService.addMessage(req.body.teamId, req.user.userId, req.user.userName, req.body.text)
    sendResponse(res, 201, "Message posted")
})

const summarizeDiscussion = asyncWrapper(async (req, res) => {
    const summary = await Message.excludeSystemMessagesContext.run(true, () =>
        teamService.summarizeDiscussion(req.params.teamId)
    )
    sendResponse(res, 200, "Summary generated", { summary })
})

const updateTeamSettings = asyncWrapper(async (req, res) => {
    const team = await teamService.updateSettings(req.params.teamId, req.user.userId, req.body)
    sendResponse(res, 200, "Settings updated successfully", { team })
})

const makeRole = asyncWrapper(async (req, res) => {
    const { teamId, targetUserId, newRole } = req.body
    const result = await teamService.updateMemberRole(teamId, req.user.userId, targetUserId, newRole)
    sendResponse(res, 200, `Role updated to ${newRole}`, result)
})

const requestToJoin = asyncWrapper(async (req, res) => {
    const userIdStr = String(req.user.userId)
    const teamBefore = await Team.findById(req.params.teamId).select("members status")
    const wasMember = Boolean(teamBefore?.members?.some((m) => String(m.user) === userIdStr))

    const result = await teamService.requestToJoin(req.user.userId, req.params.teamId)

    if (!wasMember) {
        const teamAfter = await Team.findById(req.params.teamId).select("members")
        const isNowMember = Boolean(teamAfter?.members?.some((m) => String(m.user) === userIdStr))
        if (isNowMember) {
            const joiningUser = await User.findById(req.user.userId).select("name username")
            if (joiningUser) {
                await logTeamActivity(
                    req.params.teamId,
                    `${formatUserHandle(joiningUser)} joined the public team`,
                    "join_public"
                )
            }
        }
    }

    sendResponse(res, 200, result.message)
})

const getJoinRequests = asyncWrapper(async (req, res) => {
    const requests = await teamService.getJoinRequests(req.params.teamId, req.user.userId)
    sendResponse(res, 200, "Join requests retrieved", { requests })
})

const respondToRequest = asyncWrapper(async (req, res) => {
    const { targetUserId, action } = req.body
    const result = await teamService.respondToRequest(req.params.teamId, req.user.userId, targetUserId, action)
    if (action === "approve") {
        await logApprovedJoin(req.params.teamId, targetUserId, req.user.userId)
    }
    sendResponse(res, 200, result.message)
})

const handleJoinRequestByParam = asyncWrapper(async (req, res) => {
    const { action } = req.body || {}
    const result = await teamService.respondToRequest(req.params.teamId, req.user.userId, req.params.userId, action)
    if (action === "approve") {
        await logApprovedJoin(req.params.teamId, req.params.userId, req.user.userId)
    }
    sendResponse(res, 200, result.message)
})

const inviteMember = asyncWrapper(async (req, res) => {
    const { identifier, email, username } = req.body || {}
    const targetIdentifier = identifier || email || username
    const result = await teamService.inviteMember(req.params.teamId, targetIdentifier)

    const cleanIdent = String(targetIdentifier || "").trim().toLowerCase()
    const resolvedId = result?.member?.user?._id || result?.member?.user || result?.user?._id || result?.userId
    const [targetUser, adminUser] = await Promise.all([
        resolvedId
            ? User.findById(resolvedId).select("name username")
            : User.findOne({ $or: [{ email: cleanIdent }, { username: cleanIdent.replace(/^@/, "") }] }).select("name username"),
        User.findById(req.user.userId).select("name")
    ])

    if (targetUser && adminUser) {
        await logTeamActivity(
            req.params.teamId,
            `${formatUserHandle(targetUser)} was added to the team by ${adminUser.name}`,
            "invited"
        )
    }

    sendResponse(res, 201, "Member invited to team successfully", result)
})

const getImportableMembers = asyncWrapper(async (req, res) => {
    const members = await teamService.getImportableMembers(req.params.teamId, req.user.userId)
    sendResponse(res, 200, "Importable members retrieved", { members })
})

const importMembers = asyncWrapper(async (req, res) => {
    const { memberIds } = req.body || {}
    const teamBefore = await Team.findById(req.params.teamId).select("members")
    const existingSet = new Set((teamBefore?.members || []).map((m) => String(m.user)))

    const result = await teamService.importMembers(req.params.teamId, req.user.userId, memberIds)

    const teamAfter = await Team.findById(req.params.teamId).select("members")
    const newlyAddedIds = (teamAfter?.members || [])
        .map((m) => String(m.user))
        .filter((id) => !existingSet.has(id))

    if (newlyAddedIds.length > 0) {
        const [addedUsers, adminUser] = await Promise.all([
            User.find({ _id: { $in: newlyAddedIds } }).select("name username"),
            User.findById(req.user.userId).select("name")
        ])

        if (adminUser) {
            for (const targetUser of addedUsers) {
                await logTeamActivity(
                    req.params.teamId,
                    `${formatUserHandle(targetUser)} was imported into the team by ${adminUser.name}`,
                    "imported"
                )
            }
        }
    }

    sendResponse(res, 200, `${result.importedCount} member(s) imported successfully`, result)
})

const getMemberTaskTracking = asyncWrapper(async (req, res) => {
    const tracking = await teamService.getMemberTaskTracking(req.params.teamId)
    sendResponse(res, 200, "Member task tracking retrieved", tracking)
})

module.exports = {
    allTeams, searchTeams, createTeam, myTeams, joinTeam,
    getTeamDetails, getTeamDiscussions, addTeamMessage, summarizeDiscussion,
    updateTeamSettings, makeRole,
    requestToJoin, getJoinRequests, respondToRequest, handleJoinRequestByParam,
    inviteMember, getImportableMembers, importMembers, getMemberTaskTracking,
    logTeamActivity
}
