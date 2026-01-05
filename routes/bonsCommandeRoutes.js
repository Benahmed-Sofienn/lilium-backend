// bonsCommandeRoutes.js
const express = require("express");
const router = express.Router();
const bonsCommandeController = require("../controllers/bonCommandeController.js");
const { uploadOrderPhoto } = require("../middleware/uploadOrderPhoto");
const requireAuth = require("../middleware/requireAuth");

router.use(requireAuth);

// ✅ référentiels
router.get("/referentiels",  bonsCommandeController.getBonCommandeReferentiels);
/**
 * GET /api/bons-commande/scope-users
 */
router.get("/scope-users",  bonsCommandeController.getBonsCommandeScopeUsers);

/**
 * GET /api/bons-commande/list
 * Backward compat: also serve GET /api/bons-commande/
 */
router.get("/list",  bonsCommandeController.getBonsCommandeList);
router.get("/",  bonsCommandeController.getBonsCommandeList);

/**
 * GET /api/bons-commande/:id
 */
router.get("/:id",  bonsCommandeController.getBonCommandeDetails);

/**
 * patch /api/:id/status
 * update status
 */
router.patch("/:id/status", bonsCommandeController.patchBonCommandeStatus);


/**
 * post /api
 * add a new bons de commande
 */
router.post("/", uploadOrderPhoto, bonsCommandeController.createBonCommande);





module.exports = router;
