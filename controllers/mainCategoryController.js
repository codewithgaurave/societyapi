// controllers/mainCategoryController.js
import MainCategory from "../models/MainCategory.js";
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

// ✅ Create Main Category (Admin-only via JWT)
export const createMainCategory = async (req, res) => {
  try {
    const { name, description, serviceCategoryIds = [], serialNumber = 0 } = req.body;

    if (!name) {
      return res.status(400).json({ message: "name is required" });
    }

    // Check duplicate name
    const exists = await MainCategory.findOne({ name }).lean();
    if (exists) {
      return res
        .status(409)
        .json({ message: "Main category with this name already exists" });
    }

    // Optional: validate service category ids exist
    if (serviceCategoryIds.length > 0) {
      const count = await ServiceCategory.countDocuments({
        _id: { $in: serviceCategoryIds },
        isActive: true,
      });
      if (count !== serviceCategoryIds.length) {
        return res.status(400).json({
          message: "One or more serviceCategoryIds are invalid or inactive",
        });
      }
    }

    const mainCategory = await MainCategory.create({
      name,
      description,
      serviceCategories: serviceCategoryIds,
      serialNumber: Number(serialNumber) || 0,
    });

    return res.status(201).json({
      message: "Main category created successfully",
      mainCategory,
    });
  } catch (err) {
    console.error("createMainCategory error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Public: Get all active Main Categories (with active service categories)
export const listMainCategoriesPublic = async (_req, res) => {
  try {
    const mainCategories = await MainCategory.find({ isActive: true })
      .populate({
        path: "serviceCategories",
        match: { isActive: true }, // only active service categories
      })
      .lean();

    const normalized = mainCategories.map((mc) => ({
      ...mc,
      icon: normalizeIconUrl(mc.icon),
      serviceCategories: Array.isArray(mc.serviceCategories)
        ? mc.serviceCategories.map((sc) => ({ ...sc, icon: normalizeIconUrl(sc.icon) }))
        : mc.serviceCategories,
    }));

    return res.json({ mainCategories: sortBySerial(normalized) });
  } catch (err) {
    console.error("listMainCategoriesPublic error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Admin: Get all Main Categories (active + inactive)
export const listMainCategoriesAdmin = async (_req, res) => {
  try {
    const mainCategories = await MainCategory.find({})
      .populate("serviceCategories")
      .lean();

    const normalized = mainCategories.map((mc) => ({
      ...mc,
      icon: normalizeIconUrl(mc.icon),
      serviceCategories: Array.isArray(mc.serviceCategories)
        ? mc.serviceCategories.map((sc) => ({ ...sc, icon: normalizeIconUrl(sc.icon) }))
        : mc.serviceCategories,
    }));

    return res.json({ mainCategories: sortBySerial(normalized) });
  } catch (err) {
    console.error("listMainCategoriesAdmin error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Public: Get single active Main Category by id
export const getMainCategoryByIdPublic = async (req, res) => {
  try {
    const { id } = req.params;

    const mainCategory = await MainCategory.findOne({
      _id: id,
      isActive: true,
    })
      .populate({
        path: "serviceCategories",
        match: { isActive: true },
      })
      .lean();

    if (!mainCategory) {
      return res.status(404).json({ message: "Main category not found" });
    }

    return res.json({ mainCategory });
  } catch (err) {
    console.error("getMainCategoryByIdPublic error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Admin: Get single Main Category (active/inactive)
export const getMainCategoryByIdAdmin = async (req, res) => {
  try {
    const { id } = req.params;

    const mainCategory = await MainCategory.findById(id)
      .populate("serviceCategories")
      .lean();

    if (!mainCategory) {
      return res.status(404).json({ message: "Main category not found" });
    }

    return res.json({ mainCategory });
  } catch (err) {
    console.error("getMainCategoryByIdAdmin error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Update Main Category (Admin-only)
// Can update: name, description, isActive, serviceCategoryIds
export const updateMainCategory = async (req, res) => {
  try {
    const { id } = req.params;
    const { name, description, isActive, serviceCategoryIds, serialNumber } = req.body;

    const updateData = {};

    if (name !== undefined) updateData.name = name;
    if (description !== undefined) updateData.description = description;
    if (isActive !== undefined) updateData.isActive = isActive;
    if (serialNumber !== undefined) updateData.serialNumber = Number(serialNumber) || 0;
    if (serviceCategoryIds !== undefined) {
      // validate service category ids if provided
      if (serviceCategoryIds.length > 0) {
        const count = await ServiceCategory.countDocuments({
          _id: { $in: serviceCategoryIds },
        });
        if (count !== serviceCategoryIds.length) {
          return res.status(400).json({
            message: "One or more serviceCategoryIds are invalid",
          });
        }
      }
      updateData.serviceCategories = serviceCategoryIds;
    }

    const mainCategory = await MainCategory.findByIdAndUpdate(id, updateData, {
      new: true,
      runValidators: true,
    }).populate("serviceCategories");

    if (!mainCategory) {
      return res.status(404).json({ message: "Main category not found" });
    }

    return res.json({
      message: "Main category updated successfully",
      mainCategory,
    });
  } catch (err) {
    console.error("updateMainCategory error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Upload/Update Main Category Icon
export const updateMainCategoryIcon = async (req, res) => {
  try {
    const { id } = req.params;
    if (!req.file) {
      return res.status(400).json({ message: "No icon file uploaded" });
    }
    const host = req.get("host") || "";
    const proto = host.includes("localhost") || host.startsWith("127.") ? req.protocol : "https";
    const iconUrl = `${proto}://${host}/uploads/category-icons/${req.file.filename}`;
    const mainCategory = await MainCategory.findByIdAndUpdate(
      id,
      { icon: iconUrl },
      { new: true }
    ).populate("serviceCategories");
    if (!mainCategory) {
      return res.status(404).json({ message: "Main category not found" });
    }
    return res.json({ message: "Icon updated successfully", mainCategory });
  } catch (err) {
    console.error("updateMainCategoryIcon error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Reorder Service Categories inside a Main Category (Admin-only)
export const reorderMainCategoryServices = async (req, res) => {
  try {
    const { id } = req.params;
    const { serviceCategoryIds } = req.body;

    if (!Array.isArray(serviceCategoryIds)) {
      return res.status(400).json({ message: "serviceCategoryIds array is required" });
    }

    const mainCategory = await MainCategory.findByIdAndUpdate(
      id,
      { serviceCategories: serviceCategoryIds },
      { new: true }
    ).populate("serviceCategories");

    if (!mainCategory) {
      return res.status(404).json({ message: "Main category not found" });
    }

    return res.json({
      message: "Services order updated successfully",
      mainCategory,
    });
  } catch (err) {
    console.error("reorderMainCategoryServices error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Delete Main Category permanently
export const deleteMainCategory = async (req, res) => {
  try {
    const { id } = req.params;

    const mainCategory = await MainCategory.findByIdAndDelete(id);

    if (!mainCategory) {
      return res.status(404).json({ message: "Main category not found" });
    }

    return res.json({
      message: "Main category deleted successfully",
      mainCategory,
    });
  } catch (err) {
    console.error("deleteMainCategory error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};
