// plansController.js
// Logique Prisma intégrée dans le contrôleur (CommonJS)

const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();

/**
 * Helpers
 */

async function getMedecinCoordsMap(medecinIds) {
  if (!Array.isArray(medecinIds) || medecinIds.length === 0) return new Map();

  // Candidate column names (you can extend later without breaking code)
  const latCandidates = ["latitude", "lat", "gps_lat", "location_lat", "x"];
  const lngCandidates = [
    "longitude",
    "lng",
    "lon",
    "long",
    "log", // in case your DB actually uses "log"
    "gps_lng",
    "gps_long",
    "location_lng",
    "location_long",
    "y",
  ];

  const colsRows = await prisma.$queryRawUnsafe(
    `SELECT column_name
     FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'medecins_medecin'`
  );

  const cols = Array.isArray(colsRows)
    ? colsRows.map((r) => String(r.column_name))
    : [];

  const pick = (cands) => cands.find((c) => cols.includes(c)) ?? null;

  const latCol = pick(latCandidates);
  const lngCol = pick(lngCandidates);

  if (!latCol || !lngCol) return new Map();

  // Safety: allow only safe SQL identifiers
  const identOk = (s) => /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(s);
  if (!identOk(latCol) || !identOk(lngCol)) return new Map();

  const sql = `SELECT id, ${latCol} AS lat_raw, ${lngCol} AS lng_raw
               FROM medecins_medecin
               WHERE id = ANY($1::int[])`;

  const rows = await prisma.$queryRawUnsafe(sql, medecinIds);

  const toFloat = (v) => {
    if (v === null || v === undefined) return null;
    const s = String(v).trim().replace(",", ".");
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  };

  const map = new Map();
  if (Array.isArray(rows)) {
    for (const r of rows) {
      const id = toInt(r.id);
      if (!id) continue;

      const lat = toFloat(r.lat_raw);
      const lng = toFloat(r.lng_raw);

      map.set(id, { lat, lng });
    }
  }

  return map;
}


function normalizeRole(role) {
  return String(role ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, ""); // "Country manager" -> "countrymanager"
}

function toInt(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function isDateOnlyString(s) {
  return typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s.trim());
}

/**
 * Parse either:
 * - "YYYY-MM-DD" (date only, parsed in server local time)
 * - ISO string (new Date())
 */
function parseDateParam(raw) {
  if (!raw) return null;

  const s = String(raw).trim();
  if (!s) return null;

  if (isDateOnlyString(s)) {
    const [yy, mm, dd] = s.split("-").map((x) => Number(x));
    if (!yy || !mm || !dd) return null;
    const d = new Date(yy, mm - 1, dd, 0, 0, 0, 0);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

function startOfDay(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

function endOfDay(d) {
  const x = new Date(d);
  x.setHours(23, 59, 59, 999);
  return x;
}

function toYMD(d) {
  const yy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function startOfMonth(d) {
  return new Date(d.getFullYear(), d.getMonth(), 1, 0, 0, 0, 0);
}

function startOfYear(d) {
  return new Date(d.getFullYear(), 0, 1, 0, 0, 0, 0);
}

/**
 * Segment helper (flexible):
 * If specialite is pharmacie/grossiste/superGros => "commercial"
 * Everything else => "medical"
 * Not case/space/underscore/hyphen sensitive.
 */
function normalizeKey(v) {
  return String(v ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "") // remove accents if any
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, ""); // remove spaces/_/-
}

function segmentOfSpecialite(specialite) {
  const s = normalizeKey(specialite);

  if (!s) return "medical";

  // Accept common variants, including misspelling "parmacie"
  if (
    s.includes("pharmacie") ||
    s.includes("parmacie") ||
    s.includes("grossiste") ||
    s.includes("supergros")
  ) {
    return "commercial";
  }

  return "medical";
}

/**
 * SQL helper for totals/visited queries
 * (same normalization logic: lower + remove spaces/_/-)
 */
function sqlNormSpecialite(colSql) {
  return `regexp_replace(lower(coalesce(${colSql},'')), '[[:space:]_-]+', '', 'g')`;
}

function sqlIsCommercial(colSql = "m.specialite") {
  const n = sqlNormSpecialite(colSql);
  return `(${n} LIKE '%pharmacie%' OR ${n} LIKE '%parmacie%' OR ${n} LIKE '%grossiste%' OR ${n} LIKE '%supergros%')`;
}


function safeBigInt(v) {
  if (typeof v === "bigint") return v.toString();
  return v;
}

function safeRowBigInts(obj) {
  if (!obj || typeof obj !== "object") return obj;
  const out = Array.isArray(obj) ? [] : {};
  for (const k of Object.keys(obj)) {
    const val = obj[k];
    if (typeof val === "bigint") out[k] = val.toString();
    else if (val && typeof val === "object") out[k] = safeRowBigInts(val);
    else out[k] = val;
  }
  return out;
}

// Fonction utilitaire pour obtenir les dates de début et de fin du mois
const getMonthRange = (month, year) => {
  const date =
    month !== undefined && year !== undefined
      ? new Date(year, month - 1, 1)
      : new Date();

  const startOfMonth = new Date(date.getFullYear(), date.getMonth(), 1);
  const endOfMonth = new Date(date.getFullYear(), date.getMonth() + 1, 0, 23, 59, 59, 999);

  return { startOfMonth, endOfMonth };
};

/**
 * Robust user context extraction:
 * - expects req.user.id
 * - role can be on req.user.role / req.user.rolee, otherwise read from accounts_userprofile.rolee
 */
async function getRequestUserContext(req) {
  const id =
    toInt(req.user?.id) ??
    toInt(req.user?.userId) ??
    toInt(req.user?.sub);

  const is_superuser = Boolean(req.user?.is_superuser ?? req.user?.isSuperuser);

  let role = req.user?.role ?? req.user?.rolee ?? null;

  if (!role && id) {
    const profileModel =
      prisma.accounts_userprofile ||
      prisma.accounts_userProfile ||
      prisma.accounts_user_profile;

    // 1) Prisma model path
    if (profileModel?.findFirst) {
      try {
        const prof = await profileModel.findFirst({
          where: { user_id: id },
          select: { rolee: true },
        });
        role = prof?.rolee ?? null;
      } catch {}
    }

    // 2) Guaranteed raw SQL fallback
    if (!role) {
      try {
        const rows = await prisma.$queryRawUnsafe(
          `SELECT rolee FROM accounts_userprofile WHERE user_id = $1 LIMIT 1`,
          id
        );
        role = Array.isArray(rows) ? rows[0]?.rolee ?? null : null;
      } catch {}
    }
  }

  return { id, is_superuser, role };
}


/**
 * Underusers (Superviseur -> Commercials under him)
 */

async function getUnderUserIds(superviseurUserId) {
  if (!superviseurUserId) return [];

  // 1) Get superviseur profile id
  const profile = await prisma.accounts_userprofile.findUnique({
    where: { user_id: superviseurUserId },
    select: { id: true },
  });
  if (!profile) return [];

  // 2) Read underusers from the M2M table (this returns auth_user.id)
  const rows = await prisma.accounts_userprofile_usersunder.findMany({
    where: { userprofile_id: profile.id },
    select: { user_id: true },
  });

  return Array.from(
    new Set(
      rows
        .map((r) => Number(r.user_id))
        .filter((n) => Number.isFinite(n))
    )
  );
}



/**
 * Compute allowed scope user IDs:
 * - Superuser => null (means ALL)
 * - Countrymanager => null (ALL)
 * - Superviseur => [self + underusers]
 * - Commercial/other => [self]
 */
async function getAllowedUserIds(req) {
  const { id, is_superuser, role } = await getRequestUserContext(req);
  if (!id) return { meId: null, role: role ?? null, allowedUserIds: [] };

  const r = normalizeRole(role);

  // Superuser OR Countrymanager => ALL
  if (is_superuser) return { meId: id, role: role ?? "superuser", allowedUserIds: null };
  if (r === "countrymanager") return { meId: id, role, allowedUserIds: null };

  // Superviseur => self + underusers
  if (r === "superviseur") {
    const under = await getUnderUserIds(id);
    const uniq = Array.from(new Set([id, ...under]));
    return { meId: id, role, allowedUserIds: uniq };
  }

  // Commercial/other => self only
  return { meId: id, role: role ?? "commercial", allowedUserIds: [id] };
}

async function listActiveUsersWithProfile(allowedUserIds /* null | int[] */) {
  // Normalize & short-circuit
  if (Array.isArray(allowedUserIds)) {
    const ids = allowedUserIds.map(toInt).filter(Boolean);
    if (!ids.length) return [];
    allowedUserIds = ids;
  }

  // Join accounts_userprofile ensures "has a profile"
  // u.is_active ensures "active"
  const baseSql = `
    SELECT DISTINCT
      u.id,
      u.first_name,
      u.last_name,
      u.username
    FROM auth_user u
    JOIN accounts_userprofile p ON p.user_id = u.id
    WHERE u.is_active = true
  `;

  const orderSql = `
    ORDER BY
      u.last_name ASC NULLS LAST,
      u.first_name ASC NULLS LAST,
      u.username ASC NULLS LAST
  `;

  let rows = [];
  if (allowedUserIds === null) {
    rows = await prisma.$queryRawUnsafe(baseSql + orderSql);
  } else {
    rows = await prisma.$queryRawUnsafe(
      baseSql + ` AND u.id = ANY($1::int[]) ` + orderSql,
      allowedUserIds
    );
  }

  return (Array.isArray(rows) ? rows : []).map((r) => ({
    id: Number(r.id),
    first_name: r.first_name ?? "",
    last_name: r.last_name ?? "",
    username: r.username ?? "",
  }));
}



/**
 * GET /api/plans/scope-users
 */
const fetchScopeUsers = async (req, res) => {
  try {
    const { meId, allowedUserIds } = await getAllowedUserIds(req);
    if (!meId) return res.status(401).json({ message: "Non authentifié." });

    const baseSql = `
      SELECT DISTINCT
        u.id,
        u.first_name,
        u.last_name,
        u.username
      FROM auth_user u
      JOIN accounts_userprofile p ON p.user_id = u.id
      WHERE u.is_active = true
    `;

    const orderSql = `
      ORDER BY
        u.last_name ASC NULLS LAST,
        u.first_name ASC NULLS LAST,
        u.username ASC NULLS LAST
    `;

    let users;
    if (allowedUserIds === null) {
      users = await prisma.$queryRawUnsafe(baseSql + orderSql);
    } else {
      const ids = allowedUserIds.map(Number).filter(Number.isFinite);
      users = ids.length
        ? await prisma.$queryRawUnsafe(baseSql + ` AND u.id = ANY($1::int[]) ` + orderSql, ids)
        : [];
    }

    res.status(200).json({ meId, users });

  } catch (error) {
    console.error("Erreur lors de la récupération des scope-users plans:", error);
    res.status(500).json({ message: "Erreur interne du serveur (scope-users)." });
  }
};


/**
 * GET /api/plans/list
 */
const fetchPlansList = async (req, res) => {
  try {
    const { month, year, start, end, startDate, endDate, userId } = req.query;

    const { meId, allowedUserIds } = await getAllowedUserIds(req);
    if (!meId) return res.status(401).json({ message: "Non authentifié." });

    const requestedUserId = toInt(userId);

    const where = {};

    const startRaw = start ?? startDate;
    const endRaw = end ?? endDate;

    const dStart = parseDateParam(startRaw);
    const dEnd = parseDateParam(endRaw);

    if (dStart && dEnd && dStart.getTime() > dEnd.getTime()) {
      return res.status(400).json({ message: "Dates invalides: start > end." });
    }

    if (dStart || dEnd) {
      where.day = {};
      if (dStart) where.day.gte = dStart;
      if (dEnd) where.day.lte = endOfDay(dEnd);
    } else if (month && year) {
      const { startOfMonth, endOfMonth } = getMonthRange(parseInt(month), parseInt(year));
      where.day = { gte: startOfMonth, lte: endOfMonth };
    } else if (year && !month) {
      const y = parseInt(year);
      if (Number.isFinite(y)) {
        const startOfYear = new Date(y, 0, 1, 0, 0, 0, 0);
        const endOfYear = new Date(y, 11, 31, 23, 59, 59, 999);
        where.day = { gte: startOfYear, lte: endOfYear };
      }
    }

    if (requestedUserId) {
      if (allowedUserIds !== null && !allowedUserIds.includes(requestedUserId)) {
        return res.status(403).json({ message: "Accès refusé (hors scope)." });
      }
      where.user_id = requestedUserId;
    } else {
  // Default behavior:
  // - countrymanager/superuser (allowedUserIds === null) => no user filter (all)
  // - superviseur => self + underusers
  // - commercial => self
  if (allowedUserIds !== null) {
    where.user_id = { in: allowedUserIds };
  }
}

    const plans = await prisma.plans_plan.findMany({
      where,
      include: {
        auth_user_plans_plan_user_idToauth_user: {
          select: { last_name: true, first_name: true, username: true },
        },
      },
      orderBy: { day: "desc" },
    });

    res.status(200).json(plans);
  } catch (error) {
    console.error("Erreur lors de la récupération de la liste des plans:", error);
    res.status(500).json({ message: "Erreur interne du serveur lors du listage des plans." });
  }
};

/**
 * GET /api/plans/day?date=YYYY-MM-DD&userId=123
 * WebApp-like payload for the mobile dashboard.
 *
 * Requirements implemented:
 * - Regions = plan communes (wilaya + communes)
 * - Totals = counts of medecins_medecin in those communes, split by specialite ("medical" vs "commercial")
 * - Visited = distinct visited clients YTD (year-to-date) by that user within those communes, split by segment
 *   (based on rapports_visite + rapports_rapport.added + rapports_rapport.user_id)
 * - Visites planned = plans_plan_clients list, enriched with regionLabel, lastVisit + lastBy
 * - Tasks = plan.plans_plantask (BigInt-safe serialization)
 */
const fetchPlanDay = async (req, res) => {
  try {
    const { date, day, userId } = req.query;

    const { meId, role, allowedUserIds } = await getAllowedUserIds(req);
const r = normalizeRole(role);
const canValidatePlan = r === "countrymanager" || r === "superviseur" || r === "superuser";

    if (!meId) return res.status(401).json({ message: "Non authentifié." });

    const requestedUserId = toInt(userId) ?? meId;

    if (allowedUserIds !== null && !allowedUserIds.includes(requestedUserId)) {
      return res.status(403).json({ message: "Accès refusé (hors scope)." });
    }

    const d0 = parseDateParam(date ?? day) ?? new Date();
    const dayStart = startOfDay(d0);
    const dayEnd = endOfDay(d0);

    // user header
    const user = await prisma.auth_user.findUnique({
      where: { id: requestedUserId },
      select: { id: true, username: true, first_name: true, last_name: true },
    });

    // Find the plan for that user + day
    const plan = await prisma.plans_plan.findFirst({
      where: {
        user_id: requestedUserId,
        day: { gte: dayStart, lte: dayEnd },
      },
      include: {
        plans_plantask: true,
      },
      orderBy: { day: "desc" },
    });

    if (!plan) {
      return res.status(200).json({
  day: toYMD(dayStart),
  user,
  permissions: { canValidatePlan },
  plan: null,
  regions: [],
  visites: [],
  tasks: [],
});

    }

    const planId = plan.id; // BigInt
    const planIdOut = safeBigInt(planId);

    // --- Regions to visit: from plan communes ---
    const planCommunes = await prisma.plans_plan_communes.findMany({
      where: { plan_id: planId },
      include: {
        regions_commune: {
          select: {
            id: true,
            nom: true,
            wilaya_id: true,
            regions_wilaya: { select: { id: true, nom: true } },
          },
        },
      },
    });

    const communeRows = (planCommunes || [])
      .map((x) => x.regions_commune)
      .filter(Boolean);

    const communeIds = Array.from(
      new Set(communeRows.map((c) => toInt(c.id)).filter(Boolean))
    );

    // Group communes by wilaya
    const wilayaGroups = new Map(); // wilayaId -> { wilayaId, wilayaName, communes[] }
    for (const c of communeRows) {
      const wid = toInt(c.wilaya_id) ?? toInt(c.regions_wilaya?.id);
      const wname = c.regions_wilaya?.nom ?? null;
      if (!wid) continue;

      if (!wilayaGroups.has(wid)) {
        wilayaGroups.set(wid, {
          wilayaId: wid,
          wilayaName: wname || "—",
          communes: [],
        });
      }
      wilayaGroups.get(wid).communes.push({
        id: c.id,
        nom: c.nom,
        label: `${wname || "—"} ${c.nom || ""}`.trim(),
      });
    }

    // --- Planned clients from plans_plan_clients (plan ↔ medecin) ---
    const links = await prisma.plans_plan_clients.findMany({
      where: { plan_id: planId },
      select: { medecin_id: true },
    });

    const medecinIds = Array.from(
      new Set((links || []).map((x) => toInt(x.medecin_id)).filter(Boolean))
    );

    // Fetch planned medecins/pharmacies + commune + wilaya
    const medecins = medecinIds.length
      ? await prisma.medecins_medecin.findMany({
          where: { id: { in: medecinIds } },
          select: {
            id: true,
            nom: true,
            telephone: true,
            classification: true,
            specialite: true, // holds "medical"|"commercial"
            commune_id: true,
            regions_commune: {
              select: {
                id: true,
                nom: true,
                wilaya_id: true,
                regions_wilaya: { select: { id: true, nom: true } },
              },
            },
          },
        })
      : [];

      const coordsByMedecinId = await getMedecinCoordsMap(medecinIds);


    // --- last visit per medecin from rapports_visite + rapports_rapport ---
    const lastVisitMap = new Map(); // medecin_id -> { date: Date, by: string }

    if (medecinIds.length) {
      try {
        const sql = `
          SELECT DISTINCT ON (rv.medecin_id)
            rv.medecin_id,
            r.added AS last_date,
            u.username AS last_by
          FROM rapports_visite rv
          JOIN rapports_rapport r ON r.id = rv.rapport_id
          JOIN auth_user u ON u.id = r.user_id
          WHERE rv.medecin_id = ANY($1::int[])
          ORDER BY rv.medecin_id, r.added DESC, r.id DESC
        `;
        const rows = await prisma.$queryRawUnsafe(sql, medecinIds);
        if (Array.isArray(rows)) {
          for (const r of rows) {
            const mid = toInt(r.medecin_id);
            const ld = r.last_date ? new Date(r.last_date) : null;
            const by = r.last_by ? String(r.last_by) : null;
            if (mid && ld && !Number.isNaN(ld.getTime())) {
              lastVisitMap.set(mid, { date: ld, by: by || null });
            }
          }
        }
      } catch (e) {
        // Keep lastVisit empty if query fails
        console.error("lastVisit query failed:", e?.message || e);
      }
    }

    // Build visites payload
    const visites = medecins
      .map((m) => {
        const c = m.regions_commune;
        const w = c?.regions_wilaya;

        const wilayaName = w?.nom || "—";
        const communeName = c?.nom || "—";
        const regionLabel = `${wilayaName} ${communeName}`.trim();

        const last = lastVisitMap.get(m.id);

        const coords = coordsByMedecinId.get(m.id) || null;

return {
  medecin_id: m.id,
  nom: m.nom,

  // segment derived from specialite label (flexible)
  segment: segmentOfSpecialite(m.specialite),

  telephone: m.telephone,
  classification: m.classification,

  // Coordinates for map (mobile can use lat/lng OR latitude/longitude)
  lat: coords?.lat ?? null,
  lng: coords?.lng ?? null,
  latitude: coords?.lat ?? null,
  longitude: coords?.lng ?? null,

  wilaya: { id: w?.id ?? null, nom: wilayaName },
  commune: { id: c?.id ?? null, nom: communeName },
  regionLabel: regionLabel || "—",

  lastVisit: last?.date ? toYMD(last.date) : null,
  lastBy: last?.by ?? null,
};

      })
      .sort((a, b) => {
        const ra = (a.wilaya?.nom || "").localeCompare(b.wilaya?.nom || "");
        if (ra !== 0) return ra;
        return (a.nom || "").localeCompare(b.nom || "");
      });

    // --- Totals (in plan communes), grouped by wilaya ---
    const totalsByWilaya = new Map(); // wilayaId -> { medecins_total, commerciaux_total }

    if (communeIds.length) {
      try {
        const sql = `
          SELECT
            w.id AS wilaya_id,
           COUNT(*) FILTER (WHERE NOT (${sqlIsCommercial("m.specialite")})) AS medecins_total,
COUNT(*) FILTER (WHERE ${sqlIsCommercial("m.specialite")}) AS commerciaux_total

          FROM medecins_medecin m
          JOIN regions_commune c ON c.id = m.commune_id
          JOIN regions_wilaya w ON w.id = c.wilaya_id
          WHERE c.id = ANY($1::int[])
          GROUP BY w.id
        `;
        const rows = await prisma.$queryRawUnsafe(sql, communeIds);
        if (Array.isArray(rows)) {
          for (const r of rows) {
            const wid = toInt(r.wilaya_id);
            if (!wid) continue;
            totalsByWilaya.set(wid, {
              medecins_total: Number(r.medecins_total ?? 0),
              commerciaux_total: Number(r.commerciaux_total ?? 0),
            });
          }
        }
      } catch (e) {
        console.error("totalsByWilaya query failed:", e?.message || e);
      }
    }

    // --- Visited counts (YTD up to selected day), grouped by wilaya ---
    const visitedByWilaya = new Map(); // wilayaId -> { medecins_visited, commerciaux_visited }

    if (communeIds.length) {
      const from = startOfYear(dayStart);
      const to = dayEnd;

      try {
        const sql = `
          SELECT
            w.id AS wilaya_id,
            COUNT(DISTINCT CASE
  WHEN ${sqlIsCommercial("m.specialite")} THEN rv.medecin_id
  ELSE NULL
END) AS commerciaux_visited,
COUNT(DISTINCT CASE
  WHEN NOT (${sqlIsCommercial("m.specialite")}) THEN rv.medecin_id
  ELSE NULL
END) AS medecins_visited

          FROM rapports_visite rv
          JOIN rapports_rapport r ON r.id = rv.rapport_id
          JOIN medecins_medecin m ON m.id = rv.medecin_id
          JOIN regions_commune c ON c.id = m.commune_id
          JOIN regions_wilaya w ON w.id = c.wilaya_id
          WHERE r.user_id = $1
            AND r.added >= $2 AND r.added <= $3
            AND c.id = ANY($4::int[])
          GROUP BY w.id
        `;
        const rows = await prisma.$queryRawUnsafe(sql, requestedUserId, from, to, communeIds);
        if (Array.isArray(rows)) {
          for (const r of rows) {
            const wid = toInt(r.wilaya_id);
            if (!wid) continue;
            visitedByWilaya.set(wid, {
              medecins_visited: Number(r.medecins_visited ?? 0),
              commerciaux_visited: Number(r.commerciaux_visited ?? 0),
            });
          }
        }
      } catch (e) {
        console.error("visitedByWilaya query failed:", e?.message || e);
      }
    }

    // Build regions payload in the same order as plan communes
    const regions = Array.from(wilayaGroups.values()).map((g) => {
      const t = totalsByWilaya.get(g.wilayaId) || { medecins_total: 0, commerciaux_total: 0 };
      const v = visitedByWilaya.get(g.wilayaId) || { medecins_visited: 0, commerciaux_visited: 0 };

      return {
        wilayaId: g.wilayaId,
        wilayaName: g.wilayaName,
        communes: g.communes,

        medecinsVisitedYTD: v.medecins_visited,
        medecinsTotal: t.medecins_total,

        commerciauxVisitedYTD: v.commerciaux_visited,
        commerciauxTotal: t.commerciaux_total,
      };
    });

    // Tasks: BigInt-safe + ordered
    const tasks = Array.isArray(plan.plans_plantask)
      ? plan.plans_plantask
          .slice()
          .sort((a, b) => {
            const oa = a.order ?? 999999;
            const ob = b.order ?? 999999;
            if (oa !== ob) return oa - ob;
            const da = a.added ? new Date(a.added).getTime() : 0;
            const db = b.added ? new Date(b.added).getTime() : 0;
            return da - db;
          })
          .map((t) => safeRowBigInts(t))
      : [];

    res.status(200).json({
      day: toYMD(dayStart),
      user,
      permissions: { canValidatePlan },
      plan: {
  id: planIdOut,
  day: plan.day,
  user_id: plan.user_id,

  valid_commune: plan.valid_commune,
  valid_clients: plan.valid_clients,
  valid_tasks: plan.valid_tasks,

  commune_validation_date: plan.commune_validation_date,
  client_validation_date: plan.client_validation_date,
  tasks_validation_date: plan.tasks_validation_date,
},

      regions,
      visites,
      tasks,
    });
  } catch (error) {
    console.error("Erreur lors de la récupération du day view planning:", error);
    res.status(500).json({ message: "Erreur interne du serveur (planning day)." });
  }
};

/**
 * GET /api/plans/:id  (scope check kept)
 */
const fetchPlanDetails = async (req, res) => {
  try {
    const { id } = req.params;

    const { meId, allowedUserIds } = await getAllowedUserIds(req);
    if (!meId) return res.status(401).json({ message: "Non authentifié." });

    const plan = await prisma.plans_plan.findUnique({
      where: { id: BigInt(id) },
      include: {
        auth_user_plans_plan_user_idToauth_user: {
          select: { last_name: true, first_name: true, username: true },
        },
        plans_plantask: true,
        plans_plancomment: { orderBy: { added: "desc" } },
        auth_user_plans_plan_client_validation_user_idToauth_user: {
          select: { last_name: true, first_name: true },
        },
        auth_user_plans_plan_commune_validation_user_idToauth_user: {
          select: { last_name: true, first_name: true },
        },
        auth_user_plans_plan_tasks_validation_user_idToauth_user: {
          select: { last_name: true, first_name: true },
        },
      },
    });

    if (!plan) {
      return res.status(404).json({ message: `Plan avec l'ID ${id} non trouvé.` });
    }

    const planUserId = toInt(plan.user_id);
    if (allowedUserIds !== null && planUserId && !allowedUserIds.includes(planUserId)) {
      return res.status(403).json({ message: "Accès refusé (hors scope)." });
    }

    res.status(200).json(plan);
  } catch (error) {
    console.error(`Erreur lors de la récupération du plan ${req.params.id}:`, error);
    res.status(500).json({ message: "Erreur interne du serveur lors de la récupération des détails." });
  }
};

/**
 * POST /api/plans/validate/:id
 */


const validatePlanAction = async (req, res) => {
  try {
    const { id } = req.params;
    const { action, field } = req.body;
    const { meId, role, allowedUserIds } = await getAllowedUserIds(req);
if (!meId) return res.status(401).json({ message: "Non authentifié." });

const r = normalizeRole(role);
const canValidate = r === "countrymanager" || r === "superviseur" || r === "superuser";
if (!canValidate) {
  return res.status(403).json({ message: "Accès refusé: validation réservée au superviseur/country manager." });
}

// Also enforce scope: supervisor can only validate self + underusers
const planRow = await prisma.plans_plan.findUnique({
  where: { id: BigInt(req.params.id) },
  select: { user_id: true },
});
if (!planRow) return res.status(404).json({ message: "Plan introuvable." });

const planUserId = Number(planRow.user_id);
if (allowedUserIds !== null && !allowedUserIds.includes(planUserId)) {
  return res.status(403).json({ message: "Accès refusé (hors scope)." });
}


    if (
      !["validate", "reject"].includes(action) ||
      !["valid_clients", "valid_commune", "valid_tasks"].includes(field)
    ) {
      return res.status(400).json({ message: "Action ou champ de validation invalide." });
    }

    const newValue = action === "validate";

// IMPORTANT: adjust keys here to EXACTLY match your Prisma model columns
const FIELD_MAP = {
  valid_commune: { date: "commune_validation_date", user: "commune_validation_user_id" },
  valid_clients: { date: "client_validation_date",  user: "client_validation_user_id" }, // singular "client"
  valid_tasks:   { date: "tasks_validation_date",   user: "tasks_validation_user_id" },
};

const map = FIELD_MAP[field];
if (!map) {
  return res.status(400).json({ message: "Champ de validation invalide (mapping manquant)." });
}

const updateData = {
  [field]: newValue,
  [map.date]: new Date(),
  [map.user]: req.user ? req.user.id : null,
};


    const updatedPlan = await prisma.plans_plan.update({
      where: { id: BigInt(id) },
      data: updateData,
      include: {
        auth_user_plans_plan_user_idToauth_user: { select: { last_name: true, first_name: true, username: true } },
        plans_plantask: true,
      },
    });

    res.status(200).json({
      message: `Plan ${id} mis à jour : ${field} a été ${action === "validate" ? "Validé" : "Rejeté"}.`,
      plan: updatedPlan,
    });
  } catch (error) {
    console.error(`Erreur lors de l'action de validation/rejet sur le plan ${req.params.id}:`, error);
    res.status(500).json({ message: "Erreur interne du serveur lors de l'action de validation." });
  }
};

/**
 * GET /api/plans/communes?userId=123&wilayaId=16&mode=assigned|sectors
 * - mode=assigned  => communes where user has at least 1 assigned client (medecins_medecin_users)
 * - mode=sectors   => communes inside wilayas assigned to user's profile sectors (accounts_userprofile_sectors)
 * - wilayaId is optional; if provided, results are restricted to that wilaya
 */
const fetchCommunes = async (req, res) => {
  try {
    const { meId, allowedUserIds } = await getAllowedUserIds(req);
    if (!meId) return res.status(401).json({ message: "Non authentifié." });

    const requestedUserId = toInt(req.query.userId) ?? meId;

    // Scope enforcement
    if (allowedUserIds !== null && !allowedUserIds.includes(requestedUserId)) {
      return res.status(403).json({ message: "Accès refusé (hors scope)." });
    }

    const wilayaId = toInt(req.query.wilayaId); // optional
    const mode = String(req.query.mode ?? "assigned").trim().toLowerCase(); // "assigned" | "sectors"

    let communes = [];

    if (mode === "sectors") {
      // communes in wilayas assigned to the user's profile sectors
      const rows = await prisma.$queryRawUnsafe(
        `
        SELECT DISTINCT
          c.id,
          c.nom,
          c.wilaya_id,
          w.nom AS wilaya_nom
        FROM accounts_userprofile p
        JOIN accounts_userprofile_sectors s ON s.userprofile_id = p.id
        JOIN regions_commune c ON c.wilaya_id = s.wilaya_id
        JOIN regions_wilaya w ON w.id = c.wilaya_id
        WHERE p.user_id = $1
          AND ($2::int IS NULL OR c.wilaya_id = $2)
        ORDER BY c.wilaya_id ASC, c.nom ASC
        `,
        requestedUserId,
        wilayaId
      );

      communes = (Array.isArray(rows) ? rows : []).map((r) => ({
        id: Number(r.id),
        nom: r.nom ?? "",
        wilaya_id: Number(r.wilaya_id),
        regions_wilaya: { id: Number(r.wilaya_id), nom: r.wilaya_nom ?? "" },
      }));
    } else {
      // default = "assigned": communes where the user has at least 1 assigned client
      const rows = await prisma.$queryRawUnsafe(
        `
        SELECT DISTINCT
          c.id,
          c.nom,
          c.wilaya_id,
          w.nom AS wilaya_nom
        FROM medecins_medecin m
        JOIN medecins_medecin_users mu ON mu.medecin_id = m.id
        JOIN regions_commune c ON c.id = m.commune_id
        JOIN regions_wilaya w ON w.id = c.wilaya_id
        WHERE mu.user_id = $1
          AND ($2::int IS NULL OR c.wilaya_id = $2)
        ORDER BY c.wilaya_id ASC, c.nom ASC
        `,
        requestedUserId,
        wilayaId
      );

      communes = (Array.isArray(rows) ? rows : []).map((r) => ({
        id: Number(r.id),
        nom: r.nom ?? "",
        wilaya_id: Number(r.wilaya_id),
        regions_wilaya: { id: Number(r.wilaya_id), nom: r.wilaya_nom ?? "" },
      }));
    }

    const payload = communes.map((c) => {
      const w = c.regions_wilaya;
      const wilayaName = w?.nom ?? "—";
      const communeName = c.nom ?? "—";
      return {
        id: c.id,
        nom: communeName,
        wilaya_id: c.wilaya_id,
        wilaya: w ? { id: w.id, nom: wilayaName } : null,
        label: `${wilayaName} - ${communeName}`.trim(),
      };
    });

    return res.status(200).json({ communes: payload });
  } catch (error) {
    console.error("Erreur fetchCommunes:", error);
    return res.status(500).json({ message: "Erreur interne du serveur (communes)." });
  }
};


/**
 * POST /api/plans/available-clients
 * body: { userId?: number, communeIds: number[] }
 * Returns medecins/pharmacies assigned to user, within selected communes.
 */
const fetchAvailableClients = async (req, res) => {
  try {
    const { meId, allowedUserIds } = await getAllowedUserIds(req);
    if (!meId) return res.status(401).json({ message: "Non authentifié." });

    const requestedUserId = toInt(req.body?.userId) ?? meId;

    if (allowedUserIds !== null && !allowedUserIds.includes(requestedUserId)) {
      return res.status(403).json({ message: "Accès refusé (hors scope)." });
    }

    const communeIdsRaw = req.body?.communeIds;
    const communeIds = Array.isArray(communeIdsRaw)
      ? communeIdsRaw.map(toInt).filter(Boolean)
      : [];

    if (!communeIds.length) return res.status(200).json({ clients: [] });

    // Clients = medecins_medecin (includes pharmacies in your current design)
    // Filter by selected communes + assignment to the user via medecins_medecin_users.
    const clients = await prisma.medecins_medecin.findMany({
      where: {
        commune_id: { in: communeIds },
        medecins_medecin_users: { some: { user_id: requestedUserId } },
      },
      select: {
        id: true,
        nom: true,
        specialite: true,
        commune_id: true,
      },
      orderBy: [{ nom: "asc" }],
    });

    return res.status(200).json({
      clients: clients.map((c) => ({
        id: c.id,
        nom: c.nom ?? "",
        specialite: c.specialite ?? "",
        commune_id: c.commune_id,
        label: c.nom ?? "",
        subtitle: c.specialite ?? "",
      })),
    });
  } catch (error) {
    console.error("Erreur fetchAvailableClients:", error);
    return res.status(500).json({ message: "Erreur interne du serveur (available-clients)." });
  }
};

/**
 * POST /api/plans/bulk-create
 * Create/update multiple days in one request.
 *
 * body: {
 *   userId?: number,
 *   startDate?: "YYYY-MM-DD",
 *   endDate?: "YYYY-MM-DD",
 *   days: Array<{
 *     day: "YYYY-MM-DD",
 *     communeIds?: number[],
 *     clientIds?: number[],
 *     tasks?: string[]
 *   }>
 * }
 *
 * Lock rules:
 * - If plan.valid_commune=true => cannot change communes
 * - If plan.valid_clients=true => cannot change clients
 * - If plan.valid_tasks=true => cannot change tasks
 */
const bulkCreatePlans = async (req, res) => {
  try {
    const { meId, allowedUserIds } = await getAllowedUserIds(req);
    if (!meId) return res.status(401).json({ message: "Non authentifié." });

    const requestedUserId = toInt(req.body?.userId) ?? meId;

    if (allowedUserIds !== null && !allowedUserIds.includes(requestedUserId)) {
      return res.status(403).json({ message: "Accès refusé (hors scope)." });
    }

    const days = Array.isArray(req.body?.days) ? req.body.days : [];
    if (!days.length) return res.status(400).json({ message: "Payload invalide: days[] manquant." });

    const results = [];

    await prisma.$transaction(async (tx) => {
      for (const item of days) {
        const dayDate = parseDateParam(item?.day);
        if (!dayDate) {
          results.push({ day: item?.day ?? null, status: "invalid_day" });
          continue;
        }

        const communeIds = Array.isArray(item?.communeIds)
          ? Array.from(new Set(item.communeIds.map(toInt).filter(Boolean)))
          : [];

        const clientIds = Array.isArray(item?.clientIds)
          ? Array.from(new Set(item.clientIds.map(toInt).filter(Boolean)))
          : [];

        const tasks = Array.isArray(item?.tasks)
          ? item.tasks.map((t) => String(t ?? "").trim()).filter(Boolean)
          : [];

        // If user did nothing on that day, do not create/modify anything
        if (!communeIds.length && !clientIds.length && !tasks.length) {
          results.push({ day: toYMD(dayDate), status: "skipped_empty" });
          continue;
        }

        // Find existing plan (day is @db.Date so equality match is fine)
        let plan = await tx.plans_plan.findFirst({
          where: { user_id: requestedUserId, day: dayDate },
          select: { id: true, valid_commune: true, valid_clients: true, valid_tasks: true },
        });

        let created = false;

        if (!plan) {
          plan = await tx.plans_plan.create({
            data: {
              user_id: requestedUserId,
              day: dayDate,

              // sensible defaults
              valid_clients: false,
              valid_commune: false,
              valid_tasks: false,
              updatable: true,
              isfree: false,

              client_validation_date: null,
              commune_validation_date: null,
              tasks_validation_date: null,
              client_validation_user_id: null,
              commune_validation_user_id: null,
              tasks_validation_user_id: null,

              client_request_date: null,
              commune_request_date: null,
              tasks_request_date: null,
            },
            select: { id: true, valid_commune: true, valid_clients: true, valid_tasks: true },
          });

          created = true;
        }

        const planId = plan.id;

        // --- Communes update (only if provided + not locked)
        let communesUpdated = false;
        let communesLocked = false;

        if (communeIds.length) {
          if (plan.valid_commune) {
            communesLocked = true;
          } else {
            await tx.plans_plan_communes.deleteMany({ where: { plan_id: planId } });
            await tx.plans_plan_communes.createMany({
              data: communeIds.map((cid) => ({ plan_id: planId, commune_id: cid })),
              skipDuplicates: true,
            });
            communesUpdated = true;
          }
        }

        // --- Clients update (only if provided + not locked)
        let clientsUpdated = false;
        let clientsLocked = false;

        if (clientIds.length) {
          if (plan.valid_clients) {
            clientsLocked = true;
          } else {
            // Security: keep only clients assigned to the user (and inside communes if communes provided)
            const allowed = await tx.medecins_medecin.findMany({
              where: {
                id: { in: clientIds },
                ...(communeIds.length ? { commune_id: { in: communeIds } } : {}),
                medecins_medecin_users: { some: { user_id: requestedUserId } },
              },
              select: { id: true },
            });
            const allowedIds = allowed.map((x) => x.id);

            await tx.plans_plan_clients.deleteMany({ where: { plan_id: planId } });

            if (allowedIds.length) {
              await tx.plans_plan_clients.createMany({
                data: allowedIds.map((mid) => ({ plan_id: planId, medecin_id: mid })),
                skipDuplicates: true,
              });
            }
            clientsUpdated = true;
          }
        }

        // --- Tasks update (only if provided + not locked)
        let tasksUpdated = false;
        let tasksLocked = false;

        if (tasks.length) {
          if (plan.valid_tasks) {
            tasksLocked = true;
          } else {
            await tx.plans_plantask.deleteMany({ where: { plan_id: planId } });
            await tx.plans_plantask.createMany({
              data: tasks.map((t, idx) => ({
                plan_id: planId,
                task: t,
                order: idx + 1,
                added: new Date(),
                completed: false,
                is_transferred: false,
                transferred_at: null,
                transferred_by_id: null,
              })),
              skipDuplicates: true,
            });
            tasksUpdated = true;
          }
        }

        results.push({
          day: toYMD(dayDate),
          planId: String(planId),
          created,
          communesUpdated,
          clientsUpdated,
          tasksUpdated,
          communesLocked,
          clientsLocked,
          tasksLocked,
          status: "ok",
        });
      }
    });

    return res.status(200).json({
      ok: true,
      userId: requestedUserId,
      results,
    });
  } catch (error) {
    console.error("Erreur bulkCreatePlans:", error);
    return res.status(500).json({ message: "Erreur interne du serveur (bulk-create)." });
  }
};





const PDFDocument = require("pdfkit");
const fs = require("fs");
const path = require("path");

// QR statique (mets un PNG ici)
const QR_PATH = path.join(__dirname, "..", "assets", "qr-static.png");

function pad2(n) {
  return String(n).padStart(2, "0");
}

function fmtDayLabel(d) {
  // JS: 0=Sun ... 6=Sat
  const map = ["Sun.", "Mon.", "Tue.", "Wed.", "Thu.", "Fri.", "Sat."];
  const dd = pad2(d.getDate());
  const mm = pad2(d.getMonth() + 1);
  const yyyy = d.getFullYear();
  return `${map[d.getDay()]} ${dd}/${mm}/${yyyy}`;
}

function isWorkingDay(d) {
  // Exclure vendredi (5) et samedi (6)
  return d.getDay() !== 5 && d.getDay() !== 6;
}

function listWorkingDaysOfMonth(monthKey) {
  // monthKey: "YYYY-MM"
  const [yStr, mStr] = String(monthKey || "").split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  if (!Number.isFinite(y) || !Number.isFinite(m) || m < 1 || m > 12) {
    const now = new Date();
    return listWorkingDaysOfMonth(`${now.getFullYear()}-${pad2(now.getMonth() + 1)}`);
  }

  const first = new Date(y, m - 1, 1);
  const days = [];
  for (let d = new Date(first); d.getMonth() === first.getMonth(); d.setDate(d.getDate() + 1)) {
    const copy = new Date(d);
    if (isWorkingDay(copy)) days.push(copy);
  }
  return days;
}

function safeUserLabel(u) {
  // adapte selon ton auth/userprofile
  const name =
    u?.fullName ||
    u?.fullname ||
    u?.nom ||
    u?.username ||
    "Utilisateur";
  return String(name).trim().toUpperCase();
}

// --------- COMMERCIAL PDF (2 pages / jour) ----------
function renderCommercialPage(doc, userName, dayLabel, part /*1|2*/) {
  const W = doc.page.width;
  const H = doc.page.height;

  // --- Positions calées pour ressembler au PDF modèle ---
  const PAGE_LEFT = 28.35;
  const PAGE_RIGHT = W - 28.72;

  const TITLE_Y = 10.0;
  const NOM_Y = 17.0;
  const DATE_Y = 25.1;
  const REGION_Y = 34.7;

  // QR (taille/position proches du modèle)
  const QR_SIZE = 28.5;
  const QR_Y = 28.7;
  const QR_X = (W - QR_SIZE) / 2 - 3; // petit décalage comme sur l’exemple

  // Table
  const TABLE_LEFT = 28.72;
  const TABLE_RIGHT = PAGE_RIGHT;
  const SPLIT_X = 189.81; // séparation colonnes
  const LEFT_W = SPLIT_X - TABLE_LEFT;
  const RIGHT_W = TABLE_RIGHT - SPLIT_X;

  const TOP_Y = 66.82;
  const ROWS = 7;

  const BOTTOM_MARGIN = 22.84;
  const ROW_H = (H - TOP_Y - BOTTOM_MARGIN) / ROWS; // ~107
  const BAND_H = 22.71;

  // Styles
  doc.lineWidth(0.7);
  doc.strokeColor("#000");
  doc.fillColor("#000");

  // --- Header ---
  doc.font("Helvetica-Bold").fontSize(12);
  doc.text("Lilium Pharma Griffe de passage des pharmacies", 0, TITLE_Y, { align: "center" });

  doc.font("Helvetica").fontSize(10);
  doc.text(`Nom : ${userName} (${part}/2)`, PAGE_LEFT, NOM_Y);
  doc.text("Région :", PAGE_LEFT, REGION_Y);

  // Date à droite
  doc.text(`Date : ${dayLabel}`, 0, DATE_Y, { align: "right" });

  // QR statique
  if (fs.existsSync(QR_PATH)) {
    doc.image(QR_PATH, QR_X, QR_Y, { width: QR_SIZE, height: QR_SIZE });
  }

  // --- Table (7 blocs) ---
  for (let i = 0; i < ROWS; i++) {
    const y = TOP_Y + i * ROW_H;

    // Bordure du bloc
    doc.rect(TABLE_LEFT, y, TABLE_RIGHT - TABLE_LEFT, ROW_H).stroke();

    // Séparateur vertical
    doc.moveTo(SPLIT_X, y).lineTo(SPLIT_X, y + ROW_H).stroke();

    // Bande grise (2 colonnes)
    doc.save();
    doc.fillColor("#d9d9d9").rect(TABLE_LEFT, y, LEFT_W, BAND_H).fill();
    doc.fillColor("#d9d9d9").rect(SPLIT_X, y, RIGHT_W, BAND_H).fill();
    doc.restore();

    // Contour de la bande grise
    doc.rect(TABLE_LEFT, y, LEFT_W, BAND_H).stroke();
    doc.rect(SPLIT_X, y, RIGHT_W, BAND_H).stroke();

    // Titres de colonnes
    doc.font("Helvetica-Bold").fontSize(9);
    doc.text("Pharmacie / Grossiste /\nSuperGrossiste", TABLE_LEFT, y + 4, {
      width: LEFT_W,
      align: "center",
    });
    doc.text("Observation", SPLIT_X, y + 7, {
      width: RIGHT_W,
      align: "center",
    });

    // Ligne “tampon” dans les 2 colonnes
    const stamp = `${dayLabel} ${userName} (${part}/2)`;
    doc.font("Helvetica").fontSize(9.75);

    doc.text(stamp, TABLE_LEFT + 4, y + BAND_H + 4, { width: LEFT_W - 8 });
    doc.text(stamp, SPLIT_X + 4, y + BAND_H + 4, { width: RIGHT_W - 8 });
  }
}


async function downloadGpCommercial(req, res) {
  try {
   const ctx = await getRequestUserContext(req);
const userId = Number(ctx?.id);
if (!userId) return res.status(401).json({ erreur: "Non authentifié" });

let userName = safeUserLabel({
  fullName: `${ctx?.last_name ?? ""} ${ctx?.first_name ?? ""}`.trim() || ctx?.username,
});

// fallback auth_user (pratique si ctx est incomplet)
if (userName === "UTILISATEUR") {
  try {
    const au = await prisma.auth_user.findUnique({
      where: { id: userId },
      select: { first_name: true, last_name: true, username: true },
    });

    userName = safeUserLabel({
      fullName: `${au?.last_name ?? ""} ${au?.first_name ?? ""}`.trim() || au?.username,
    });
  } catch (e) {
    console.error("auth_user fallback failed:", e?.message || e);
  }
}

// fallback accounts_userprofile (findFirst, pas findUnique)
if (userName === "UTILISATEUR" && prisma.accounts_userprofile?.findFirst) {
  try {
    const up = await prisma.accounts_userprofile.findFirst({
      where: { user_id: userId },
      select: { nom: true, prenom: true, username: true },
    });

    userName = safeUserLabel({
      fullName: `${up?.nom ?? ""} ${up?.prenom ?? ""}`.trim() || up?.username,
    });
  } catch (e) {
    console.error("accounts_userprofile fallback failed:", e?.message || e);
  }
}


    const month = req.query.month;
    const days = listWorkingDaysOfMonth(month);

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="GP-commercial-${month || "mois"}.pdf"`
    );

    const doc = new PDFDocument({ size: "A4", margin: 0 });


    doc.pipe(res);

    days.forEach((d, idx) => {
      const dayLabel = fmtDayLabel(d);

      if (idx !== 0) doc.addPage();
      renderCommercialPage(doc, userName, dayLabel, 1);

      doc.addPage();
      renderCommercialPage(doc, userName, dayLabel, 2);
    });

    doc.end();
  } catch (e) {
    console.error(e);
    res.status(500).json({ erreur: "Erreur génération GP commercial" });
  }
}

// --------- MEDICAL PDF (1 page / jour) ----------
function renderMedicalPage(doc, userName, dayLabel) {
  const W = doc.page.width;
  const H = doc.page.height;

  // Outer page border (like the reference)
  const border = 14;
  doc.save();
  doc.lineWidth(2);
  doc.rect(border, border, W - border * 2, H - border * 2).stroke();
  doc.restore();

  // Title
  doc.font("Helvetica-Bold").fontSize(16);
  doc.text("Lillium Pharma Griffe de passage des médecins", 0, border + 14, {
    align: "center",
  });

  // Header line: Date (left) | Nom (right)
  const yInfo = border + 44;
  const xLeft = border + 60;
  const xRightPad = border + 60;

  // Date : {dayLabel}
  doc.fontSize(12);
  doc.font("Helvetica-Bold").text("Date :", xLeft, yInfo, { continued: true });
  doc.font("Helvetica").text(` ${dayLabel}`);

  // Nom: {userName} (right aligned)
  const nomLabel = "Nom:";
  doc.fontSize(12);
  const nomLabelW = doc.font("Helvetica-Bold").widthOfString(nomLabel);
  const nomNameW = doc.font("Helvetica").widthOfString(` ${userName}`);
  const totalNomW = nomLabelW + nomNameW;
  const xNom = W - xRightPad - totalNomW;

  doc.font("Helvetica-Bold").text(nomLabel, xNom, yInfo, { continued: true });
  doc.font("Helvetica").text(` ${userName}`);

  // QR centered under title
  const qrSize = 54;
  const qrY = border + 34;
  if (fs.existsSync(QR_PATH)) {
    doc.image(QR_PATH, W / 2 - qrSize / 2, qrY, { width: qrSize, height: qrSize });
  }

  // Grid (2 rows x 4 cols), label top-left
  const gridX = border + 30;
  const gridTop = border + 90;
  const gridBottomPad = border + 26;
  const gridW = W - gridX * 2;
  const gridH = H - gridTop - gridBottomPad;

  const cols = 4;
  const rows = 2;
  const cellW = gridW / cols;
  const cellH = gridH / rows;

  // Grid outer + inner lines
  doc.save();
  doc.lineWidth(1);
  doc.rect(gridX, gridTop, gridW, gridH).stroke();

  for (let c = 1; c < cols; c++) {
    const x = gridX + c * cellW;
    doc.moveTo(x, gridTop).lineTo(x, gridTop + gridH).stroke();
  }
  for (let r = 1; r < rows; r++) {
    const y = gridTop + r * cellH;
    doc.moveTo(gridX, y).lineTo(gridX + gridW, y).stroke();
  }
  doc.restore();

  // Label inside each cell (top-left)
  const label = `${userName} | ${dayLabel}`;
  doc.font("Helvetica").fontSize(10);

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = gridX + c * cellW;
      const y = gridTop + r * cellH;
      doc.text(label, x + 8, y + 10, { width: cellW - 16 });
    }
  }
}


async function downloadGpMedical(req, res) {
  try {
    const ctx = await getRequestUserContext(req);
const userId = Number(ctx?.id);
if (!userId) return res.status(401).json({ erreur: "Non authentifié" });

let userName = safeUserLabel({
  fullName: `${ctx?.last_name ?? ""} ${ctx?.first_name ?? ""}`.trim() || ctx?.username,
});

// fallback auth_user (pratique si ctx est incomplet)
if (userName === "UTILISATEUR") {
  try {
    const au = await prisma.auth_user.findUnique({
      where: { id: userId },
      select: { first_name: true, last_name: true, username: true },
    });

    userName = safeUserLabel({
      fullName: `${au?.last_name ?? ""} ${au?.first_name ?? ""}`.trim() || au?.username,
    });
  } catch (e) {
    console.error("auth_user fallback failed:", e?.message || e);
  }
}

// fallback accounts_userprofile (findFirst, pas findUnique)
if (userName === "UTILISATEUR" && prisma.accounts_userprofile?.findFirst) {
  try {
    const up = await prisma.accounts_userprofile.findFirst({
      where: { user_id: userId },
      select: { nom: true, prenom: true, username: true },
    });

    userName = safeUserLabel({
      fullName: `${up?.nom ?? ""} ${up?.prenom ?? ""}`.trim() || up?.username,
    });
  } catch (e) {
    console.error("accounts_userprofile fallback failed:", e?.message || e);
  }
}

    const month = req.query.month;
    const days = listWorkingDaysOfMonth(month);

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="GP-medical-${month || "mois"}.pdf"`
    );

    const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 0 });

    doc.pipe(res);

    days.forEach((d, idx) => {
  if (idx !== 0) doc.addPage({ size: "A4", layout: "landscape", margin: 0 });
  renderMedicalPage(doc, userName, fmtDayLabel(d));
});


    doc.end();
  } catch (e) {
    console.error(e);
    res.status(500).json({ erreur: "Erreur génération GP medical" });
  }
}


/**
 * ---------------------------
 * CREATE / UPDATE PLAN STEPS
 * ---------------------------
 * Flow:
 * 1) POST   /api/plans                -> create (or return existing) plan for (day,user)
 * 2) PATCH  /api/plans/:id/regions    -> replace communes (locked if commune_validation_date set)
 * 3) GET    /api/plans/available-clients?planId=...   OR ?userId=..&communeIds=1,2
 * 4) PATCH  /api/plans/:id/clients    -> replace clients (locked if client_validation_date set)
 * 5) PATCH  /api/plans/:id/tasks      -> replace tasks   (locked if tasks_validation_date set)
 */

function uniqIntArray(arr) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  const seen = new Set();
  for (const v of arr) {
    const n = toInt(v);
    if (!n) continue;
    if (!seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out;
}

function parseCommaIds(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return uniqIntArray(raw);
  return uniqIntArray(String(raw).split(",").map((x) => x.trim()));
}

function safePlanIdFromParams(req) {
  try {
    return BigInt(req.params.id);
  } catch {
    return null;
  }
}

async function assertPlanScopeOr403(req, res, planRow) {
  const { meId, allowedUserIds } = await getAllowedUserIds(req);
  if (!meId) {
    res.status(401).json({ message: "Non authentifié." });
    return null;
  }

  const planUserId = Number(planRow.user_id);
  if (allowedUserIds !== null && !allowedUserIds.includes(planUserId)) {
    res.status(403).json({ message: "Accès refusé (hors scope)." });
    return null;
  }

  return { meId, allowedUserIds };
}

/**
 * Returns medecin IDs that:
 * - are assigned to the given user (medecins_medecin_users)
 * - are in the given communeIds
 * Optionally excludes blocked medecins.
 */
async function getAllowedMedecinIdsForUserAndCommunes(userId, communeIds) {
  const u = toInt(userId);
  const cids = uniqIntArray(communeIds);
  if (!u || !cids.length) return [];

  const sql = `
    SELECT m.id
    FROM medecins_medecin_users mu
    JOIN medecins_medecin m ON m.id = mu.medecin_id
    WHERE mu.user_id = $1
      AND m.commune_id = ANY($2::int[])
      AND (m.blocked = false)
  `;

  const rows = await prisma.$queryRawUnsafe(sql, u, cids);
  return Array.isArray(rows)
    ? rows.map((r) => toInt(r.id)).filter(Boolean)
    : [];
}

/**
 * POST /api/plans
 * Body:
 * {
 *   day: "YYYY-MM-DD" | ISO string (required)
 *   userId?: number (optional; defaults to me)  // scope enforced
 * }
 *
 * Creates (day,user) plan if missing, otherwise returns existing.
 */
const createPlan = async (req, res) => {
  try {
    const { day, userId } = req.body ?? {};

    const { meId, allowedUserIds } = await getAllowedUserIds(req);
    if (!meId) return res.status(401).json({ message: "Non authentifié." });

    const targetUserId = toInt(userId) ?? meId;

    // Scope check (commercial self; superviseur self+under; countrymanager all)
    if (allowedUserIds !== null && !allowedUserIds.includes(targetUserId)) {
      return res.status(403).json({ message: "Accès refusé (hors scope)." });
    }

    const d0 = parseDateParam(day);
    if (!d0) return res.status(400).json({ message: "Champ day invalide." });

    const dayStart = startOfDay(d0);
    const dayEnd = endOfDay(d0);

    // If exists, return it
    const existing = await prisma.plans_plan.findFirst({
      where: { user_id: targetUserId, day: { gte: dayStart, lte: dayEnd } },
      select: { id: true, user_id: true, day: true },
      orderBy: { day: "desc" },
    });

    if (existing) {
      return res.status(200).json({
        message: "Plan déjà existant.",
        plan: { ...existing, id: safeBigInt(existing.id) },
        exists: true,
      });
    }

    // Create
    const created = await prisma.plans_plan.create({
      data: {
        user_id: targetUserId,
        day: dayStart,

        // Required booleans (Django legacy => no defaults in Prisma)
        valid_clients: false,
        valid_commune: false,
        valid_tasks: false,
        updatable: true,
        isfree: false,

        // request/validation fields start null
        client_validation_date: null,
        commune_validation_date: null,
        tasks_validation_date: null,
        client_validation_user_id: null,
        commune_validation_user_id: null,
        tasks_validation_user_id: null,

        client_request_date: null,
        commune_request_date: null,
        tasks_request_date: null,
      },
      select: { id: true, user_id: true, day: true },
    });

    return res.status(201).json({
      message: "Plan créé.",
      plan: { ...created, id: safeBigInt(created.id) },
      exists: false,
    });
  } catch (error) {
    console.error("createPlan error:", error);
    // Unique collision safety (day,user)
    if (String(error?.code) === "P2002") {
      return res.status(409).json({ message: "Plan déjà existant (conflit unique day+user)." });
    }
    return res.status(500).json({ message: "Erreur interne du serveur (create plan)." });
  }
};

/**
 * PATCH /api/plans/:id/regions
 * Body: { communeIds: number[] }
 * Rule: if plan.commune_validation_date is set => cannot change.
 * Also: prune plan clients that are no longer in selected communes.
 */
const updatePlanRegions = async (req, res) => {
  try {
    const planId = safePlanIdFromParams(req);
    if (!planId) return res.status(400).json({ message: "ID plan invalide." });

    const communeIds = uniqIntArray(req.body?.communeIds);
    if (!communeIds.length) {
      // allow empty? If you want to allow clearing, keep it; otherwise reject:
      // return res.status(400).json({ message: "communeIds requis." });
    }

    const plan = await prisma.plans_plan.findUnique({
      where: { id: planId },
      select: {
        id: true,
        user_id: true,
        commune_validation_date: true,
      },
    });
    if (!plan) return res.status(404).json({ message: "Plan introuvable." });

    const ctx = await assertPlanScopeOr403(req, res, plan);
    if (!ctx) return;

    if (plan.commune_validation_date) {
      return res.status(409).json({
        message: "Régions verrouillées: déjà validées (commune_validation_date définie).",
      });
    }

    const planUserId = Number(plan.user_id);

    // Replace communes + set request date
    const result = await prisma.$transaction(async (tx) => {
      await tx.plans_plan_communes.deleteMany({ where: { plan_id: planId } });

      if (communeIds.length) {
        await tx.plans_plan_communes.createMany({
          data: communeIds.map((cid) => ({
            plan_id: planId,
            commune_id: cid,
          })),
          skipDuplicates: true,
        });
      }

      // Mark request date + reset validation flags (if you want strict re-validation)
      await tx.plans_plan.update({
        where: { id: planId },
        data: {
          commune_request_date: new Date(),
          valid_commune: false,
          commune_validation_date: null,
          commune_validation_user_id: null,
        },
      });

      // Prune clients not matching new communes (or clear if none)
      if (!communeIds.length) {
        await tx.plans_plan_clients.deleteMany({ where: { plan_id: planId } });
      } else {
        const allowedMedecinIds = await getAllowedMedecinIdsForUserAndCommunes(
          planUserId,
          communeIds
        );

        if (!allowedMedecinIds.length) {
          await tx.plans_plan_clients.deleteMany({ where: { plan_id: planId } });
        } else {
          await tx.plans_plan_clients.deleteMany({
            where: {
              plan_id: planId,
              medecin_id: { notIn: allowedMedecinIds },
            },
          });
        }
      }

      return true;
    });

    if (!result) return res.status(500).json({ message: "Transaction échouée." });

    return res.status(200).json({
      message: "Régions mises à jour.",
      planId: safeBigInt(planId),
      communeIds,
    });
  } catch (error) {
    console.error("updatePlanRegions error:", error);
    return res.status(500).json({ message: "Erreur interne du serveur (update regions)." });
  }
};


/**
 * PATCH /api/plans/:id/clients
 * Body: { medecinIds: number[] }
 * Rule: if client_validation_date is set => cannot change.
 * Also enforces:
 * - plan must have selected communes
 * - medecins must belong to (plan.user_id) AND be in selected communes
 */
const updatePlanClients = async (req, res) => {
  try {
    const planId = safePlanIdFromParams(req);
    if (!planId) return res.status(400).json({ message: "ID plan invalide." });

    const requestedMedecinIds = uniqIntArray(req.body?.medecinIds);

    const plan = await prisma.plans_plan.findUnique({
      where: { id: planId },
      select: {
        id: true,
        user_id: true,
        client_validation_date: true,
      },
    });
    if (!plan) return res.status(404).json({ message: "Plan introuvable." });

    const ctx = await assertPlanScopeOr403(req, res, plan);
    if (!ctx) return;

    if (plan.client_validation_date) {
      return res.status(409).json({
        message: "Clients verrouillés: déjà validés (client_validation_date définie).",
      });
    }

    const planUserId = Number(plan.user_id);

    // read selected communes
    const pcs = await prisma.plans_plan_communes.findMany({
      where: { plan_id: planId },
      select: { commune_id: true },
    });
    const selectedCommuneIds = uniqIntArray(pcs.map((x) => x.commune_id));

    if (!selectedCommuneIds.length) {
      return res.status(400).json({
        message: "Aucune région sélectionnée. Sélectionne d'abord les communes.",
      });
    }

    // Allowed medecins for user + selected communes
    const allowedMedecinIds = await getAllowedMedecinIdsForUserAndCommunes(
      planUserId,
      selectedCommuneIds
    );

    // Keep only valid IDs
    const allowedSet = new Set(allowedMedecinIds);
    const finalMedecinIds = requestedMedecinIds.filter((id) => allowedSet.has(id));

    await prisma.$transaction(async (tx) => {
      await tx.plans_plan_clients.deleteMany({ where: { plan_id: planId } });

      if (finalMedecinIds.length) {
        await tx.plans_plan_clients.createMany({
          data: finalMedecinIds.map((mid) => ({
            plan_id: planId,
            medecin_id: mid,
          })),
          skipDuplicates: true,
        });
      }

      await tx.plans_plan.update({
        where: { id: planId },
        data: {
          client_request_date: new Date(),
          valid_clients: false,
          client_validation_date: null,
          client_validation_user_id: null,
        },
      });
    });

    return res.status(200).json({
      message: "Clients mis à jour.",
      planId: safeBigInt(planId),
      medecinIds: finalMedecinIds,
      ignored: requestedMedecinIds.filter((id) => !finalMedecinIds.includes(id)),
    });
  } catch (error) {
    console.error("updatePlanClients error:", error);
    return res.status(500).json({ message: "Erreur interne du serveur (update clients)." });
  }
};

/**
 * PATCH /api/plans/:id/tasks
 * Body:
 * { tasks: string[] } OR { tasks: [{ task: string, completed?: boolean, order?: number }] }
 * Rule: if tasks_validation_date is set => cannot change.
 */
const updatePlanTasks = async (req, res) => {
  try {
    const planId = safePlanIdFromParams(req);
    if (!planId) return res.status(400).json({ message: "ID plan invalide." });

    const rawTasks = req.body?.tasks;

    let tasks = [];
    if (Array.isArray(rawTasks)) {
      if (rawTasks.length && typeof rawTasks[0] === "string") {
        tasks = rawTasks
          .map((t) => String(t).trim())
          .filter((t) => t.length > 0)
          .map((t, idx) => ({ task: t, order: idx + 1, completed: false }));
      } else {
        tasks = rawTasks
          .map((t) => ({
            task: String(t?.task ?? "").trim(),
            completed: Boolean(t?.completed ?? false),
            order: toInt(t?.order),
          }))
          .filter((t) => t.task.length > 0);
        // if no orders provided, assign sequential to avoid collisions
        let hasAnyOrder = tasks.some((t) => Number.isFinite(t.order));
        if (!hasAnyOrder) tasks = tasks.map((t, i) => ({ ...t, order: i + 1 }));
      }
    }

    const plan = await prisma.plans_plan.findUnique({
      where: { id: planId },
      select: {
        id: true,
        user_id: true,
        tasks_validation_date: true,
      },
    });
    if (!plan) return res.status(404).json({ message: "Plan introuvable." });

    const ctx = await assertPlanScopeOr403(req, res, plan);
    if (!ctx) return;

    if (plan.tasks_validation_date) {
      return res.status(409).json({
        message: "Tâches verrouillées: déjà validées (tasks_validation_date définie).",
      });
    }

    const now = new Date();

    await prisma.$transaction(async (tx) => {
      await tx.plans_plantask.deleteMany({ where: { plan_id: planId } });

      if (tasks.length) {
        await tx.plans_plantask.createMany({
          data: tasks.map((t) => ({
            plan_id: planId,
            task: t.task,
            added: now,
            order: t.order ?? null,
            completed: Boolean(t.completed),
            is_transferred: false,
            transferred_at: null,
            transferred_by_id: null,
          })),
        });
      }

      await tx.plans_plan.update({
        where: { id: planId },
        data: {
          tasks_request_date: now,
          valid_tasks: false,
          tasks_validation_date: null,
          tasks_validation_user_id: null,
        },
      });
    });

    return res.status(200).json({
      message: "Tâches mises à jour.",
      planId: safeBigInt(planId),
      count: tasks.length,
    });
  } catch (error) {
    console.error("updatePlanTasks error:", error);
    return res.status(500).json({ message: "Erreur interne du serveur (update tasks)." });
  }
};




module.exports = {
  fetchScopeUsers,
  fetchPlansList,
  fetchPlanDay,
  fetchPlanDetails,
  validatePlanAction,
  downloadGpCommercial,
  downloadGpMedical,
  createPlan,
  updatePlanRegions,
  fetchCommunes,
  fetchAvailableClients,
  bulkCreatePlans,
  updatePlanClients,
  updatePlanTasks,
};
