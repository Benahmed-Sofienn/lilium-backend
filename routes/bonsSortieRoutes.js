const express = require("express");
const router = express.Router();

const {
  getBonsSortieList,
  getBonSortieDetails,
  getBonsSortieScopeUsers,
  getBonsSortieReferentiels,
  createBonSortie,
} = require("../controllers/bonsSortieController");

// Ton middleware auth habituel (JWT)
const requireAuth = require("../middleware/requireAuth"); 
router.use(requireAuth);

// IMPORTANT: mettre les routes "fixes" AVANT "/:id"
router.get("/scope-users", getBonsSortieScopeUsers);
router.get("/referentiels", getBonsSortieReferentiels);
router.get("/list", getBonsSortieList);

router.post("/", createBonSortie);

router.get("/:id", getBonSortieDetails);

module.exports = router;
