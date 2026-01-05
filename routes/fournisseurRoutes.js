// fournisseurRoutes.js

const express = require('express');
const router = express.Router();
const {
    createFournisseur,
    getAllFournisseurs,
    getFournisseurById,
    updateFournisseur,
    deleteFournisseur,
} = require('../controllers/fournisseurController'); // Assurez-vous du chemin correct

// Route pour créer un fournisseur et obtenir tous les fournisseurs
router.route('/')
    .post(createFournisseur) // POST /api/fournisseurs (Create)
    .get(getAllFournisseurs); // GET /api/fournisseurs (Read All)

// Route pour obtenir, mettre à jour ou supprimer un fournisseur par ID
router.route('/:id')
    .get(getFournisseurById) // GET /api/fournisseurs/:id (Read One)
    .put(updateFournisseur)  // PUT /api/fournisseurs/:id (Update)
    .delete(deleteFournisseur); // DELETE /api/fournisseurs/:id (Delete)

module.exports = router;