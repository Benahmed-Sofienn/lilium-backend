// bonCommandeController.js
const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();

const TZ = "Africa/Algiers";


// --- helpers (add near other helpers if you prefer) ---
async function getScopedProfileUserIds(scope) {
  // Countrymanager/superuser: we still only want users that actually have a profile
  // Superviseur/Commercial: only within allowedUserIds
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


function toPositiveIntOrNull(v) {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n <= 0) return NaN;
  return n;
}

function toPositiveBigIntOrNull(v) {
  if (v === undefined || v === null || v === "") return null;
  try {
    const b = typeof v === "bigint" ? v : BigInt(v);
    if (b <= 0n) return undefined;
    return b;
  } catch {
    return undefined;
  }
}

function getAuthUser(req) {
  // requireAuth sets req.user = {id, username, is_superuser} :contentReference[oaicite:4]{index=4}
  const u = req.user || null;
  if (!u?.id) return null;
  return { id: Number(u.id), is_superuser: !!u.is_superuser };
}

function normalizeRole(rolee) {
  const r = String(rolee || "").trim();
  if (r === "Countrymanager") return "Countrymanager";
  if (r === "Superviseur") return "Superviseur";
  return "Commercial";
}

async function getRequestUser(req) {
  const au = getAuthUser(req);
  if (!au) return null;

  const profile = await prisma.accounts_userprofile.findFirst({
    where: { user_id: au.id },
    select: { id: true, rolee: true },
  });

  return {
    userId: au.id,
    profileId: profile?.id || null,
    rolee: normalizeRole(profile?.rolee),
    isSuperuser: au.is_superuser,
  };
}

async function getDirectUnderUserIds(profileId) {
  if (!profileId) return [];
  const rows = await prisma.accounts_userprofile_usersunder.findMany({
    where: { userprofile_id: profileId },
    select: { user_id: true },
  });
  return rows.map((r) => r.user_id).filter(Boolean);
}

/**
 * GET /referentiels
 * Renvoie: produits + pharmacies + grossistes + superGrossistes
 * + region (wilaya/commune) when available
 */
const getBonCommandeReferentiels = async (req, res) => {
  try {
    const scope = await getScope(req);
    if (!scope) return res.status(401).json({ error: "Non authentifié" });

    const produits = await prisma.produits_produit.findMany({
      select: { id: true, nom: true },
      orderBy: { nom: "asc" },
    });

    // Pharmacies (medecins_medecin)
    const pharmacies = await prisma.medecins_medecin.findMany({
      where: { specialite: { equals: "pharmacie", mode: "insensitive" } },
      select: {
        id: true,
        nom: true,
        regions_commune: {
          select: {
            nom: true,
            regions_wilaya: { select: { nom: true } },
          },
        },
      },
      orderBy: { nom: "asc" },
    });

    // Grossistes (medecins_medecin)
    const grossistes = await prisma.medecins_medecin.findMany({
      where: { specialite: { equals: "grossiste", mode: "insensitive" } },
      select: {
        id: true,
        nom: true,
        regions_commune: {
          select: {
            nom: true,
            regions_wilaya: { select: { nom: true } },
          },
        },
      },
      orderBy: { nom: "asc" },
    });

    // Super grossistes (clients_client) — best effort (fallback to avoid 500)
    let superGrossistes = [];
    try {
      superGrossistes = await prisma.clients_client.findMany({
        where: { supergro: true },
        select: {
          id: true,
          name: true,
          // If your clients_client has a commune relation, this will work.
          // If not, it will throw and we fallback below.
          regions_commune: {
            select: {
              nom: true,
              regions_wilaya: { select: { nom: true } },
            },
          },
        },
        orderBy: { name: "asc" },
      });
    } catch (e) {
      console.warn("clients_client region relation not available, fallback to name only");
      superGrossistes = await prisma.clients_client.findMany({
        where: { supergro: true },
        select: { id: true, name: true },
        orderBy: { name: "asc" },
      });
    }

    const toRegion = (wilaya, commune) => {
      const w = wilaya || "";
      const c = commune || "";
      const label = [w, c].filter(Boolean).join(" / ");
      return label || null;
    };

    return res.status(200).json({
      produits: produits.map((p) => ({ id: p.id, label: p.nom })),

      pharmacies: pharmacies.map((c) => {
        const wilaya = c.regions_commune?.regions_wilaya?.nom ?? null;
        const commune = c.regions_commune?.nom ?? null;
        return {
          id: c.id,
          label: c.nom,
          wilaya,
          commune,
          regionLabel: toRegion(wilaya, commune),
        };
      }),

      grossistes: grossistes.map((c) => {
        const wilaya = c.regions_commune?.regions_wilaya?.nom ?? null;
        const commune = c.regions_commune?.nom ?? null;
        return {
          id: c.id,
          label: c.nom,
          wilaya,
          commune,
          regionLabel: toRegion(wilaya, commune),
        };
      }),

      superGrossistes: superGrossistes.map((c) => {
        const wilaya = c.regions_commune?.regions_wilaya?.nom ?? null;
        const commune = c.regions_commune?.nom ?? null;
        return {
          id: c.id,
          label: c.name,
          wilaya,
          commune,
          regionLabel: toRegion(wilaya, commune),
        };
      }),
    });
  } catch (e) {
    console.error("Erreur getBonCommandeReferentiels:", e);
    return res.status(500).json({ error: "Erreur serveur" });
  }
};



/**
 * Scope:
 * - Countrymanager OR superuser: all
 * - Superviseur: self + direct underusers
 * - Commercial: self only
 */
// ✅ FIX getScope (spread correct)
async function getScope(req) {
  const ru = await getRequestUser(req);
  if (!ru) return null;

  if (ru.isSuperuser || ru.rolee === "Countrymanager") {
    return { ...ru, canSeeAll: true, allowedUserIds: null };
  }

  if (ru.rolee === "Superviseur") {
    const under = await getDirectUnderUserIds(ru.profileId);
    const allowedUserIds = Array.from(new Set([ru.userId, ...under]));
    return { ...ru, canSeeAll: false, allowedUserIds };
  }

  return { ...ru, canSeeAll: false, allowedUserIds: [ru.userId] };
}


function clampInt(v, def, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

function formatYMD(date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);

  const y = parts.find((p) => p.type === "year")?.value;
  const m = parts.find((p) => p.type === "month")?.value;
  const d = parts.find((p) => p.type === "day")?.value;

  return `${y}-${m}-${d}`;
}

function formatHM(date) {
  return new Intl.DateTimeFormat("fr-FR", {
    timeZone: TZ,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

/**
 * Interprets YYYY-MM-DD as a local day in Africa/Algiers.
 * Algeria is UTC+1 in practice; this keeps filtering consistent with displayed dates.
 * If you ever need DST-safe behavior, switch to luxon (DateTime.fromISO(..., { zone: TZ })).
 */
function startOfDayInAlgiers(ymd) {
  return new Date(`${ymd}T00:00:00+01:00`);
}
function startOfNextDayInAlgiers(ymd) {
  const d = new Date(`${ymd}T00:00:00+01:00`);
  d.setDate(d.getDate() + 1);
  return d;
}

/**
 * GET /scope-users?q=&limit=
 * Countrymanager dropdown should NOT show all auth_user.
 * Only: active + staff + has userprofile.
 */
const getBonsCommandeScopeUsers = async (req, res) => {
  try {
    const scope = await getScope(req);
    if (!scope) return res.status(401).json({ error: "Non authentifié" });

    const q = String(req.query.q || "").trim();
    const limit = clampInt(req.query.limit, 50, 1, 200);

    // ✅ Only users that have an accounts_userprofile (and within scope if not canSeeAll)
    const profileUserIds = await getScopedProfileUserIds(scope);

    // If nothing eligible, return empty
    if (profileUserIds.length === 0) return res.status(200).json([]);

    // ✅ Base constraints requested:
    // - auth_user.is_active = true
    // - auth_user.is_staff = true
    // - AND has profile (via id IN profileUserIds)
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
    console.error("Erreur scope users bons commande:", e);
    return res
      .status(500)
      .json({ error: "Échec de la récupération des utilisateurs." });
  }
};


/**
 * GET /list
 * Supports pagination: limit + cursor (id-based)
 */
const getBonsCommandeList = async (req, res) => {
  try {
    const scope = await getScope(req);
    if (!scope) return res.status(401).json({ error: "Non authentifié" });

    const startDate = req.query.startDate ? String(req.query.startDate) : null;
    const endDate = req.query.endDate ? String(req.query.endDate) : null;

    const selectedUserIdRaw = req.query.selectedUserId;
    const selectedUserId = selectedUserIdRaw ? Number(selectedUserIdRaw) : 0;

    const statusRaw = req.query.status ? String(req.query.status) : "";
    const status = statusRaw && statusRaw !== "all" ? statusRaw : null;

    const limit = clampInt(req.query.limit, 10, 1, 50);
    const cursor = req.query.cursor ? Number(req.query.cursor) : null;

    const and = [];

    // Enforce scope
    if (!scope.canSeeAll) {
      and.push({ user_id: { in: scope.allowedUserIds } });
    }

    // Optional user filter (0 or missing = Tous)
    if (selectedUserId && selectedUserId > 0) {
      if (!scope.canSeeAll && !scope.allowedUserIds.includes(selectedUserId)) {
        return res.status(403).json({ error: "Accès refusé (utilisateur hors périmètre)" });
      }
      and.push({ user_id: selectedUserId });
    }

    // Date filter (accept partial)
    if (startDate) {
      and.push({ added: { gte: startOfDayInAlgiers(startDate) } });
    }
    if (endDate) {
      and.push({ added: { lt: startOfNextDayInAlgiers(endDate) } });
    }

    // Status filter
    if (status) {
      and.push({ status });
    }

    // Infinite scroll pagination (id < cursor)
    if (cursor && Number.isFinite(cursor)) {
      and.push({ id: { lt: cursor } });
    }

    const where = and.length ? { AND: and } : {};

    const rows = await prisma.orders_order.findMany({
      where,
      select: {
        id: true,
        added: true,
        status: true,
        observation: true,
        user_id: true,
        flag: true,
        medecins_medecin_orders_order_pharmacy_idTomedecins_medecin: { select: { nom: true } },
        medecins_medecin_orders_order_gros_idTomedecins_medecin: { select: { nom: true } },
        clients_client: { select: { name: true } },
        orders_orderitem: {
          select: {
            qtt: true,
            produits_produit: { select: { nom: true } },
          },
        },
        auth_user_orders_order_user_idToauth_user: {
          select: { first_name: true, last_name: true },
        },
      },
      orderBy: { id: "desc" }, // stable for cursor paging
      take: limit,
    });

    const items = rows.map((bon) => {
      const clientName =
        bon.medecins_medecin_orders_order_pharmacy_idTomedecins_medecin?.nom ||
        bon.medecins_medecin_orders_order_gros_idTomedecins_medecin?.nom ||
        bon.clients_client?.name ||
        "Client Inconnu";

      const clientType = bon.medecins_medecin_orders_order_pharmacy_idTomedecins_medecin
        ? "Pharmacie"
        : bon.medecins_medecin_orders_order_gros_idTomedecins_medecin
          ? "Grossiste"
          : bon.clients_client
            ? "Super Grossiste"
            : "Inconnu";

      const produits = bon.orders_orderitem.map(
        (item) => `${item.produits_produit.nom} (${item.qtt})`
      );

      const delegueName = `${bon.auth_user_orders_order_user_idToauth_user.first_name || ""} ${bon.auth_user_orders_order_user_idToauth_user.last_name || ""}`.trim();

      return {
        id: bon.id,
        delegue: delegueName || `User #${bon.user_id}`,
        dateAjout: formatYMD(bon.added),
        heureAjout: formatHM(bon.added),
        status: bon.status,
        clientType,
        clientName,
        produits: produits.join(", "),
        observation: bon.observation,
        flag: bon.flag,
      };
    });

    const nextCursor =
      items.length === limit ? items[items.length - 1].id : null;

    // Backward compatible:
    // - if client uses pagination params -> object
    // - otherwise -> array
    const wantsPaged = "limit" in req.query || "cursor" in req.query;

    return res.status(200).json(
      wantsPaged ? { items, nextCursor } : items
    );
  } catch (error) {
    console.error("Erreur lors de la récupération des bons de commande:", error);
    return res.status(500).json({ error: "Échec de la récupération des bons de commande." });
  }
};

const getBonCommandeDetails = async (req, res) => {

  const id = Number(req.params.id);
if (!Number.isInteger(id) || id <= 0) {
  return res.status(400).json({ error: "ID bon de commande invalide." });
}

  try {
    const bonId = parseInt(req.params.id, 10);

    const scope = await getScope(req);
    if (!scope) return res.status(401).json({ error: "Non authentifié" });

    const where = scope.canSeeAll
      ? { id: bonId }
      : { id: bonId, user_id: { in: scope.allowedUserIds } };

    const bonDetails = await prisma.orders_order.findFirst({
      where,
      select: {
        id: true,
        added: true,
        status: true,
        observation: true,
        medecins_medecin_orders_order_pharmacy_idTomedecins_medecin: {
          select: { nom: true, adresse: true },
        },
        medecins_medecin_orders_order_gros_idTomedecins_medecin: {
          select: { nom: true, adresse: true },
        },
        clients_client: { select: { name: true, supergro: true } },
        auth_user_orders_order_user_idToauth_user: {
          select: { first_name: true, last_name: true },
        },
        orders_orderitem: {
          select: {
            qtt: true,
            produits_produit: { select: { nom: true, price: true } },
          },
        },
      },
    });

    if (!bonDetails) {
      return res
        .status(404)
        .json({ error: "Bon de commande non trouvé (ou hors périmètre)." });
    }

    return res.status(200).json(bonDetails);
  } catch (error) {
    console.error("Erreur lors de la récupération des détails:", error);
    return res.status(500).json({ error: "Échec de la récupération des détails du bon de commande." });
  }
};

const ALLOWED_STATUS = ["initial", "confirme", "en cours", "traite"];

const patchBonCommandeStatus = async (req, res) => {
  try {
    const scope = await getScope(req);
    if (!scope) return res.status(401).json({ error: "Non authentifié" });

    // Autoriser uniquement Superviseur/Countrymanager/superuser
    if (!(scope.isSuperuser || scope.rolee === "Countrymanager" || scope.rolee === "Superviseur")) {
      return res.status(403).json({ error: "Accès refusé" });
    }

    const bonId = Number(req.params.id);
    const nextStatus = String(req.body?.status || "").trim();

    if (!ALLOWED_STATUS.includes(nextStatus)) {
      return res.status(400).json({ error: "Statut invalide" });
    }

    // Vérifier que le bon est dans le périmètre
    const where = scope.canSeeAll
      ? { id: bonId }
      : { id: bonId, user_id: { in: scope.allowedUserIds } };

    const existing = await prisma.orders_order.findFirst({
      where,
      select: { id: true, status: true },
    });

    if (!existing) {
      return res.status(404).json({ error: "Bon introuvable (ou hors périmètre)" });
    }

    // Enforcer: progression uniquement (pas de retour arrière)
    const curIdx = ALLOWED_STATUS.indexOf(existing.status);
    const nxtIdx = ALLOWED_STATUS.indexOf(nextStatus);
    if (curIdx === -1 || nxtIdx !== curIdx + 1) {
      return res.status(400).json({ error: "Transition de statut non autorisée" });
    }

    const updated = await prisma.orders_order.update({
      where: { id: bonId },
      data: { status: nextStatus },
      select: { id: true, status: true },
    });

    return res.status(200).json(updated);
  } catch (e) {
    console.error("Erreur patchBonCommandeStatus:", e);
    return res.status(500).json({ error: "Erreur serveur" });
  }
};


/**
 * POST /api/bons-commande
 * Body expects:
 * - image (string) REQUIRED (stored in orders_order.image)
 * - observation (string) OPTIONAL
 * - ONE of these combos:
 *   A) pharmacy_id + gros_id
 *   B) gros_id + super_gros_id
 *   C) only super_gros_id
 * - items: array of { produit_id, qtt }  (at least one qtt > 0)
 */
const createBonCommande = async (req, res) => {
  try {
    const ru = await getRequestUser(req);
    if (!ru?.userId) return res.status(401).json({ error: "Non authentifié" });

    // --- image ---
    const image = String(req.orderPhoto?.image ?? req.body?.image ?? "").trim();

    if (!image) {
      return res.status(400).json({ error: "Image requise (champ 'image')." });
    }

    // IMPORTANT: DB column is VarChar(100). A full https URL often exceeds 100 chars.
    if (image.length > 100) {
      return res.status(400).json({
        error:
          "Image trop longue (max 100 caractères). Stocke plutôt un chemin court (ex: 'uploads/orders/xx.jpg') ou élargis la colonne.",
      });
    }

    // --- client ids (3 valid combos only) ---
    const pharmacyId = toPositiveIntOrNull(req.body?.pharmacy_id ?? req.body?.pharmacyId);
    const grosId = toPositiveIntOrNull(req.body?.gros_id ?? req.body?.grosId);

    const rawSuper =
      req.body?.super_gros_id ??
      req.body?.superGrosId ??
      req.body?.super_gro_id; // tolerate typo
    const superGrosId = toPositiveBigIntOrNull(rawSuper);

    if (Number.isNaN(pharmacyId)) {
      return res.status(400).json({ error: "pharmacy_id invalide." });
    }
    if (Number.isNaN(grosId)) {
      return res.status(400).json({ error: "gros_id invalide." });
    }
    if (rawSuper !== undefined && rawSuper !== null && rawSuper !== "" && superGrosId === undefined) {
      return res.status(400).json({ error: "super_gros_id invalide." });
    }

    const hasP = !!pharmacyId;
    const hasG = !!grosId;
    const hasS = !!superGrosId;

    // Enforce ONLY these 3 combos:
    const isComboA = hasP && hasG && !hasS;       // pharmacy + gros
    const isComboB = !hasP && hasG && hasS;       // gros + super_gros
    const isComboC = !hasP && !hasG && hasS;      // only super_gros

    if (!(isComboA || isComboB || isComboC)) {
      return res.status(400).json({
        error:
          "Combinaison client invalide. Autorisé: (pharmacy_id+gros_id) OU (gros_id+super_gros_id) OU (super_gros_id seul). Refusé: pharmacy seul, gros seul, pharmacy+super, ou les 3 ensemble.",
      });
    }

    const from_company = isComboC ? true : false;

    // --- items ---

    let itemsRaw = req.body?.items ?? req.body?.orderItems ?? req.body?.produits ?? [];
if (typeof itemsRaw === "string") {
  try {
    itemsRaw = JSON.parse(itemsRaw);
  } catch {
    return res.status(400).json({ error: "items JSON invalide." });
  }
}


    // Normalize + validate, keep only qtt > 0, and dedupe produit_id by summing qtt
    const map = new Map(); // produit_id -> qtt
    for (const it of itemsRaw) {
      const pid = toPositiveIntOrNull(it?.produit_id ?? it?.produitId);
      if (!pid) continue;
      if (Number.isNaN(pid)) {
        return res.status(400).json({ error: "produit_id invalide dans items." });
      }

      const q = Number(it?.qtt ?? it?.quantity ?? 0);
      if (!Number.isFinite(q) || !Number.isInteger(q)) {
        return res.status(400).json({ error: "qtt doit être un entier." });
      }
      if (q < 0) {
        return res.status(400).json({ error: "qtt ne peut pas être négatif." });
      }
      if (q === 0) continue;

      map.set(pid, (map.get(pid) || 0) + q);
    }

    const items = Array.from(map.entries()).map(([produit_id, qtt]) => ({ produit_id, qtt }));

    if (items.length === 0) {
      return res.status(400).json({
        error: "Au moins un produit avec qtt > 0 est requis.",
      });
    }

    // Ensure product ids exist (avoid FK crash, return clean 400)
    const ids = items.map((x) => x.produit_id);
    const existing = await prisma.produits_produit.findMany({
      where: { id: { in: ids } },
      select: { id: true },
    });
    if (existing.length !== ids.length) {
      const existingSet = new Set(existing.map((x) => x.id));
      const missing = ids.filter((id) => !existingSet.has(id));
      return res.status(400).json({
        error: `Produit(s) introuvable(s): ${missing.join(", ")}`,
      });
    }

    // --- observation (optional, but DB field is required) ---
    const observation = String(req.body?.observation ?? "").trim();

    const now = new Date();

    // Create order + items atomically
    const created = await prisma.orders_order.create({
      data: {
        added: now,
        observation: observation || "",

        user_id: ru.userId,
        status: "initial",
        done_date: now,

        flag: false,
        infos: null,

        tracking: {},

        gros_id: grosId,
        pharmacy_id: pharmacyId,
        super_gros_id: superGrosId ?? null,

        bl: null,
        from_company,
        image,

        touser_id: null,
        transfer_date: null,
        attente: false,
        cause: null,

        orders_orderitem: {
          create: items.map((x) => ({
            qtt: x.qtt,
            produit_id: x.produit_id,
          })),
        },
      },
      select: {
        id: true,
        added: true,
        status: true,
      },
    });

    return res.status(201).json({
      id: created.id,
      status: created.status,
      added: created.added,
    });
  } catch (e) {
    console.error("Erreur createBonCommande:", e);
    return res.status(500).json({ error: "Erreur serveur" });
  }
};

module.exports = {
  getBonsCommandeList,
  getBonCommandeDetails,
  getBonsCommandeScopeUsers,
  patchBonCommandeStatus,
  createBonCommande,
  getBonCommandeReferentiels,
};

