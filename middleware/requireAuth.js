// // middleware/requireAuth.js
// const jwt = require("jsonwebtoken");

// // NOTE: keep fallback only for local dev.
// // For production, remove the fallback and require JWT_SECRET to be set.
// const SECRET_KEY = process.env.JWT_SECRET || "mon_secret_super_securise_a_changer";

// module.exports = function requireAuth(req, res, next) {
//   try {
//     const header = req.headers.authorization || "";
//     const [type, token] = header.split(" ");

//     if (type !== "Bearer" || !token) {
//       return res.status(401).json({ message: "Non authentifié (token manquant)." });
//     }

//     const decoded = jwt.verify(token, SECRET_KEY, {
//       issuer: "lilium-api",
//     });

//     const userId = Number(decoded.sub);
//     if (!userId || Number.isNaN(userId)) {
//       return res.status(401).json({ message: "Token invalide." });
//     }

//     req.user = {
//       id: userId,
//       username: decoded.username,
//       is_superuser: !!decoded.is_superuser,
//     };

//     return next();
//   } catch (err) {
//     return res.status(401).json({ message: "Token invalide ou expiré." });
//   }
// };



// middleware/requireAuth.js
const jwt = require("jsonwebtoken");
const { PrismaClient } = require("@prisma/client");

// Single prisma instance for the process
const prisma = new PrismaClient();

// NOTE: keep fallback only for local dev.
// For production, remove the fallback and require JWT_SECRET to be set.
const SECRET_KEY = process.env.JWT_SECRET || "mon_secret_super_securise_a_changer";

module.exports = async function requireAuth(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const [type, token] = header.split(" ");

    if (type !== "Bearer" || !token) {
      return res.status(401).json({ message: "Non authentifié (token manquant)." });
    }

    const decoded = jwt.verify(token, SECRET_KEY, { issuer: "lilium-api" });

    const userId = Number(decoded.sub);
    if (!userId || Number.isNaN(userId)) {
      return res.status(401).json({ message: "Token invalide." });
    }

    // Expose decoded for other middlewares (your upload middleware checks req.auth?.username)
    req.auth = decoded;

    // Try to get username from token first (fast path)
    let username =
      decoded.username ||
      decoded.user?.username ||
      decoded.auth_user?.username ||
      decoded.email ||
      null;

    let isSuper = !!decoded.is_superuser;

    // If missing, fetch from DB (robust path)
    if (!username) {
      const u = await prisma.auth_user.findUnique({
        where: { id: userId },
        select: { username: true, is_superuser: true },
      });

      username = u?.username || String(userId); // safe fallback; upload middleware sanitizes it
      if (u && typeof u.is_superuser === "boolean") isSuper = u.is_superuser;
    }

    req.user = {
      id: userId,
      username,
      is_superuser: isSuper,
    };

    return next();
  } catch (err) {
    return res.status(401).json({ message: "Token invalide ou expiré." });
  }
};
