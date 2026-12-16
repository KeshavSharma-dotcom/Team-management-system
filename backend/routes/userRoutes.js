const express = require("express")
const router = express.Router()
const {
    getMe,
    updateProfile,
    addSecondaryEmail,
    verifySecondaryEmail,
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
} = require("../controllers/userController")
const { authenticateUser } = require("../middlewares/authMiddleware")
const { uploadProfileMedia } = require("../middlewares/upload")

router.get("/me", authenticateUser, getMe)
router.get("/search", authenticateUser, searchUsers)
router.get("/profile/:identifier", authenticateUser, getPublicProfile)
router.patch("/update", authenticateUser, updateProfile)
router.patch("/upload-media", authenticateUser, uploadProfileMedia, uploadMedia)
router.post("/add-secondary-email", authenticateUser, addSecondaryEmail)
router.post("/verify-secondary-email", authenticateUser, verifySecondaryEmail)
router.post("/store-keys", authenticateUser, storeSecurityKeys)

router.post("/phone/send-otp", authenticateUser, sendPhoneOtp)
router.post("/phone/verify-otp", authenticateUser, verifyPhoneOtp)

router.post("/security/send-password-otp", authenticateUser, sendPasswordOtp)
router.patch("/security/change-password", authenticateUser, changePassword)

router.post("/privacy/send-delete-otp", authenticateUser, sendDeleteOtp)
router.delete("/privacy/delete-account", authenticateUser, deleteAccount)

router.post("/help/contact", authenticateUser, contactSupport)

router.post("/promotion-request", authenticateUser, submitPromotionRequest)
router.get("/promotion-request/me", authenticateUser, getMyPromotionRequest)

module.exports = router
