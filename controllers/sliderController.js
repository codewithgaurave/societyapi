// controllers/sliderController.js
import Slider from "../models/Slider.js";

const parsePincodes = (raw) => {
  if (raw === undefined || raw === null) return undefined;
  if (Array.isArray(raw)) {
    return raw.map((p) => String(p).trim()).filter(Boolean);
  }
  const str = String(raw).trim();
  if (!str) return [];
  if (str.startsWith("[")) {
    try {
      const parsed = JSON.parse(str);
      if (Array.isArray(parsed)) {
        return parsed.map((p) => String(p).trim()).filter(Boolean);
      }
    } catch (_) {}
  }
  return str
    .split(/[,\s]+/)
    .map((p) => p.trim())
    .filter(Boolean);
};

// ✅ Create slider (Admin)
export const createSlider = async (req, res) => {
  try {
    if (!req.user || !req.user.adminId) {
      return res.status(403).json({ message: "Admins only" });
    }

    const { title, description, targetUrl, sortOrder, pincodes } = req.body;

    const imageUrl = req.file?.path || req.file?.secure_url;
    if (!imageUrl) {
      return res.status(400).json({
        message: "sliderImage file is required",
      });
    }

    const parsedPincodes = parsePincodes(pincodes) || [];

    const slider = await Slider.create({
      title,
      description,
      imageUrl,
      targetUrl,
      sortOrder,
      pincodes: parsedPincodes,
    });

    return res.status(201).json({
      message: "Slider created successfully",
      slider,
    });
  } catch (err) {
    console.error("createSlider error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Public: get active sliders (for app / website, optional ?pincode=XXXXXX)
export const getActiveSliders = async (req, res) => {
  try {
    const { pincode } = req.query || {};
    const filter = { isActive: true };

    if (pincode && String(pincode).trim()) {
      const cleanPin = String(pincode).trim();
      filter.$or = [
        { pincodes: { $exists: false } },
        { pincodes: { $size: 0 } },
        { pincodes: cleanPin },
      ];
    }

    const sliders = await Slider.find(filter)
      .sort({ sortOrder: 1, createdAt: -1 })
      .lean();

    return res.json({ sliders });
  } catch (err) {
    console.error("getActiveSliders error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Admin: list all sliders (active + inactive)
export const listAllSliders = async (req, res) => {
  try {
    if (!req.user || !req.user.adminId) {
      return res.status(403).json({ message: "Admins only" });
    }

    const sliders = await Slider.find({})
      .sort({ sortOrder: 1, createdAt: -1 })
      .lean();

    return res.json({ sliders });
  } catch (err) {
    console.error("listAllSliders error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Admin: update slider (text + optional new image)
export const updateSlider = async (req, res) => {
  try {
    if (!req.user || !req.user.adminId) {
      return res.status(403).json({ message: "Admins only" });
    }

    const { id } = req.params;
    const { title, description, targetUrl, sortOrder, isActive, pincodes } = req.body;

    const updates = {};
    if (title !== undefined) updates.title = title;
    if (description !== undefined) updates.description = description;
    if (targetUrl !== undefined) updates.targetUrl = targetUrl;
    if (sortOrder !== undefined) updates.sortOrder = sortOrder;
    if (isActive !== undefined) updates.isActive = isActive;
    if (pincodes !== undefined) updates.pincodes = parsePincodes(pincodes) || [];

    const imageUrl = req.file?.path || req.file?.secure_url;
    if (imageUrl) {
      updates.imageUrl = imageUrl;
    }

    const slider = await Slider.findByIdAndUpdate(id, updates, {
      new: true,
      runValidators: true,
    }).lean();

    if (!slider) {
      return res.status(404).json({ message: "Slider not found" });
    }

    return res.json({
      message: "Slider updated successfully",
      slider,
    });
  } catch (err) {
    console.error("updateSlider error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Admin: delete / deactivate slider
export const deleteSlider = async (req, res) => {
  try {
    if (!req.user || !req.user.adminId) {
      return res.status(403).json({ message: "Admins only" });
    }

    const { id } = req.params;

    // soft delete: isActive = false
    const slider = await Slider.findByIdAndUpdate(
      id,
      { isActive: false },
      { new: true }
    ).lean();

    if (!slider) {
      return res.status(404).json({ message: "Slider not found" });
    }

    return res.json({
      message: "Slider deactivated successfully",
      slider,
    });
  } catch (err) {
    console.error("deleteSlider error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};
