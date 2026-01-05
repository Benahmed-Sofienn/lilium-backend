const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();

function intParam(v, fallback) {
  const n = Number.parseInt(String(v), 10);
  return Number.isFinite(n) ? n : fallback;
}

// Dropdown options: minimal payload, alphabetical
exports.getProduitOptions = async (req, res) => {
  try {
    const produits = await prisma.produits_produit.findMany({
      select: { id: true, nom: true, fname: true, price: true, image: true },
      orderBy: { nom: "asc" },
    });
    return res.json(produits);
  } catch (error) {
    console.error("Erreur getProduitOptions:", error);
    return res.status(500).json({ error: "Erreur serveur" });
  }
};

// List: pagination + search + sort, but NO scoping
exports.getAllProduits = async (req, res) => {
  try {
    const page = intParam(req.query.page, 1);
    const limit = intParam(req.query.limit, 10);
    const search = String(req.query.search || "").trim();
    const sort = String(req.query.sort || "alpha"); // alpha | price_asc | price_desc

    const skip = (page - 1) * limit;

    const whereClause =
      search.length > 0
        ? {
            OR: [
              { nom: { contains: search, mode: "insensitive" } },
              { fname: { contains: search, mode: "insensitive" } },
            ],
          }
        : {};

    let orderBy = { nom: "asc" };
    if (sort === "price_asc") orderBy = { price: "asc" };
    if (sort === "price_desc") orderBy = { price: "desc" };

    const [total, produits] = await prisma.$transaction([
      prisma.produits_produit.count({ where: whereClause }),
      prisma.produits_produit.findMany({
        where: whereClause,
        take: limit,
        skip,
        orderBy,
        select: { id: true, nom: true, fname: true, price: true, image: true },
      }),
    ]);

    return res.json({
      data: produits,
      meta: {
        totalItems: total,
        currentPage: page,
        totalPages: Math.ceil(total / limit),
        itemsPerPage: limit,
      },
    });
  } catch (error) {
    console.error("Erreur getAllProduits:", error);
    return res.status(500).json({ error: "Erreur serveur" });
  }
};

// Create product (unchanged)
exports.createProduit = async (req, res) => {
  try {
    const { nom, fname, price, image } = req.body;

    if (!nom || price === undefined) {
      return res.status(400).json({ error: "Nom et Prix obligatoires" });
    }

    const newProduit = await prisma.produits_produit.create({
      data: {
        nom,
        fname: fname || null,
        price: parseFloat(price),
        image: image || null,
        pdf: null,
        pdf_2: null,
      },
    });

    return res.status(201).json(newProduit);
  } catch (error) {
    console.error("Erreur createProduit:", error);
    return res.status(500).json({ error: "Erreur création produit" });
  }
};

// Details: include product informations + competitors (name/shape/price)
// IMPORTANT: avoid BigInt JSON issues by selecting only needed fields (no BigInt ids).
exports.getProduitById = async (req, res) => {
  try {
    const id = intParam(req.params.id, NaN);
    if (!Number.isFinite(id)) {
      return res.status(400).json({ error: "ID invalide" });
    }

    const produit = await prisma.produits_produit.findUnique({
      where: { id },
      include: {
        produits_productinformations: true,

        // Competitors attached to this product
        concurents_cproduct: {
          where: { valid: true },
          orderBy: { name: "asc" },
          select: {
            name: true,
            price: true,
            concurents_shape: { select: { name: true } },
          },
        },
      },
    });

    if (!produit) return res.status(404).json({ error: "Produit introuvable" });

    return res.json(produit);
  } catch (error) {
    console.error("Erreur getProduitById:", error);
    return res.status(500).json({ error: "Erreur serveur" });
  }
};
