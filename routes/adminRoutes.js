import express from "express";
import { createAdmin, loginAdmin, listAdmins, logoutAll, updateMyAdminCredentials } from "../controllers/adminController.js";
import { requireAuth } from "../middleware/auth.js";

const router = express.Router();

router.post("/create", createAdmin);
router.post("/login", loginAdmin);

// protected routes
router.get("/list", requireAuth, listAdmins);
router.put("/me/credentials", requireAuth, updateMyAdminCredentials);
router.post("/logout-all", requireAuth, logoutAll);

export default router;
