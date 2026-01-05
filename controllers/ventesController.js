// ventesController.js (VERSION AMÉLIORÉE - CIBLE orders_order AVEC DEBUG)

const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

// Helper function (Inchagngée)
const getDateRange = (year, month) => {
    const monthIndex = month - 1; 
    const startDate = new Date(Date.UTC(year, monthIndex, 1));
    const nextMonth = month === 12 ? 1 : month + 1;
    const nextYear = month === 12 ? year + 1 : year;
    const endDate = new Date(Date.UTC(nextYear, nextMonth - 1, 1));
    endDate.setMilliseconds(endDate.getMilliseconds() - 1);
    const targetDate = new Date(Date.UTC(year, monthIndex, 1));

    return { startDate, endDate, targetDate };
};

// fetchCiblesList (Inchangée)
const fetchCiblesList = async (req, res) => {
    // ... (Code de fetchCiblesList inchangé) ...
    const { month, year } = req.query;

    try {
        let whereCondition = {};
        
        if (month && year) {
            const { targetDate } = getDateRange(parseInt(year), parseInt(month));
            whereCondition.date = targetDate;
        }

        const cibles = await prisma.clients_usertargetmonth.findMany({
            where: whereCondition,
            select: {
                id: true,
                date: true,
                user_id: true,
                auth_user: {
                    select: {
                        id: true,
                        first_name: true,
                        last_name: true,
                    }
                }
            },
            orderBy: {
                date: 'desc',
            }
        });

        const formattedCibles = cibles.map(cible => ({
            id: cible.id,
            date: cible.date,
            user: `${cible.auth_user.first_name} ${cible.auth_user.last_name}`,
            userId: cible.auth_user.id,
            month: cible.date ? cible.date.getUTCMonth() + 1 : null,
            year: cible.date ? cible.date.getUTCFullYear() : null,
        }));

        res.json(formattedCibles);

    } catch (error) {
        console.error("Erreur lors de la récupération de la liste des cibles:", error);
        res.status(500).json({ error: "Impossible de récupérer la liste des objectifs." });
    }
};


/**
 * 🚀 Fonction 2: Récupérer le rapport détaillé (Objectif vs Réalisation).
 * NOTE: Retour à orders_order, mais avec console.log pour le debug du filtre.
 */
const fetchTargetUserReport = async (req, res) => {
    const userId = parseInt(req.params.userId);
    const year = parseInt(req.params.year);
    const month = parseInt(req.params.month);

    if (isNaN(userId) || isNaN(year) || isNaN(month)) {
        return res.status(400).json({ error: "Paramètres utilisateur, année ou mois invalides." });
    }

    try {
        const { startDate, endDate, targetDate } = getDateRange(year, month);

        // --- DÉBOGAGE INITIATION ---
        console.log(`\n--- DÉBOGAGE RAPPORT ${year}/${month} pour User ${userId} ---`);
        console.log(`Période UTC de recherche des commandes : ${startDate.toISOString()} à ${endDate.toISOString()}`);
        // -----------------------------

        // 1. Récupérer l'objectif mensuel
        const targetMonth = await prisma.clients_usertargetmonth.findFirst({
            where: { user_id: userId, date: targetDate },
            include: {
                auth_user: { select: { first_name: true, last_name: true } },
                clients_usertargetmonthproduct: {
                    include: {
                        produits_produit: { select: { id: true, nom: true, price: true } }
                    }
                }
            }
        });

        if (!targetMonth) {
            return res.status(404).json({ error: `Aucun objectif trouvé pour l'utilisateur ${userId} en ${month}/${year}.` });
        }

        // 2. Récupérer les Ventes Achieved via orders_order (Bon_Com)
        const orders = await prisma.orders_order.findMany({
            where: {
                user_id: userId,
                // Le filtre 'added' est un Timestamptz et doit couvrir tout le mois en UTC
                added: { gte: startDate, lte: endDate },
                
                // C'EST LE POINT CRITIQUE: Le statut doit correspondre à "Bon_Com validé"
                // Si 'DONE' ne marche pas, essayez un autre statut potentiel de validation.
                // EXEMPLE: status: 'VALIDATED' 
                status: 'DONE', 
            },
            include: {
                orders_orderitem: { select: { produit_id: true, qtt: true } }
            }
        });

        // --- DÉBOGAGE VENTES ACHEVÉES ---
        console.log(`Nombre de commandes orders_order (status=DONE) trouvées : ${orders.length}`);
        if (orders.length === 0) {
            console.warn("ATTENTION: Aucune commande trouvée avec le filtre actuel. Vérifiez les données ou le statut 'DONE'.");
        }
        // ------------------------------------

        // 3. Consolidation et Calcul des Résultats
        const reportData = {};
        let totalObjectiveAmount = 0;
        let totalAchievedAmount = 0;

        // A. Initialisation avec les Objectifs
        targetMonth.clients_usertargetmonthproduct.forEach(item => {
            const produitId = item.produits_produit.id;
            const price = item.produits_produit.price || 0;
            const objective = item.quantity;
            const objectiveAmount = objective * price;

            totalObjectiveAmount += objectiveAmount;

            reportData[produitId] = {
                productName: item.produits_produit.nom,
                price: price,
                objective: objective,
                achieved: 0,
                objectiveAmount: parseFloat(objectiveAmount.toFixed(2)),
                achievedAmount: 0,
            };
        });

        // B. Agrégation des Réalisations (orders_orderitem)
        orders.forEach(order => {
            order.orders_orderitem.forEach(item => {
                const produitId = item.produit_id;
                const qtt = item.qtt;
                
                if (reportData[produitId]) {
                    const price = reportData[produitId].price;
                    const achievedAmount = qtt * price;
                    
                    reportData[produitId].achieved += qtt;
                    reportData[produitId].achievedAmount += achievedAmount;
                    totalAchievedAmount += achievedAmount;
                }
            });
        });
        
        // 4. Finalisation du Rapport et calcul des pourcentages
        const finalReport = Object.values(reportData).map(item => {
            const finalAchievedAmount = parseFloat(item.achievedAmount.toFixed(2));
            return {
                ...item,
                achievedAmount: finalAchievedAmount,
                completionPercentage: item.objective > 0 
                    ? parseFloat(((item.achieved / item.objective) * 100).toFixed(2)) 
                    : (item.achieved > 0 ? 100.00 : 0.00),
            };
        });

        // 5. Structure de la Réponse
        const response = {
            delegue: `${targetMonth.auth_user.first_name} ${targetMonth.auth_user.last_name}`,
            month: month,
            year: year,
            regions: "Non disponible directement dans les modèles cibles", 
            
            reportLines: finalReport,

            summary: {
                totalObjectiveAmount: parseFloat(totalObjectiveAmount.toFixed(2)),
                totalAchievedAmount: parseFloat(totalAchievedAmount.toFixed(2)),
                globalCompletionPercentage: totalObjectiveAmount > 0 
                    ? parseFloat(((totalAchievedAmount / totalObjectiveAmount) * 100).toFixed(2)) 
                    : (totalAchievedAmount > 0 ? 100.00 : 0.00)
            }
        };
        
        console.log(`--- DÉBOGAGE FIN --- Total Atteint (Montant): ${response.summary.totalAchievedAmount} \n`);
        res.json(response);

    } catch (error) {
        console.error("Erreur lors de la génération du rapport de vente détaillé:", error);
        res.status(500).json({ error: "Impossible de générer le rapport de vente détaillé." });
    }
};

module.exports = {
    fetchCiblesList,
    fetchTargetUserReport,
};