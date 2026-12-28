import express from "express";
import { createAdmin, loginAdmin, listAdmins, logoutAll, updateMyAdminCredentials, getUserPanelLockKey, updateUserPanelLockKey, verifyUserPanelLockKey } from "../controllers/adminController.js";
import { requireAuth } from "../middleware/auth.js";

const router = express.Router();

router.post("/create", createAdmin);
router.post("/login", loginAdmin);

// protected routes
router.get("/list", requireAuth, listAdmins);
router.put("/me/credentials", requireAuth, updateMyAdminCredentials);
router.get("/user-panel-lock-key", requireAuth, getUserPanelLockKey);
router.put("/user-panel-lock-key", requireAuth, updateUserPanelLockKey);
router.post("/verify-user-panel-lock-key", requireAuth, verifyUserPanelLockKey);
router.post("/logout-all", requireAuth, logoutAll);

export default router;
