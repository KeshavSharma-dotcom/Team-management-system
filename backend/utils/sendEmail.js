const nodemailer = require("nodemailer")
const AppError = require("./AppError")

const sendEmail = async ({ to, subject, html, text, replyTo }) => {
    if (!to || !subject || (!html && !text)) {
        throw new AppError("Recipient email, subject, and body are required", 400)
    }

    const emailUser = process.env.EMAIL_USER?.trim()
    const emailPass = process.env.EMAIL_PASS?.trim()

    if (!emailUser || !emailPass) {
        throw new AppError("Email service credentials are not configured", 500)
    }

    const transporter = nodemailer.createTransport({
        host: "smtp.gmail.com",
        port: 465,
        secure: true,
        auth: {
            user: emailUser,
            pass: emailPass
        }
    })

    const mailOptions = {
        from: `"TeamControl" <${emailUser}>`,
        to,
        subject,
        html,
        text: text || (html ? html.replace(/<[^>]+>/g, " ").trim() : ""),
        ...(replyTo ? { replyTo } : {})
    }

    try {
        return await transporter.sendMail(mailOptions)
    } catch (error) {
        console.error("Nodemailer SMTP error:", {
            message: error.message,
            code: error.code,
            response: error.response
        })
        throw new AppError(`Failed to send email: ${error.message}`, 502)
    }
}

module.exports = sendEmail
