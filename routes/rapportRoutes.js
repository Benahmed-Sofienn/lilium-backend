// rapportsRoutes.js
const express = require("express");
const router = express.Router();

const rapportsController = require("../controllers/rapportController.js");
const requireAuth = require("../middleware/requireAuth");
const { uploadRapportImages } = require("../middleware/uploadRapportImages");

router.use(requireAuth);

/**
 * Referentials / lists
 */
router.get("/referentiels",  rapportsController.getRapportReferentiels);
router.get("/",  rapportsController.getRapportsList);

/**
 * Two-phase creation for TODAY
 * Phase 1: upload images (multipart form-data: image required, image2 optional)
 * Phase 2: add observation + visits (JSON: { observation, visits: [...] })
 */
router.post(
  "/today",
  
  uploadRapportImages,
  rapportsController.createOrOverwriteTodayRapport
);

router.put(
  "/today",
  
  rapportsController.completeTodayRapport
);

/**
 * Details / actions
 */
router.get("/:id",  rapportsController.getRapportDetails);
router.patch("/:id/action/mark-viewed",  rapportsController.markRapportAsViewed);
router.post("/:id/comments",  rapportsController.addRapportComment);
router.patch("/:id/note",  rapportsController.setRapportNote);

module.exports = router;
