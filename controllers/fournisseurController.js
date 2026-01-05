const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

// Fonction utilitaire pour inclure les données liées au fournisseur (informations légales/bancaires et articles)
const fournisseurInclude = {
    fournisseurs_information: true, // Informations légales/bancaires
    fournisseurs_item: true,        // Articles que le fournisseur propose
};

/**
 * [C]RUD: Crée un nouveau fournisseur.
 * @route POST /api/fournisseurs
 */
const createFournisseur = async (req, res) => {
    try {
        // Validation basique des données nécessaires
        const { societe, activite, adresse, famille, mode_de_reglement, pays, ...optionalData } = req.body;

        if (!societe || !activite || !adresse || !famille || !mode_de_reglement || !pays) {
            return res.status(400).json({ message: "Veuillez fournir tous les champs obligatoires (societe, activite, adresse, famille, mode_de_reglement, pays)." });
        }

        const newFournisseur = await prisma.fournisseurs_fournisseur.create({
            data: {
                societe,
                activite,
                adresse,
                famille,
                mode_de_reglement,
                pays,
                added: new Date(), // Date d'ajout
                ...optionalData,
            },
        });

        res.status(201).json(newFournisseur);
    } catch (error) {
        console.error("Erreur lors de la création du fournisseur:", error);
        res.status(500).json({ message: "Échec de la création du fournisseur." });
    }
};

/**
 * C[R]UD: Récupère la liste de tous les fournisseurs.
 * @route GET /api/fournisseurs
 */
const getAllFournisseurs = async (req, res) => {
    try {
        const fournisseurs = await prisma.fournisseurs_fournisseur.findMany({
            // On inclut seulement les informations de base pour la liste
            select: {
                id: true,
                societe: true,
                activite: true,
                famille: true,
                numero_de_telephone: true,
            }
        });
        res.status(200).json(fournisseurs);
    } catch (error) {
        console.error("Erreur lors de la récupération des fournisseurs:", error);
        res.status(500).json({ message: "Échec de la récupération des fournisseurs." });
    }
};

/**
 * C[R]UD: Récupère un fournisseur par son ID avec toutes ses informations liées.
 * @route GET /api/fournisseurs/:id
 */
const getFournisseurById = async (req, res) => {
    const fournisseurId = parseInt(req.params.id);

    if (isNaN(fournisseurId)) {
        return res.status(400).json({ message: "L'ID doit être un nombre valide." });
    }

    try {
        const fournisseur = await prisma.fournisseurs_fournisseur.findUnique({
            where: { id: fournisseurId },
            include: {
                fournisseurs_information: true,
                fournisseurs_item: {
                    // Inclure les produits liés à l'article
                    include: {
                        fournisseurs_item_product: true,
                    }
                },
                production_entree: true, // Historique des entrées
                production_sortie: true, // Historique des sorties
                production_retour: true, // Historique des retours
            }
        });

        if (!fournisseur) {
            return res.status(404).json({ message: `Fournisseur avec ID ${fournisseurId} non trouvé.` });
        }

        res.status(200).json(fournisseur);
    } catch (error) {
        console.error("Erreur lors de la récupération du fournisseur:", error);
        res.status(500).json({ message: "Échec de la récupération du fournisseur." });
    }
};

/**
 * CR[U]D: Met à jour un fournisseur existant.
 * @route PUT /api/fournisseurs/:id
 */
const updateFournisseur = async (req, res) => {
    const fournisseurId = parseInt(req.params.id);
    const updatedData = req.body;

    if (isNaN(fournisseurId)) {
        return res.status(400).json({ message: "L'ID doit être un nombre valide." });
    }

    try {
        const updatedFournisseur = await prisma.fournisseurs_fournisseur.update({
            where: { id: fournisseurId },
            data: updatedData,
            include: fournisseurInclude, // Retourne les données mises à jour complètes
        });

        res.status(200).json(updatedFournisseur);
    } catch (error) {
        if (error.code === 'P2025') {
            return res.status(404).json({ message: `Fournisseur avec ID ${fournisseurId} non trouvé.` });
        }
        console.error("Erreur lors de la mise à jour du fournisseur:", error);
        res.status(500).json({ message: "Échec de la mise à jour du fournisseur." });
    }
};

/**
 * CRU[D]: Supprime un fournisseur.
 * @route DELETE /api/fournisseurs/:id
 */
const deleteFournisseur = async (req, res) => {
    const fournisseurId = parseInt(req.params.id);

    if (isNaN(fournisseurId)) {
        return res.status(400).json({ message: "L'ID doit être un nombre valide." });
    }

    try {
        // Note: La suppression pourrait échouer si des relations existent (clés étrangères).
        // Vous devrez peut-être d'abord supprimer les enregistrements liés ou configurer un onDelete: Cascade dans votre schéma.
        await prisma.fournisseurs_fournisseur.delete({
            where: { id: fournisseurId },
        });

        res.status(204).send(); // 204 No Content pour une suppression réussie
    } catch (error) {
        if (error.code === 'P2025') {
            return res.status(404).json({ message: `Fournisseur avec ID ${fournisseurId} non trouvé.` });
        }
        console.error("Erreur lors de la suppression du fournisseur:", error);
        res.status(500).json({ message: "Échec de la suppression du fournisseur (peut-être des relations existantes)." });
    }
};

module.exports = {
    createFournisseur,
    getAllFournisseurs,
    getFournisseurById,
    updateFournisseur,
    deleteFournisseur,
};