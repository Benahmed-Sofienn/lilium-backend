const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();

/**
 * ====== HELPERS ======
 */



const bannedUserIds = [102, 103];

function normalizeText(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // remove accents
    .replace(/\s+/g, " ");
}

function isCommercialSpecialite(label) {
  const s = normalizeText(label);

  // flexible rules
  if (s.includes("pharm")) return true;            // pharmacie, parapharmacie...
  if (s.includes("gross") || s.includes("gorss")) return true; // grossiste + typo
  if (s.includes("super") && s.includes("gros")) return true;  // super gros / supergros / super-gros

  return false;
}


function toInt(v) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : null;
}

function getAuthUserId(req) {
  const id = req.user?.id || req.userId || req.auth?.userId;
  return id ? parseInt(id, 10) : null;
}

// Date-only: "YYYY-MM-DD"
function formatDateOnly(d) {
  if (!d) return null;
  const dd = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dd.getTime())) return null;
  return dd.toISOString().split("T")[0];
}

// Role-based scope using accounts_userprofile.rolee ONLY
async function getScope(req) {
  const userId = getAuthUserId(req);
  if (!userId) return null;

  const profile = await prisma.accounts_userprofile.findFirst({
    where: { user_id: userId },
    select: { id: true, rolee: true },
  });

  const role = profile?.rolee || "Commercial";
  const canSeeAll = role === "Countrymanager";
  const canSeeUnderusers = canSeeAll || role === "Superviseur";

  let allowedUserIds = null; // null => all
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

function ensureContactField(m) {
  // Guarantee "contact" exists for the mobile UI
  const contact = m?.contact ?? m?.telephone ?? null;
  return { ...m, contact };
}

// Validate delegue_id against scope
function validateDelegueFilter({ role, userId, allowedUserIds }, delegueIdInt) {
  if (!delegueIdInt) return null;

  if (role === "Commercial") {
    if (delegueIdInt !== userId) return "Filtre délégué hors périmètre.";
  } else if (role === "Superviseur") {
    const allowedSet = new Set(allowedUserIds || [userId]);
    if (!allowedSet.has(delegueIdInt)) return "Filtre délégué hors périmètre.";
  }
  // Countrymanager: no restriction
  return null;
}

/**
 * 1) GET /medecins/referentiels (SCOPED)
 * - wilayas/communes limited to current scoped dataset
 * - users: Countrymanager => all users, Superviseur => self + underusers, Commercial => []
 */
exports.getReferentiels = async (req, res) => {
  try {
    const scope = await getScope(req);
    if (!scope?.userId) return res.status(401).json({ error: "Non authentifié" });

    const { userId, role, canSeeAll, allowedUserIds } = scope;

    const {
      search,
      specialite_id,
      classification,
      delegue_id,
      date_min,
      date_max,
      wilaya_id, // for communes dependency
    } = req.query;

    const delegueIdInt = delegue_id ? toInt(delegue_id) : null;
    const errDelegue = validateDelegueFilter(scope, delegueIdInt);
    if (errDelegue) return res.status(403).json({ error: errDelegue });

    const baseWhere = {
      AND: [
        // scope
        canSeeAll
          ? {}
          : {
              medecins_medecin_users: {
                some: { user_id: { in: allowedUserIds } },
              },
            },

        // ban
        {
          medecins_medecin_users: {
            none: { user_id: { in: bannedUserIds } },
          },
        },

        // filters that influence referentiels
        search ? { nom: { contains: search, mode: "insensitive" } } : {},
        specialite_id ? { specialite_fk_id: toInt(specialite_id) } : {},
        classification ? { classification: classification } : {},
        date_min ? { added: { gte: new Date(date_min) } } : {},
        date_max ? { added: { lte: new Date(date_max) } } : {},

        // delegate filter
        delegueIdInt ? { medecins_medecin_users: { some: { user_id: delegueIdInt } } } : {},
      ],
    };

    // Wilayas dropdown
let wilayas = [];

if (role === "Countrymanager") {
  // Countrymanager: show ALL wilayas
  wilayas = await prisma.regions_wilaya.findMany({
    orderBy: { nom: "asc" },
  });
} else {
  // Others: show wilayas linked to the concerned user (delegue_id if provided, else self)
  const concernedUserId = delegueIdInt ?? userId;

  const concernedProfile = await prisma.accounts_userprofile.findFirst({
    where: { user_id: concernedUserId },
    select: { id: true },
  });

  if (concernedProfile?.id) {
    const sectorRows = await prisma.accounts_userprofile_sectors.findMany({
      where: { userprofile_id: concernedProfile.id },
      select: { wilaya_id: true },
    });

    const linkedWilayaIds = Array.from(
      new Set(sectorRows.map((r) => r.wilaya_id).filter(Boolean))
    );

    wilayas = await prisma.regions_wilaya.findMany({
      where: { id: { in: linkedWilayaIds.length ? linkedWilayaIds : [-1] } },
      orderBy: { nom: "asc" },
    });
  } else {
    wilayas = [];
  }
}


    // Communes present in scoped dataset (optionally constrained by selected wilaya)
    const communeWhere = {
      AND: [...baseWhere.AND, wilaya_id ? { wilaya_id: toInt(wilaya_id) } : {}],
    };

    const communeDistinct = await prisma.medecins_medecin.findMany({
      where: communeWhere,
      distinct: ["commune_id"],
      select: { commune_id: true },
    });

    const communeIds = communeDistinct.map((r) => r.commune_id).filter((v) => v !== null);

    const communes = await prisma.regions_commune.findMany({
      where: { id: { in: communeIds.length ? communeIds : [-1] } },
      orderBy: { nom: "asc" },
    });

    const specialites = await prisma.medecins_medecinspecialite.findMany({
      orderBy: { description: "asc" },
    });

    const classifications = ["a", "b", "c", "d", "e", "f", "g", "p"];

    // Users list for dropdown
// Requirement: active + staff + has accounts_userprofile + not banned
let users = [];

if (role === "Countrymanager") {
  const rows = await prisma.accounts_userprofile.findMany({
    where: {
      user_id: { not: null },
      auth_user: {
        is_active: true,
        is_staff: true,
        id: { notIn: bannedUserIds },
      },
    },
    select: {
      auth_user: { select: { id: true, first_name: true, last_name: true } },
    },
  });

  users = rows
    .map((r) => r.auth_user)
    .filter(Boolean)
    .sort((a, b) => (a.first_name || "").localeCompare(b.first_name || ""));
} else if (role === "Superviseur") {
  const ids = (allowedUserIds || [userId]).filter((id) => !bannedUserIds.includes(id));

  const rows = await prisma.accounts_userprofile.findMany({
    where: {
      user_id: { in: ids },
      auth_user: {
        is_active: true,
        is_staff: true,
        id: { notIn: bannedUserIds },
      },
    },
    select: {
      auth_user: { select: { id: true, first_name: true, last_name: true } },
    },
  });

  users = rows
    .map((r) => r.auth_user)
    .filter(Boolean)
    .sort((a, b) => (a.first_name || "").localeCompare(b.first_name || ""));
} else {
  users = [];
}

    return res.json({
      wilayas,
      communes,
      specialites,
      users,
      classifications,
      scope: { role, canSeeAll: role === "Countrymanager", canSeeUnderusers: role !== "Commercial" },
    });
  } catch (error) {
    console.error("Erreur getReferentiels:", error);
    return res.status(500).json({ error: "Erreur chargement référentiels" });
  }
};

/**
 * 2) GET /medecins (SCOPED + UI metrics)
 */
exports.getAllMedecins = async (req, res) => {
  try {
    const scope = await getScope(req);
    if (!scope?.userId) return res.status(401).json({ error: "Non authentifié" });

    const { canSeeAll, allowedUserIds } = scope;

    const page = parseInt(req.query.page, 10) || 1;
    const limit = parseInt(req.query.limit, 10) || 10;
    const skip = (page - 1) * limit;

    const {
      search,
      wilaya_id,
      commune_id,
      specialite_id,
      classification,
      delegue_id,
      visit_status,
      date_min,
      date_max,
      sort,
    } = req.query;

    const delegueIdInt = delegue_id ? toInt(delegue_id) : null;
    const errDelegue = validateDelegueFilter(scope, delegueIdInt);
    if (errDelegue) return res.status(403).json({ error: errDelegue });

    const visitStatusRaw = String(visit_status || "all");
    const visitStatus = ["all", "visited", "not_visited"].includes(visitStatusRaw)
      ? visitStatusRaw
      : "all";

    // Current month range (UTC): [monthStart, monthEnd)
    const nowMonth = new Date();
    const monthStart = new Date(Date.UTC(nowMonth.getUTCFullYear(), nowMonth.getUTCMonth(), 1));
    const monthEnd = new Date(Date.UTC(nowMonth.getUTCFullYear(), nowMonth.getUTCMonth() + 1, 1));

    // For visit-based filters: if a delegue filter is set, use it; otherwise use current scope.
    // allowedUserIds === null => no user restriction (Countrymanager).
    const visitUserIds = delegueIdInt ? [delegueIdInt] : allowedUserIds;
    const visitMonthRelFilter = {
      rapports_rapport: {
        added: { gte: monthStart, lt: monthEnd },
        ...(Array.isArray(visitUserIds) ? { user_id: { in: visitUserIds } } : {}),
      },
    };

    const whereClause = {
      AND: [
        // scope
        canSeeAll
          ? {}
          : {
              medecins_medecin_users: {
                some: { user_id: { in: allowedUserIds } },
              },
            },

        // filters
        search ? { nom: { contains: search, mode: "insensitive" } } : {},
        wilaya_id ? { wilaya_id: toInt(wilaya_id) } : {},
        commune_id ? { commune_id: toInt(commune_id) } : {},
        specialite_id ? { specialite_fk_id: toInt(specialite_id) } : {},
        classification ? { classification: classification } : {},
        date_min ? { added: { gte: new Date(date_min) } } : {},
        date_max ? { added: { lte: new Date(date_max) } } : {},

        // delegate filter
        delegueIdInt ? { medecins_medecin_users: { some: { user_id: delegueIdInt } } } : {},

        // visit status (current month)
        visitStatus === "visited" ? { rapports_visite: { some: visitMonthRelFilter } } : {},
        visitStatus === "not_visited" ? { rapports_visite: { none: visitMonthRelFilter } } : {},

        // ban
        {
          medecins_medecin_users: {
            none: { user_id: { in: bannedUserIds } },
          },
        },
      ],
    };

    let orderBy = { nom: "asc" };
    if (sort === "recent") orderBy = { added: "desc" };
    if (sort === "ancien") orderBy = { added: "asc" };

    const [total, medecins] = await prisma.$transaction([
      prisma.medecins_medecin.count({ where: whereClause }),
      prisma.medecins_medecin.findMany({
        where: whereClause,
        take: limit,
        skip,
        orderBy,
        include: {
          regions_wilaya: true,
          regions_commune: true,
          medecins_medecinspecialite: true,
          medecins_medecin_users: { include: { auth_user: true } },
          deals_deal_medecin: { select: { id: true } },
          _count: { select: { rapports_visite: true } },
        },
      }),
    ]);

    // --- Metrics range (year-to-date by default) ---
    const now = new Date();
    const year = now.getFullYear();

    const rangeStart = date_min ? new Date(date_min) : new Date(Date.UTC(year, 0, 1));
    const rangeEnd = date_max
      ? new Date(new Date(date_max).setDate(new Date(date_max).getDate() + 1))
      : new Date(Date.UTC(year + 1, 0, 1));

    const medecinIds = medecins.map((m) => m.id);

    let lastVisits = [];
    let visitsByMonthRows = [];
    let topProductsRows = [];

    if (medecinIds.length) {
      lastVisits = await prisma.$queryRaw`
        SELECT DISTINCT ON (rv.medecin_id)
          rv.medecin_id,
          rr.added AS visit_date,
          au.first_name,
          au.last_name
        FROM rapports_visite rv
        JOIN rapports_rapport rr ON rr.id = rv.rapport_id
        LEFT JOIN auth_user au ON au.id = rr.user_id
        WHERE rv.medecin_id = ANY(${medecinIds})
          AND rr.added >= ${rangeStart}::date
          AND rr.added <  ${rangeEnd}::date
        ORDER BY rv.medecin_id, rr.added DESC
      `;

      visitsByMonthRows = await prisma.$queryRaw`
        SELECT
          rv.medecin_id,
          EXTRACT(MONTH FROM rr.added)::int AS month,
          COUNT(*)::int AS count
        FROM rapports_visite rv
        JOIN rapports_rapport rr ON rr.id = rv.rapport_id
        WHERE rv.medecin_id = ANY(${medecinIds})
          AND rr.added >= ${rangeStart}::date
          AND rr.added <  ${rangeEnd}::date
        GROUP BY rv.medecin_id, month
      `;

      topProductsRows = await prisma.$queryRaw`
        SELECT
          rv.medecin_id,
          p.id AS produit_id,
          p.nom AS produit_nom,
          SUM(pv.qtt)::int AS qtt_sum
        FROM produits_produitvisite pv
        JOIN rapports_visite rv ON rv.id = pv.visite_id
        JOIN rapports_rapport rr ON rr.id = rv.rapport_id
        JOIN produits_produit p ON p.id = pv.produit_id
        WHERE rv.medecin_id = ANY(${medecinIds})
          AND rr.added >= ${rangeStart}::date
          AND rr.added <  ${rangeEnd}::date
        GROUP BY rv.medecin_id, p.id, p.nom
        ORDER BY rv.medecin_id, qtt_sum DESC, p.nom ASC
      `;
    }

    const lastVisitMap = new Map();
    for (const r of lastVisits) {
      lastVisitMap.set(r.medecin_id, r);
    }

    const visitsByMonthMap = new Map(); // medecin_id -> { [month]: count }
    for (const r of visitsByMonthRows) {
      if (!visitsByMonthMap.has(r.medecin_id)) visitsByMonthMap.set(r.medecin_id, {});
      visitsByMonthMap.get(r.medecin_id)[r.month] = r.count;
    }

    const productsMap = new Map(); // medecin_id -> [{id, nom, qtt}]
    for (const r of topProductsRows) {
      if (!productsMap.has(r.medecin_id)) productsMap.set(r.medecin_id, []);
      productsMap.get(r.medecin_id).push({
        id: r.produit_id,
        nom: r.produit_nom,
        qtt: r.qtt_sum,
      });
    }
    for (const [id, arr] of productsMap.entries()) {
      productsMap.set(id, arr.slice(0, 10));
    }

    const enriched = medecins.map((m) => {
      const lv = lastVisitMap.get(m.id);
      const monthCounts = visitsByMonthMap.get(m.id) || {};
      const visitsTotal = Object.values(monthCounts).reduce((a, b) => a + b, 0);
      const topProducts = productsMap.get(m.id) || [];

      const withContact = ensureContactField(m);

      return {
        ...withContact,
        ui: {
          range: { start: rangeStart, end: rangeEnd },
          lastVisit: lv
            ? {
                date: formatDateOnly(lv.visit_date),
                by: `${lv.first_name || ""} ${lv.last_name || ""}`.trim(),
              }
            : null,
          visitsByMonth: monthCounts,
          visitsTotal,
          topProducts,
        },
      };
    });

    return res.json({
      data: enriched,
      meta: {
        totalItems: total,
        currentPage: page,
        totalPages: Math.ceil(total / limit) || 1,
        itemsPerPage: limit,
      },
    });
  } catch (error) {
    console.error("Erreur getAllMedecins:", error);
    return res.status(500).json({ error: "Erreur serveur" });
  }
};


/**
 * 3) POST /medecins
 * IMPORTANT: phone is stored/exposed as "contact".
 * If your schema still uses "telephone", we alias it in responses; for create we try "contact" first then fallback.
 */
exports.createMedecin = async (req, res) => {
  try {
    const {
      nom,
      contact,       // preferred
      telephone,     // legacy input (optional)
      email,
      adresse,
      wilaya_id,
      commune_id,
      specialite_fk_id,
    } = req.body;

    if (!nom || !commune_id) {
      return res.status(400).json({ error: "Nom et Commune obligatoires" });
    }

    let specialiteString = "";
    if (specialite_fk_id) {
      const spe = await prisma.medecins_medecinspecialite.findUnique({
        where: { id: parseInt(specialite_fk_id, 10) },
      });
      specialiteString = spe ? spe.description : "";
    }

    const baseData = {
      nom,
      email: email || null,
      adresse: adresse || null,
      classification: "c",
      flag: false,
      updatable: true,
      blocked: false,
      uploaded_from_excel: false,
      added: new Date(),
      wilaya_id: wilaya_id ? parseInt(wilaya_id, 10) : null,
      commune_id: parseInt(commune_id, 10),
      specialite_fk_id: specialite_fk_id ? parseInt(specialite_fk_id, 10) : null,
      specialite: (specialiteString || "").substring(0, 15),
    };

    const phoneValue = contact ?? telephone ?? null;

    // Try creating with "contact"; if schema doesn't have it, fallback to "telephone"
    let newMedecin;
    try {
      newMedecin = await prisma.medecins_medecin.create({
        data: phoneValue ? { ...baseData, contact: phoneValue } : baseData,
      });
    } catch (e) {
      const msg = String(e?.message || "");
      if (msg.includes("Unknown argument") && msg.includes("contact")) {
        newMedecin = await prisma.medecins_medecin.create({
          data: phoneValue ? { ...baseData, telephone: phoneValue } : baseData,
        });
      } else {
        throw e;
      }
    }

    return res.status(201).json(ensureContactField(newMedecin));
  } catch (error) {
    console.error("Erreur createMedecin:", error);
    return res.status(500).json({ error: "Erreur création médecin" });
  }
};

/**
 * 4) GET /medecins/:id (SCOPED)
 */
exports.getMedecinById = async (req, res) => {
  const medecinId = parseInt(req.params.id, 10);
  if (Number.isNaN(medecinId)) {
    return res.status(400).json({ message: "L'ID du médecin doit être un nombre valide." });
  }

  try {
    const scope = await getScope(req);
    if (!scope?.userId) return res.status(401).json({ error: "Non authentifié" });

    const { canSeeAll, allowedUserIds } = scope;

    const medecin = await prisma.medecins_medecin.findFirst({
      where: {
  AND: [
    { id: medecinId },

    // scope (only if not Countrymanager)
    ...(canSeeAll
      ? []
      : [
          {
            medecins_medecin_users: {
              some: { user_id: { in: allowedUserIds } },
            },
          },
        ]),

    // ban (applies to everyone, including Countrymanager)
    {
      medecins_medecin_users: {
        none: { user_id: { in: bannedUserIds } },
      },
    },
  ],
},

      include: {
        regions_commune: true,
        regions_wilaya: true,
        medecins_medecinspecialite: true,
        medecins_medecin_users: { include: { auth_user: true } },
        medecins_medecinmodificationhistory: true,
        deals_deal_medecin: { include: { deals_deal: true } },
        orders_order_orders_order_gros_idTomedecins_medecin: true,
        orders_order_orders_order_pharmacy_idTomedecins_medecin: true,
        plans_plan_clients: { include: { plans_plan: true } },
        rapports_visite: true,
        produits_produitvisite: { include: { produits_produit: true, rapports_visite: true } },
        versement_creanceclient: true,
      },
    });

    if (!medecin) {
      return res.status(404).json({ message: `Médecin avec ID ${req.params.id} non trouvé.` });
    }

    return res.status(200).json(ensureContactField(medecin));
  } catch (error) {
    console.error("Erreur getMedecinById:", error);
    return res.status(500).json({ message: "Une erreur interne du serveur s'est produite." });
  }
};

/**
 * 5) GET /medecins/assigned (connected user only)
 * (kept simple + adds contact alias)
 */
exports.getAssignedMedecins = async (req, res) => {
  try {
    const userId = getAuthUserId(req);
    if (!userId) return res.status(401).json({ error: "Non authentifié" });

    const medecins = await prisma.medecins_medecin.findMany({
      where: {
        medecins_medecin_users: { some: { user_id: userId } },
      },
      select: {
        id: true,
        nom: true,
        specialite: true,
        contact: true,     // if exists
        telephone: true,   // if exists
        regions_wilaya: { select: { nom: true } },
        regions_commune: {
          select: {
            nom: true,
            regions_wilaya: { select: { nom: true } },
          },
        },
      },
      orderBy: { nom: "asc" },
    });

    const medecinIds = medecins.map((m) => m.id);
    if (!medecinIds.length) return res.json([]);

    const visits = await prisma.rapports_visite.findMany({
      where: {
        medecin_id: { in: medecinIds },
        rapports_rapport: { user_id: userId },
      },
      select: {
        medecin_id: true,
        rapports_rapport: { select: { added: true } },
      },
    });

    const lastVisitByMedecin = new Map();
    for (const v of visits) {
      const d = v?.rapports_rapport?.added;
      if (!d) continue;
      const current = lastVisitByMedecin.get(v.medecin_id);
      if (!current || d > current) lastVisitByMedecin.set(v.medecin_id, d);
    }

    const enriched = medecins.map((m) => {
      const wilayaName = m.regions_wilaya?.nom || m.regions_commune?.regions_wilaya?.nom || null;
      const communeName = m.regions_commune?.nom || null;
      const region = wilayaName && communeName ? `${wilayaName}/${communeName}` : wilayaName || communeName;

      return {
        id: m.id,
        nom: m.nom,
        specialite: m.specialite,
        contact: m.telephone ?? m.contact ?? null,
        region: region || null,
        last_visit: formatDateOnly(lastVisitByMedecin.get(m.id)),
      };
    });

    return res.json(enriched);
  } catch (e) {
    console.error("Erreur getAssignedMedecins:", e);
    return res.status(500).json({ error: "Erreur serveur", details: e.message });
  }
};

exports.getMedecinsStats = async (req, res) => {
  try {
    const scope = await getScope(req);
    if (!scope?.userId) return res.status(401).json({ error: "Non authentifié" });

    const { canSeeAll, allowedUserIds } = scope;

    const { search, wilaya_id, commune_id, specialite_id, classification, delegue_id, visit_status, date_min, date_max } =
      req.query;

    const delegueIdInt = delegue_id ? toInt(delegue_id) : null;
    const errDelegue = validateDelegueFilter(scope, delegueIdInt);
    if (errDelegue) return res.status(403).json({ error: errDelegue });

    const visitStatusRaw = String(visit_status || "all");
    const visitStatus = ["all", "visited", "not_visited"].includes(visitStatusRaw) ? visitStatusRaw : "all";

    // Same month logic as GET /medecins
    const nowMonth = new Date();
    const monthStart = new Date(Date.UTC(nowMonth.getUTCFullYear(), nowMonth.getUTCMonth(), 1));
    const monthEnd = new Date(Date.UTC(nowMonth.getUTCFullYear(), nowMonth.getUTCMonth() + 1, 1));

    const visitUserIds = delegueIdInt ? [delegueIdInt] : allowedUserIds;
    const visitMonthRelFilter = {
      rapports_rapport: {
        added: { gte: monthStart, lt: monthEnd },
        ...(Array.isArray(visitUserIds) ? { user_id: { in: visitUserIds } } : {}),
      },
    };

    // Same filtering/scope rules as GET /medecins
    const whereClause = {
      AND: [
        canSeeAll
          ? {}
          : {
              medecins_medecin_users: {
                some: { user_id: { in: allowedUserIds } },
              },
            },

        search ? { nom: { contains: search, mode: "insensitive" } } : {},
        wilaya_id ? { wilaya_id: toInt(wilaya_id) } : {},
        commune_id ? { commune_id: toInt(commune_id) } : {},
        specialite_id ? { specialite_fk_id: toInt(specialite_id) } : {},
        classification ? { classification: classification } : {},
        date_min ? { added: { gte: new Date(date_min) } } : {},
        date_max ? { added: { lte: new Date(date_max) } } : {},

        delegueIdInt ? { medecins_medecin_users: { some: { user_id: delegueIdInt } } } : {},

        visitStatus === "visited" ? { rapports_visite: { some: visitMonthRelFilter } } : {},
        visitStatus === "not_visited" ? { rapports_visite: { none: visitMonthRelFilter } } : {},

        {
          medecins_medecin_users: {
            none: { user_id: { in: bannedUserIds } },
          },
        },
      ],
    };

    // 1) total
    const total = await prisma.medecins_medecin.count({ where: whereClause });

    // 2) counts by specialite_fk_id (full dataset, not paginated)
    const grouped = await prisma.medecins_medecin.groupBy({
      by: ["specialite_fk_id"],
      where: whereClause,
      _count: { _all: true },
    });

    const speIds = grouped.map((g) => g.specialite_fk_id).filter((v) => v != null);

    const speRows = await prisma.medecins_medecinspecialite.findMany({
      where: { id: { in: speIds.length ? speIds : [-1] } },
      select: { id: true, description: true },
    });

    const speMap = new Map(speRows.map((s) => [s.id, s.description]));

    let medicalTotal = 0;
    let commercialTotal = 0;

    const medicalBySpecialite = [];
    const commercialBySpecialite = [];

    for (const g of grouped) {
      const count = g._count?._all || 0;
      const speId = g.specialite_fk_id;
      const label = speId ? speMap.get(speId) || `Spécialité #${speId}` : "Non renseignée";

      if (isCommercialSpecialite(label)) {
        commercialTotal += count;
        commercialBySpecialite.push({ label, count });
      } else {
        medicalTotal += count;
        medicalBySpecialite.push({ label, count });
      }
    }

    medicalBySpecialite.sort((a, b) => b.count - a.count);
    commercialBySpecialite.sort((a, b) => b.count - a.count);

    return res.json({
      total,
      medical: { total: medicalTotal, bySpecialite: medicalBySpecialite },
      commercial: { total: commercialTotal, bySpecialite: commercialBySpecialite },
    });
  } catch (error) {
    console.error("Erreur getMedecinsStats:", error);
    return res.status(500).json({ error: "Erreur serveur" });
  }
};

