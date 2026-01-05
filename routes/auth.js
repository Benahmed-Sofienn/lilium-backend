// backend/routes/auth.js
const express = require('express');
const router = express.Router();
const rateLimit = require("express-rate-limit");

// On importe le controller qu'on vient de créer
const authController = require('../controllers/authController');
const requireAuth = require("../middleware/requireAuth");


const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 min
    max: 10,                  // 10 attempts per 15 min per IP
    standardHeaders: true,
    legacyHeaders: false,
    message: { message: "Trop de tentatives. Réessayez plus tard." },
});

// Définition des routes
router.post('/login',  loginLimiter,authController.login);
router.get("/me", requireAuth, authController.me);
router.get("/scope-users", requireAuth, authController.scopeUsers);


module.exports = router;