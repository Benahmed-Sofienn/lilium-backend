const express = require('express');
const router = express.Router();
const clientController = require('../controllers/clientController');

router.get('/referentiels', clientController.getReferentiels);
router.get('/', clientController.getAllClients);
router.post('/', clientController.createClient);
router.get('/:id', clientController.getClientById);
module.exports = router;