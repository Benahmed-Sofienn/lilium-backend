// controllers/concurrentController.js
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

/**
 * Helpers
 */
function toInt(value, fieldName) {
  const n = parseInt(value, 10);
  if (Number.isNaN(n)) {
    const err = new Error(`${fieldName} invalide`);
    err.statusCode = 400;
    throw err;
  }
  return n;
}

function toBigInt(value, fieldName) {
  try {
    // Prisma BigInt fields expect JS BigInt
    return BigInt(value);
  } catch {
    const err = new Error(`${fieldName} invalide`);
    err.statusCode = 400;
    throw err;
  }
}

async function assertUserCanAccessProduit(userId, produitId) {
  const link = await prisma.accounts_userproduct.findFirst({
    where: { user_id: userId, product_id: produitId },
    select: { id: true },
  });

  if (!link) {
    const err = new Error('Accès refusé: produit non assigné à cet utilisateur.');
    err.statusCode = 403;
    throw err;
  }
}

/**
 * 1) Récupérer les listes pour le formulaire (Produits & Formes)
 * SECURITY: products list must be scoped to the connected user
 */
exports.getReferentiels = async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ message: 'Non authentifié.' });

    const [products, shapes] = await Promise.all([
      prisma.produits_produit.findMany({
        where: {
          accounts_userproduct: {
            some: { user_id: userId },
          },
        },
        select: { id: true, nom: true },
        orderBy: { nom: 'asc' },
      }),
      prisma.concurents_shape.findMany({
        orderBy: { name: 'asc' },
      }),
    ]);

    return res.json({ products, shapes });
  } catch (error) {
    console.error('Erreur getReferentiels:', error);
    return res.status(500).json({ error: 'Erreur chargement référentiels' });
  }
};

/**
 * 2) Récupérer les concurrents (Pagination + Recherche)
 * SECURITY:
 * - always scoped to the user's assigned products
 * - supports optional product_id filter (also verified)
 */
exports.getAllConcurrents = async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ message: 'Non authentifié.' });

    const page = parseInt(req.query.page, 10) || 1;
    const limit = parseInt(req.query.limit, 10) || 12;
    const search = (req.query.search || '').trim();
    const productIdRaw = req.query.product_id;

    const skip = (page - 1) * limit;

    let productId = null;
    if (productIdRaw !== undefined && productIdRaw !== null && String(productIdRaw).trim() !== '') {
      productId = toInt(productIdRaw, 'product_id');
      // If product filter is used, enforce strict access
      await assertUserCanAccessProduit(userId, productId);
    }

    const whereClause = {
      // CORE SECURITY: competitor's parent product must be assigned to the user
      produits_produit: {
        accounts_userproduct: {
          some: { user_id: userId },
        },
      },
      ...(productId ? { product_id: productId } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { company: { contains: search, mode: 'insensitive' } },
              { country: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [total, concurrents] = await prisma.$transaction([
      prisma.concurents_cproduct.count({ where: whereClause }),
      prisma.concurents_cproduct.findMany({
        where: whereClause,
        take: limit,
        skip,
        orderBy: { id: 'desc' },
        include: {
          produits_produit: { select: { id: true, nom: true, fname: true } },
          concurents_shape: true,
        },
      }),
    ]);

    return res.json({
      data: concurrents,
      meta: {
        totalItems: total,
        currentPage: page,
        totalPages: Math.ceil(total / limit),
        itemsPerPage: limit,
      },
    });
  } catch (error) {
    const code = error.statusCode || 500;
    console.error('Erreur getAllConcurrents:', error);
    return res.status(code).json({ error: error.message || 'Erreur serveur' });
  }
};

/**
 * 2bis) Récupérer les concurrents d'UN SEUL produit
 * Route recommended: GET /concurrents/by-produit/:produitId
 */
exports.getConcurrentsByProduit = async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ message: 'Non authentifié.' });

    const produitId = toInt(req.params.produitId, 'produitId');

    // strict access control
    await assertUserCanAccessProduit(userId, produitId);

    const page = parseInt(req.query.page, 10) || 1;
    const limit = parseInt(req.query.limit, 10) || 12;
    const search = (req.query.search || '').trim();
    const skip = (page - 1) * limit;

    const whereClause = {
      product_id: produitId,
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { company: { contains: search, mode: 'insensitive' } },
              { country: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [total, concurrents] = await prisma.$transaction([
      prisma.concurents_cproduct.count({ where: whereClause }),
      prisma.concurents_cproduct.findMany({
        where: whereClause,
        take: limit,
        skip,
        orderBy: { id: 'desc' },
        include: {
          produits_produit: { select: { id: true, nom: true, fname: true } },
          concurents_shape: true,
        },
      }),
    ]);

    return res.json({
      data: concurrents,
      meta: {
        totalItems: total,
        currentPage: page,
        totalPages: Math.ceil(total / limit),
        itemsPerPage: limit,
        product_id: produitId,
      },
    });
  } catch (error) {
    const code = error.statusCode || 500;
    console.error('Erreur getConcurrentsByProduit:', error);
    return res.status(code).json({ error: error.message || 'Erreur serveur' });
  }
};

/**
 * 3) Créer un concurrent
 * SECURITY: user can only create a competitor under a product assigned to them
 */
exports.createConcurrent = async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ message: 'Non authentifié.' });

    const {
      name,
      company,
      price,
      country,
      product_id,
      shape_id,
      good,
      bad,
      marketing,
      observations,
      treatment_duration,
      image,
      brochure,
      image_2,
      image_3,
    } = req.body;

    if (!name || !company || !product_id || !shape_id) {
      return res.status(400).json({ error: 'Champs obligatoires manquants' });
    }

    const produitId = toInt(product_id, 'product_id');
    const shapeId = toBigInt(shape_id, 'shape_id');

    await assertUserCanAccessProduit(userId, produitId);

    const newConcurrent = await prisma.concurents_cproduct.create({
      data: {
        name,
        company,
        country: country || 'Inconnu',
        price: price ? String(price) : '0', // schema expects String
        good: good || '',
        bad: bad || '',
        marketing: marketing || '',
        observations: observations || '',
        treatment_duration: treatment_duration || '',
        valid: true,

        // optional files/images if you support them
        image: image || null,
        brochure: brochure || null,
        image_2: image_2 || null,
        image_3: image_3 || null,

        // relations
        product_id: produitId, // Int
        shape_id: shapeId, // BigInt
        user_id: userId, // audit/ownership
      },
    });

    return res.status(201).json(newConcurrent);
  } catch (error) {
    const code = error.statusCode || 500;
    console.error('Erreur createConcurrent:', error);
    return res.status(code).json({ error: error.message || 'Erreur création concurrent' });
  }
};

/**
 * 4) Récupérer UN SEUL Concurrent avec ses détails
 * SECURITY: competitor must belong to a product assigned to the user
 */
exports.getConcurrentById = async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ message: 'Non authentifié.' });

    const id = toBigInt(req.params.id, 'id');

    const concurrent = await prisma.concurents_cproduct.findFirst({
      where: {
        id,
        // CORE SECURITY: competitor's product must be assigned to this user
        produits_produit: {
          accounts_userproduct: {
            some: { user_id: userId },
          },
        },
      },
      include: {
        produits_produit: { select: { id: true, nom: true, fname: true } },
        concurents_shape: true,
        concurents_composition: true,
      },
    });

    if (!concurrent) {
      return res.status(404).json({ error: 'Concurrent introuvable' });
    }

    return res.json(concurrent);
  } catch (error) {
    const code = error.statusCode || 500;
    console.error('Erreur getConcurrentById:', error);
    return res.status(code).json({ error: error.message || 'Erreur serveur' });
  }
};
