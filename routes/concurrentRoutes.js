// routes/concurrentRoutes.js
const express = require('express');
const router = express.Router();
const concurrentController = require('../controllers/concurrentController');
const requireAuth = require('../middleware/requireAuth');

// ALL concurrents endpoints must be protected
router.use(requireAuth);

// Product-scoped listing (recommended, explicit)
router.get('/by-produit/:produitId',  concurrentController.getConcurrentsByProduit);

// Existing endpoints
router.get('/referentiels', concurrentController.getReferentiels);
router.get('/', concurrentController.getAllConcurrents);
router.post('/',  concurrentController.createConcurrent);
router.get('/:id',  concurrentController.getConcurrentById);

module.exports = router;
