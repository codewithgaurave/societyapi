import express from "express";
import {
  registerUser,
  loginUser,
  verifyMobileForReset,
  resetPassword,
  getMyProfile,
  listUsers,
  setUserBlockStatus,
  setUserRwaStatus,
  updateMyProfile,
  adminUpdateUser,
  deleteUser,
  deleteMyAccount,
  setMyTatkalStatus,
  listTatkalUsers,
  getUserDetailsById,
  getAllUsersPublic,     
  getSocietyServiceUsersByLocation,
  getAllSocietyServiceUsers,
  listTatkalUsersByPincode,
  getUsersForMap,
  saveFcmToken,
  reorderProviders,
  sendSocietySos,
  getSocietySosAlerts,
  adminGetSosAlerts,
  adminDeleteSosAlert,
  adminDeleteExpiredSosAlerts,
  getSosSettings,
  updateSosSettings,
} from "../controllers/userController.js";
import { requireAuth } from "../middleware/auth.js";
import { uploadUserFields } from "../config/cloudinary.js";
import { requireActiveSubscription } from "../middleware/requireSubscription.js";

const router = express.Router();

// 🔹 PUBLIC: get all users (safe)
router.get("/public/all", getAllUsersPublic);

// 🔹 PUBLIC: get all users for map display
router.get("/public/map", getUsersForMap);

// 🔹 PUBLIC: get all tatkal-enabled service providers
router.get("/tatkal", listTatkalUsers);

router.get(
  "/tatkal/by-pincode",
  listTatkalUsersByPincode
);

// 🔹 PUBLIC: get full details of a user by id
router.get("/:id/details", getUserDetailsById);

// 🔹 Registration
router.post("/register", uploadUserFields, registerUser);

// 🔹 Login
router.post("/login", loginUser);

// 🔹 Forget Password - Step 1: Verify mobile number
router.post("/forget-password/verify", verifyMobileForReset);

// 🔹 Forget Password - Step 2: Reset password
router.post("/forget-password/reset", resetPassword);

// 🔹 User: own profile
router.get("/me", requireAuth, getMyProfile);

// 🔹 User: update own profile
router.put("/me", requireAuth, uploadUserFields, updateMyProfile);

// 🔹 User: delete own account
router.delete("/me", requireAuth, deleteMyAccount);

// 🔹 User: toggle tatkal seva
router.patch("/me/tatkal", requireAuth, setMyTatkalStatus);
router.post("/me/fcm-token", requireAuth, saveFcmToken);
router.post("/sos", requireAuth, sendSocietySos);
router.get("/sos", requireAuth, getSocietySosAlerts);

// 🔹 Admin: bulk reorder service providers
router.post("/admin/reorder-providers", requireAuth, reorderProviders);

// 🔹 Admin: SOS records & auto-delete settings
router.get("/admin/sos", requireAuth, adminGetSosAlerts);
router.get("/admin/sos/settings", requireAuth, getSosSettings);
router.put("/admin/sos/settings", requireAuth, updateSosSettings);
router.delete("/admin/sos/cleanup/expired", requireAuth, adminDeleteExpiredSosAlerts);
router.delete("/admin/sos/:id", requireAuth, adminDeleteSosAlert);

// 🔹 Admin: list all users
router.get("/", requireAuth, listUsers);

// 🔹 Admin: block/unblock user
router.patch("/:id/block", requireAuth, setUserBlockStatus);

// 🔹 Admin: toggle RWA status for user
router.patch("/:id/rwa-status", requireAuth, setUserRwaStatus);

// 🔹 Admin: update user
router.put("/:id", requireAuth, adminUpdateUser);

// 🔹 Admin: delete user
router.delete("/:id", requireAuth, deleteUser);

// 🔹 PUBLIC: society service users by location
router.get(
  "/public/society-service/by-location",
  getSocietyServiceUsersByLocation
);

// 🔹 DEBUG: get all society service users
router.get(
  "/debug/society-service/all",
  getAllSocietyServiceUsers
);


export default router;