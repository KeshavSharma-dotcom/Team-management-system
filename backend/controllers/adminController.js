const User = require("../models/user")
const Team = require("../models/team")
const Task = require("../models/task")
const PromotionRequest = require("../models/promotionRequest")
const asyncWrapper = require("../middlewares/asyncWrapper")
const sendResponse = require("../utils/sendResponse")
const AppError = require("../utils/AppError")

const buildRangeBuckets = (range) => {
    const now = new Date()
    const periods = []

    if (range === "30d") {
        const startDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 29, 0, 0, 0, 0))
        for (let i = 0; i < 30; i += 1) {
            const d = new Date(startDate)
            d.setUTCDate(startDate.getUTCDate() + i)
            periods.push(d.toISOString().slice(0, 10))
        }
        return { rangeKey: "30d", startDate, groupFormat: "%Y-%m-%d", periods }
    }

    const monthCount = range === "1y" ? 12 : 6
    const rangeKey = range === "1y" ? "1y" : "6m"
    const startDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (monthCount - 1), 1, 0, 0, 0, 0))

    for (let i = 0; i < monthCount; i += 1) {
        const d = new Date(Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth() + i, 1))
        const yyyy = d.getUTCFullYear()
        const mm = String(d.getUTCMonth() + 1).padStart(2, "0")
        periods.push(`${yyyy}-${mm}`)
    }

    return { rangeKey, startDate, groupFormat: "%Y-%m", periods }
}

const getAnalytics = asyncWrapper(async (req, res) => {
    const { rangeKey, startDate, groupFormat, periods } = buildRangeBuckets(req.query.range)
    const now = new Date()

    const [
        userStatsRaw,
        userGrowthRaw,
        taskStatsRaw,
        taskCreatedRaw,
        taskCompletedRaw,
        teamsRaw
    ] = await Promise.all([
        User.aggregate([
            {
                $group: {
                    _id: null,
                    totalUsers: { $sum: 1 },
                    verifiedUsers: { $sum: { $cond: ["$isVerified", 1, 0] } },
                    adminCount: { $sum: { $cond: [{ $eq: ["$role", "admin"] }, 1, 0] } },
                    memberCount: { $sum: { $cond: [{ $eq: ["$role", "member"] }, 1, 0] } },
                    newUsersInRange: { $sum: { $cond: [{ $gte: ["$createdAt", startDate] }, 1, 0] } },
                    baselineUsers: { $sum: { $cond: [{ $lt: ["$createdAt", startDate] }, 1, 0] } }
                }
            }
        ]),
        User.aggregate([
            { $match: { createdAt: { $gte: startDate } } },
            {
                $group: {
                    _id: { $dateToString: { format: groupFormat, date: "$createdAt" } },
                    newUsers: { $sum: 1 }
                }
            }
        ]),
        Task.aggregate([
            {
                $group: {
                    _id: null,
                    totalTasks: { $sum: 1 },
                    completedTasks: { $sum: { $cond: ["$isCompleted", 1, 0] } },
                    pendingTasks: { $sum: { $cond: ["$isCompleted", 0, 1] } },
                    overdueTasks: {
                        $sum: {
                            $cond: [
                                {
                                    $and: [
                                        { $eq: ["$isCompleted", false] },
                                        { $ne: ["$dueDate", null] },
                                        { $lt: ["$dueDate", now] }
                                    ]
                                },
                                1,
                                0
                            ]
                        }
                    }
                }
            }
        ]),
        Task.aggregate([
            { $match: { createdAt: { $gte: startDate } } },
            {
                $group: {
                    _id: { $dateToString: { format: groupFormat, date: "$createdAt" } },
                    createdCount: { $sum: 1 }
                }
            }
        ]),
        Task.aggregate([
            { $match: { isCompleted: true } },
            {
                $project: {
                    effectiveCompletedAt: { $ifNull: ["$completedAt", "$updatedAt"] }
                }
            },
            { $match: { effectiveCompletedAt: { $gte: startDate } } },
            {
                $group: {
                    _id: { $dateToString: { format: groupFormat, date: "$effectiveCompletedAt" } },
                    completedCount: { $sum: 1 }
                }
            }
        ]),
        Team.aggregate([
            {
                $lookup: {
                    from: "users",
                    localField: "createdBy",
                    foreignField: "_id",
                    as: "ownerDoc"
                }
            },
            {
                $lookup: {
                    from: "tasks",
                    localField: "_id",
                    foreignField: "team",
                    as: "teamTasks"
                }
            },
            {
                $project: {
                    teamId: "$_id",
                    teamName: 1,
                    teamCode: 1,
                    status: 1,
                    isHidden: { $ifNull: ["$hide", false] },
                    createdAt: 1,
                    owner: { $arrayElemAt: ["$ownerDoc", 0] },
                    memberCount: { $size: { $ifNull: ["$members", []] } },
                    totalTasks: { $size: "$teamTasks" },
                    completedTasks: {
                        $size: {
                            $filter: {
                                input: "$teamTasks",
                                as: "t",
                                cond: { $eq: ["$$t.isCompleted", true] }
                            }
                        }
                    }
                }
            },
            { $sort: { createdAt: -1 } }
        ])
    ])

    const userStats = userStatsRaw[0] || {
        totalUsers: 0,
        verifiedUsers: 0,
        adminCount: 0,
        memberCount: 0,
        newUsersInRange: 0,
        baselineUsers: 0
    }

    const taskStatsRawDoc = taskStatsRaw[0] || {
        totalTasks: 0,
        completedTasks: 0,
        pendingTasks: 0,
        overdueTasks: 0
    }

    const userGrowthMap = new Map(userGrowthRaw.map(d => [d._id, d.newUsers]))
    let runningUsers = userStats.baselineUsers || 0
    const userGrowth = periods.map((period) => {
        const newUsers = userGrowthMap.get(period) || 0
        runningUsers += newUsers
        return {
            period,
            newUsers,
            cumulativeUsers: runningUsers
        }
    })

    const createdMap = new Map(taskCreatedRaw.map(d => [d._id, d.createdCount]))
    const completedMap = new Map(taskCompletedRaw.map(d => [d._id, d.completedCount]))
    const taskTrends = periods.map((period) => ({
        period,
        createdCount: createdMap.get(period) || 0,
        completedCount: completedMap.get(period) || 0
    }))

    const teamsBreakdown = teamsRaw.map((t) => {
        const total = t.totalTasks || 0
        const completed = t.completedTasks || 0
        const pending = Math.max(0, total - completed)
        const completionRate = total > 0 ? Math.round((completed / total) * 100) : 0

        return {
            teamId: t.teamId,
            teamName: t.teamName,
            teamCode: t.teamCode,
            status: t.status,
            isHidden: Boolean(t.isHidden),
            ownerName: t.owner?.name || "Unknown",
            ownerEmail: t.owner?.email || "",
            ownerUsername: t.owner?.username || "",
            memberCount: t.memberCount || 0,
            totalTasks: total,
            completedTasks: completed,
            pendingTasks: pending,
            completionRate,
            createdAt: t.createdAt
        }
    })

    const totalTeams = teamsBreakdown.length
    const publicTeams = teamsBreakdown.filter(t => t.status === "public").length
    const privateTeams = teamsBreakdown.filter(t => t.status === "private").length
    const hiddenTeams = teamsBreakdown.filter(t => t.isHidden).length

    const overallCompletionRate = taskStatsRawDoc.totalTasks > 0
        ? Math.round((taskStatsRawDoc.completedTasks / taskStatsRawDoc.totalTasks) * 100)
        : 0

    sendResponse(res, 200, "Admin analytics retrieved", {
        range: rangeKey,
        summary: {
            totalUsers: userStats.totalUsers,
            verifiedUsers: userStats.verifiedUsers,
            adminCount: userStats.adminCount,
            memberCount: userStats.memberCount,
            newUsersInRange: userStats.newUsersInRange,
            totalTeams,
            publicTeams,
            privateTeams,
            hiddenTeams,
            totalTasks: taskStatsRawDoc.totalTasks,
            completedTasks: taskStatsRawDoc.completedTasks,
            pendingTasks: taskStatsRawDoc.pendingTasks,
            overallCompletionRate
        },
        userGrowth,
        taskTrends,
        taskStats: {
            completed: taskStatsRawDoc.completedTasks,
            pending: taskStatsRawDoc.pendingTasks,
            overdue: taskStatsRawDoc.overdueTasks
        },
        teamsBreakdown
    })
})

const getPromotionRequests = asyncWrapper(async (req, res) => {
    const requests = await PromotionRequest.find({})
        .populate("user", "name email username role avatarColor avatarUrl")
        .populate("reviewedBy", "name email")
        .sort({ createdAt: -1 })

    sendResponse(res, 200, "Promotion requests retrieved", { requests })
})

const reviewPromotionRequest = asyncWrapper(async (req, res) => {
    const { action } = req.body || {}
    if (action !== "approve" && action !== "reject") {
        throw new AppError('Action must be "approve" or "reject"', 400)
    }

    const request = await PromotionRequest.findById(req.params.requestId)
    if (!request) {
        throw new AppError("Promotion request not found", 404)
    }

    if (request.status !== "pending") {
        throw new AppError(`Promotion request has already been ${request.status}`, 400)
    }

    if (action === "approve") {
        const targetUser = await User.findById(request.user)
        if (!targetUser) {
            throw new AppError("Applicant user not found", 404)
        }
        targetUser.role = "admin"
        await targetUser.save()
        request.status = "approved"
    } else {
        request.status = "rejected"
    }

    request.reviewedBy = req.user.userId
    request.reviewedAt = new Date()
    await request.save()

    const populated = await PromotionRequest.findById(request._id)
        .populate("user", "name email username role avatarColor avatarUrl")
        .populate("reviewedBy", "name email")

    sendResponse(res, 200, `Promotion request ${request.status}`, { request: populated })
})

module.exports = {
    getAnalytics,
    getPromotionRequests,
    reviewPromotionRequest
}
