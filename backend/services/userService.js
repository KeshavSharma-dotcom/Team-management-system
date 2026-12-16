const mongoose = require("mongoose")
const User = require("../models/user")
const Team = require("../models/team")
const AppError = require("../utils/AppError")

const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

class UserService {
    async updateProfile(userId, updateData) {
        const { username, bio, contact, location, skills, socialLinks, bannerUrl } = updateData

        if (username) {
            const existingUsername = await User.findOne({ username, _id: { $ne: userId } })
            if (existingUsername) throw new AppError("Username already taken", 409)
        }

        const updateObj = {
            username,
            "profile.bio": bio,
            "profile.contact": contact,
            "profile.location": location,
            "profile.skills": skills,
            "profile.bannerUrl": bannerUrl
        }

        if (socialLinks) {
            if (socialLinks.github) updateObj["profile.socialLinks.github"] = socialLinks.github
            if (socialLinks.linkedin) updateObj["profile.socialLinks.linkedin"] = socialLinks.linkedin
            if (socialLinks.website) updateObj["profile.socialLinks.website"] = socialLinks.website
        }

        return await User.findByIdAndUpdate(
            userId,
            { $set: updateObj },
            { new: true, runValidators: true }
        ).select("-password -otp -secondaryOtp")
    }

    async getMe(userId) {
        return await User.findById(userId).select("-password -otp -secondaryOtp")
    }

    async storeSecurityKeys(userId, keyData) {
        const { publicKey, encryptedPrivateKey, iv, salt } = keyData
        return await User.findByIdAndUpdate(userId, {
            publicKey,
            encryptedPrivateKey,
            "keyMetadata.iv": iv,
            "keyMetadata.salt": salt
        }, { new: true })
    }

    async searchUsers(currentUserId, query) {
        const cleaned = (query || "").toString().trim().replace(/^@+/, "")
        if (!cleaned) {
            return []
        }

        const regex = new RegExp(escapeRegex(cleaned), "i")

        const users = await User.find({
            _id: { $ne: currentUserId },
            isVerified: true,
            $or: [
                { username: regex },
                { name: regex }
            ]
        })
            .select("_id name username avatarColor avatarUrl profile.bio profile.location role createdAt")
            .limit(15)
            .sort({ username: 1, name: 1 })

        return users.map((u) => ({
            _id: u._id,
            name: u.name,
            username: u.username || "",
            avatarColor: u.avatarColor || "#6366f1",
            avatarUrl: u.avatarUrl || "",
            bio: u.profile?.bio || "",
            location: u.profile?.location || "",
            role: u.role,
            createdAt: u.createdAt
        }))
    }

    async getPublicProfile(identifier) {
        const cleaned = (identifier || "").toString().trim().replace(/^@+/, "")
        if (!cleaned) {
            throw new AppError("Profile identifier is required", 400)
        }

        const normalized = cleaned.toLowerCase()
        const filter = mongoose.Types.ObjectId.isValid(cleaned)
            ? { isVerified: true, $or: [{ username: normalized }, { _id: cleaned }] }
            : { isVerified: true, username: normalized }

        const user = await User.findOne(filter)
            .select("_id name username avatarColor avatarUrl bannerUrl profile.bio profile.location profile.skills profile.bannerUrl role createdAt")

        if (!user) {
            throw new AppError("User profile not found", 404)
        }

        const publicTeams = await Team.find({
            "members.user": user._id,
            status: "public",
            hide: { $ne: true }
        })
            .select("_id teamName teamCode description status members createdAt")
            .sort("-createdAt")

        return {
            profile: {
                _id: user._id,
                name: user.name,
                username: user.username || "",
                bio: user.profile?.bio || "",
                location: user.profile?.location || "",
                skills: user.profile?.skills || [],
                bannerUrl: user.bannerUrl || user.profile?.bannerUrl || "",
                avatarUrl: user.avatarUrl || "",
                role: user.role,
                avatarColor: user.avatarColor || "#6366f1",
                createdAt: user.createdAt
            },
            publicTeams: publicTeams.map((t) => ({
                _id: t._id,
                teamName: t.teamName,
                teamCode: t.teamCode,
                description: t.description || "",
                memberCount: Array.isArray(t.members) ? t.members.length : 0,
                createdAt: t.createdAt
            }))
        }
    }
}

module.exports = new UserService()
