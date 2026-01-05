// backend/controllers/caController.js

const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();

/* =============================
   HELPERS (SCOPE + AUTH)
============================= */
function toInt(v) {
  // defensive coercion (req.user.id often comes as string; sometimes it can be bigint)
  const n = parseInt(String(v), 10);
  return Number.isFinite(n) ? n : null;
}

// returns { userId, isAdmin, role }
async function getRequestUser(req) {
  // req.user.id must be the numeric auth_user.id; coerce defensively
  const userId = toInt(req.user?.id);
  if (userId === null) return { userId: null, isAdmin: false, role: null };

  const u = await prisma.auth_user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      is_superuser: true,
      is_active: true,
      accounts_userprofile: { select: { rolee: true } }, // <-- your role string
    },
  });

  if (!u || !u.is_active) return { userId: null, isAdmin: false, role: null };

  return {
    userId: u.id,
    isAdmin: !!u.is_superuser,
    role: u.accounts_userprofile?.rolee || null,
  };
}

function normRole(r) {
  return String(r || "").trim().toLowerCase();
}

function isCountryManager(role) {
  return normRole(role) === "countrymanager";
}

function isSupervisor(role) {
  return normRole(role) === "superviseur";
}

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

async function getScope(req) {
  const { userId, isAdmin, role } = await getRequestUser(req);

  if (!userId) {
    return {
      userId: null,
      isAdmin: false,
      role: null,
      canSeeAll: false,
      directUnderusers: [],
      allowedUserIds: [],
      hasUnderusers: false,
    };
  }

  // Countrymanager (and admin) => all users
  const canSeeAll = isAdmin || isCountryManager(role);

  // Superviseur => self + underusers
  const canSeeUnderusers = canSeeAll || isSupervisor(role);

  const directUnderusers = canSeeUnderusers ? await getDirectUnderuserIds(userId) : [];
  const allowedUserIds = Array.from(new Set([userId, ...directUnderusers]));

  // keep existing flag but broaden meaning: "can see other users"
  const hasUnderusers = canSeeAll || directUnderusers.length > 0;

  return { userId, isAdmin, role, canSeeAll, directUnderusers, allowedUserIds, hasUnderusers };
}

function assertFilterUserInScope(scope, filterUserId) {
  if (!filterUserId) return null;

  // Countrymanager/admin can filter anyone
  if (scope.canSeeAll) return filterUserId;

  const allowedSet = new Set(scope.allowedUserIds);
  if (!allowedSet.has(filterUserId)) {
    const err = new Error("Filtre user hors périmètre.");
    err.status = 403;
    throw err;
  }
  return filterUserId;
}
async function getScopedProfileUserIds(scope) {
  // Countrymanager/superuser: all users that have a profile
  // Superviseur: only self + underusers that have a profile
  const where = scope.canSeeAll
    ? { user_id: { not: null } }
    : { user_id: { in: scope.allowedUserIds || [] } };

  const rows = await prisma.accounts_userprofile.findMany({
    where,
    select: { user_id: true },
  });

  return Array.from(
    new Set(rows.map((r) => r.user_id).filter((id) => Number.isInteger(id)))
  );
}



/* =============================
   DATE UTILS
============================= */
const getMonthBoundaries = (year, month) => {
  const targetMonthIndex = parseInt(month, 10) - 1;
  const targetYear = parseInt(year, 10);

  if (!Number.isFinite(targetMonthIndex) || !Number.isFinite(targetYear)) {
    const err = new Error("month/year invalides.");
    err.status = 400;
    throw err;
  }

  const date_start = new Date(Date.UTC(targetYear, targetMonthIndex, 1));
  const date_end = new Date(Date.UTC(targetYear, targetMonthIndex + 1, 1));
  return { date_start, date_end };
};

/* =============================
   DETAILS (Leave/Absence only, ambiguity-safe)
============================= */
const getSpecificCaDetailsById = async (id, type /* optional */) => {
  const numericId = Number(id);
  if (!Number.isFinite(numericId)) {
    const err = new Error("ID invalide.");
    err.status = 400;
    throw err;
  }

  const fetchLeave = () =>
    prisma.leaves_leave.findUnique({
      where: { id: numericId },
      include: {
        leaves_leavetype: true,
        auth_user_leaves_leave_user_idToauth_user: { include: { accounts_userprofile: true } },
        auth_user_leaves_leave_approval_user_idToauth_user: true,
      },
    });

  const fetchAbsence = () =>
    prisma.leaves_absence.findUnique({
      where: { id: numericId },
      include: {
        leaves_absencetype: true,
        auth_user_leaves_absence_user_idToauth_user: { include: { accounts_userprofile: true } },
        auth_user_leaves_absence_approval_user_idToauth_user: true,
      },
    });

  if (type === "Leave") {
    const d = await fetchLeave();
    return d ? { ...d, requestType: "Leave" } : null;
  }
  if (type === "Absence") {
    const d = await fetchAbsence();
    return d ? { ...d, requestType: "Absence" } : null;
  }
  if (type) {
    const err = new Error("Type invalide. Utilisez Leave ou Absence.");
    err.status = 400;
    throw err;
  }

  const [leave, absence] = await Promise.all([fetchLeave(), fetchAbsence()]);
  const matches = [
    leave ? { data: leave, requestType: "Leave" } : null,
    absence ? { data: absence, requestType: "Absence" } : null,
  ].filter(Boolean);

  if (matches.length === 0) return null;
  if (matches.length > 1) {
    const err = new Error("ID ambigu: fournissez ?type=Leave|Absence.");
    err.status = 409;
    throw err;
  }

  return { ...matches[0].data, requestType: matches[0].requestType };
};

/* =============================
   LIST + HISTORY (No Holiday, scoped)
============================= */
const fetchFilteredLeavesAndAbsences = async (date_start, date_end, { allowedUserIds, filterUserId, canSeeAll }) => {
  const dateFilter = { gte: date_start, lt: date_end };

  const userWhere = filterUserId
    ? { user_id: filterUserId }
    : canSeeAll
      ? {} // no user restriction
      : { user_id: { in: allowedUserIds } };

  const leaves = await prisma.leaves_leave.findMany({
    where: { start_date: dateFilter, ...userWhere },
    select: {
      id: true,
      start_date: true,
      end_date: true,
      approved: true,
      user_id: true,
      observation: true,
      leaves_leavetype: { select: { description: true } },
      auth_user_leaves_leave_user_idToauth_user: { select: { first_name: true, last_name: true, username: true } },
    },
  });

  const absences = await prisma.leaves_absence.findMany({
    where: { date: dateFilter, ...userWhere },
    select: {
      id: true,
      date: true,
      added: true,
      approved: true,
      user_id: true,
      reason: true,
      leaves_absencetype: { select: { description: true } },
      auth_user_leaves_absence_user_idToauth_user: { select: { first_name: true, last_name: true, username: true } },
    },
  });

  return [
    ...leaves.map((l) => ({
      id: l.id,
      type: "Leave",
      description: l.leaves_leavetype?.description,
      date: l.start_date,
      endDate: l.end_date,
      status: l.approved,
      user: `${l.auth_user_leaves_leave_user_idToauth_user.first_name} ${l.auth_user_leaves_leave_user_idToauth_user.last_name}`,
      userId: l.user_id,
    })),
    ...absences.map((a) => ({
      id: a.id,
      type: "Absence",
      description: a.leaves_absencetype?.description || a.reason,
      date: a.date,
      endDate: a.date,
      status: a.approved,
      user: `${a.auth_user_leaves_absence_user_idToauth_user.first_name} ${a.auth_user_leaves_absence_user_idToauth_user.last_name}`,
      userId: a.user_id,
    })),
  ].sort((x, y) => new Date(y.date) - new Date(x.date));
};

const fetchUserHistory = async (numericUserId) => {
  const leaves = await prisma.leaves_leave.findMany({
    where: { user_id: numericUserId },
    select: {
      id: true,
      start_date: true,
      end_date: true,
      approved: true,
      observation: true,
      leaves_leavetype: { select: { description: true } },
    },
  });

  const absences = await prisma.leaves_absence.findMany({
    where: { user_id: numericUserId },
    select: {
      id: true,
      date: true,
      approved: true,
      reason: true,
      leaves_absencetype: { select: { description: true } },
    },
  });

  return [
    ...leaves.map((l) => ({
      id: l.id,
      type: "Leave",
      description: l.leaves_leavetype?.description,
      date: l.start_date,
      endDate: l.end_date,
      status: l.approved,
    })),
    ...absences.map((a) => ({
      id: a.id,
      type: "Absence",
      description: a.leaves_absencetype?.description || a.reason,
      date: a.date,
      endDate: a.date,
      status: a.approved,
    })),
  ].sort((x, y) => new Date(y.date) - new Date(x.date));
};

/* =============================
   CONTROLLERS
============================= */
const getCaReferentiels = async (req, res) => {
  try {
    const scope = await getScope(req);
    if (!scope.userId) return res.status(401).json({ error: "Non authentifié" });
    let users = [];

        const profileUserIds = await getScopedProfileUserIds(scope);

    if (profileUserIds.length === 0) {
      users = [];
    } else if (scope.canSeeAll) {
      users = await prisma.auth_user.findMany({
        where: {
          id: { in: profileUserIds },
          is_active: true,
          is_staff: true,
        },
        select: { id: true, first_name: true, last_name: true },
        orderBy: { first_name: "asc" },
      });
    } else if (scope.hasUnderusers) {
      users = await prisma.auth_user.findMany({
        where: {
          id: { in: profileUserIds }, // already restricted to allowedUserIds by helper
          is_active: true,
          is_staff: true,
        },
        select: { id: true, first_name: true, last_name: true },
        orderBy: { first_name: "asc" },
      });
    }

    const leaveTypes = await prisma.leaves_leavetype.findMany({
      select: {
        id: true,
        description: true,
      },
      orderBy: { description: "asc" },
    });

    return res.json({
      users,
      leaveTypes,
      scope: {
        hasUnderusers: scope.hasUnderusers,
        canSeeAll: scope.canSeeAll,
        role: scope.role,
      },
    });
  } catch (e) {
    return res.status(500).json({ error: "Erreur chargement référentiels" });
  }
};

const getAllLeavesAndAbsences = async (req, res) => {
  let { month, year, userId } = req.query;

  if (!month || !year) {
    const now = new Date();
    month = (now.getMonth() + 1).toString();
    year = now.getFullYear().toString();
  }

  try {
    const scope = await getScope(req);
    if (!scope.userId) return res.status(401).json({ error: "Non authentifié" });

    const parsedFilterUserId = userId !== undefined && userId !== null && userId !== "" ? toInt(userId) : null;
    if (userId && parsedFilterUserId === null) {
      return res.status(400).json({ message: "userId invalide." });
    }

    const filterUserId = assertFilterUserInScope(scope, parsedFilterUserId);

    const { date_start, date_end } = getMonthBoundaries(year, month);
    const list = await fetchFilteredLeavesAndAbsences(date_start, date_end, {
  allowedUserIds: scope.allowedUserIds,
  filterUserId,
  canSeeAll: scope.canSeeAll,
});


    return res.status(200).json(list);
  } catch (error) {
    return res.status(error.status || 500).json({ message: error.message || "Échec récupération CA." });
  }
};

const getLeaveDetails = async (req, res) => {
  const { id } = req.params;
  const type = req.query.type; // optional

  try {
    const scope = await getScope(req);
    if (!scope.userId) return res.status(401).json({ error: "Non authentifié" });

    const details = await getSpecificCaDetailsById(id, type);
    if (!details) return res.status(404).json({ message: "Demande non trouvée." });

    if (!scope.canSeeAll && !scope.allowedUserIds.includes(details.user_id)) {
      return res.status(403).json({ message: "Accès interdit (hors périmètre)." });
    }

    return res.status(200).json(details);
  } catch (error) {
    return res.status(error.status || 500).json({ message: error.message || "Échec récupération détails." });
  }
};

const getUserHistory = async (req, res) => {
  try {
    const scope = await getScope(req);
    if (!scope.userId) return res.status(401).json({ error: "Non authentifié" });

    const numericUserId = toInt(req.params.userId);
    if (numericUserId === null) return res.status(400).json({ message: "userId invalide." });

    if (!scope.canSeeAll && !scope.allowedUserIds.includes(numericUserId)) {
      return res.status(403).json({ message: "Accès interdit (hors périmètre)." });
    }

    const history = await fetchUserHistory(numericUserId);
    return res.status(200).json(history);
  } catch (error) {
    return res.status(500).json({ message: "Échec récupération historique." });
  }
};

const updateLeaveStatus = async (req, res) => {
  const { id } = req.params;
  const { action, type } = req.body; // type optional, recommended

  if (!id || (action !== "validate" && action !== "reject")) {
    return res.status(400).json({ message: "Paramètres manquants ou invalides." });
  }

  try {
    const scope = await getScope(req);
    if (!scope.userId) return res.status(401).json({ error: "Non authentifié" });

    const details = await getSpecificCaDetailsById(id, type);
    if (!details) return res.status(404).json({ message: "Demande non trouvée." });

    const targetUserId = details.user_id;

    // permission: admin OR direct manager of target user
    const canManageAll = scope.canSeeAll; // admin or Countrymanager
    const isManagerOfTarget = scope.directUnderusers.includes(targetUserId);

    if (!canManageAll && !isManagerOfTarget) {
      return res.status(403).json({ message: "Validation interdite (ni admin, ni manager direct)." });
    }

    // Optional hardening: block self-approval for non-admin
    if (!scope.isAdmin && targetUserId === scope.userId) {
      return res.status(403).json({ message: "Auto-validation interdite." });
    }

    const dateNow = new Date();
    const isApproved = action === "validate";

    let model;
    let updateData;

    if (details.requestType === "Leave") {
      model = prisma.leaves_leave;
      updateData = {
        approved: isApproved ? "Approved" : "Rejected",
        approval_date: dateNow,
        approval_user_id: scope.userId,
      };
    } else if (details.requestType === "Absence") {
      model = prisma.leaves_absence;
      updateData = {
        approved: isApproved ? "Approved" : "Rejected",
        approval_date: dateNow,
        approval_user_id: scope.userId,
      };
    } else {
      return res.status(400).json({ message: "Type non supporté." });
    }

    const updated = await model.update({
      where: { id: Number(id) },
      data: updateData,
    });

    return res.status(200).json({ message: "Statut mis à jour.", data: updated });
  } catch (error) {
    return res.status(error.status || 500).json({ message: error.message || "Échec mise à jour." });
  }
};

// **
//creation d'une demande de congé
const createLeave = async (req, res) => {
  try {
    const scope = await getScope(req);
    if (!scope.userId) {
      return res.status(401).json({ message: "Non authentifié." });
    }

    const {
      startDate,
      endDate,
      leaveTypeId,
      address,
      observation,
      attachement, // optional (filename only, for now)
    } = req.body;

    if (!startDate || !endDate || !leaveTypeId) {
      return res.status(400).json({ message: "Champs obligatoires manquants." });
    }

    const start = new Date(startDate);
    const end = new Date(endDate);

    if (isNaN(start.getTime()) || isNaN(end.getTime())) {
      return res.status(400).json({ message: "Dates invalides." });
    }

    if (start > end) {
      return res
        .status(400)
        .json({ message: "La date de début doit précéder la date de reprise." });
    }

    // Ensure leave type exists
    const leaveType = await prisma.leaves_leavetype.findUnique({
      where: { id: BigInt(leaveTypeId) },
      select: { id: true },
    });

    if (!leaveType) {
      return res.status(400).json({ message: "Type de congé invalide." });
    }

    const now = new Date();

    const leave = await prisma.leaves_leave.create({
      data: {
        start_date: start,
        end_date: end,
        leave_type_id: BigInt(leaveTypeId),
        user_id: scope.userId,
        author_id: scope.userId,
        address: address || null,
        observation: observation || null,
        attachement: attachement || null,
        approved: "Pending",
        added: now,
      },
    });

    return res.status(201).json({
      message: "Demande de congé créée avec succès.",
      data: leave,
    });
  } catch (error) {
    console.error("createLeave error:", error);
    return res.status(500).json({ message: "Erreur création congé." });
  }
};

/**
 * Compat alias (si ton caRoutes.js utilise encore l'ancien nom).
 * Supprime-le quand tu auras renommé tes routes proprement.
 */
const getAllLeavesAndHolidays = getAllLeavesAndAbsences;

module.exports = {
  getCaReferentiels,
  getAllLeavesAndAbsences,
  getAllLeavesAndHolidays, // alias temporaire
  getLeaveDetails,
  getUserHistory,
  updateLeaveStatus,
  createLeave,
};
