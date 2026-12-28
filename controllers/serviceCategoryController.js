// controllers/serviceCategoryController.js
import ServiceCategory from "../models/ServiceCategory.js";

const normalizeIconUrl = (url) =>
  typeof url === "string" ? url.replace(/^http:\/\/api\.hoodly\.co\.in/i, "https://api.hoodly.co.in") : url;

const sortBySerial = (items = []) =>
  [...items].sort((a, b) => {
    const sa = a?.serialNumber > 0 ? Number(a.serialNumber) : Number.MAX_SAFE_INTEGER;
    const sb = b?.serialNumber > 0 ? Number(b.serialNumber) : Number.MAX_SAFE_INTEGER;
    if (sa !== sb) return sa - sb;
    return new Date(a?.createdAt || 0) - new Date(b?.createdAt || 0);
  });

// Create category (Admin-only via JWT)
export const createServiceCategory = async (req, res) => {
  try {
    const { name, description, isFree, serialNumber = 0 } = req.body;

    if (!name) {
      return res.status(400).json({ message: "name is required" });
    }

    const exists = await ServiceCategory.findOne({ name }).lean();
    if (exists) {
      return res
        .status(409)
        .json({ message: "Service category with this name already exists" });
    }

    const category = await ServiceCategory.create({
      name,
      description,
      isFree: isFree === true,
      serialNumber: Number(serialNumber) || 0,
    });

    return res.status(201).json({
      message: "Service category created successfully",
      category,
    });
  } catch (err) {
    console.error("createServiceCategory error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// Get all categories (public, only active)
export const listServiceCategories = async (_req, res) => {
  try {
    const categories = await ServiceCategory.find({ isActive: true }).lean();
    const normalized = categories.map((c) => ({ ...c, icon: normalizeIconUrl(c.icon) }));
    return res.json({ categories: sortBySerial(normalized) });
  } catch (err) {
    console.error("listServiceCategories error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// Get single category by id
export const getServiceCategoryById = async (req, res) => {
  try {
    const { id } = req.params;
    const category = await ServiceCategory.findById(id).lean();
    if (!category) {
      return res.status(404).json({ message: "Service category not found" });
    }
    return res.json({ category });
  } catch (err) {
    console.error("getServiceCategoryById error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// Update category (Admin-only)
export const updateServiceCategory = async (req, res) => {
  try {
    const { id } = req.params;
    const { name, description, isActive, isFree, serialNumber } = req.body;

    const updateData = {};
    if (name !== undefined) updateData.name = name;
    if (description !== undefined) updateData.description = description;
    if (isActive !== undefined) updateData.isActive = isActive;
    if (isFree !== undefined) updateData.isFree = isFree;
    if (serialNumber !== undefined) updateData.serialNumber = Number(serialNumber) || 0;

    const category = await ServiceCategory.findByIdAndUpdate(
      id,
      updateData,
      { new: true, runValidators: true }
    );

    if (!category) {
      return res.status(404).json({ message: "Service category not found" });
    }

    return res.json({
      message: "Service category updated successfully",
      category,
    });
  } catch (err) {
    console.error("updateServiceCategory error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// Upload/Update Service Category Icon
export const updateServiceCategoryIcon = async (req, res) => {
  try {
    const { id } = req.params;
    if (!req.file) {
      return res.status(400).json({ message: "No icon file uploaded" });
    }
    const host = req.get("host") || "";
    const proto = host.includes("localhost") || host.startsWith("127.") ? req.protocol : "https";
    const iconUrl = `${proto}://${host}/uploads/category-icons/${req.file.filename}`;
    const category = await ServiceCategory.findByIdAndUpdate(
      id,
      { icon: iconUrl },
      { new: true }
    );
    if (!category) {
      return res.status(404).json({ message: "Service category not found" });
    }
    return res.json({ message: "Icon updated successfully", category });
  } catch (err) {
    console.error("updateServiceCategoryIcon error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// Admin: Toggle isFree on/off for a category
export const toggleFreeCategory = async (req, res) => {
  try {
    const category = await ServiceCategory.findById(req.params.id);
    if (!category) return res.status(404).json({ message: "Service category not found" });
    category.isFree = !category.isFree;
    await category.save();
    return res.json({
      message: `Category "${category.name}" is now ${category.isFree ? 'FREE ✅' : 'PAID 💳'}`,
      category,
    });
  } catch (err) {
    console.error("toggleFreeCategory error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// Soft delete (isActive = false)
export const deleteServiceCategory = async (req, res) => {
  try {
    const { id } = req.params;

    const category = await ServiceCategory.findByIdAndUpdate(
      id,
      { isActive: false },
      { new: true }
    );

    if (!category) {
      return res.status(404).json({ message: "Service category not found" });
    }

    return res.json({
      message: "Service category deactivated successfully",
      category,
    });
  } catch (err) {
    console.error("deleteServiceCategory error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};
