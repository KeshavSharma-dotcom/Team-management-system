const Team = require("../models/team")
const User = require("../models/user")
const Task = require("../models/task")
const Message = require("../models/message")
const { GoogleGenerativeAI } = require("@google/generative-ai")
const AppError = require("../utils/AppError")

const ADMIN_ROLES = ["team-admin", "owner"]

class TeamService {

    async getAllPublicTeams(page = 1, limit = 12) {
        const skip = (page - 1) * limit
        return await Team.find({ hide: { $ne: true }, status: "public" })
            .select("-passcode")
            .populate("createdBy", "name username avatarColor avatarUrl")
            .sort("-createdAt")
            .skip(skip)
            .limit(limit)
    }

    async searchTeams(userId, query = "", page = 1, limit = 12) {
        const trimmed = (query || "").toString().trim()
        const skip = (page - 1) * limit

        const formatTeam = (t) => {
            const obj = t.toObject()
            const isMember = (obj.members || []).some(
                m => (m.user?._id || m.user)?.toString() === userId?.toString()
            )
            const hasPendingRequest = (obj.joinRequests || []).some(
                r => (r.user?._id || r.user)?.toString() === userId?.toString() && (!r.status || r.status === "pending")
            )
            return {
                ...obj,
                isMember,
                hasPendingRequest
            }
        }

        if (trimmed) {
            const exactMatch = await Team.findOne({ teamCode: trimmed })
                .select("-passcode")
                .populate("createdBy", "name username avatarColor avatarUrl")

            if (exactMatch && exactMatch.status === "private") {
                return [formatTeam(exactMatch)]
            }

            const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
            const regex = new RegExp(escaped, "i")
            const publicMatches = await Team.find({
                status: "public",
                hide: { $ne: true },
                $or: [{ teamName: regex }, { teamCode: regex }]
            })
                .select("-passcode")
                .populate("createdBy", "name username avatarColor avatarUrl")
                .sort("-createdAt")
                .skip(skip)
                .limit(limit)

            return publicMatches.map(formatTeam)
        }

        const publicTeams = await Team.find({ status: "public", hide: { $ne: true } })
            .select("-passcode")
            .populate("createdBy", "name username avatarColor avatarUrl")
            .sort("-createdAt")
            .skip(skip)
            .limit(limit)

        return publicTeams.map(formatTeam)
    }

    async getUserTeams(userId, page = 1, limit = 12) {
        const skip = (page - 1) * limit
        return await Team.find({ "members.user": userId })
            .populate("members.user", "name username email avatarColor avatarUrl")
            .sort("-updatedAt")
            .skip(skip)
            .limit(limit)
    }

    async createTeam(userId, teamData) {
        return await Team.create({
            ...teamData,
            createdBy: userId,
            members: [{ user: userId, role: "team-admin", joinedAt: new Date() }]
        })
    }

    async joinTeam(userId, teamCode, passcode = null) {
        const team = await Team.findOne({ teamCode });
        if (!team) throw new AppError("Team not found", 404);

        const isMember = team.members.find(m => m.user.toString() === userId);
        if (isMember) throw new AppError("You are already a member of this team", 409);

        if (team.status === "private") {
            if (!passcode) return { status: "requires_passcode" };
            if (passcode !== team.passcode) throw new AppError("Invalid passcode", 401);
        }

        await Team.updateOne(
            { _id: team._id },
            { $push: { members: { user: userId, role: "member" } } }
        );
        return { status: "success" };
    }

    async getTeamDetails(teamId, userId) {
        const team = await Team.findById(teamId)
            .populate("members.user", "name username email avatarColor avatarUrl")
            .populate("joinRequests.user", "name username email avatarColor avatarUrl")

        if (!team) throw new AppError("Team not found", 404)

        // Self-repair: if members array is empty, restore creator as team-admin
        if (team.members.length === 0) {
            team.members.push({ user: team.createdBy, role: "team-admin", joinedAt: new Date() })
            await team.save()
            await team.populate("members.user", "name username email avatarColor avatarUrl")
            await team.populate("joinRequests.user", "name username email avatarColor avatarUrl")
        }

        const currentMember = team.members.find(m => m.user._id.toString() === userId.toString())
        if (!currentMember) throw new AppError("Access denied: you are not a member of this team", 403)

        const teamObj = team.toObject()
        teamObj.currentUserTeamRole = currentMember.role
        const isTeamAdmin = ADMIN_ROLES.includes(currentMember.role)
        teamObj.joinRequests = isTeamAdmin
            ? (teamObj.joinRequests || []).filter(r => !r.status || r.status === "pending")
            : []
        teamObj.discussions = await Message.find({ team: teamId })
            .populate("user", "name avatarColor avatarUrl")
            .sort("sentAt")

        return teamObj
    }

    async updateSettings(teamId, userId, settings) {
        const team = await Team.findById(teamId)
        if (!team) throw new AppError("Team not found", 404)

        const member = team.members.find(m => m.user.toString() === userId.toString())
        const isTeamAdmin = team.createdBy.toString() === userId.toString() ||
            (member && ADMIN_ROLES.includes(member.role))
        if (!isTeamAdmin) throw new AppError("Only team-admin or owner can update settings", 403)

        const { teamName, description, status, hide, passcode } = settings
        if (teamName) team.teamName = teamName
        if (typeof description !== 'undefined') team.description = description
        if (status) team.status = status
        if (typeof hide !== 'undefined') team.hide = hide
        // Only update passcode when a non-empty value is provided.
        // An empty string means "leave unchanged" — prevents Mongoose minlength error.
        if (passcode && passcode.trim().length > 0) {
            if (passcode.trim().length < 8) throw new AppError("Passcode must be at least 8 characters", 400)
            team.passcode = passcode.trim()
        }

        await team.save()
        return team
    }

    async updateMemberRole(teamId, requesterId, targetUserId, newRole) {
        const allowedRoles = ["owner", "team-admin", "sub-admin", "member"]
        if (!allowedRoles.includes(newRole)) {
            throw new AppError("Invalid role specified", 400)
        }

        const team = await Team.findById(teamId)
        if (!team) throw new AppError("Team not found", 404)

        const requesterMember = team.members.find(m => m.user.toString() === requesterId.toString())
        const canManageRoles = team.createdBy.toString() === requesterId.toString() ||
            (requesterMember && ADMIN_ROLES.includes(requesterMember.role))
        if (!canManageRoles) throw new AppError("Only the team-admin or owner can change roles", 403)

        if (team.createdBy.toString() === targetUserId.toString() && !ADMIN_ROLES.includes(newRole)) {
            throw new AppError("Cannot demote the team creator", 400)
        }

        const member = team.members.find(m => m.user.toString() === targetUserId.toString())
        if (!member) throw new AppError("User is not a member of this team", 404)

        member.role = newRole
        await team.save()
        return { role: newRole, targetUserId }
    }

    async addMessage(teamId, userId, userName, text) {
        const team = await Team.findById(teamId);
        if (!team) throw new AppError("Team not found", 404);

        const isMember = team.members.some(m => m.user.toString() === userId);
        if (!isMember) throw new AppError("You must be a member to send messages", 403);

        await Message.create({ team: teamId, user: userId, userName, text });
    }

    async summarizeDiscussion(teamId) {
        const team = await Team.findById(teamId);
        if (!team) throw new AppError("Team not found", 404);

        const messages = await Message.find({ team: teamId }).sort("-sentAt").limit(20);
        if (messages.length === 0) throw new AppError("No messages to summarize yet — start the conversation first!", 400);

        const messagesText = messages.reverse().map(m => m.text).join("\n");
        const genAI = new GoogleGenerativeAI(process.env.API_KEY);
        const model = genAI.getGenerativeModel({ model: "gemini-1.5-flash" });
        const prompt = `Summarize the following team discussion into 3 short bullet points:\n${messagesText}`;

        const result = await model.generateContent(prompt);
        return result.response.text();
    }

    async requestToJoin(userId, teamId) {
        const team = await Team.findById(teamId)
        if (!team) throw new AppError("Team not found", 404)

        const isMember = team.members.some(m => m.user.toString() === userId.toString())
        if (isMember) throw new AppError("You are already a member of this team", 409)

        const hasPending = team.joinRequests.some(
            r => r.user.toString() === userId.toString() && (!r.status || r.status === "pending")
        )
        if (hasPending) throw new AppError("You already have a pending join request", 409)

        await Team.updateOne(
            { _id: team._id },
            {
                $pull: { joinRequests: { user: userId } }
            }
        )
        await Team.updateOne(
            { _id: team._id },
            {
                $push: { joinRequests: { user: userId, status: "pending", requestedAt: new Date() } }
            }
        )
        return { message: "Join request sent successfully" }
    }

    async getJoinRequests(teamId, requesterId) {
        const team = await Team.findById(teamId).populate("joinRequests.user", "name username email avatarColor avatarUrl")
        if (!team) throw new AppError("Team not found", 404)

        const isAdmin = team.members.some(
            m => String(m.user) === requesterId.toString() && ["owner", "team-admin", "sub-admin"].includes(m.role)
        )
        if (!isAdmin) throw new AppError("Access denied", 403)

        return team.joinRequests.filter(r => !r.status || r.status === "pending")
    }

    async respondToRequest(teamId, requesterId, targetUserId, action) {
        if (!["approve", "reject"].includes(action)) {
            throw new AppError("Action must be 'approve' or 'reject'", 400)
        }

        const team = await Team.findById(teamId)
        if (!team) throw new AppError("Team not found", 404)

        const isAdmin = team.members.some(
            m => m.user.toString() === requesterId.toString() && ["owner", "team-admin", "sub-admin"].includes(m.role)
        )
        if (!isAdmin) throw new AppError("Access denied", 403)

        const request = team.joinRequests.find(
            r => r.user.toString() === targetUserId.toString() && (!r.status || r.status === "pending")
        )
        if (!request) throw new AppError("Join request not found", 404)

        await Team.updateOne(
            { _id: teamId },
            { $pull: { joinRequests: { user: targetUserId } } }
        )

        if (action === "approve") {
            await Team.updateOne(
                { _id: teamId, "members.user": { $ne: targetUserId } },
                { $push: { members: { user: targetUserId, role: "member", joinedAt: new Date() } } }
            )
        }

        return { message: action === "approve" ? "Member approved successfully" : "Request rejected" }
    }

    async inviteMember(teamId, identifier) {
        if (!identifier || !identifier.toString().trim()) {
            throw new AppError("Email or username is required", 400)
        }

        const normalized = identifier.toString().trim().toLowerCase()
        const user = await User.findOne({
            $or: [{ email: normalized }, { username: normalized }]
        }).select("_id name username email avatarColor")

        if (!user) {
            throw new AppError("No registered user found with that email or username", 404)
        }

        const team = await Team.findById(teamId)
        if (!team) throw new AppError("Team not found", 404)

        const alreadyMember = team.members.some(m => m.user.toString() === user._id.toString())
        if (alreadyMember) {
            throw new AppError("User is already a member of this team", 409)
        }

        const updateResult = await Team.updateOne(
            { _id: teamId, "members.user": { $ne: user._id } },
            {
                $push: { members: { user: user._id, role: "member", joinedAt: new Date() } },
                $pull: { joinRequests: { user: user._id } }
            }
        )

        if (updateResult.modifiedCount === 0) {
            throw new AppError("User is already a member of this team", 409)
        }

        return {
            member: {
                user,
                role: "member",
                joinedAt: new Date()
            }
        }
    }

    async getImportableMembers(teamId, requesterId) {
        const currentTeam = await Team.findById(teamId).select("members")
        if (!currentTeam) throw new AppError("Team not found", 404)

        const existingMemberIds = new Set(
            currentTeam.members.map(m => m.user.toString())
        )

        const otherAdminTeams = await Team.find({
            _id: { $ne: teamId },
            members: {
                $elemMatch: {
                    user: requesterId,
                    role: { $in: ADMIN_ROLES }
                }
            }
        })
            .select("teamName members")
            .populate("members.user", "name username email avatarColor")

        const candidatesMap = new Map()

        for (const sourceTeam of otherAdminTeams) {
            for (const memberEntry of sourceTeam.members) {
                const userObj = memberEntry.user
                if (!userObj || !userObj._id) continue

                const uid = userObj._id.toString()
                if (existingMemberIds.has(uid)) continue

                if (!candidatesMap.has(uid)) {
                    candidatesMap.set(uid, {
                        _id: userObj._id,
                        name: userObj.name,
                        username: userObj.username,
                        email: userObj.email,
                        avatarColor: userObj.avatarColor,
                        sourceTeams: []
                    })
                }

                candidatesMap.get(uid).sourceTeams.push({
                    teamId: sourceTeam._id,
                    teamName: sourceTeam.teamName
                })
            }
        }

        return Array.from(candidatesMap.values())
    }

    async importMembers(teamId, requesterId, memberIds) {
        if (!Array.isArray(memberIds) || memberIds.length === 0) {
            throw new AppError("Select at least one member to import", 400)
        }

        const currentTeam = await Team.findById(teamId).select("members")
        if (!currentTeam) throw new AppError("Team not found", 404)

        const otherAdminTeams = await Team.find({
            _id: { $ne: teamId },
            members: {
                $elemMatch: {
                    user: requesterId,
                    role: { $in: ADMIN_ROLES }
                }
            }
        }).select("members.user")

        const allowedImportUserIds = new Set()
        for (const sourceTeam of otherAdminTeams) {
            for (const memberEntry of sourceTeam.members) {
                if (memberEntry.user) {
                    allowedImportUserIds.add(memberEntry.user.toString())
                }
            }
        }

        const uniqueRequestedIds = [...new Set(memberIds.map(id => id.toString()))]
        const unauthorizedIds = uniqueRequestedIds.filter(id => !allowedImportUserIds.has(id))
        if (unauthorizedIds.length > 0) {
            throw new AppError("You can only import users from teams you administer", 403)
        }

        const existingMemberIds = new Set(currentTeam.members.map(m => m.user.toString()))
        const newIdsToAdd = uniqueRequestedIds.filter(id => !existingMemberIds.has(id))

        if (newIdsToAdd.length === 0) {
            throw new AppError("Selected users are already members of this team", 409)
        }

        const newMemberDocs = newIdsToAdd.map(id => ({
            user: id,
            role: "member",
            joinedAt: new Date()
        }))

        await Team.updateOne(
            { _id: teamId },
            {
                $push: { members: { $each: newMemberDocs } },
                $pull: { joinRequests: { user: { $in: newIdsToAdd } } }
            }
        )

        return {
            importedCount: newMemberDocs.length,
            importedUserIds: newIdsToAdd
        }
    }

    async getMemberTaskTracking(teamId) {
        const team = await Team.findById(teamId)
            .populate("members.user", "name username email avatarColor")

        if (!team) throw new AppError("Team not found", 404)

        const tasks = await Task.find({ team: teamId })
            .populate("assignedTo", "name email avatarColor")
            .populate("assignee", "name email avatarColor")
            .sort("-createdAt")

        const tasksByUserId = new Map()
        for (const task of tasks) {
            const targetUser = task.assignedTo || task.assignee
            if (!targetUser) continue
            const uid = (targetUser._id || targetUser).toString()

            if (!tasksByUserId.has(uid)) {
                tasksByUserId.set(uid, [])
            }
            tasksByUserId.get(uid).push({
                _id: task._id,
                title: task.title,
                description: task.description,
                status: task.status,
                isCompleted: Boolean(task.isCompleted || task.status === "Done"),
                createdAt: task.createdAt,
                completedAt: task.completedAt || null,
                dueDate: task.dueDate || null
            })
        }

        const members = team.members.map((memberEntry) => {
            const userObj = memberEntry.user
            const uid = (userObj?._id || memberEntry.user).toString()
            const memberTasks = tasksByUserId.get(uid) || []
            const totalTasks = memberTasks.length
            const completedTasks = memberTasks.filter(t => t.isCompleted).length
            const pendingTasks = totalTasks - completedTasks
            const completionPercentage = totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0

            return {
                user: {
                    _id: uid,
                    name: userObj?.name || "Team Member",
                    username: userObj?.username || "",
                    email: userObj?.email || "",
                    avatarColor: userObj?.avatarColor || "#6366f1"
                },
                teamRole: memberEntry.role,
                totalTasks,
                completedTasks,
                pendingTasks,
                completionPercentage,
                tasks: memberTasks
            }
        })

        return {
            teamId,
            members
        }
    }
}

module.exports = new TeamService();
