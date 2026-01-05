// evaluationRoutes.js
const express = require('express');
const router = express.Router();
const evaluationController = require('../controllers/evaluationController'); // Assurez-vous du bon chemin

// Route pour la liste unifiée des évaluations
// GET /api/evaluations/list?month=MM&year=YYYY
router.get('/list', evaluationController.getEvaluationList);

// Route pour le détail unique par ID
// GET /api/evaluations/:id
router.get('/:id', evaluationController.getEvaluationDetails);

module.exports = router;