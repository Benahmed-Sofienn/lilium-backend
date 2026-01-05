const multer = require("multer");
const path = require("path");
const fs = require("fs");
const sharp = require("sharp");
const { PrismaClient } = require("@prisma/client");

// Base: .../media/order_photo
const ORDER_PHOTO_DIR = path.join(__dirname, "..", "media", "order_photo");
const prisma = new PrismaClient();

function ensureDirSync(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function sanitizeUsername(username) {
  return String(username || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "");
}

function formatYYYYMMDD(d) {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}${mm}${dd}`;
}

function fileFilter(req, file, cb) {
  const ok = ["image/jpeg", "image/png", "image/webp"].includes(file.mimetype);
  if (!ok) return cb(new Error("Type de fichier non autorisé (jpeg/png/webp uniquement)."));
  cb(null, true);
}

const multerUpload = multer({
  storage: multer.memoryStorage(),
  fileFilter,
  limits: { fileSize: 7 * 1024 * 1024 }, // 7MB
}).single("image"); // champ attendu: image

async function resolveUsername(req) {
  // 1) token payload
  const raw =
    req.user?.username ||
    req.user?.user?.username ||
    req.auth?.username ||
    null;

  let username = sanitizeUsername(raw);
  if (username) return username;

  // 2) fallback DB: using userId
  const userId = Number(req.user?.id);
  if (Number.isFinite(userId) && userId > 0) {
    const u = await prisma.auth_user.findUnique({
      where: { id: userId },
      select: { username: true },
    });
    username = sanitizeUsername(u?.username);
    if (username) return username;

    return `user_${userId}`;
  }

  return null;
}

/**
 * uploadOrderPhoto
 * - 1 image required (field name: image)
 * - converts to JPG
 * - saves to /media/order_photo/<username>/
 * - names: <username>_<YYYYMMDD>_<timestamp>.jpg (no overwrite)
 * - exposes DB-ready path on req.orderPhoto: { image }
 * - also injects req.body.image so your controller can keep same logic
 */
function uploadOrderPhoto(req, res, next) {
  multerUpload(req, res, async (err) => {
    try {
      if (err) return next(err);

      const username = await resolveUsername(req);
      if (!username) {
        return next(new Error("Utilisateur non identifié (username/userId manquant)."));
      }

      const file = req.file || null;
      if (!file) {
        return next(new Error("Image requise (champ 'image')."));
      }

      const yyyymmdd = formatYYYYMMDD(new Date());
      const userDir = path.join(ORDER_PHOTO_DIR, username);
      ensureDirSync(userDir);

      const ts = Date.now();
      const filename = `${username}_${yyyymmdd}_${ts}.jpg`;

      const absPath = path.join(userDir, filename);

      // IMPORTANT: tu as dit que tu veux stocker "media/order_photo/<filename>" (exemple)
      // Ici je te fournis le chemin web-served standard (recommandé) : /media/order_photo/...
      const url = `/media/order_photo/${username}/${filename}`;

      await sharp(file.buffer).rotate().jpeg({ quality: 85 }).toFile(absPath);

      req.orderPhoto = { image: url };

      // Option: alimente req.body.image pour que createBonCommande ne change presque pas
      req.body.image = url;

      return next();
    } catch (e) {
      return next(e);
    }
  });
}

module.exports = { uploadOrderPhoto, ORDER_PHOTO_DIR };
