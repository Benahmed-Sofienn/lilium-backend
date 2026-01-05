const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

// 1. Référentiels (Liste des Wilayas pour le filtre)
exports.getReferentiels = async (req, res) => {
  try {
    const wilayas = await prisma.regions_wilaya.findMany({ 
      orderBy: { nom: 'asc' } 
    });
    res.json({ wilayas });
  } catch (error) {
    console.error("Erreur getReferentiels:", error);
    res.status(500).json({ error: "Erreur chargement référentiels" });
  }
};

// 2. Récupérer les Clients (Pagination + Recherche + Filtre Wilaya)
exports.getAllClients = async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 12;
    const search = req.query.search || "";
    const wilaya_id = req.query.wilaya_id;

    const skip = (page - 1) * limit;

    const whereClause = {
      AND: [
        { name: { contains: search, mode: 'insensitive' } },
        wilaya_id ? { wilaya_id: parseInt(wilaya_id) } : {},
      ]
    };

    const [total, clients] = await prisma.$transaction([
      prisma.clients_client.count({ where: whereClause }),
      prisma.clients_client.findMany({
        where: whereClause,
        take: limit,
        skip: skip,
        orderBy: { name: 'asc' }, // Tri alphabétique par défaut
        include: {
          regions_wilaya: true, // Pour afficher le nom de la Wilaya
        }
      }),
    ]);

    res.json({
      data: clients,
      meta: {
        totalItems: total,
        currentPage: page,
        totalPages: Math.ceil(total / limit),
        itemsPerPage: limit
      }
    });

  } catch (error) {
    console.error("Erreur getAllClients:", error);
    res.status(500).json({ error: "Erreur serveur" });
  }
};

// 3. Créer un Client
exports.createClient = async (req, res) => {
  try {
    const { name, wilaya_id, supergro } = req.body;

    if (!name || !wilaya_id) {
      return res.status(400).json({ error: "Nom et Wilaya obligatoires" });
    }

    const newClient = await prisma.clients_client.create({
      data: {
        name,
        wilaya_id: parseInt(wilaya_id),
        supergro: supergro === 'true' || supergro === true, // Conversion booléenne sûre
        // related_client_id: null (Optionnel pour plus tard)
      }
    });

    res.status(201).json(newClient);
  } catch (error) {
    console.error("Erreur createClient:", error);
    res.status(500).json({ error: "Erreur création client" });
  }
};

// 4. Récupérer UN SEUL Client par ID
exports.getClientById = async (req, res) => {
  try {
    const { id } = req.params;

    const client = await prisma.clients_client.findUnique({
      where: { id: parseInt(id) }, // Prisma gère la conversion BigInt
      include: {
        regions_wilaya: true, // On veut le nom de la Wilaya
        // On pourra ajouter les commandes ici plus tard : orders_order: true
      }
    });

    if (!client) {
      return res.status(404).json({ error: "Client introuvable" });
    }

    res.json(client);
  } catch (error) {
    console.error("Erreur getClientById:", error);
    res.status(500).json({ error: "Erreur serveur" });
  }
};