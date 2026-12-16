const express = require("express")
const router = express.Router()
const { authenticateUser, verifyTeamAdmin } = require("../middlewares/authMiddleware")
const {
    createTask,
    toggleTaskStatus,
    addComment,
    suggestTasks,
    getTeamTasks,
    updateTask,
    assignTask
} = require("../controllers/taskController")

router.get("/team/:teamId", authenticateUser, getTeamTasks)
router.post("/", authenticateUser, verifyTeamAdmin, createTask)
router.post("/create", authenticateUser, verifyTeamAdmin, createTask)
router.patch("/:taskId/toggle", authenticateUser, toggleTaskStatus)
router.patch("/:taskId/assign", authenticateUser, verifyTeamAdmin, assignTask)
router.post("/comment", authenticateUser, addComment)
router.post("/ai-suggest", authenticateUser, suggestTasks)
router.patch("/:taskId", authenticateUser, updateTask)

module.exports = router
