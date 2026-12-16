const express = require("express")
const router = express.Router()
const { authenticateUser, authorizeRoles, verifyTeamAdmin } = require("../middlewares/authMiddleware")
const {
    allTeams, searchTeams, createTeam, myTeams, joinTeam,
    getTeamDetails, getTeamDiscussions, addTeamMessage, summarizeDiscussion,
    updateTeamSettings, makeRole,
    requestToJoin, getJoinRequests, respondToRequest, handleJoinRequestByParam,
    inviteMember, getImportableMembers, importMembers, getMemberTaskTracking
} = require("../controllers/teamController")

router.get("/all", authenticateUser, allTeams)
router.get("/search", authenticateUser, searchTeams)
router.post("/create", authenticateUser, authorizeRoles("admin"), createTeam)
router.post("/join", authenticateUser, joinTeam)
router.get("/my-teams", authenticateUser, myTeams)
router.patch("/role", authenticateUser, verifyTeamAdmin, makeRole)
router.post("/chat", authenticateUser, addTeamMessage)
router.get("/:teamId/chat", authenticateUser, getTeamDiscussions)
router.get("/:teamId/summarize", authenticateUser, summarizeDiscussion)
router.patch("/:teamId/settings", authenticateUser, verifyTeamAdmin, updateTeamSettings)
router.post("/:teamId/request-join", authenticateUser, requestToJoin)
router.get("/:teamId/join-requests", authenticateUser, getJoinRequests)
router.patch("/:teamId/respond-request", authenticateUser, respondToRequest)
router.patch("/:teamId/requests/:userId", authenticateUser, verifyTeamAdmin, handleJoinRequestByParam)
router.post("/:teamId/invite", authenticateUser, verifyTeamAdmin, inviteMember)
router.get("/:teamId/importable-members", authenticateUser, verifyTeamAdmin, getImportableMembers)
router.post("/:teamId/import-members", authenticateUser, verifyTeamAdmin, importMembers)
router.get("/:teamId/member-tracking", authenticateUser, verifyTeamAdmin, getMemberTaskTracking)
router.get("/:teamId", authenticateUser, getTeamDetails)

module.exports = router