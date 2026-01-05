// middleware/uploadRapportImages.js
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const sharp = require("sharp");
const { PrismaClient } = require("@prisma/client");

// Base: .../media/rapports
const RAPPORTS_DIR = path.join(__dirname, "..", "media", "rapports");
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
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB per file
}).fields([
  { name: "image", maxCount: 1 },
  { name: "image2", maxCount: 1 },
]);

async function resolveUsername(req) {
  // 1) from token payload (best)
  const raw =
    req.user?.username ||
    req.user?.user?.username ||
    req.auth?.username ||
    null;

  let username = sanitizeUsername(raw);
  if (username) return username;

  // 2) fallback: fetch from DB using userId
  const userId = Number(req.user?.id);
  if (Number.isFinite(userId) && userId > 0) {
    const u = await prisma.auth_user.findUnique({
      where: { id: userId },
      select: { username: true },
    });
    username = sanitizeUsername(u?.username);
    if (username) return username;

    // 3) last resort: stable folder name based on id
    return `user_${userId}`;
  }

  return null;
}

/**
 * uploadRapportImages
 * - min 1 image, max 2
 * - converts to JPG
 * - saves to /media/rapports/<username>/
 * - names: <username><YYYYMMDD>.jpg and <username><YYYYMMDD>2.jpg
 * - overwrites existing files
 * - exposes DB-ready URLs on req.rapportImages: { image, image2 }
 */
function uploadRapportImages(req, res, next) {
  multerUpload(req, res, async (err) => {
    try {
      if (err) return next(err);

      const username = await resolveUsername(req);
      if (!username) {
        return next(new Error("Utilisateur non identifié (username/userId manquant)."));
      }

      const f1 = req.files?.image?.[0] || null;
      const f2 = req.files?.image2?.[0] || null;

      if (!f1 && !f2) {
        return next(new Error("Au moins 1 image est requise (image ou image2)."));
      }

      const primaryFile = f1 || f2;            // if only image2 was sent, it becomes primary
      const secondaryFile = f1 && f2 ? f2 : null;

      const yyyymmdd = formatYYYYMMDD(new Date());
      const userDir = path.join(RAPPORTS_DIR, username);
      ensureDirSync(userDir);

      const filename1 = `${username}${yyyymmdd}.jpg`;
      const absPath1 = path.join(userDir, filename1);
      const url1 = `/media/rapports/${username}/${filename1}`;

      let url2 = null;
      if (secondaryFile) {
        const filename2 = `${username}${yyyymmdd}2.jpg`;
        const absPath2 = path.join(userDir, filename2);
        url2 = `/media/rapports/${username}/${filename2}`;

        await sharp(secondaryFile.buffer).rotate().jpeg({ quality: 85 }).toFile(absPath2);
      }

      await sharp(primaryFile.buffer).rotate().jpeg({ quality: 85 }).toFile(absPath1);

      req.rapportImages = {
        image: url1,
        image2: url2,
      };

      return next();
    } catch (e) {
      return next(e);
    }
  });
}

module.exports = { uploadRapportImages, RAPPORTS_DIR };
