// rapportsController.js
const { PrismaClient } = require('@prisma/client');

const fs = require('fs/promises');
const path = require('path');
const { RAPPORTS_DIR } = require('../middleware/uploadRapportImages');

const prisma = new PrismaClient();

/**
 * ====== HELPERS ======
 */

function getTodayUtcRangeFromLocal() {
  const now = new Date();
  const start = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0));
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end };
}

function ymdFromUtcDate(dt) {
  const d = new Date(dt);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}


function todayUtcDateFromLocalCalendar() {
  // Uses local calendar date (YYYY-MM-DD) but anchored at UTC midnight to be stable with @db.Date
  const d = new Date();
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
}

function addDaysUtc(date, days) {
  const d = new Date(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}

function toYmdUtc(dt) {
  const d = new Date(dt);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}


function getTodayLocalDateString() {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function toYYYYMMDD(v) {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  if (!s) return null;

  // Accept "YYYY-MM-DD" or ISO datetime "YYYY-MM-DDTHH:mm:ss..."
  const datePart = s.includes("T") ? s.slice(0, 10) : s;

  if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) return null;
  return datePart;
}


// Safe numeric parser
function toInt(v, fallback = null) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : fallback;
}

// Patch: normalize /media URL from DB stored strings (image1/image2 etc)
function toMediaUrl(s) {
  if (!s) return null;
  if (typeof s !== "string") return null;
  s = s.trim();
  if (!s) return null;

  // already absolute URL
  if (/^https?:\/\//i.test(s)) return s;

  // already absolute path
  if (s.startsWith("/")) return s;

  // If stored already includes folders (media/..., uploads/..., rapports/...)
  if (s.includes("/") || s.includes("\\")) {
    const cleaned = s.replace(/^media[\\/]/i, "");
    return `/media/${cleaned.replace(/\\/g, "/")}`;
  }

  // Otherwise treat as plain filename (your original convention)
  return `/media/uploads/${s}`;
}

// Check permissions for moderate actions (legacy helper; kept for backwards compatibility)
async function assertCanModerateRapportOrThrow({ actorUserId, isAdmin, rapportOwnerId }) {
  if (isAdmin) return;

  // Author cannot moderate (except comment)
  if (actorUserId === rapportOwnerId) {
    const err = new Error("Action interdite pour l'auteur.");
    err.statusCode = 403;
    throw err;
  }

  // Supervisor can moderate if rapport owner is in direct underusers
  const underIds = await getDirectUnderuserIds(actorUserId);
  if (!underIds.includes(rapportOwnerId)) {
    const err = new Error("Action réservée à l'admin/superviseur.");
    err.statusCode = 403;
    throw err;
  }
}


// returns { userId, isAdmin }
async function getRequestUser(req) {
  const userId = req.user?.id;
  if (!userId) return { userId: null, isAdmin: false, rolee: "Commercial" };

  const u = await prisma.auth_user.findUnique({
    where: { id: userId },
    select: { id: true, is_superuser: true, is_active: true },
  });
  if (!u || !u.is_active) return { userId: null, isAdmin: false, rolee: "Commercial" };

  const profile = await prisma.accounts_userprofile.findUnique({
    where: { user_id: userId },
    select: { rolee: true },
  });

  return { userId: u.id, isAdmin: !!u.is_superuser, rolee: profile?.rolee || "Commercial" };
}


// 1 hop: get direct underusers of a given userId
async function getDirectUnderuserIds(userId) {
  const profile = await prisma.accounts_userprofile.findUnique({
    where: { user_id: userId },
    select: { id: true },
  });

  if (!profile) return [];

  const rows = await prisma.accounts_userprofile_usersunder.findMany({
    where: { userprofile_id: profile.id },
    select: { user_id: true },
  });

  return rows.map((r) => r.user_id);
}

// DIRECT scope: self + direct underusers (no recursion)
async function getAllowedUserIdsDirect(rootUserId) {
  const direct = await getDirectUnderuserIds(rootUserId);
  return Array.from(new Set([rootUserId, ...direct]));
}

// ====== ROLE-BASED SCOPE + RIGHTS ======

async function getAllowedUserIdsByRole({ requestUserId, isAdmin, rolee }) {
  // null => all users
  if (isAdmin || rolee === "Countrymanager") return null;

  if (rolee === "Superviseur") {
    // scope = self + direct underusers
    return await getAllowedUserIdsDirect(requestUserId);
  }

  // Commercial
  return [requestUserId];
}

async function getScopedProfileUserIds({ isAllScope, scopedUserIds, requestUserId }) {
  // Countrymanager/superuser: all users that have a profile
  // Superviseur/Commercial: only within scopedUserIds (or fallback to requestUserId)
  const ids = isAllScope
    ? null
    : (Array.isArray(scopedUserIds) && scopedUserIds.length ? scopedUserIds : [requestUserId]);

  const where = isAllScope
    ? { user_id: { not: null } }
    : { user_id: { in: ids }, user_id: { not: null } };

  const rows = await prisma.accounts_userprofile.findMany({
    where,
    select: { user_id: true },
  });

  return Array.from(
    new Set(rows.map((r) => r.user_id).filter((id) => Number.isInteger(id)))
  );
}


async function canCommentRapport({ actorUserId, isAdmin, rolee, rapportOwnerId }) {
  if (isAdmin || rolee === "Countrymanager") return true;

  // Author can always comment (required by rules)
  if (actorUserId === rapportOwnerId) return true;

  if (rolee === "Superviseur") {
    const underIds = await getDirectUnderuserIds(actorUserId);
    return underIds.includes(rapportOwnerId);
  }

  return false;
}

async function canNoteRapport({ actorUserId, isAdmin, rolee, rapportOwnerId }) {
  if (isAdmin || rolee === "Countrymanager") return true;

  if (rolee === "Superviseur") {
    if (actorUserId === rapportOwnerId) return true;
    const underIds = await getDirectUnderuserIds(actorUserId);
    return underIds.includes(rapportOwnerId);
  }

  return false; // Commercial
}



// --- getRapportsList (Utilise first_name, last_name, et _count) ---
// (Ce code est supposé être le même que la version corrigée précédemment)
// --- replace getRapportsList with this FULL version ---
const getRapportsList = async (req, res) => {
  try {
    const { userId: requestUserId, isAdmin, rolee } = await getRequestUser(req);
    if (!requestUserId && !isAdmin) {
      return res.status(401).json({ error: "Non authentifié" });
    }

    // Optional user filter from query
    const rawUserId = req.query.userId;
    const filterUserId =
      rawUserId !== undefined && rawUserId !== ""
        ? parseInt(rawUserId, 10)
        : null;

    if (rawUserId !== undefined && (filterUserId === null || Number.isNaN(filterUserId))) {
      return res.status(400).json({ error: "userId invalide" });
    }

    const allowedUserIds = await getAllowedUserIdsByRole({ requestUserId, isAdmin, rolee });

    if (!isAdmin && rolee !== "Countrymanager" && filterUserId !== null) {
      if (!allowedUserIds.includes(filterUserId)) {
        return res.status(403).json({ error: "Accès interdit (hors périmètre)." });
      }
    }

    // ---- DATE RANGE: prefer dateStart/dateEnd if provided; else fallback to year/month ----
    const { dateStart, dateEnd, year, month, limit = 10, cursor } = req.query;
    const take = Math.min(parseInt(limit, 10) || 10, 50);

    const parseYmdToUtcStart = (v) => {
      if (!v) return null;
      const s = String(v).trim();
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
      if (!m) return null;
      const y = Number(m[1]);
      const mo = Number(m[2]);
      const d = Number(m[3]);
      if (!Number.isFinite(y) || !Number.isFinite(mo) || !Number.isFinite(d)) return null;
      return new Date(Date.UTC(y, mo - 1, d, 0, 0, 0));
    };
    const addDaysUtc = (dt, days) => new Date(dt.getTime() + days * 24 * 60 * 60 * 1000);

    let startDate = null;
    let endExclusive = null;

    const ds = parseYmdToUtcStart(dateStart);
    const de = parseYmdToUtcStart(dateEnd);

    if (ds || de) {
      const a = ds || de; // allow one => same day
      const b = de || ds;
      if (!a || !b) return res.status(400).json({ error: "dateStart/dateEnd invalides (YYYY-MM-DD)" });
      if (a.getTime() > b.getTime()) return res.status(400).json({ error: "dateStart doit être <= dateEnd" });
      startDate = a;
      endExclusive = addDaysUtc(b, 1);
    } else {
      if (!year || !month) return res.status(400).json({ error: "year et month sont requis (ou dateStart/dateEnd)" });
      startDate = new Date(Date.UTC(+year, +month - 1, 1));
      endExclusive = new Date(Date.UTC(+year, +month, 1));
    }

    // Cursor pagination on {added desc, id desc}
    let cursorCondition = {};
    if (cursor) {
      const cursorId = parseInt(cursor, 10);
      if (!Number.isFinite(cursorId)) {
        return res.status(400).json({ error: "cursor invalide" });
      }

      const cursorRapport = await prisma.rapports_rapport.findUnique({
        where: { id: cursorId },
        select: { id: true, added: true },
      });

      if (cursorRapport) {
        cursorCondition = {
          OR: [
            { added: { lt: cursorRapport.added } },
            { added: cursorRapport.added, id: { lt: cursorRapport.id } },
          ],
        };
      }
    }

    // USER SCOPE condition
    const userScopeCondition =
      (isAdmin || rolee === "Countrymanager")
        ? (filterUserId ? { user_id: filterUserId } : {})
        : (filterUserId ? { user_id: filterUserId } : { user_id: { in: allowedUserIds } });

    // ---- 1) Fetch rapports (schema-correct fields) ----
    const rapports = await prisma.rapports_rapport.findMany({
      where: {
        AND: [
          userScopeCondition,
          { added: { gte: startDate, lt: endExclusive } },
          cursorCondition,
        ],
      },
      orderBy: [{ added: "desc" }, { id: "desc" }],
      take,
      select: {
        id: true,
        added: true,
        note: true,
        can_update: true,
        user_id: true,
        image: true,   // <-- correct field
        image2: true,  // <-- correct field
        auth_user: {
          select: { username: true, first_name: true, last_name: true },
        },
        _count: {
          select: { rapports_comment: true, rapports_visite: true },
        },
        rapports_comment: {
          orderBy: { added: "desc" },
          take: 1,
          select: {
            comment: true,
            added: true,
            auth_user: { select: { username: true } },
          },
        },
      },
    });

    const nextCursor = rapports.length === take ? rapports[rapports.length - 1].id : null;

    // ---- 2) Compute regionsVisited from rapports_visite -> medecin -> commune/wilaya names ----
    const rapportIds = rapports.map((r) => r.id);
    const regionsByRapport = new Map(); // rapportId -> Set<string>

    if (rapportIds.length) {
      const visites = await prisma.rapports_visite.findMany({
        where: { rapport_id: { in: rapportIds } },
        select: {
          rapport_id: true,
          medecins_medecin: {
            select: {
              // commune is required; wilaya can be derived from commune anyway
              regions_commune: {
                select: {
                  nom: true,
                  regions_wilaya: { select: { nom: true } }, // reliable wilaya via commune.wilaya_id
                },
              },
              // optional direct wilaya relation (use if present)
              regions_wilaya: { select: { nom: true } },
            },
          },
        },
      });

      for (const v of visites) {
        const rid = v.rapport_id;
        if (!regionsByRapport.has(rid)) regionsByRapport.set(rid, new Set());

        const med = v.medecins_medecin;
        const communeNom = med?.regions_commune?.nom || null;

        const wilayaNom =
          med?.regions_wilaya?.nom ||
          med?.regions_commune?.regions_wilaya?.nom ||
          null;

        const label =
          wilayaNom && communeNom
            ? `${wilayaNom} / ${communeNom}`
            : communeNom || wilayaNom;

        if (label) regionsByRapport.get(rid).add(label);
      }
    }

    // ---- 3) Output (keep mobile-compatible keys + add regionsVisited) ----
    const toYmd = (dt) => {
      const d = new Date(dt);
      const yyyy = d.getUTCFullYear();
      const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
      const dd = String(d.getUTCDate()).padStart(2, "0");
      return `${yyyy}-${mm}-${dd}`;
    };

    const out = rapports.map((r) => {
      const lastComment = r.rapports_comment?.[0] || null;
      const regionsVisited = Array.from(regionsByRapport.get(r.id) || []);

      return {
        id: r.id,
        added: r.added,
        date: toYmd(r.added),          // computed (since "date" column doesn't exist in your model)
        note: r.note ?? null,

        // derived flag for UI compatibility
        // If your meaning is reversed, flip it.
        is_valid: r.can_update === false,

        user: {
          id: r.user_id,
          username: r.auth_user?.username || null,
          first_name: r.auth_user?.first_name || null,
          last_name: r.auth_user?.last_name || null,
        },

        counts: {
          comments: r._count?.rapports_comment || 0,
          visites: r._count?.rapports_visite || 0,
        },

        images: {
          image1: toMediaUrl(r.image),     // map DB image -> image1 for mobile
          image2: toMediaUrl(r.image2),
        },

        regionsVisited,

        lastComment: lastComment
          ? {
              by: lastComment.auth_user?.username || null,
              comment: lastComment.comment,
              added: lastComment.added,
            }
          : null,

        hasMoreComments: (r._count?.rapports_comment || 0) > 1,
      };
    });

    return res.json({
      results: out,
      nextCursor,
      take,
      month: month ? Number(month) : null,
      year: year ? Number(year) : null,
    });
  } catch (err) {
    console.error("Erreur getRapportsList:", err);
    // During debug, return the real message so you can see the cause
    return res.status(500).json({ error: err?.message || "Erreur serveur" });
  }
};







/**
 * GET /api/rapports/referentiels
 * Récupère la liste des users (dropdown), des médecins et des produits.
 * - Countrymanager / superuser: scope = tout
 * - Superviseur: scope = self + direct underusers
 * - Commercial: scope = self
 *
 * Output is mobile-friendly:
 * - users: [{ id, first_name, last_name, label }]
 * - medecins: [{ id, nom, wilaya, commune, label }]
 * - produits: [{ id, nom, price, label }]
 */
const getRapportReferentiels = async (req, res) => {
  try {
    const { userId: requestUserId, isAdmin, rolee } = await getRequestUser(req);
    if (!requestUserId && !isAdmin) {
      return res.status(401).json({ error: "Non authentifié" });
    }

    // allowedUserIds: null => all
    const allowedUserIds = await getAllowedUserIdsByRole({
      requestUserId,
      isAdmin,
      rolee,
    });

    const isAllScope = isAdmin || rolee === "Countrymanager" || allowedUserIds === null;
    const scopedUserIds = isAllScope
      ? null
      : (Array.isArray(allowedUserIds) && allowedUserIds.length ? allowedUserIds : [requestUserId]);

    // --- USERS (dropdown) ---
const profileUserIds = await getScopedProfileUserIds({
  isAllScope,
  scopedUserIds,
  requestUserId,
});

const usersRaw =
  profileUserIds.length === 0
    ? []
    : await prisma.auth_user.findMany({
        where: {
          id: { in: profileUserIds },
          is_active: true,
          is_staff: true,
        },
        select: { id: true, username: true, first_name: true, last_name: true },
        orderBy: [{ first_name: "asc" }, { last_name: "asc" }],
      });


    const users = (usersRaw || []).map((u) => {
      const full = [u.first_name, u.last_name].filter(Boolean).join(" ").trim();
      const label = full || u.username || `User#${u.id}`;
      return { ...u, label };
    });



    let specialiteById = new Map(); // specialiteId -> description
    // --- MEDECINS ---
    // We derive wilaya/commune from relations (same approach as regionsVisited in getRapportsList).
    const mapMedecin = (m) => {
  const communeNom = m?.regions_commune?.nom || null;
  const wilayaNom =
    m?.regions_wilaya?.nom ||
    m?.regions_commune?.regions_wilaya?.nom ||
    null;

  // ✅ read from medecins_medecinspecialite.description
  const specialite =
  (m?.specialite_fk_id ? (specialiteById.get(m.specialite_fk_id) || null) : null) ||
  (typeof m?.specialite === "string" ? m.specialite : null) ||
  null;

const region = [wilayaNom, communeNom].filter(Boolean).join(" / ");

  return {
    id: m.id,
    nom: m.nom,
    specialite,
    wilaya: wilayaNom,
    commune: communeNom,
    label: [m.nom, specialite, region].filter(Boolean).join(" — "),
  };
};



    let medecinsOut = [];

    if (isAllScope) {
      // Countrymanager/superuser => all medecins
      const medRaw = await prisma.medecins_medecin.findMany({
        select: {
          id: true,
          nom: true,
          specialite: true,
           specialite_fk_id: true,
          regions_commune: {
            select: {
              nom: true,
              regions_wilaya: { select: { nom: true } },
            },
          },
          regions_wilaya: { select: { nom: true } },
        },
        orderBy: { nom: "asc" },
        take: 5000,
      });

      const specIds = Array.from(
  new Set((medRaw || []).map((x) => x?.specialite_fk_id).filter(Boolean))
);

if (specIds.length) {
  const specs = await prisma.medecins_medecinspecialite.findMany({
    where: { id: { in: specIds } },
    select: { id: true, description: true },
  });

  specialiteById = new Map(specs.map((s) => [s.id, s.description]));
}


      medecinsOut = (medRaw || []).map(mapMedecin);
    } else {
      // Commercial/Superviseur => medecins for scoped users (self + underusers)
      const medLinks = await prisma.medecins_medecin_users.findMany({
        where: { user_id: { in: scopedUserIds } },
        select: {
          medecins_medecin: {
            select: {
              id: true,
              nom: true,
              specialite: true,
               specialite_fk_id: true,
              regions_commune: {
                select: {
                  nom: true,
                  regions_wilaya: { select: { nom: true } },
                },
              },
              regions_wilaya: { select: { nom: true } },
            },
          },
        },
      });

      // dedupe (same médecin can appear multiple times)
      const seen = new Set();
const medUniq = (medLinks || [])
  .map((row) => row.medecins_medecin)
  .filter(Boolean)
  .filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)));

const specIds = Array.from(
  new Set((medUniq || []).map((x) => x?.specialite_fk_id).filter(Boolean))
);

if (specIds.length) {
  const specs = await prisma.medecins_medecinspecialite.findMany({
    where: { id: { in: specIds } },
    select: { id: true, description: true },
  });

  specialiteById = new Map(specs.map((s) => [s.id, s.description]));
}

medecinsOut = medUniq.map(mapMedecin);

    }

    // --- PRODUITS ---
    const productsRaw = await prisma.produits_produit.findMany({
      select: { id: true, nom: true, price: true },
      orderBy: { nom: "asc" },
      take: 5000,
    });

    const produitsOut = (productsRaw || []).map((p) => ({
      id: p.id,
      nom: p.nom,
      price: p.price,
      label: p.nom,
    }));

    // Scope info for UI (dropdown underusers)
    const hasUnderusers =
      isAllScope ? true : (Array.isArray(scopedUserIds) && scopedUserIds.length > 1);

    return res.json({
      users,
      medecins: medecinsOut,
      produits: produitsOut,
      scope: { hasUnderusers },
    });
  } catch (err) {
    console.error("Erreur getRapportReferentiels:", err);
    return res.status(500).json({
      error: err?.message || "Erreur serveur",
      meta: { code: err?.code, name: err?.name },
    });
  }
};




/**
 * GET /api/rapports/:id
 * Récupère le détail d'un rapport.
 */
const getRapportDetails = async (req, res) => {
  try {
    const { userId, isAdmin, rolee } = await getRequestUser(req);
    if (!userId && !isAdmin) {
      return res.status(401).json({ error: "Non authentifié" });
    }

    const rapportId = parseInt(req.params.id, 10);
    const allowedUserIds = await getAllowedUserIdsByRole({ requestUserId: userId, isAdmin, rolee });

    const rapports = await prisma.rapports_rapport.findMany({
  where: {
    AND: [
      userScopeCondition,
      { added: { gte: startDate, lt: endDate } },
      cursorCondition,
    ],
  },
  orderBy: [{ added: "desc" }, { id: "desc" }],
  take,
  include: {
    auth_user: {
      select: { username: true, first_name: true, last_name: true },
    },
    _count: {
      select: { rapports_comment: true, rapports_visite: true },
    },
    rapports_comment: {
      orderBy: { added: "desc" },
      take: 1,
      select: {
        id: true,
        comment: true,
        added: true,
        auth_user: { select: { username: true } },
      },
    },
  },
});
    if (!rapport) {
      return res.status(404).json({ error: "Rapport hors périmètre ou introuvable" });
    }

    // Normalize images
    const out = {
      ...rapport,
      image1: toMediaUrl(rapport.image1),
      image2: toMediaUrl(rapport.image2),
      rapports_visite: (rapport.rapports_visite || []).map((v) => ({
        ...v,
        image1: toMediaUrl(v.image1),
        image2: toMediaUrl(v.image2),
        image3: toMediaUrl(v.image3),
        image4: toMediaUrl(v.image4),
      })),
    };

    return res.json(out);
  } catch (err) {
    console.error("Erreur getRapportDetails:", err);
    return res.status(500).json({ error: "Erreur serveur" });
  }
};

/**
 * POST /api/rapports/:id/viewed
 * Ajoute un commentaire système "vu" par le superviseur/admin.
 */
const markRapportAsViewed = async (req, res) => {
  try {
    const { userId, isAdmin, rolee } = await getRequestUser(req);
    if (!userId && !isAdmin) {
      return res.status(401).json({ error: "Non authentifié" });
    }

    const rapportId = parseInt(req.params.id, 10);
    if (!Number.isFinite(rapportId)) {
      return res.status(400).json({ error: "id rapport invalide" });
    }

    // On récupère le owner du rapport (pas seulement id)
    const rapport = await prisma.rapports_rapport.findUnique({
      where: { id: rapportId },
      select: { id: true, user_id: true },
    });

    if (!rapport) {
      return res.status(404).json({ error: "Rapport introuvable" });
    }

    // Jamais l'auteur (même admin)
    if (rapport.user_id === userId) {
      return res.status(403).json({ error: "Action interdite pour l'auteur du rapport" });
    }

    if (!isAdmin && rolee !== "Countrymanager") {
      if (rolee !== "Superviseur") {
        return res.status(403).json({ error: "Action réservée au superviseur/countrymanager" });
      }

      // Supervisor direct: le owner doit être dans mes underusers directs
      const underIds = await getDirectUnderuserIds(userId);
      if (!underIds.includes(rapport.user_id)) {
        return res.status(403).json({ error: "Action réservée au superviseur/countrymanager" });
      }
    }

    // Si tu veux éviter les doublons "vu", on peut dé-dupliquer plus tard.
    const comment = await prisma.rapports_comment.create({
      data: {
        rapport_id: rapportId,
        user_id: userId,
        comment: "Rapport marqué comme vu.",
        added: new Date(),
      },
    });

    return res.json({ success: true, commentId: comment.id });
  } catch (err) {
    console.error("Erreur markRapportAsViewed:", err);
    return res.status(500).json({ error: "Erreur serveur" });
  }
};

/**
 * POST /api/rapports/today
 * Phase 1: create or overwrite today's rapport (images only)
 * Expects multipart: image (required), image2 (optional)
 * uploadRapportImages sets req.rapportImages = { image, image2 }
 */
const createOrOverwriteTodayRapport = async (req, res) => {
  try {
    const { userId, isAdmin } = await getRequestUser(req);
    if (!userId && !isAdmin) {
      return res.status(401).json({ error: "Non authentifié" });
    }

    const { image, image2 } = req.rapportImages || {};
    if (!image) {
      return res.status(400).json({ error: "Image obligatoire (image ou image2)." });
    }

    const { start, end } = getTodayUtcRangeFromLocal();

    const row = await prisma.$transaction(async (tx) => {
      // Optional hygiene: ensure older rapports are not updatable (for THIS user)
      await tx.rapports_rapport.updateMany({
        where: { user_id: userId, added: { lt: start } },
        data: { can_update: false },
      });

      const existing = await tx.rapports_rapport.findFirst({
        where: {
          user_id: userId,
          added: { gte: start, lt: end },
        },
        select: { id: true },
      });

      if (existing) {
        return tx.rapports_rapport.update({
          where: { id: existing.id },
          data: {
            image,
            image2: image2 || null,
            can_update: true, // same day overwrite allowed
          },
          select: { id: true, added: true, image: true, image2: true, can_update: true },
        });
      }

      return tx.rapports_rapport.create({
        data: {
          user_id: userId,
          added: start,              // TODAY (date only in DB)
          image,                     // required
          image2: image2 || null,    // optional
          can_update: true,
          note: 0,                   // required Int in your schema
          observation: null,
        },
        select: { id: true, added: true, image: true, image2: true, can_update: true },
      });
    });

    return res.json({
      success: true,
      rapport: {
        id: row.id,
        added: row.added,
        date: ymdFromUtcDate(row.added),
        can_update: true,
        image: toMediaUrl(row.image),
        image2: toMediaUrl(row.image2),
      },
    });
  } catch (err) {
    console.error("Erreur createOrOverwriteTodayRapport:", err);
    return res.status(500).json({ error: err?.message || "Erreur serveur" });
  }
};


/**
 * PUT /api/rapports/today
 * Phase 2 (NEW payload)
 * Body: { visites: [{ medecin_id|medecinId, produit_id|produitId, rentabilite, note? }] }
 * (also accepts "visits")
 *
 * For now:
 * - produits_produitvisite.qtt = 0
 * - produits_produitvisite.prescription = false
 */
const completeTodayRapport = async (req, res) => {
  try {
    const { userId, isAdmin } = await getRequestUser(req);
    if (!userId && !isAdmin) {
      return res.status(401).json({ error: "Non authentifié" });
    }

    const { start, end } = getTodayUtcRangeFromLocal();

    const visites =
      Array.isArray(req.body?.visites) ? req.body.visites :
      Array.isArray(req.body?.visits) ? req.body.visits :
      null;

    if (!Array.isArray(visites) || visites.length === 0) {
      return res.status(400).json({ error: "Payload invalide: 'visites' est requis et non vide." });
    }

    // Find today's rapport created in step 1 (keep step1 logic unchanged)
    const rapport = await prisma.rapports_rapport.findFirst({
      where: { user_id: userId, added: { gte: start, lt: end } },
      select: { id: true },
    });

    if (!rapport) {
      return res.status(404).json({ error: "Rapport du jour introuvable (faites l'étape 1 d'abord)." });
    }

    // Normalize & group by medecin (because rapports_visite has NO produit_id)
    const byMedecin = new Map(); // medecinId -> Map(produitId -> { rentabilite, note })
    const seenPairs = new Set(); // dedupe medecinId-produitId

    for (let i = 0; i < visites.length; i++) {
      const v = visites[i];

      const medecinId = toInt(v?.medecinId ?? v?.medecin_id);
      const produitId = toInt(v?.produitId ?? v?.produit_id);

      if (!Number.isFinite(medecinId) || medecinId <= 0) {
        return res.status(400).json({ error: `visites[${i}].medecin_id invalide` });
      }
      if (!Number.isFinite(produitId) || produitId <= 0) {
        return res.status(400).json({ error: `visites[${i}].produit_id invalide` });
      }

      const key = `${medecinId}-${produitId}`;
      if (seenPairs.has(key)) {
        return res.status(400).json({ error: `visites[${i}] dupliquée (medecin=${medecinId}, produit=${produitId})` });
      }
      seenPairs.add(key);

      const rentabilite = toInt(v?.rentabilite);
      if (!Number.isFinite(rentabilite) || rentabilite < 0 || rentabilite > 5) {
        return res.status(400).json({ error: `visites[${i}].rentabilite doit être entre 0 et 5` });
      }

      const note = typeof v?.note === "string" ? v.note.trim() : null;

      if (!byMedecin.has(medecinId)) byMedecin.set(medecinId, new Map());
      byMedecin.get(medecinId).set(produitId, { rentabilite, note });
    }

    const result = await prisma.$transaction(async (tx) => {
      // Step2 should NOT touch rapports_rapport.observation anymore (you removed that input).
      // Keep only can_update behavior.
      await tx.rapports_rapport.update({
        where: { id: rapport.id },
        data: { can_update: true },
      });

      // Because produits_produitvisite.visite_id is onDelete: NoAction,
      // we must delete child rows BEFORE deleting rapports_visite.
      const oldVisites = await tx.rapports_visite.findMany({
        where: { rapport_id: rapport.id },
        select: { id: true },
      });
      const oldIds = oldVisites.map((x) => x.id);

      if (oldIds.length) {
        await tx.produits_produitvisite.deleteMany({
          where: { visite_id: { in: oldIds } },
        });
      }

      await tx.rapports_visite.deleteMany({ where: { rapport_id: rapport.id } });

      let visitesCreated = 0;
      let produitsVisitesCreated = 0;
      let rentabiliteWrites = 0;

      // Create 1 rapports_visite per medecin, with nested produits_produitvisite rows
      for (const [medecinId, prodMap] of byMedecin.entries()) {
        const produitIds = Array.from(prodMap.keys());

        await tx.rapports_visite.create({
          data: {
            rapport_id: rapport.id,
            medecin_id: medecinId,
            priority: 0,
            observation: null,

            produits_produitvisite: {
              create: produitIds.map((pid) => ({
                produit_id: pid,
                qtt: 0,
                prescription: false,
                medecin_id: medecinId, // optional in your schema; safe
              })),
            },
          },
        });

        visitesCreated += 1;
        produitsVisitesCreated += produitIds.length;

        // Store rentabilite/note into medecins_medecin_produit_rentabilite
        // Use findFirst+update/create so we don't depend on composite-unique input naming.
        for (const pid of produitIds) {
          const meta = prodMap.get(pid);

          const existing = await tx.medecins_medecin_produit_rentabilite.findFirst({
            where: { medecin_id: medecinId, produit_id: pid },
            select: { id: true },
          });

          if (existing?.id) {
            await tx.medecins_medecin_produit_rentabilite.update({
              where: { id: existing.id },
              data: {
                rentabilite: meta.rentabilite,
                note: meta.note,
                updated_at: new Date(),
              },
            });
          } else {
            try {
              await tx.medecins_medecin_produit_rentabilite.create({
                data: {
                  medecin_id: medecinId,
                  produit_id: pid,
                  rentabilite: meta.rentabilite,
                  note: meta.note,
                  updated_at: new Date(),
                },
              });
            } catch (e) {
              // In case of concurrent insert (unique constraint), fallback to update
              const again = await tx.medecins_medecin_produit_rentabilite.findFirst({
                where: { medecin_id: medecinId, produit_id: pid },
                select: { id: true },
              });
              if (again?.id) {
                await tx.medecins_medecin_produit_rentabilite.update({
                  where: { id: again.id },
                  data: {
                    rentabilite: meta.rentabilite,
                    note: meta.note,
                    updated_at: new Date(),
                  },
                });
              } else {
                throw e;
              }
            }
          }

          rentabiliteWrites += 1;
        }
      }

      return { visitesCreated, produitsVisitesCreated, rentabiliteWrites };
    });

    return res.json({ success: true, rapportId: rapport.id, ...result });
  } catch (err) {
    console.error("Erreur completeTodayRapport:", err);
    return res.status(400).json({ error: err?.message || "Erreur serveur" });
  }
};







/**
 * POST /api/rapports/:id/comments
 * Adds a comment to a rapport.
 */
const addRapportComment = async (req, res) => {
  try {
    const { userId: actorUserId, isAdmin, rolee } = await getRequestUser(req);
    if (!actorUserId && !isAdmin) {
      return res.status(401).json({ error: "Non authentifié" });
    }

    const rapportId = parseInt(req.params.id, 10);
    if (!Number.isFinite(rapportId)) {
      return res.status(400).json({ error: "id rapport invalide" });
    }

    const comment = typeof req.body?.comment === "string" ? req.body.comment.trim() : "";
    if (!comment) {
      return res.status(400).json({ error: "Commentaire obligatoire" });
    }

    const rapport = await prisma.rapports_rapport.findUnique({
      where: { id: rapportId },
      select: { id: true, user_id: true },
    });
    if (!rapport) return res.status(404).json({ error: "Rapport introuvable" });

    const ok = await canCommentRapport({
      actorUserId,
      isAdmin,
      rolee,
      rapportOwnerId: rapport.user_id,
    });
    if (!ok) return res.status(403).json({ error: "Action interdite." });

    const created = await prisma.rapports_comment.create({
      data: {
        rapport_id: rapportId,
        user_id: actorUserId,
        comment,
        added: new Date(),
      },
      select: {
        id: true,
        comment: true,
        added: true,
        auth_user: { select: { username: true } },
      },
    });

    return res.json({
      success: true,
      comment: {
        id: created.id,
        comment: created.comment,
        added: created.added,
        by: created.auth_user?.username || null,
      },
    });
  } catch (err) {
    const status = err.statusCode || 500;
    console.error("Erreur addRapportComment:", err);
    return res.status(status).json({ error: err.message || "Erreur serveur" });
  }
};

/**
 * POST /api/rapports/:id/note
 * Set note for a rapport (Countrymanager / superuser only).
 */
const setRapportNote = async (req, res) => {
  try {
    const { userId: actorUserId, isAdmin, rolee } = await getRequestUser(req);
    if (!actorUserId && !isAdmin) {
      return res.status(401).json({ error: "Non authentifié" });
    }

    const rapportId = parseInt(req.params.id, 10);
    if (!Number.isFinite(rapportId)) {
      return res.status(400).json({ error: "id rapport invalide" });
    }

    const noteRaw = req.body?.note;
    const note = Number.isFinite(Number(noteRaw)) ? Number(noteRaw) : NaN;
    if (!Number.isFinite(note) || note < 0 || note > 5) {
      return res.status(400).json({ error: "note doit être un nombre entre 0 et 5" });
    }

    const rapport = await prisma.rapports_rapport.findUnique({
      where: { id: rapportId },
      select: { id: true, user_id: true, note: true },
    });
    if (!rapport) return res.status(404).json({ error: "Rapport introuvable" });

    const ok = await canNoteRapport({
      actorUserId,
      isAdmin,
      rolee,
      rapportOwnerId: rapport.user_id,
    });
    if (!ok) {
      return res.status(403).json({ error: "Note interdite (hors rôle ou hors périmètre)." });
    }

    const updated = await prisma.rapports_rapport.update({
      where: { id: rapportId },
      data: { note },
      select: { id: true, note: true },
    });

    return res.json({ success: true, id: updated.id, note: updated.note });
  } catch (err) {
    const status = err.statusCode || 500;
    console.error("Erreur setRapportNote:", err);
    return res.status(status).json({ error: err.message || "Erreur serveur" });
  }
};




module.exports = {
  getRapportsList,
  getRapportDetails,
  markRapportAsViewed,
  getRapportReferentiels,
  createOrOverwriteTodayRapport,
  completeTodayRapport,
  addRapportComment,
  setRapportNote,
};
