const express = require("express");
const router = express.Router();
const produitController = require("../controllers/produitController");
const requireAuth = require("../middleware/requireAuth");

router.use(requireAuth);

// For dropdown (minimal + sorted)
router.get("/options", produitController.getProduitOptions);

// Main list (pagination/search/sort) — NO SCOPING
router.get("/", produitController.getAllProduits);

// Keep this path for backward compatibility, but make it unscoped too
router.get("/assigned", produitController.getProduitOptions);

router.post("/", produitController.createProduit);

// Details (includes product infos + competitors)
router.get("/:id", produitController.getProduitById);

module.exports = router;
