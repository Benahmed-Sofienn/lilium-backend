// ventesRoutes.js

const express = require('express');
const router = express.Router();
const ventesController = require('../controllers/ventesController');
const requireAuth = require("../middleware/requireAuth");

router.use(requireAuth);

/**
 * @route GET /api/ventes/cibles/list?month=:month&year=:year
 * @description Récupère la liste des objectifs mensuels disponibles, filtrée par mois et année.
 * @access Public (à adapter selon votre authentification)
 */
router.get('/cibles/list', ventesController.fetchCiblesList);

/**
 * @route GET /api/ventes/rapport/:userId/:year/:month
 * @description Récupère le rapport de vente détaillé Objectif/Réalisation pour un utilisateur et un mois donnés.
 * @access Public (à adapter selon votre authentification)
 */
router.get('/rapport/:userId/:year/:month', ventesController.fetchTargetUserReport);

module.exports = router;