// routes/userRoutes.js
const express = require("express");
const requireAuth = require("../middleware/requireAuth");

const {
  getUsersList,
  getUserDetail,
} = require("../controllers/userController");

const router = express.Router();
router.use(requireAuth);

router.get("/",  getUsersList);
router.get("/:id",  getUserDetail);


module.exports = router;
