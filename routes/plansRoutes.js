// plansRoutes.js
// Définition des routes Express (CommonJS)

const express = require("express");
const router = express.Router();

const plansController = require("../controllers/plansController");
const requireAuth = require('../middleware/requireAuth');

// Allow JWT token via query param for PDF download/open (mobile browser)
router.use((req, res, next) => {
  if (!req.headers.authorization && req.query && req.query.token) {
    req.headers.authorization = `Bearer ${String(req.query.token)}`;
  }
  next();
});

router.use(requireAuth);


// Dropdown users (scoped)
router.get("/scope-users", plansController.fetchScopeUsers);

// Webapp-like day view
router.get("/day", plansController.fetchPlanDay);

// List with filters (start/end OR month/year) + userId
router.get("/list", plansController.fetchPlansList);

// GP pdfs
router.get("/gp-commercial", plansController.downloadGpCommercial);
router.get("/gp-medical", plansController.downloadGpMedical);
// Create plan (day + user scope)
router.post("/", plansController.createPlan);

// Step 1: set regions (communes)
router.patch("/:id/regions", plansController.updatePlanRegions);

// Step 2 helper: dropdown candidates (medecins+pharmacies) for selected regions + concerned user
router.get("/communes", plansController.fetchCommunes);
router.post("/available-clients", plansController.fetchAvailableClients);
router.post("/bulk-create", plansController.bulkCreatePlans);


// Step 2: set clients to visit
router.patch("/:id/clients", plansController.updatePlanClients);

// Step 3: set tasks (optional)
router.patch("/:id/tasks", plansController.updatePlanTasks);


// Details
router.get("/:id", plansController.fetchPlanDetails);

// Validate
router.post("/validate/:id", plansController.validatePlanAction);


module.exports = router;
