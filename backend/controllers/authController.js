const User = require("../models/user");
const jwt = require("jsonwebtoken");
const asyncWrapper = require("../middlewares/asyncWrapper");
const sendResponse = require("../utils/sendResponse");
const AppError = require("../utils/AppError");
const sendEmail = require("../utils/sendEmail");

const OTP_EXPIRY_MS = 10 * 60 * 1000;

const generateOtp = () => Math.floor(100000 + Math.random() * 900000).toString();

const register = asyncWrapper(async (req, res) => {
    const { email, password, name } = req.body || {}

    if (!email || !password || !name) {
        throw new AppError("Email, password, and name are required", 400);
    }

    const normalizedEmail = email.toString().toLowerCase().trim();
    const cleanName = name.toString().trim();

    if (password.length < 8) {
        throw new AppError("Password must be at least 8 characters long", 400);
    }

    // Check if an account already exists
    const existingUser = await User.findOne({ email: normalizedEmail });
    if (existingUser && existingUser.isVerified) {
        throw new AppError("An account with this email already exists", 409);
    }

    const colors = ["#6366f1", "#818cf8", "#c084fc", "#f472b6", "#fb7185", "#38bdf8", "#4ade80", "#fbbf24"];
    const avatarColor = colors[Math.floor(Math.random() * colors.length)];

    const otp = generateOtp();
    const otpExpiresAt = new Date(Date.now() + OTP_EXPIRY_MS);

    let user
    const isNewUser = !existingUser

    if (existingUser && !existingUser.isVerified) {
        // Refresh unverified account so the user isn't permanently locked out
        existingUser.name = cleanName
        existingUser.password = password
        existingUser.role = "member"
        existingUser.otp = otp
        existingUser.otpExpiresAt = otpExpiresAt
        user = await existingUser.save()
    } else {
        user = await User.create({
            email: normalizedEmail,
            password,
            name: cleanName,
            role: "member",
            otp,
            otpExpiresAt,
            avatarColor,
            isVerified: false
        })
    }

    try {
        await sendEmail({
            to: normalizedEmail,
            subject: "Your TeamControl Verification Code",
            html: `
                <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 20px;">
                    <h2 style="color: #6366f1;">TeamControl</h2>
                    <p>Hi ${cleanName},</p>
                    <p>Use the following One-Time Password (OTP) to verify your account:</p>
                    <div style="font-size: 28px; font-weight: bold; letter-spacing: 6px; padding: 12px 20px; background: #f1f5f9; border-radius: 8px; text-align: center; margin: 20px 0;">
                        ${otp}
                    </div>
                    <p style="color: #64748b; font-size: 14px;">This code expires in 10 minutes. If you didn't request this, ignore this email.</p>
                </div>
            `
        })
    } catch (emailError) {
        if (isNewUser) {
            await User.deleteOne({ _id: user._id, isVerified: false })
        }
        throw new AppError(emailError.message || "Could not send verification email. Please try again.", 502)
    }

    return sendResponse(res, 201, `OTP sent to ${normalizedEmail}`, { email: normalizedEmail })
});
const verifyOtp = asyncWrapper(async (req, res) => {
    const { email, otp } = req.body || {};

    if (!email || !otp) {
        throw new AppError("Email and OTP are required", 400);
    }

    const normalizedEmail = email.toString().toLowerCase().trim();
    const cleanOtp = otp.toString().trim();

    const user = await User.findOne({ email: normalizedEmail }).select("+otp +otpExpiresAt");
    if (!user) {
        throw new AppError("User not found", 404);
    }

    if (user.isVerified) {
        return sendResponse(res, 200, "Account is already verified");
    }

    if (!user.otp || user.otp !== cleanOtp) {
        throw new AppError("Invalid OTP", 400);
    }

    if (!user.otpExpiresAt || user.otpExpiresAt.getTime() < Date.now()) {
        throw new AppError("OTP has expired. Please request a new one.", 400);
    }

    user.isVerified = true;
    user.otp = undefined;
    user.otpExpiresAt = undefined;
    await user.save();

    sendResponse(res, 200, "Account verified successfully");
});

const sendOtpAgain = asyncWrapper(async (req, res) => {
    const { email } = req.body || {};

    if (!email) {
        throw new AppError("Email is required", 400);
    }

    const normalizedEmail = email.toString().toLowerCase().trim();
    const user = await User.findOne({ email: normalizedEmail });

    if (!user) {
        throw new AppError("User not found", 404);
    }
    if (user.isVerified) {
        throw new AppError("Account is already verified", 400);
    }

    const newOtp = generateOtp()
    const newExpiry = new Date(Date.now() + OTP_EXPIRY_MS)

    await sendEmail({
        to: normalizedEmail,
        subject: "Your new OTP — TeamControl",
        html: `
            <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 20px;">
                <h2 style="color: #6366f1;">TeamControl</h2>
                <p>Use the following One-Time Password (OTP) to verify your account:</p>
                <div style="font-size: 28px; font-weight: bold; letter-spacing: 6px; padding: 12px 20px; background: #f1f5f9; border-radius: 8px; text-align: center; margin: 20px 0;">
                    ${newOtp}
                </div>
                <p style="color: #64748b; font-size: 14px;">This code expires in 10 minutes.</p>
            </div>
        `
    })

    user.otp = newOtp
    user.otpExpiresAt = newExpiry
    await user.save()

    sendResponse(res, 200, `OTP resent to ${normalizedEmail}`, { email: normalizedEmail })
});

const login = asyncWrapper(async (req, res) => {
    const { email, password } = req.body || {};

    if (!email || !password) {
        throw new AppError("Email and password are required", 400);
    }

    const normalizedEmail = email.toString().toLowerCase().trim();
    const user = await User.findOne({ email: normalizedEmail }).select("+password");

    if (!user) {
        throw new AppError("Invalid email or password", 401);
    }

    const isMatch = await user.comparePassword(password.toString());
    if (!isMatch) {
        throw new AppError("Invalid email or password", 401);
    }

    if (!user.isVerified) {
        throw new AppError("Please verify your email before logging in", 403);
    }

    if (!process.env.JWT_SECRET) {
        throw new AppError("JWT secret configuration is missing", 500);
    }

    const token = jwt.sign(
        { userId: user._id, role: user.role, userName: user.name },
        process.env.JWT_SECRET,
        { expiresIn: process.env.JWT_DURATION || "7d" }
    )

    const userPayload = {
        _id: user._id,
        id: user._id,
        userId: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        avatarColor: user.avatarColor,
        avatarUrl: user.avatarUrl || "",
        bannerUrl: user.bannerUrl || user.profile?.bannerUrl || ""
    }

    sendResponse(res, 200, "Login successful", { token, user: userPayload })
});

const initiateFP = asyncWrapper(async (req, res) => {
    const { email } = req.body || {}

    if (!email) {
        throw new AppError("Email is required", 400)
    }

    const normalizedEmail = email.toString().toLowerCase().trim()
    const user = await User.findOne({ email: normalizedEmail })

    if (!user) {
        throw new AppError("No account found with this email", 404)
    }

    if (!user.isVerified) {
        throw new AppError("Please verify your email before resetting your password", 403)
    }

    const newOtp = generateOtp()
    const newExpiry = new Date(Date.now() + OTP_EXPIRY_MS)

    user.otp = newOtp
    user.otpExpiresAt = newExpiry
    await user.save()

    try {
        await sendEmail({
            to: normalizedEmail,
            subject: "Password Reset OTP — TeamControl",
            html: `
                <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 20px;">
                    <h2 style="color: #6366f1;">Password Reset</h2>
                    <p>Hi ${user.name},</p>
                    <p>Use the OTP below to reset your TeamControl password:</p>
                    <div style="font-size: 28px; font-weight: bold; letter-spacing: 6px; padding: 12px 20px; background: #f1f5f9; border-radius: 8px; text-align: center; margin: 20px 0;">
                        ${newOtp}
                    </div>
                    <p style="color: #64748b; font-size: 14px;">This code expires in 10 minutes. If you didn't request this, ignore this email.</p>
                </div>
            `
        })
    } catch (emailError) {
        user.otp = undefined
        user.otpExpiresAt = undefined
        await user.save()
        throw new AppError(emailError.message || "Failed to send password reset email. Please try again later.", 502)
    }

    sendResponse(res, 200, `Reset OTP sent to ${normalizedEmail}`, { email: normalizedEmail })
})

const resetPas = asyncWrapper(async (req, res) => {
    const { email, otp, password, newPassword } = req.body || {}
    const targetPassword = newPassword || password

    if (!email || !otp || !targetPassword) {
        throw new AppError("Email, OTP, and new password are required", 400)
    }

    if (targetPassword.toString().length < 8) {
        throw new AppError("Password must be at least 8 characters long", 400)
    }

    const normalizedEmail = email.toString().toLowerCase().trim()
    const cleanOtp = otp.toString().trim()

    const user = await User.findOne({ email: normalizedEmail }).select("+otp +otpExpiresAt")
    if (!user) {
        throw new AppError("User not found", 404)
    }

    if (!user.otp || user.otp !== cleanOtp) {
        throw new AppError("Invalid OTP", 400)
    }

    if (!user.otpExpiresAt || user.otpExpiresAt.getTime() <= Date.now()) {
        throw new AppError("OTP has expired. Please request a new one.", 400)
    }

    user.password = targetPassword.toString()
    user.otp = undefined
    user.otpExpiresAt = undefined
    await user.save()

    sendResponse(res, 200, "Password reset successfully")
})

module.exports = {
    register,
    verifyOtp,
    sendOtpAgain,
    login,
    initiateFP,
    resetPas
};