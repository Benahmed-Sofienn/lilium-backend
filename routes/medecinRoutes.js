const express = require('express');
const router = express.Router();

const medecinController = require('../controllers/medecinController');
const requireAuth = require('../middleware/requireAuth');

router.use(requireAuth);

// LIST + SUMMARY (existing)
router.get('/', medecinController.getAllMedecins);

// NEW: only medecins assigned to connected user
router.get('/assigned', medecinController.getAssignedMedecins);

// REFERENTIELS (existing)
router.get('/referentiels', medecinController.getReferentiels);

// CREATE (existing)
router.post('/', medecinController.createMedecin);

// stats
router.get("/stats", medecinController.getMedecinsStats);


// GET ONE (existing)
router.get('/:id', medecinController.getMedecinById);

module.exports = router;
