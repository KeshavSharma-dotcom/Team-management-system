const express = require("express")
const router = express.Router()
const { authenticateUser, authorizeAdmin } = require("../middlewares/authMiddleware")
const {
    getAnalytics,
    getPromotionRequests,
    reviewPromotionRequest
} = require("../controllers/adminController")

router.use(authenticateUser, authorizeAdmin)

router.get("/analytics", getAnalytics)
router.get("/promotion-requests", getPromotionRequests)
router.patch("/promotion-requests/:requestId", reviewPromotionRequest)

module.exports = router
