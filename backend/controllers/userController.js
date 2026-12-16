const path = require("path")
const fs = require("fs")
const crypto = require("crypto")
const userService = require("../services/userService")
const User = require("../models/user")
const Team = require("../models/team")
const Task = require("../models/task")
const PromotionRequest = require("../models/promotionRequest")
const asyncWrapper = require("../middlewares/asyncWrapper")
const sendResponse = require("../utils/sendResponse")
const AppError = require("../utils/AppError")
const sendEmail = require("../utils/sendEmail")

const OTP_EXPIRY_MS = 10 * 60 * 1000
const E164_REGEX = /^\+[1-9]\d{6,14}$/

const generateSecureOtp = () => crypto.randomInt(100000, 999999).toString()

const escapeHtml = (value = "") => String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")

const dispatchPhoneOtp = async (phone, otp) => {
    const twilioSid = process.env.TWILIO_ACCOUNT_SID?.trim()
    const twilioToken = process.env.TWILIO_AUTH_TOKEN?.trim()
    const twilioFrom = (process.env.TWILIO_PHONE_NUMBER || process.env.TWILIO_FROM_NUMBER)?.trim()

    if (twilioSid && twilioToken && twilioFrom) {
        const auth = Buffer.from(`${twilioSid}:${twilioToken}`).toString("base64")
        const params = new URLSearchParams({
            To: phone,
            From: twilioFrom,
            Body: `Your TeamControl verification code is ${otp}. It expires in 10 minutes.`
        })
        const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${twilioSid}/Messages.json`, {
            method: "POST",
            headers: {
                Authorization: `Basic ${auth}`,
                "Content-Type": "application/x-www-form-urlencoded"
            },
            body: params.toString()
        })
        if (!res.ok) {
            const errText = await res.text()
            throw new AppError(`Failed to send SMS OTP: ${errText || res.statusText}`, 502)
        }
        return { provider: "twilio" }
    }

    const fast2smsKey = process.env.FAST2SMS_API_KEY?.trim()
    if (fast2smsKey) {
        const digitsOnly = phone.replace(/^\+/, "")
        const res = await fetch("https://www.fast2sms.com/dev/bulkV2", {
            method: "POST",
            headers: {
                authorization: fast2smsKey,
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                route: "otp",
                variables_values: otp,
                numbers: digitsOnly
            })
        })
        if (!res.ok) {
            const errText = await res.text()
            throw new AppError(`Failed to send SMS OTP: ${errText || res.statusText}`, 502)
        }
        return { provider: "fast2sms" }
    }

    console.log(`[PHONE OTP for ${phone}]: ${otp}`)
    return { provider: "console" }
}

const updateProfile = asyncWrapper(async (req, res) => {
    const user = await userService.updateProfile(req.user.userId, req.body)
    sendResponse(res, 200, "Profile updated successfully", { user })
})

const getMe = asyncWrapper(async (req, res) => {
    const user = await userService.getMe(req.user.userId)
    sendResponse(res, 200, "User retrieved", { user })
})

const storeSecurityKeys = asyncWrapper(async (req, res) => {
    await userService.storeSecurityKeys(req.user.userId, req.body)
    sendResponse(res, 200, "Security keys established", { hasKeys: true })
})

const addSecondaryEmail = asyncWrapper(async (req, res) => {
    const { email } = req.body
    const user = await User.findById(req.user.userId)
    if (user.email === email) return sendResponse(res, 400, "This is already your primary email")
    const otp = generateSecureOtp()
    user.secondaryEmail = email
    user.secondaryOtp = otp
    user.isSecondaryVerified = false
    await user.save()
    await sendEmail({ to: email, subject: "Verify your secondary email", text: `Code: ${otp}` })
    sendResponse(res, 200, "Verification code sent")
})

const verifySecondaryEmail = asyncWrapper(async (req, res) => {
    const user = await User.findById(req.user.userId)
    if (!user.secondaryOtp || user.secondaryOtp !== req.body.otp) return sendResponse(res, 400, "Invalid code")
    user.isSecondaryVerified = true
    user.secondaryOtp = undefined
    await user.save()
    sendResponse(res, 200, "Secondary email verified")
})

const searchUsers = asyncWrapper(async (req, res) => {
    const users = await userService.searchUsers(req.user.userId, req.query.q)
    sendResponse(res, 200, "Users retrieved", { users })
})

const getPublicProfile = asyncWrapper(async (req, res) => {
    const data = await userService.getPublicProfile(req.params.identifier)
    sendResponse(res, 200, "Public profile retrieved", data)
})

const removeOldLocalUpload = async (relativeUrl) => {
    if (!relativeUrl || !relativeUrl.startsWith("/uploads/profiles/")) return
    const filename = path.basename(relativeUrl)
    const filePath = path.join(__dirname, "..", "uploads", "profiles", filename)
    try {
        await fs.promises.unlink(filePath)
    } catch (err) {
        if (err.code !== "ENOENT") {
            console.error("Failed to remove old upload:", err.message)
        }
    }
}

const uploadMedia = asyncWrapper(async (req, res) => {
    const avatarFile = req.files?.avatar?.[0]
    const bannerFile = req.files?.banner?.[0]

    if (!avatarFile && !bannerFile) {
        throw new AppError("Please select an avatar or banner image to upload", 400)
    }

    const user = await User.findById(req.user.userId).select("-password -otp -secondaryOtp")
    if (!user) {
        throw new AppError("User not found", 404)
    }

    if (avatarFile) {
        await removeOldLocalUpload(user.avatarUrl)
        user.avatarUrl = `/uploads/profiles/${avatarFile.filename}`
    }

    if (bannerFile) {
        await removeOldLocalUpload(user.bannerUrl || user.profile?.bannerUrl)
        const bannerPath = `/uploads/profiles/${bannerFile.filename}`
        user.bannerUrl = bannerPath
        if (!user.profile) user.profile = {}
        user.profile.bannerUrl = bannerPath
    }

    await user.save()

    sendResponse(res, 200, "Profile media uploaded successfully", { user })
})

const sendPhoneOtp = asyncWrapper(async (req, res) => {
    const cleanPhone = String(req.body?.phone || "").trim()

    if (!E164_REGEX.test(cleanPhone)) {
        throw new AppError("Please enter a valid phone number in E.164 format (e.g. +14155552671)", 400)
    }

    const user = await User.findById(req.user.userId)
    if (!user) {
        throw new AppError("User not found", 404)
    }

    const otp = generateSecureOtp()
    user.pendingPhone = cleanPhone
    user.phoneOtp = otp
    user.phoneOtpExpiresAt = new Date(Date.now() + OTP_EXPIRY_MS)
    await user.save()

    const { provider } = await dispatchPhoneOtp(cleanPhone, otp)
    const responseData = { phone: cleanPhone }
    if (provider === "console" && process.env.NODE_ENV !== "production") {
        responseData.devOtp = otp
    }

    sendResponse(res, 200, `Verification OTP sent to ${cleanPhone}`, responseData)
})

const verifyPhoneOtp = asyncWrapper(async (req, res) => {
    const cleanOtp = String(req.body?.otp || "").trim()
    if (!cleanOtp) {
        throw new AppError("OTP is required", 400)
    }

    const user = await User.findById(req.user.userId).select("+phoneOtp +phoneOtpExpiresAt")
    if (!user) {
        throw new AppError("User not found", 404)
    }

    if (!user.pendingPhone) {
        throw new AppError("No pending phone number to verify", 400)
    }

    if (!user.phoneOtp || String(user.phoneOtp) !== cleanOtp) {
        throw new AppError("Invalid OTP", 400)
    }

    if (!user.phoneOtpExpiresAt || user.phoneOtpExpiresAt.getTime() <= Date.now()) {
        throw new AppError("OTP has expired. Please request a new one.", 400)
    }

    if (!user.profile) user.profile = {}
    user.profile.contact = user.pendingPhone
    user.isPhoneVerified = true
    user.pendingPhone = ""
    user.phoneOtp = undefined
    user.phoneOtpExpiresAt = undefined
    await user.save()

    const updatedUser = await User.findById(user._id)
    sendResponse(res, 200, "Phone number verified successfully", { user: updatedUser })
})

const sendPasswordOtp = asyncWrapper(async (req, res) => {
    const user = await User.findById(req.user.userId)
    if (!user) {
        throw new AppError("User not found", 404)
    }

    const otp = generateSecureOtp()
    user.otp = otp
    user.otpExpiresAt = new Date(Date.now() + OTP_EXPIRY_MS)
    await user.save()

    try {
        await sendEmail({
            to: user.email,
            subject: "Password Change Verification OTP — TeamControl",
            html: `
                <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 20px;">
                    <h2 style="color: #6366f1;">Security Verification</h2>
                    <p>Hi ${escapeHtml(user.name)},</p>
                    <p>Use the OTP below to verify your password change request:</p>
                    <div style="font-size: 28px; font-weight: bold; letter-spacing: 6px; padding: 12px 20px; background: #f1f5f9; border-radius: 8px; text-align: center; margin: 20px 0;">
                        ${otp}
                    </div>
                    <p style="color: #64748b; font-size: 14px;">This code expires in 10 minutes. If you did not request this change, secure your account immediately.</p>
                </div>
            `
        })
    } catch (err) {
        user.otp = undefined
        user.otpExpiresAt = undefined
        await user.save()
        throw err
    }

    sendResponse(res, 200, `Verification OTP sent to ${user.email}`)
})

const changePassword = asyncWrapper(async (req, res) => {
    const { otp, newPassword, confirmPassword } = req.body || {}
    const cleanOtp = String(otp || "").trim()
    const nextPassword = String(newPassword || "")
    const confirmed = String(confirmPassword || "")

    if (!cleanOtp || !nextPassword || !confirmed) {
        throw new AppError("OTP, new password, and confirmation password are required", 400)
    }

    if (nextPassword.length < 8) {
        throw new AppError("Password must be at least 8 characters long", 400)
    }

    if (nextPassword !== confirmed) {
        throw new AppError("Passwords do not match", 400)
    }

    const user = await User.findById(req.user.userId).select("+otp +otpExpiresAt")
    if (!user) {
        throw new AppError("User not found", 404)
    }

    if (!user.otp || String(user.otp) !== cleanOtp) {
        throw new AppError("Invalid OTP", 400)
    }

    if (!user.otpExpiresAt || user.otpExpiresAt.getTime() <= Date.now()) {
        throw new AppError("OTP has expired. Please request a new one.", 400)
    }

    user.password = nextPassword
    user.otp = undefined
    user.otpExpiresAt = undefined
    await user.save()

    sendResponse(res, 200, "Password updated successfully")
})

const sendDeleteOtp = asyncWrapper(async (req, res) => {
    const user = await User.findById(req.user.userId)
    if (!user) {
        throw new AppError("User not found", 404)
    }

    const otp = generateSecureOtp()
    user.otp = otp
    user.otpExpiresAt = new Date(Date.now() + OTP_EXPIRY_MS)
    await user.save()

    try {
        await sendEmail({
            to: user.email,
            subject: "URGENT: Permanent Account Deletion OTP — TeamControl",
            html: `
                <div style="font-family: Arial, sans-serif; max-width: 500px; margin: 0 auto; padding: 20px; border: 2px solid #dc2626; border-radius: 10px;">
                    <h2 style="color: #dc2626; margin-top: 0;">Permanent Account Deletion Request</h2>
                    <p>Hi ${escapeHtml(user.name)},</p>
                    <p><strong>Warning:</strong> Deleting your TeamControl account is permanent and irreversible. Any team where you are the sole team-admin will also be permanently deleted along with all of its tasks.</p>
                    <div style="font-size: 28px; font-weight: bold; letter-spacing: 6px; padding: 12px 20px; background: #fef2f2; color: #b91c1c; border-radius: 8px; text-align: center; margin: 20px 0;">
                        ${otp}
                    </div>
                    <p style="color: #64748b; font-size: 14px;">This code expires in 10 minutes. If you did not request account deletion, ignore this email and change your password immediately.</p>
                </div>
            `
        })
    } catch (err) {
        user.otp = undefined
        user.otpExpiresAt = undefined
        await user.save()
        throw err
    }

    sendResponse(res, 200, `Deletion OTP sent to ${user.email}`)
})

const deleteAccount = asyncWrapper(async (req, res) => {
    const { otp, confirmText } = req.body || {}
    const cleanOtp = String(otp || "").trim()

    if (String(confirmText || "").trim() !== "DELETE") {
        throw new AppError('Please type "DELETE" to confirm permanent account deletion', 400)
    }

    if (!cleanOtp) {
        throw new AppError("OTP is required", 400)
    }

    const user = await User.findById(req.user.userId).select("+otp +otpExpiresAt")
    if (!user) {
        throw new AppError("User not found", 404)
    }

    if (!user.otp || String(user.otp) !== cleanOtp) {
        throw new AppError("Invalid OTP", 400)
    }

    if (!user.otpExpiresAt || user.otpExpiresAt.getTime() <= Date.now()) {
        throw new AppError("OTP has expired. Please request a new one.", 400)
    }

    const userIdStr = String(user._id)
    const userTeams = await Team.find({
        $or: [{ createdBy: user._id }, { "members.user": user._id }]
    })

    for (const team of userTeams) {
        const memberEntry = team.members.find((m) => String(m.user) === userIdStr)
        const isCreator = String(team.createdBy) === userIdStr
        const isAdminRole = isCreator || memberEntry?.role === "owner" || memberEntry?.role === "team-admin"

        if (isAdminRole) {
            const nextAdmin = team.members.find(
                (m) => String(m.user) !== userIdStr && (m.role === "team-admin" || m.role === "owner")
            )

            if (nextAdmin) {
                team.createdBy = nextAdmin.user
                nextAdmin.role = "owner"
                team.members = team.members.filter((m) => String(m.user) !== userIdStr)
                team.joinRequests = (team.joinRequests || []).filter((r) => String(r.user) !== userIdStr)
                await team.save()
            } else {
                await Task.deleteMany({ team: team._id })
                await Team.findByIdAndDelete(team._id)
            }
        } else {
            team.members = team.members.filter((m) => String(m.user) !== userIdStr)
            team.joinRequests = (team.joinRequests || []).filter((r) => String(r.user) !== userIdStr)
            await team.save()
        }
    }

    await Team.updateMany(
        { "joinRequests.user": user._id },
        { $pull: { joinRequests: { user: user._id } } }
    )
    await PromotionRequest.deleteMany({ user: user._id })
    await removeOldLocalUpload(user.avatarUrl)
    await removeOldLocalUpload(user.bannerUrl || user.profile?.bannerUrl)
    await User.findByIdAndDelete(user._id)

    sendResponse(res, 200, "Account permanently deleted")
})

const contactSupport = asyncWrapper(async (req, res) => {
    const cleanSubject = String(req.body?.subject || "").trim()
    const cleanCategory = String(req.body?.category || "Other").trim() || "Other"
    const cleanMessage = String(req.body?.message || "").trim()

    if (!cleanSubject || !cleanMessage) {
        throw new AppError("Subject and message are required", 400)
    }

    const supportEmail = process.env.EMAIL_USER?.trim()
    if (!supportEmail) {
        throw new AppError("Support email is not configured", 500)
    }

    const user = await User.findById(req.user.userId)
    if (!user) {
        throw new AppError("User not found", 404)
    }

    await sendEmail({
        to: supportEmail,
        replyTo: user.email,
        subject: `[TeamControl Support - ${cleanCategory}] ${cleanSubject}`,
        html: `
            <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
                <h2 style="color: #6366f1;">New Help Center Support Message</h2>
                <p><strong>Category:</strong> ${escapeHtml(cleanCategory)}</p>
                <p><strong>Subject:</strong> ${escapeHtml(cleanSubject)}</p>
                <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 16px 0;" />
                <p><strong>From:</strong> ${escapeHtml(user.name)} (${user.username ? `@${escapeHtml(user.username)}` : "no username"})</p>
                <p><strong>Email:</strong> ${escapeHtml(user.email)}</p>
                <p><strong>User ID:</strong> ${escapeHtml(user._id)}</p>
                <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 16px 0;" />
                <p><strong>Message:</strong></p>
                <div style="white-space: pre-wrap; background: #f8fafc; padding: 14px; border-radius: 8px; border: 1px solid #e2e8f0;">${escapeHtml(cleanMessage)}</div>
            </div>
        `
    })

    sendResponse(res, 200, "Support message sent successfully")
})

const submitPromotionRequest = asyncWrapper(async (req, res) => {
    const user = await User.findById(req.user.userId)
    if (!user) {
        throw new AppError("User not found", 404)
    }

    if (user.role === "admin") {
        throw new AppError("You are already an admin", 400)
    }

    const existingPending = await PromotionRequest.findOne({ user: user._id, status: "pending" })
    if (existingPending) {
        throw new AppError("You already have a pending promotion request", 409)
    }

    const note = String(req.body?.note || "").trim().slice(0, 500)
    const promotionRequest = await PromotionRequest.create({
        user: user._id,
        note,
        status: "pending"
    })

    sendResponse(res, 201, "Promotion request submitted successfully", { promotionRequest })
})

const getMyPromotionRequest = asyncWrapper(async (req, res) => {
    const latest = await PromotionRequest.findOne({ user: req.user.userId }).sort({ createdAt: -1 })

    if (!latest) {
        return sendResponse(res, 200, "Promotion status retrieved", {
            status: "none",
            note: "",
            request: null
        })
    }

    sendResponse(res, 200, "Promotion status retrieved", {
        status: latest.status,
        note: latest.note || "",
        request: latest
    })
})

module.exports = {
    updateProfile,
    addSecondaryEmail,
    verifySecondaryEmail,
    getMe,
    storeSecurityKeys,
    searchUsers,
    getPublicProfile,
    uploadMedia,
    sendPhoneOtp,
    verifyPhoneOtp,
    sendPasswordOtp,
    changePassword,
    sendDeleteOtp,
    deleteAccount,
    contactSupport,
    submitPromotionRequest,
    getMyPromotionRequest
}
