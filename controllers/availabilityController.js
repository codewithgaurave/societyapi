// controllers/availabilityController.js
import Availability from "../models/Availability.js";
import User from "../models/User.js";
import { getPlanDetails } from "./subscriptionController.js";
import axios from "axios";
import { sendMulticastNotification } from "../services/notificationService.js";

// Helper: HH:mm basic validation
const isValidTime = (t) => /^\d{2}:\d{2}$/.test(t);

// Helper: normalize colonyIds from body
const normalizeColonyIds = (colonyIds) => {
  if (!colonyIds) return [];
  if (Array.isArray(colonyIds)) return colonyIds.filter(Boolean);
  // if string (e.g. single id or comma separated)
  if (typeof colonyIds === "string") {
    if (colonyIds.includes(",")) {
      return colonyIds
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
    }
    return [colonyIds.trim()];
  }
  return [];
};

// ✅ Add availability (by token - logged in user)
// availabilityType: "single" | "range" | "always"
export const addMyAvailability = async (req, res) => {
  try {
    const userId = req.user?.sub;
    if (!userId) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const {
      availabilityType = "single",
      date,
      startDate,
      endDate,
      startTime,
      endTime,
      isAvailable,
      notes,
      colonyIds,
      lat, // ✅ GPS
      lng, // ✅ GPS
      address, // ✅ Manual address
    } = req.body;

    if (!startTime || !endTime) {
      return res.status(400).json({ message: "startTime aur endTime required hain" });
    }

    if (!isValidTime(startTime) || !isValidTime(endTime)) {
      return res.status(400).json({ message: "startTime/endTime HH:mm format mein hona chahiye" });
    }

    if (!["single", "range", "always"].includes(availabilityType)) {
      return res.status(400).json({ message: "availabilityType: single, range, ya always hona chahiye" });
    }

    const user = await User.findById(userId).lean();
    if (!user) return res.status(404).json({ message: "User not found" });
    if (user.role !== "society service") {
      return res.status(400).json({ message: "Only society service users can set availability" });
    }

    // Check subscription plan allowance for Add Availability
    const planDetails = await getPlanDetails(user.activePlan || "free", "society service");
    if (planDetails?.limits?.availabilityEnabled === false) {
      return res.status(403).json({
        message: "Your current subscription plan does not allow adding availability. Please upgrade your plan.",
      });
    }

    const coloniesArr = normalizeColonyIds(colonyIds);

    // ✅ Location Geocoding Logic
    let locationData = { type: "Point", coordinates: [0, 0] };
    let cityData = null;
    let stateData = null;
    let pincodeData = null;
    let finalAddress = address;

    if (lat && lng) {
      locationData = {
        type: "Point",
        coordinates: [parseFloat(lng), parseFloat(lat)]
      };
    }

    if ((lat && lng) || address) {
      try {
        const addressString = (lat && lng) ? `${lat},${lng}` : `${address}, India`;
        const mode = (lat && lng) ? "latlng" : "address";
        const geoUrl = `https://maps.googleapis.com/maps/api/geocode/json?${mode}=${encodeURIComponent(addressString)}&key=${process.env.GOOGLE_MAP_API_KEY}`;

        const geoResponse = await axios.get(geoUrl, { timeout: 4000 });

        if (geoResponse.data.status === "OK" && geoResponse.data.results.length > 0) {
          const result = geoResponse.data.results[0];

          if (!lat && !lng) {
            locationData = {
              type: "Point",
              coordinates: [result.geometry.location.lng, result.geometry.location.lat]
            };
          }

          for (const res of geoResponse.data.results) {
            const components = res.address_components;
            
            components.forEach(comp => {
              const types = comp.types;
              
              if (!cityData) {
                if (types.includes("locality") || 
                    types.includes("administrative_area_level_2") || 
                    types.includes("sublocality_level_1") ||
                    types.includes("sublocality")) {
                  cityData = comp.long_name;
                }
              }
              if (!stateData && types.includes("administrative_area_level_1")) {
                stateData = comp.long_name;
              }
              if (!pincodeData && types.includes("postal_code")) {
                pincodeData = comp.long_name;
              }
            });

            if (cityData && stateData && pincodeData) break; 
          }

          if (!cityData) {
            cityData = result.address_components?.find(c => 
              c.types.includes("locality") || c.types.includes("administrative_area_level_2")
            )?.long_name || null;
          }
          if (!stateData) {
            stateData = result.address_components?.find(c => 
              c.types.includes("administrative_area_level_1")
            )?.long_name || null;
          }
          if (!pincodeData) {
            pincodeData = result.address_components?.find(c => 
              c.types.includes("postal_code")
            )?.long_name || null;
          }
          
          if (!finalAddress) finalAddress = result.formatted_address;

          console.log(`📍 Availability Geocoding: City=${cityData}, State=${stateData}, Pincode=${pincodeData}`);
        }
      } catch (geoErr) {
        console.error("Availability geocoding error:", geoErr.message);
      }
    }

    const availData = {
      user: userId,
      availabilityType,
      startTime,
      endTime,
      isAvailable: typeof isAvailable === "boolean" ? isAvailable : true,
      notes,
      colonies: coloniesArr,
      location: locationData,
      address: finalAddress,
      city: cityData,
      state: stateData,
      ...(pincodeData
        ? { pincode: Number(pincodeData) }
        : req.body.pincode
        ? { pincode: Number(req.body.pincode) }
        : user.pincode
        ? { pincode: Number(user.pincode) }
        : {})
    };

    if (availabilityType === "single") {
      if (!date) return res.status(400).json({ message: "single type ke liye date required hai" });
      const d = new Date(date);
      if (Number.isNaN(d.getTime())) return res.status(400).json({ message: "Invalid date" });
      availData.date = d;

    } else if (availabilityType === "range") {
      if (!startDate || !endDate) return res.status(400).json({ message: "range type ke liye startDate aur endDate required hain" });
      const s = new Date(startDate);
      const e = new Date(endDate);
      if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return res.status(400).json({ message: "Invalid date format" });
      if (e < s) return res.status(400).json({ message: "endDate, startDate se pehle nahi ho sakti" });
      availData.startDate = s;
      availData.endDate = e;

    }
    // always type ke liye koi date nahi chahiye

    const availability = await Availability.create(availData);

    const populated = await Availability.findById(availability._id)
      .populate("user", "fullName mobileNumber serviceCategory role tatkalEnabled")
      .populate("colonies", "name address city pincode")
      .lean();

    // 🔔 Notify nearby members async
    setImmediate(async () => {
      try {
        const workerLat = lat ? parseFloat(lat) : null;
        const workerLng = lng ? parseFloat(lng) : null;
        const workerPincode = pincodeData || user.pincode;

        const workerCategory = await (await import("../models/ServiceCategory.js")).default
          .findById(user.serviceCategory).lean();
        const categoryName = workerCategory?.name || "Service";

        let members;

        if (workerLat && workerLng) {
          // 📍 10km radius geo-based search
          members = await User.find({
            role: "society member",
            isBlocked: false,
            fcmToken: { $ne: null },
            location: {
              $near: {
                $geometry: { type: "Point", coordinates: [workerLng, workerLat] },
                $maxDistance: 10000, // 10km
              },
            },
          }).select("fcmToken").lean();
        } else {
          // Fallback: same pincode
          members = await User.find({
            role: "society member",
            isBlocked: false,
            pincode: Number(workerPincode),
            fcmToken: { $ne: null },
          }).select("fcmToken").lean();
        }

        const tokens = members.map(m => m.fcmToken).filter(Boolean);
        if (tokens.length > 0) {
          await sendMulticastNotification(
            tokens,
            `${categoryName} Available Near You! 🎉`,
            `${user.fullName} is now available for ${categoryName} in your area.`,
            { type: "worker_available", workerId: userId }
          );
          console.log(`📲 Notified ${tokens.length} members about worker availability`);
        }
      } catch (err) {
        console.error("Availability notification error:", err.message);
      }
    });

    return res.status(201).json({
      message: "Availability added successfully",
      availability: populated,
    });
  } catch (err) {
    console.error("addMyAvailability error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Edit availability (only owner or admin)
export const updateAvailability = async (req, res) => {
  try {
    const auth = req.user || {};
    const { id } = req.params;
    const { availabilityType, date, startDate, endDate, startTime, endTime, isAvailable, notes, colonyIds, lat, lng, address } = req.body;

    const availability = await Availability.findById(id);
    if (!availability) {
      return res.status(404).json({ message: "Availability not found" });
    }

    // Authorization: user owner or admin
    const isAdmin = !!auth.adminId;
    const isOwner = auth.sub && String(availability.user) === String(auth.sub);

    if (!isAdmin && !isOwner) {
      return res.status(403).json({ message: "Not allowed" });
    }

    const updates = {};

    if (availabilityType !== undefined) {
      if (!["single", "range", "always"].includes(availabilityType)) {
        return res.status(400).json({ message: "Invalid availabilityType" });
      }
      updates.availabilityType = availabilityType;
    }

    if (date !== undefined) {
      const d = new Date(date);
      if (Number.isNaN(d.getTime())) {
        return res.status(400).json({ message: "Invalid date format" });
      }
      updates.date = d;
    }

    if (startDate !== undefined) {
      const s = new Date(startDate);
      if (Number.isNaN(s.getTime())) {
        return res.status(400).json({ message: "Invalid startDate format" });
      }
      updates.startDate = s;
    }

    if (endDate !== undefined) {
      const e = new Date(endDate);
      if (Number.isNaN(e.getTime())) {
        return res.status(400).json({ message: "Invalid endDate format" });
      }
      updates.endDate = e;
    }

    if (startTime !== undefined) {
      if (!isValidTime(startTime)) {
        return res.status(400).json({ message: "Invalid startTime format" });
      }
      updates.startTime = startTime;
    }

    if (endTime !== undefined) {
      if (!isValidTime(endTime)) {
        return res.status(400).json({ message: "Invalid endTime format" });
      }
      updates.endTime = endTime;
    }

    if (isAvailable !== undefined) updates.isAvailable = !!isAvailable;
    if (notes !== undefined) updates.notes = notes;

    if (colonyIds !== undefined) {
      updates.colonies = normalizeColonyIds(colonyIds);
    }

    // ✅ Location Updates
    if (lat !== undefined && lng !== undefined) {
      updates.location = {
        type: "Point",
        coordinates: [parseFloat(lng), parseFloat(lat)]
      };
    }
    if (address !== undefined) updates.address = address;

    const updated = await Availability.findByIdAndUpdate(id, updates, {
      new: true,
      runValidators: true,
    })
      .populate("user", "fullName mobileNumber serviceCategory role tatkalEnabled")
      .populate("colonies", "name address city pincode")
      .lean();

    return res.json({
      message: "Availability updated successfully",
      availability: updated,
    });
  } catch (err) {
    console.error("updateAvailability error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Delete availability (only owner or admin)
export const deleteAvailability = async (req, res) => {
  try {
    const auth = req.user || {};
    const { id } = req.params;

    const availability = await Availability.findById(id);
    if (!availability) {
      return res.status(404).json({ message: "Availability not found" });
    }

    const isAdmin = !!auth.adminId;
    const isOwner = auth.sub && String(availability.user) === String(auth.sub);

    if (!isAdmin && !isOwner) {
      return res.status(403).json({ message: "Not allowed" });
    }

    const deleted = await Availability.findByIdAndDelete(id)
      .populate("user", "fullName mobileNumber serviceCategory role tatkalEnabled")
      .populate("colonies", "name address city pincode")
      .lean();

    return res.json({
      message: "Availability deleted successfully",
      availability: deleted,
    });
  } catch (err) {
    console.error("deleteAvailability error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Show all availability (admin / public)
// GET /api/availability
export const getAllAvailability = async (req, res) => {
  try {
    const { pincode, colonyId } = req.query || {};
    const filter = {};
    if (pincode) filter.pincode = Number(pincode);
    if (colonyId) filter.colonies = colonyId;

    const list = await Availability.find(filter)
      .populate("user", "fullName mobileNumber serviceCategory role tatkalEnabled")
      .populate("colonies", "name address city pincode")
      .sort({ date: 1, startTime: 1 })
      .lean();

    return res.json({ availability: list });
  } catch (err) {
    console.error("getAllAvailability error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Show my availability (by token)
// GET /api/availability/me
export const getMyAvailability = async (req, res) => {
  try {
    const userId = req.user?.sub;
    if (!userId) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const list = await Availability.find({ user: userId })
      .populate("colonies", "name address city pincode")
      .sort({ date: 1, startTime: 1 })
      .lean();

    return res.json({ availability: list });
  } catch (err) {
    console.error("getMyAvailability error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Show availability by userId (public / admin)
// GET /api/availability/user/:userId
export const getAvailabilityByUserId = async (req, res) => {
  try {
    const { userId } = req.params;

    const list = await Availability.find({ user: userId })
      .populate("colonies", "name address city pincode")
      .sort({ date: 1, startTime: 1 })
      .lean();

    return res.json({ availability: list });
  } catch (err) {
    console.error("getAvailabilityByUserId error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Get single availability by id
// GET /api/availability/:id
export const getAvailabilityById = async (req, res) => {
  try {
    const { id } = req.params;

    const availability = await Availability.findById(id)
      .populate("user", "fullName mobileNumber serviceCategory role tatkalEnabled")
      .populate("colonies", "name address city pincode")
      .lean();

    if (!availability) {
      return res.status(404).json({ message: "Availability not found" });
    }

    return res.json({ availability });
  } catch (err) {
    console.error("getAvailabilityById error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Admin Toggle User Availability
// PATCH /api/availability/admin/toggle/:userId
export const adminToggleUserAvailability = async (req, res) => {
  try {
    if (!req.user || !req.user.adminId) {
      return res.status(403).json({ message: "Admins only" });
    }

    const { userId } = req.params;
    const { isAvailable } = req.body;

    let availability = await Availability.findOne({ user: userId });

    if (!availability) {
      const user = await User.findById(userId).lean();
      if (!user) return res.status(404).json({ message: "User not found" });

      availability = await Availability.create({
        user: userId,
        availabilityType: "always",
        startTime: "09:00",
        endTime: "21:00",
        isAvailable: isAvailable === undefined ? true : !!isAvailable,
        colonies: [],
        pincode: user.pincode,
        address: user.address,
      });
    } else {
      await Availability.updateMany({ user: userId }, { $set: { isAvailable: isAvailable === undefined ? true : !!isAvailable } });
      availability.isAvailable = isAvailable === undefined ? true : !!isAvailable;
    }

    return res.json({
      message: "Availability updated successfully",
      isAvailable: availability.isAvailable,
    });
  } catch (err) {
    console.error("adminToggleUserAvailability error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// Helper to parse multiple PIN codes from array or comma/space-separated string
const parsePincodesList = (pincodesInput, singlePincode, fallbackPincode) => {
  const rawList = [];
  if (Array.isArray(pincodesInput)) {
    rawList.push(...pincodesInput);
  } else if (typeof pincodesInput === "string" && pincodesInput.trim()) {
    rawList.push(...pincodesInput.split(/[,\s]+/));
  }
  if (singlePincode !== undefined && String(singlePincode).trim() !== "") {
    rawList.push(String(singlePincode).trim());
  }
  if (rawList.length === 0 && fallbackPincode) {
    rawList.push(String(fallbackPincode).trim());
  }
  const nums = rawList
    .map((v) => String(v || "").trim())
    .filter((v) => /^\d{6}$/.test(v) || (/^\d+$/.test(v) && v.length >= 4))
    .map((v) => Number(v))
    .filter((n) => !Number.isNaN(n));
  return Array.from(new Set(nums));
};

// ✅ Admin: Add availability slot for any service provider
// POST /api/availability/admin/user/:userId
export const adminAddAvailabilityForUser = async (req, res) => {
  try {
    if (!req.user || !req.user.adminId) {
      return res.status(403).json({ message: "Admins only" });
    }

    const { userId } = req.params;
    const {
      availabilityType = "always",
      date,
      startDate,
      endDate,
      startTime = "09:00",
      endTime = "21:00",
      isAvailable = true,
      notes = "",
      colonyIds = [],
      pincode,
      pincodes,
      address,
    } = req.body || {};

    if (!isValidTime(startTime) || !isValidTime(endTime)) {
      return res.status(400).json({ message: "startTime/endTime HH:mm format mein hona chahiye" });
    }
    if (!["single", "range", "always"].includes(availabilityType)) {
      return res.status(400).json({ message: "availabilityType: single, range, ya always hona chahiye" });
    }

    const user = await User.findById(userId).lean();
    if (!user) return res.status(404).json({ message: "Service provider not found" });

    const pincodesList = parsePincodesList(pincodes, pincode, user.pincode);
    const primaryPin = pincodesList.length > 0 ? pincodesList[0] : undefined;

    const docData = {
      user: userId,
      availabilityType,
      startTime,
      endTime,
      isAvailable: !!isAvailable,
      notes: String(notes || "").trim(),
      colonies: normalizeColonyIds(colonyIds),
      ...(primaryPin !== undefined ? { pincode: primaryPin } : {}),
      pincodes: pincodesList,
      address: address ? String(address).trim() : user.address || "",
    };

    if (availabilityType === "single" && date) {
      docData.date = new Date(date);
    } else if (availabilityType === "range") {
      if (startDate) docData.startDate = new Date(startDate);
      if (endDate) docData.endDate = new Date(endDate);
    }

    const created = await Availability.create(docData);
    const populated = await Availability.findById(created._id)
      .populate("user", "fullName mobileNumber role serviceCategory tatkalEnabled pincode activePlan")
      .populate("colonies", "name city pincode")
      .lean();

    return res.status(201).json({
      message: "Availability added successfully",
      availability: populated,
    });
  } catch (err) {
    console.error("adminAddAvailabilityForUser error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Admin: Update any availability slot
// PUT /api/availability/admin/:id
export const adminUpdateAvailability = async (req, res) => {
  try {
    if (!req.user || !req.user.adminId) {
      return res.status(403).json({ message: "Admins only" });
    }
    const existing = await Availability.findById(req.params.id);
    if (!existing) {
      return res.status(404).json({ message: "Availability slot not found" });
    }

    const {
      availabilityType,
      date,
      startDate,
      endDate,
      startTime,
      endTime,
      isAvailable,
      notes,
      colonyIds,
      pincode,
      pincodes,
      address,
    } = req.body || {};

    if (availabilityType && ["single", "range", "always"].includes(availabilityType)) {
      existing.availabilityType = availabilityType;
    }
    if (startTime && isValidTime(startTime)) existing.startTime = startTime;
    if (endTime && isValidTime(endTime)) existing.endTime = endTime;
    if (isAvailable !== undefined) existing.isAvailable = !!isAvailable;
    if (notes !== undefined) existing.notes = String(notes || "").trim();
    if (address !== undefined) existing.address = String(address || "").trim();
    if (colonyIds !== undefined) existing.colonies = normalizeColonyIds(colonyIds);
    if (pincodes !== undefined || pincode !== undefined) {
      const pincodesList = parsePincodesList(pincodes, pincode, null);
      existing.pincodes = pincodesList;
      existing.pincode = pincodesList.length > 0 ? pincodesList[0] : undefined;
    }
    if (existing.availabilityType === "single" && date) {
      existing.date = new Date(date);
    } else if (existing.availabilityType === "range") {
      if (startDate) existing.startDate = new Date(startDate);
      if (endDate) existing.endDate = new Date(endDate);
    }

    await existing.save();
    const populated = await Availability.findById(existing._id)
      .populate("user", "fullName mobileNumber role serviceCategory tatkalEnabled pincode activePlan")
      .populate("colonies", "name city pincode")
      .lean();

    return res.json({
      message: "Availability updated successfully",
      availability: populated,
    });
  } catch (err) {
    console.error("adminUpdateAvailability error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Admin: Delete any availability slot
// DELETE /api/availability/admin/:id
export const adminDeleteAvailability = async (req, res) => {
  try {
    if (!req.user || !req.user.adminId) {
      return res.status(403).json({ message: "Admins only" });
    }
    const deleted = await Availability.findByIdAndDelete(req.params.id);
    if (!deleted) {
      return res.status(404).json({ message: "Availability slot not found" });
    }
    return res.json({ message: "Availability deleted successfully" });
  } catch (err) {
    console.error("adminDeleteAvailability error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};
