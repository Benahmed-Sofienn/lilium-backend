// evaluationController.js

const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

/**
 * Helper: Mappe un enregistrement d'évaluation à un format unifié pour la liste.
 * @param {object} evaluation - L'objet évaluation récupéré de Prisma (incluant auth_user).
 * @param {string} type - Le type d'évaluation à afficher.
 * @returns {object} L'objet avec les champs unifiés pour le frontend.
 */
const mapToUnifiedEvaluation = (evaluation, type) => {
    // L'objet 'auth_user' est inclus via le 'include' de la requête Prisma
    const employee = evaluation.auth_user;
    
    // Le statut est simulé ici car il n'existe pas de champ 'status' standard dans tous les modèles
    let status = 'Finalisé';
    if (evaluation.updatable === true) { 
        status = 'Brouillon/Modifiable';
    }

    // Gérer l'ID BigInt en le convertissant en chaîne (nécessaire pour le frontend JS)
    const id = evaluation.id.toString(); 

    return {
        id: id,
        // Assurez-vous que les champs sont 'first_name' et 'last_name' dans auth_user
        employeeName: `${employee.first_name} ${employee.last_name}`, 
        date: evaluation.added, // Utilisez 'added' comme champ de date
        type: type, 
        status: status,
        modelName: type.replace(/[\s\(\)]/g, '').toLowerCase(), 
    };
};

/**
 * Logique pour le listing unifié des évaluations avec filtre Mois/Année.
 * GET /api/evaluations/list?month=MM&year=YYYY
 */
const getEvaluationList = async (req, res) => {
    const { month, year } = req.query;

    if (!month || !year) {
        return res.status(400).json({ 
            message: "Les paramètres 'month' (1-12) et 'year' sont requis pour le filtrage." 
        });
    }

    try {
        const targetMonth = parseInt(month, 10);
        const targetYear = parseInt(year, 10);

        // 1. Définition du filtre de date (Début du mois cible -> Début du mois suivant)
        const startDate = new Date(targetYear, targetMonth - 1, 1);
        const endDate = new Date(targetYear, targetMonth, 1);

        const dateFilter = {
            added: {
                gte: startDate,
                lt: endDate,
            },
        };

        // Relations et champs à inclure pour le listing
        const includeOptions = {
            select: {
                id: true,
                added: true,
                user_id: true,
                // On inclut 'updatable' pour simuler un statut (Brouillon/Finalisé)
                updatable: true, 
                auth_user: {
                    select: {
                        first_name: true,
                        last_name: true,
                    },
                },
            },
        };

        // 2. Exécution des requêtes parallèles sur les différentes tables
        const [
            monthlyGeneral,
            monthlyCommercial,
            monthlySupEvaluation,
            supervisorToSubordinate,
        ] = await Promise.all([
            // monthly_evaluations_monthly_evaluation (Évaluation Générale)
            prisma.monthly_evaluations_monthly_evaluation.findMany({ 
                where: dateFilter, 
                ...includeOptions 
            }),
            
            // monthly_evaluations_commercial_monthly_evaluation (Évaluation Commerciale)
            prisma.monthly_evaluations_commercial_monthly_evaluation.findMany({ 
                where: dateFilter, 
                // Le modèle commercial n'a pas forcément le champ 'updatable' d'inclus dans le selectOptions par défaut
                select: {
                    ...includeOptions.select,
                    sup_evaluation: true // Exemple pour un statut spécifique au commercial
                }
            }),
            
            // monthly_evaluations_supevaluation (Revue Superviseur)
            prisma.monthly_evaluations_supevaluation.findMany({ 
                where: dateFilter, 
                ...includeOptions 
            }),
            
            // supervisors_evaluations_supervisor_evaluation (Évaluation Superviseur Périodique)
            // Ce modèle ne contient pas le champ 'updatable', on doit adapter le select
            prisma.supervisors_evaluations_supervisor_evaluation.findMany({ 
                where: dateFilter, 
                select: {
                    id: true,
                    added: true,
                    user_id: true,
                    auth_user: {
                        select: {
                            first_name: true,
                            last_name: true,
                        },
                    },
                    // Pas de champ 'updatable' ou 'status' direct ici, il sera 'Finalisé' par défaut dans mapToUnifiedEvaluation
                }
            }),
        ]);

        // 3. Unification et Mapping des résultats
        let unifiedList = [
            ...monthlyGeneral.map(e => mapToUnifiedEvaluation(e, 'Mensuelle Générale')),
            ...monthlyCommercial.map(e => mapToUnifiedEvaluation(e, 'Mensuelle Commerciale')),
            ...monthlySupEvaluation.map(e => mapToUnifiedEvaluation(e, 'Revue Superviseur (Mensuelle)')),
            ...supervisorToSubordinate.map(e => mapToUnifiedEvaluation(e, 'Évaluation Superviseur (Périodique)')),
        ];
        
        // 4. Tri final (du plus récent au plus ancien)
        unifiedList.sort((a, b) => b.date.getTime() - a.date.getTime());

        return res.status(200).json(unifiedList);

    } catch (error) {
        console.error("Erreur lors de la récupération de la liste unifiée des évaluations:", error);
        // Important: Utiliser error.message pour le debug si nécessaire, mais masquer les détails sensibles en production
        return res.status(500).json({ 
            message: "Erreur interne du serveur lors de l'unification des évaluations.",
            details: error.message 
        });
    }
};


/**
 * Logique pour le détail unique d'une évaluation.
 * Recherche séquentielle dans toutes les tables par l'ID unique.
 * GET /api/evaluations/:id
 */
const getEvaluationDetails = async (req, res) => {
    // L'ID arrive en string dans les params, et doit être converti en BigInt pour la recherche
    const id = BigInt(req.params.id); 

    // Définir les tables à rechercher (modèle Prisma, nom d'affichage, et relations à inclure)
    const searchConfig = [
        { model: prisma.monthly_evaluations_monthly_evaluation, name: 'Mensuelle Générale' },
        { model: prisma.monthly_evaluations_commercial_monthly_evaluation, name: 'Mensuelle Commerciale' },
        { model: prisma.monthly_evaluations_supevaluation, name: 'Revue Superviseur (Mensuelle)' },
        { model: prisma.supervisors_evaluations_supervisor_evaluation, name: 'Évaluation Superviseur (Périodique)' },
    ];

    try {
        let evaluation = null;
        let evaluationType = null;

        // Configuration pour inclure les détails de l'employé
        const includeOptions = { 
            include: { 
                auth_user: {
                    select: {
                        id: true,
                        first_name: true,
                        last_name: true,
                        // Autres champs de l'utilisateur utiles pour le détail (email, role, etc.)
                    }
                } 
            } 
        };

        // Recherche séquentielle
        for (const config of searchConfig) {
            const result = await config.model.findUnique({
                where: { id: id },
                ...includeOptions 
            });

            if (result) {
                evaluation = result;
                evaluationType = config.name;
                break; // Arrêter la recherche dès qu'un résultat est trouvé
            }
        }

        if (evaluation) {
            // Renvoyer les détails complets de l'enregistrement, enrichis avec son type
            return res.status(200).json({
                ...evaluation,
                type: evaluationType,
                // Convertir l'ID BigInt en String pour le JSON
                id: evaluation.id.toString(), 
                // Ajouter le nom complet de l'évalué
                employeeName: `${evaluation.auth_user.first_name} ${evaluation.auth_user.last_name}`,
            });
        } else {
            return res.status(404).json({ message: `Évaluation avec l'ID ${id} introuvable.` });
        }

    } catch (error) {
        console.error(`Erreur lors de la récupération du détail de l'évaluation ${id}:`, error);
        return res.status(500).json({ 
            message: "Erreur interne du serveur lors de la récupération des détails.", 
            details: error.message 
        });
    }
};


module.exports = {
    getEvaluationList,
    getEvaluationDetails,
};