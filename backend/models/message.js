const mongoose = require("mongoose")
const { AsyncLocalStorage } = require("async_hooks")

const excludeSystemMessagesContext = new AsyncLocalStorage()

const messageSchema = mongoose.Schema({
    team: {
        type: mongoose.Types.ObjectId,
        ref: "Team",
        required: true,
        index: true
    },
    user: {
        type: mongoose.Types.ObjectId,
        ref: "User",
        required: function () {
            return !this.isSystem
        }
    },
    userName: {
        type: String,
        required: function () {
            return !this.isSystem
        },
        default: function () {
            return this.isSystem ? "System" : undefined
        }
    },
    text: {
        type: String,
        required: true
    },
    isSystem: {
        type: Boolean,
        default: false
    },
    eventType: {
        type: String,
        enum: [
            "chat",
            "join_code",
            "join_passcode",
            "join_public",
            "join_approved",
            "invited",
            "imported",
            "member_left"
        ],
        default: "chat"
    },
    sentAt: {
        type: Date,
        default: Date.now,
        index: true
    }
})

messageSchema.pre(/^find/, function () {
    if (excludeSystemMessagesContext.getStore()) {
        this.where({ isSystem: { $ne: true } })
    }
})

const Message = mongoose.model("Message", messageSchema)

const logTeamActivity = async (teamId, text, eventType = "chat") => {
    try {
        if (!teamId || !text) return null
        return await Message.create({
            team: teamId,
            text: String(text).trim(),
            isSystem: true,
            eventType,
            userName: "System"
        })
    } catch (err) {
        console.error("Failed to log team activity:", err.message)
        return null
    }
}

Message.logTeamActivity = logTeamActivity
Message.excludeSystemMessagesContext = excludeSystemMessagesContext

module.exports = Message
