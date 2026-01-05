// bonsSortieController.js
const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();

const TZ = "Africa/Algiers";

function getAuthUserId(req) {
  const id = req.user?.id || req.userId || req.auth?.userId;
  return id ? parseInt(id, 10) : null;
}

function formatDateYMD(date) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function formatTimeHM(date) {
  return new Intl.DateTimeFormat("fr-FR", {
    timeZone: TZ,
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function isSafeIdent(s) {
  return typeof s === "string" && /^[a-zA-Z0-9_]+$/.test(s);
}

/**
 * Role-based scope:
 * - Countrymanager (or is_superuser): see all
 * - Superviseur: self + direct underusers
 * - Commercial: self only
 *
 * role field: accounts_userprofile.rolee
 */
async function getScope(req) {
  const userId = getAuthUserId(req);
  if (!userId) return null;

  const isSuperuser = !!req.user?.is_superuser;

  const profile = await prisma.accounts_userprofile.findFirst({
    where: { user_id: userId },
    select: { id: true, rolee: true },
  });

  const role = profile?.rolee || "Commercial";

  const canSeeAll = isSuperuser || role === "Countrymanager";
  const canSeeUnderusers = canSeeAll || role === "Superviseur";

  let allowedUserIds = null;

  if (!canSeeAll) {
    if (canSeeUnderusers && profile?.id) {
      const underRows = await prisma.accounts_userprofile_usersunder.findMany({
        where: { userprofile_id: profile.id },
        select: { user_id: true },
      });
      const underIds = underRows.map((r) => r.user_id).filter(Boolean);
      allowedUserIds = Array.from(new Set([userId, ...underIds]));
    } else {
      allowedUserIds = [userId];
    }
  }

  return { userId, role, canSeeAll, canSeeUnderusers, allowedUserIds };
}

async function getScopedProfileUserIds(scope) {
  // Countrymanager/superuser: return all users that have a profile
  // Superviseur/Commercial: only return users within allowedUserIds that have a profile
  const where = scope.canSeeAll
    ? { user_id: { not: null } }
    : { user_id: { in: scope.allowedUserIds || [] } };

  const rows = await prisma.accounts_userprofile.findMany({
    where,
    select: { user_id: true },
  });

  // dedupe + keep valid ints
  return Array.from(
    new Set(rows.map((r) => r.user_id).filter((id) => Number.isInteger(id)))
  );
}


/**
 * Trouve automatiquement la table de liaison "produits <-> user/userprofile"
 * (car tu n'as pas donné le modèle exact).
 * On cherche une table qui contient produit_id et (user_id ou userprofile_id)
 * et dont le nom contient "produit".
 */
async function findProduitLinkTable() {
  const rows = await prisma.$queryRaw`
    SELECT table_name,
      MAX(CASE WHEN column_name='userprofile_id' THEN 1 ELSE 0 END) AS has_userprofile,
      MAX(CASE WHEN column_name='user_id' THEN 1 ELSE 0 END) AS has_user,
      MAX(CASE WHEN column_name='produit_id' THEN 1 ELSE 0 END) AS has_produit
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name ILIKE '%produit%'
      AND column_name IN ('userprofile_id','user_id','produit_id')
    GROUP BY table_name
    HAVING MAX(CASE WHEN column_name='produit_id' THEN 1 ELSE 0 END) = 1
       AND (
         MAX(CASE WHEN column_name='userprofile_id' THEN 1 ELSE 0 END) = 1
         OR
         MAX(CASE WHEN column_name='user_id' THEN 1 ELSE 0 END) = 1
       )
    ORDER BY table_name ASC
  `;

  const list = Array.isArray(rows) ? rows : [];
  const preferred = list.find((r) => Number(r.has_userprofile) === 1) || list[0];
  if (!preferred?.table_name) return null;

  const table = String(preferred.table_name);
  const userCol = Number(preferred.has_userprofile) === 1 ? "userprofile_id" : "user_id";
  const prodCol = "produit_id";

  if (!isSafeIdent(table) || !isSafeIdent(userCol) || !isSafeIdent(prodCol)) return null;

  return { table, userCol, prodCol };
}

async function getLinkedProduitIdsForUser(userId) {
  // si la liaison est sur userprofile_id, on récupère l'id du profile
  const profile = await prisma.accounts_userprofile.findFirst({
    where: { user_id: userId },
    select: { id: true },
  });

  const link = await findProduitLinkTable();
  if (!link) return null; // => pas de mapping trouvé (on ne filtre pas)

  const bindValue = link.userCol === "userprofile_id" ? profile?.id : userId;
  if (!bindValue) return [];

  // table/col dynamiques => queryRawUnsafe, mais noms viennent d'information_schema + whitelist regex
  const sql = `SELECT "${link.prodCol}" AS produit_id FROM "${link.table}" WHERE "${link.userCol}" = $1`;
  const rows = await prisma.$queryRawUnsafe(sql, bindValue);

  return (Array.isArray(rows) ? rows : [])
    .map((r) => Number(r.produit_id))
    .filter((n) => Number.isFinite(n));
}

/**
 * GET /api/bons-sortie/scope-users
 * - Countrymanager/superuser: ONLY active + staff + has userprofile
 * - Superviseur: ONLY active + staff + has userprofile (within self + underusers)
 * - Commercial: ONLY active + staff + has userprofile (self)
 */
const getBonsSortieScopeUsers = async (req, res) => {
  try {
    const scope = await getScope(req);
    if (!scope) return res.status(401).json({ error: "Non authentifié" });

    const q = String(req.query.q || "").trim();
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);

    // ✅ Only users that have an accounts_userprofile (and within scope if not canSeeAll)
    const profileUserIds = await getScopedProfileUserIds(scope);

    if (profileUserIds.length === 0) return res.status(200).json([]);

    // ✅ Requested constraints:
    // - is_active = true
    // - is_staff = true
    // - has userprofile (id IN profileUserIds)
    const baseWhere = {
      AND: [
        { id: { in: profileUserIds } },
        { is_active: true },
        { is_staff: true },
      ],
    };

    const whereWithSearch =
      q.length > 0
        ? {
            AND: [
              baseWhere,
              {
                OR: [
                  { first_name: { contains: q, mode: "insensitive" } },
                  { last_name: { contains: q, mode: "insensitive" } },
                  { username: { contains: q, mode: "insensitive" } },
                ],
              },
            ],
          }
        : baseWhere;

    const users = await prisma.auth_user.findMany({
      where: whereWithSearch,
      select: { id: true, first_name: true, last_name: true, username: true },
      orderBy: [{ first_name: "asc" }, { last_name: "asc" }, { username: "asc" }],
      take: limit,
    });

    return res.status(200).json(
      users.map((u) => ({
        id: u.id,
        label:
          `${u.first_name || ""} ${u.last_name || ""}`.trim() ||
          u.username ||
          `User #${u.id}`,
      }))
    );
  } catch (e) {
    console.error("Erreur scope users bons sortie:", e);
    return res
      .status(500)
      .json({ error: "Échec de la récupération des utilisateurs." });
  }
};


/**
 * GET /api/bons-sortie/referentiels
 * Retourne uniquement les produits "liés" à l'utilisateur connecté (si mapping trouvé),
 * sinon retourne tous les produits (fallback).
 */
const getBonsSortieReferentiels = async (req, res) => {
  try {
    const scope = await getScope(req);
    if (!scope) return res.status(401).json({ error: "Non authentifié" });

    const linkedIds = await getLinkedProduitIdsForUser(scope.userId);
    const where = Array.isArray(linkedIds)
      ? { id: { in: linkedIds.length ? linkedIds : [-1] } } // mapping trouvé mais vide => aucun produit
      : {}; // mapping non trouvé => fallback: pas de filtre

    const produits = await prisma.produits_produit.findMany({
      where,
      select: { id: true, nom: true },
      orderBy: { nom: "asc" },
    });

    res.status(200).json({
      produits: produits.map((p) => ({ id: p.id, label: p.nom })),
      depots: [
        { id: "principale", label: "Principale | الرئيسية" },
        { id: "delegue", label: "Délégué | مندوب" },
      ],
      statusDefault: "initial",
    });
  } catch (e) {
    console.error("Erreur referentiels bons sortie:", e);
    res.status(500).json({ error: "Échec du chargement des référentiels." });
  }
};

/**
 * POST /api/bons-sortie
 * Body:
 * - depot: "principale" | "delegue" (required)
 * - brochure: boolean (optional, default false)
 * - observation: string (optional => stocké "" si vide)
 * - items: [{ produitId: number, qtt: number }] (>= 1 item avec qtt>0)
 *
 * Règles:
 * - status par défaut: "initial"
 * - user_id = utilisateur connecté (pas overridable)
 * - si mapping produits/user existe, on bloque les produits hors périmètre
 */
const createBonSortie = async (req, res) => {
  try {
    const scope = await getScope(req);
    if (!scope) return res.status(401).json({ error: "Non authentifié" });

    const depot = String(req.body?.depot || "").trim();
    const brochure = !!req.body?.brochure;
    const observationRaw = req.body?.observation;
    const observation =
      typeof observationRaw === "string" ? observationRaw.trim() : "";

    const allowedDepots = new Set(["principale", "delegue"]);
    if (!allowedDepots.has(depot)) {
      return res.status(400).json({ error: "Depot invalide (principale|delegue)" });
    }

    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    const cleaned = items
      .map((it) => ({
        produitId: Number(it?.produitId),
        qtt: Number(it?.qtt),
      }))
      .filter((it) => Number.isFinite(it.produitId) && Number.isFinite(it.qtt) && it.qtt > 0);

    if (!cleaned.length) {
      return res.status(400).json({ error: "Au moins un produit avec qtt > 0 est requis." });
    }

    // Vérif périmètre produits si mapping trouvé
    const linkedIds = await getLinkedProduitIdsForUser(scope.userId);
    if (Array.isArray(linkedIds)) {
      const allowedSet = new Set(linkedIds);
      const bad = cleaned.find((x) => !allowedSet.has(x.produitId));
      if (bad) {
        return res.status(403).json({ error: "Produit hors périmètre utilisateur." });
      }
    }

    const created = await prisma.orders_exitorder.create({
      data: {
        added: new Date(),
        observation: observation || "", // DB schema => required string
        user_id: scope.userId,
        status: "initial",
        brochure,
        depot,
        done_date: null,
        validation_date: null,
        user_confirmed_id: null,
        orders_exitorderitem: {
          create: cleaned.map((it) => ({
            qtt: Math.trunc(it.qtt),
            produit_id: it.produitId,
          })),
        },
      },
      select: { id: true },
    });

    res.status(201).json({ id: created.id });
  } catch (e) {
    console.error("Erreur create bon sortie:", e);
    res.status(500).json({ error: "Échec de création du bon de sortie." });
  }
};

/**
 * GET /api/bons-sortie/list
 * Query: startDate, endDate, selectedUserId, status, depot, isBrochure
 */
const getBonsSortieList = async (req, res) => {
  try {
    const { startDate, endDate, selectedUserId, status, depot, isBrochure } = req.query;

    const scope = await getScope(req);
    if (!scope) return res.status(401).json({ error: "Non authentifié" });

    const whereClause = {};

    // Scope
    if (!scope.canSeeAll) {
      whereClause.user_id = { in: scope.allowedUserIds || [scope.userId] };
    }

    // Optional user filter
    if (selectedUserId && Number(selectedUserId) > 0) {
      const sid = Number(selectedUserId);

      if (scope.canSeeAll) {
        whereClause.user_id = sid;
      } else {
        const allowed = scope.allowedUserIds || [scope.userId];
        if (!allowed.includes(sid)) {
          return res.status(403).json({ error: "Accès refusé (utilisateur hors périmètre)" });
        }
        whereClause.user_id = sid;
      }
    }

    // Dates
    if (startDate && endDate) {
      const startOfDay = new Date(startDate);
      const endOfDay = new Date(endDate);
      endOfDay.setDate(endOfDay.getDate() + 1);
      whereClause.added = { gte: startOfDay, lt: endOfDay };
    }

    if (status) whereClause.status = status;
    if (depot) whereClause.depot = depot;

    if (isBrochure === "true") whereClause.brochure = true;
    else if (isBrochure === "false") whereClause.brochure = false;

    const bonsSortie = await prisma.orders_exitorder.findMany({
      where: whereClause,
      select: {
        id: true,
        added: true,
        status: true,
        observation: true,
        depot: true,
        brochure: true,
        user_id: true,

        auth_user_orders_exitorder_user_idToauth_user: {
          select: { first_name: true, last_name: true },
        },
        auth_user_orders_exitorder_user_confirmed_idToauth_user: {
          select: { first_name: true, last_name: true },
        },

        orders_exitorderitem: {
          select: {
            qtt: true,
            produits_produit: { select: { nom: true } },
          },
        },
        validation_date: true,
      },
      orderBy: { added: "desc" },
    });

    const formattedBons = bonsSortie.map((bon) => {
      const produits = (bon.orders_exitorderitem || []).map(
        (item) => `${item.produits_produit?.nom || "Produit"} (${item.qtt})`
      );

      const u = bon.auth_user_orders_exitorder_user_idToauth_user;
      const delegueName = `${u?.first_name || ""} ${u?.last_name || ""}`.trim() || "N/A";

      const c = bon.auth_user_orders_exitorder_user_confirmed_idToauth_user;
      const confirmedBy = c ? `${c.first_name || ""} ${c.last_name || ""}`.trim() || "N/A" : "N/A";

      return {
        id: bon.id,
        delegue: delegueName,
        dateAjout: formatDateYMD(bon.added),
        heureAjout: formatTimeHM(bon.added),
        status: bon.status,
        depot: bon.depot,
        type: bon.brochure ? "Brochure" : "Produits",
        produits: produits.join(", "),
        observation: bon.observation,
        validationDate: bon.validation_date ? formatDateYMD(bon.validation_date) : "N/A",
        confirmedBy,
      };
    });

    res.status(200).json(formattedBons);
  } catch (error) {
    console.error("Erreur lors de la récupération des bons de sortie:", error);
    res.status(500).json({ error: "Échec de la récupération des bons de sortie." });
  }
};

/**
 * GET /api/bons-sortie/:id (kept secure)
 */
const getBonSortieDetails = async (req, res) => {
  try {
    const bonId = Number(req.params.id);

    const scope = await getScope(req);
    if (!scope) return res.status(401).json({ error: "Non authentifié" });

    const where = scope.canSeeAll
      ? { id: bonId }
      : { id: bonId, user_id: { in: scope.allowedUserIds || [scope.userId] } };

    const bonDetails = await prisma.orders_exitorder.findFirst({
      where,
      include: {
        orders_exitorderitem: {
          select: {
            qtt: true,
            produits_produit: { select: { nom: true, price: true } },
          },
        },
        auth_user_orders_exitorder_user_idToauth_user: {
          select: { first_name: true, last_name: true },
        },
        auth_user_orders_exitorder_user_confirmed_idToauth_user: {
          select: { first_name: true, last_name: true },
        },
      },
    });

    if (!bonDetails) {
      return res.status(404).json({ error: "Bon de sortie non trouvé (ou hors périmètre)." });
    }

    res.status(200).json(bonDetails);
  } catch (error) {
    console.error("Erreur détails bon de sortie:", error);
    res.status(500).json({ error: "Échec de la récupération des détails du bon de sortie." });
  }
};

module.exports = {
  getBonsSortieList,
  getBonSortieDetails,
  getBonsSortieScopeUsers,
  getBonsSortieReferentiels,
  createBonSortie,
};
