import jwt from "jsonwebtoken";
import bcrypt from "bcrypt";
import Admin from "../models/Admin.js";
import SystemSetting from "../models/SystemSetting.js";

const JWT_SECRET = process.env.JWT_SECRET;
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || "365d";
const SALT_ROUNDS = parseInt(process.env.BCRYPT_SALT_ROUNDS || "12", 10);

// helpers
const signJwt = (admin) =>
  jwt.sign(
    { sub: String(admin._id), adminId: admin.adminId, tv: admin.tokenVersion },
    JWT_SECRET,
    {
      expiresIn: JWT_EXPIRES_IN,
    }
  );

// Create Admin
export const createAdmin = async (req, res) => {
  try {
    // debug (optional)
    // console.log("createAdmin headers:", req.headers);
    // console.log("createAdmin body:", req.body);

    if (!req.body || Object.keys(req.body).length === 0) {
      return res.status(400).json({
        message:
          "Request body is empty. Make sure you are sending JSON and Content-Type: application/json",
      });
    }

    const { adminId, password, name, panelType } = req.body;

    if (!adminId || !password) {
      return res
        .status(400)
        .json({ message: "adminId and password are required." });
    }

    const exists = await Admin.findOne({ adminId }).lean();
    if (exists) {
      return res
        .status(409)
        .json({ message: "Admin with this adminId already exists." });
    }

    const resolvedPanelType = ["admin", "operator", "both"].includes(panelType)
      ? panelType
      : "admin";

    const hash = await bcrypt.hash(password, SALT_ROUNDS);
    const admin = await Admin.create({
      adminId,
      password: hash,
      name,
      panelType: resolvedPanelType,
    });

    return res.status(201).json({
      message: "Admin created successfully",
      admin: {
        adminId: admin.adminId,
        name: admin.name,
        panelType: admin.panelType,
        id: admin._id,
      },
    });
  } catch (err) {
    console.error("createAdmin error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// Login Admin / Operator (panelType: "admin" | "operator")
export const loginAdmin = async (req, res) => {
  try {
    if (!req.body || Object.keys(req.body).length === 0) {
      return res.status(400).json({
        message:
          "Request body is empty. Make sure you are sending JSON and Content-Type: application/json",
      });
    }

    const { adminId, password, panelType } = req.body;

    if (!adminId || !password) {
      return res
        .status(400)
        .json({ message: "adminId and password are required." });
    }

    const admin = await Admin.findOne({ adminId }).select(
      "+password +tokenVersion"
    );
    if (!admin)
      return res.status(401).json({ message: "Invalid credentials." });

    // Enforce separate panel credentials when panelType is specified
    if (panelType === "admin" && admin.panelType !== "admin" && admin.panelType !== "both") {
      return res.status(403).json({
        message: "Please use Admin Panel credentials to log in here.",
      });
    }
    if (panelType === "operator" && admin.panelType !== "operator" && admin.panelType !== "both") {
      return res.status(403).json({
        message: "Please use User/Operator Panel credentials to log in here.",
      });
    }

    const ok = await bcrypt.compare(password, admin.password);
    if (!ok) return res.status(401).json({ message: "Invalid credentials." });

    const token = signJwt(admin);

    return res.json({
      message: "Login successful",
      admin: {
        adminId: admin.adminId,
        name: admin.name,
        panelType: admin.panelType,
        id: admin._id,
      },
      token,
    });
  } catch (err) {
    console.error("loginAdmin error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// Update own Admin / Operator credentials (User ID and/or Password)
export const updateMyAdminCredentials = async (req, res) => {
  try {
    const id = req.user?.sub;
    if (!id) return res.status(401).json({ message: "Unauthorized" });

    const { currentPassword, newAdminId, newPassword } = req.body;
    if (!currentPassword) {
      return res.status(400).json({ message: "Current password is required." });
    }
    if (!newAdminId?.trim() && !newPassword?.trim()) {
      return res.status(400).json({
        message: "Provide a new User ID or new Password to update.",
      });
    }

    const admin = await Admin.findById(id).select("+password +tokenVersion");
    if (!admin) return res.status(404).json({ message: "Account not found." });

    const ok = await bcrypt.compare(currentPassword, admin.password);
    if (!ok) {
      return res.status(401).json({ message: "Current password is incorrect." });
    }

    if (newAdminId && newAdminId.trim() && newAdminId.trim() !== admin.adminId) {
      const taken = await Admin.findOne({
        adminId: newAdminId.trim(),
        _id: { $ne: admin._id },
      }).lean();
      if (taken) {
        return res.status(409).json({ message: "This User ID is already in use." });
      }
      admin.adminId = newAdminId.trim();
    }

    if (newPassword && newPassword.trim()) {
      if (newPassword.trim().length < 6) {
        return res.status(400).json({
          message: "New password must be at least 6 characters.",
        });
      }
      admin.password = await bcrypt.hash(newPassword.trim(), SALT_ROUNDS);
    }

    await admin.save();

    return res.json({
      message: "Credentials updated successfully",
      admin: {
        adminId: admin.adminId,
        name: admin.name,
        panelType: admin.panelType,
        id: admin._id,
      },
    });
  } catch (err) {
    console.error("updateMyAdminCredentials error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// Ensure default separate Admin & Operator accounts exist
export const ensureDefaultPanelAccounts = async () => {
  try {
    const adminExists = await Admin.findOne({ panelType: "admin" }).lean();
    if (!adminExists) {
      const hash = await bcrypt.hash("HoodlyAdmin@2026", SALT_ROUNDS);
      await Admin.findOneAndUpdate(
        { adminId: "hoodly_admin" },
        {
          adminId: "hoodly_admin",
          password: hash,
          name: "Hoodly Super Admin",
          panelType: "admin",
        },
        { upsert: true, new: true }
      );
      console.log("✅ Seeded Admin Panel account: hoodly_admin");
    }

    const operatorExists = await Admin.findOne({ panelType: "operator" }).lean();
    if (!operatorExists) {
      const hash = await bcrypt.hash("HoodlyUser@2026", SALT_ROUNDS);
      await Admin.findOneAndUpdate(
        { adminId: "hoodly_operator" },
        {
          adminId: "hoodly_operator",
          password: hash,
          name: "Hoodly User Panel Operator",
          panelType: "operator",
        },
        { upsert: true, new: true }
      );
      console.log("✅ Seeded Operator Panel account: hoodly_operator");
    }
  } catch (err) {
    console.error("ensureDefaultPanelAccounts error:", err.message);
  }
};

// List Admins (protected)
export const listAdmins = async (_req, res) => {
  try {
    const admins = await Admin.find(
      {},
      { adminId: 1, name: 1, createdAt: 1, updatedAt: 1 }
    ).lean();
    return res.json({ admins });
  } catch (err) {
    console.error("listAdmins error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

const USER_PANEL_LOCK_SETTING_KEY = "user_panel_lock_key";
const DEFAULT_USER_PANEL_LOCK_KEY = "HOODLY2026";

// Get current User Panel lock key (Admin Panel only)
export const getUserPanelLockKey = async (req, res) => {
  try {
    const admin = await Admin.findById(req.user?.sub).select("panelType").lean();
    if (!admin || admin.panelType === "operator") {
      return res.status(403).json({ message: "Only Admin Panel can view or manage the User Panel lock key." });
    }
    const doc = await SystemSetting.findOne({ key: USER_PANEL_LOCK_SETTING_KEY }).lean();
    const lockKey = doc?.value ? String(doc.value).trim() : DEFAULT_USER_PANEL_LOCK_KEY;
    return res.json({ lockKey });
  } catch (err) {
    console.error("getUserPanelLockKey error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// Update User Panel lock key (Admin Panel only)
export const updateUserPanelLockKey = async (req, res) => {
  try {
    const admin = await Admin.findById(req.user?.sub).select("panelType").lean();
    if (!admin || admin.panelType === "operator") {
      return res.status(403).json({ message: "Only Admin Panel can change the User Panel lock key." });
    }
    const nextKey = String(req.body?.lockKey || "").trim();
    if (nextKey.length < 4) {
      return res.status(400).json({ message: "Lock key must be at least 4 characters." });
    }
    await SystemSetting.findOneAndUpdate(
      { key: USER_PANEL_LOCK_SETTING_KEY },
      {
        key: USER_PANEL_LOCK_SETTING_KEY,
        value: nextKey,
        description: "Unlock key for User/Operator Panel sections",
      },
      { upsert: true, new: true }
    );
    return res.json({
      message: "User Panel lock key updated successfully",
      lockKey: nextKey,
    });
  } catch (err) {
    console.error("updateUserPanelLockKey error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// Verify User Panel lock key (called from User/Operator Panel)
export const verifyUserPanelLockKey = async (req, res) => {
  try {
    const entered = String(req.body?.code || "").trim().toUpperCase();
    if (!entered) {
      return res.status(400).json({ valid: false, message: "Unlock code is required." });
    }
    const doc = await SystemSetting.findOne({ key: USER_PANEL_LOCK_SETTING_KEY }).lean();
    const expected = (doc?.value ? String(doc.value).trim() : DEFAULT_USER_PANEL_LOCK_KEY).toUpperCase();
    if (entered === expected) {
      return res.json({ valid: true });
    }
    return res.status(403).json({ valid: false, message: "Invalid unlock code. Please contact Admin." });
  } catch (err) {
    console.error("verifyUserPanelLockKey error:", err);
    return res.status(500).json({ valid: false, message: "Server error" });
  }
};

// Optional: logout-all (invalidate old tokens by bumping tokenVersion)
export const logoutAll = async (req, res) => {
  try {
    const admin = await Admin.findById(req.user.sub).select("+tokenVersion");
    if (!admin) return res.status(404).json({ message: "Admin not found" });
    admin.tokenVersion += 1;
    await admin.save();
    res.json({ message: "Logged out from all sessions" });
  } catch (err) {
    console.error("logoutAll error:", err);
    res.status(500).json({ message: "Server error" });
  }
};
