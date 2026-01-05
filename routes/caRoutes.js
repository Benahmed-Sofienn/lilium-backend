// backend/routes/caRoutes.js
const express = require("express");
const router = express.Router();

const requireAuth = require("../middleware/requireAuth"); // Bearer JWT -> req.user :contentReference[oaicite:3]{index=3}
const caController = require("../controllers/caController");

router.use(requireAuth);

// meta for UI (team dropdown)
router.get("/referentiels", caController.getCaReferentiels);

// list (scoped) + optional filter ?userId=
router.get("/list", caController.getAllLeavesAndAbsences);

// details (scoped). Optional ?type=Leave|Absence to avoid ID ambiguity
router.get("/:id", caController.getLeaveDetails);

// validate/reject (scoped + permission: admin or direct manager)
router.post("/validate/:id", caController.updateLeaveStatus);

// history (scoped + 403 if out of scope)
router.get("/history/:userId", caController.getUserHistory);

// demmande de congé 
router.post(  "/leave",  caController.createLeave);

module.exports = router;
