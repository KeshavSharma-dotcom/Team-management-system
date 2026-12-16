const mongoose = require("mongoose")

const promotionRequestSchema = new mongoose.Schema({
    user: {
        type: mongoose.Types.ObjectId,
        ref: "User",
        required: true
    },
    note: {
        type: String,
        trim: true,
        maxlength: 500,
        default: ""
    },
    status: {
        type: String,
        enum: ["pending", "approved", "rejected"],
        default: "pending"
    },
    reviewedBy: {
        type: mongoose.Types.ObjectId,
        ref: "User"
    },
    reviewedAt: {
        type: Date
    }
}, { timestamps: true })

module.exports = mongoose.model("PromotionRequest", promotionRequestSchema)
