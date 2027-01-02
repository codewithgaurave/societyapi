// controllers/userController.js
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import axios from "axios";
import mongoose from "mongoose";
import User from "../models/User.js";
import Employee from "../models/Employee.js";
import Subscription from "../models/Subscription.js";
import Need from "../models/Need.js";
import { getPlanDetails } from "./subscriptionController.js";

// ✅ NEW imports for combined details
import Availability from "../models/Availability.js";
import Holiday from "../models/Holiday.js";
import ServiceTemplate from "../models/ServiceTemplate.js";
import ServiceCategory from "../models/ServiceCategory.js";
import SosAlert from "../models/SosAlert.js";
import SystemSetting from "../models/SystemSetting.js";

import { sendMulticastNotification } from "../services/notificationService.js";

// Helper: returns Set of userIds whose serviceCategory.isFree === true
const getFreeCategoryUserIds = async (userIds) => {
  const users = await User.find({ _id: { $in: userIds }, role: "society service" }, "serviceCategory").lean();
  const catIds = [...new Set(users.map(u => u.serviceCategory?.toString()).filter(Boolean))];
  if (!catIds.length) return new Set();
  const freeCats = await ServiceCategory.find({ _id: { $in: catIds }, isFree: true }, "_id").lean();
  const freeCatSet = new Set(freeCats.map(c => c._id.toString()));
  const freeUserIds = new Set();
  users.forEach(u => {
    if (u.serviceCategory && freeCatSet.has(u.serviceCategory.toString())) {
      freeUserIds.add(u._id.toString());
    }
  });
  return freeUserIds;
};

const JWT_SECRET = process.env.JWT_SECRET;
const JWT_EXPIRES_IN = process.env.USER_JWT_EXPIRES_IN || process.env.JWT_EXPIRES_IN || "365d";
const SALT_ROUNDS = parseInt(process.env.BCRYPT_SALT_ROUNDS || "12", 10);

const signUserJwt = (user) =>
  jwt.sign(
    {
      sub: String(user._id),
      role: user.role,
      type: "user",
      registrationID: user.registrationID,
    },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES_IN }
  );

// Helper: resolve serviceCategory whether passed as ObjectId or category name
const resolveServiceCategoryId = async (val) => {
  if (!val) return undefined;
  const trimmed = String(val).trim();
  if (!trimmed) return undefined;
  if (mongoose.Types.ObjectId.isValid(trimmed)) {
    return trimmed;
  }
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const found = await ServiceCategory.findOne({
    name: new RegExp(`^${escaped}$`, "i"),
  }).lean();
  return found ? found._id : undefined;
};

// ✅ User Registration (with profile photo)
export const registerUser = async (req, res) => {
  try {
    const {
      fullName,
      mobileNumber,
      whatsappNumber,
      email,
      password,
      address,
      pincode,
      role,
      serviceCategory,
      experience,
      adharCard,
      serviceCharge,
      otherCharges,
      lat, // ✅ Add lat
      lng, // ✅ Add lng
      empCode, // ✅ Employee Code
      employeeCode, // alternative field name
      societyCode,
      flatNumber,
      colonyId,
      colony,
    } = req.body;

    const codeToVerify = (empCode || employeeCode)?.trim();
    let matchedEmpCode = null;
    let onboardedBy = null;

    if (codeToVerify) {
      const employeeObj = await Employee.findOne({
        empCode: codeToVerify.toUpperCase(),
        isActive: true,
      });

      if (!employeeObj) {
        return res.status(400).json({
          message: `Invalid or inactive Employee Code '${codeToVerify}'`,
        });
      }

      matchedEmpCode = employeeObj.empCode;
      onboardedBy = employeeObj._id;
    }

    if (!fullName || !mobileNumber || !password || !address || !pincode || !role) {
      return res.status(400).json({
        message:
          "fullName, mobileNumber, password, address, pincode, role are required",
      });
    }

    if (!["society member", "society service"].includes(role)) {
      return res.status(400).json({ message: "Invalid role" });
    }

    const existing = await User.findOne({ mobileNumber }).lean();
    if (existing) {
      return res
        .status(409)
        .json({ message: "User with this mobileNumber already exists" });
    }

    const hash = await bcrypt.hash(password, SALT_ROUNDS);
    const profileImage = req.file?.path || req.file?.secure_url || null;

    // ✅ Location logic
    let locationData = { type: "Point", coordinates: [0, 0] };
    let fullAddressData = null; // Start as null to avoid redundancy
    let cityData = null;
    let stateData = null;

    // Priority 1: Use lat/lng if provided from frontend
    if (lat && lng) {
      locationData = {
        type: "Point",
        coordinates: [parseFloat(lng), parseFloat(lat)]
      };
    } 

    // Priority 2: Geocode to get robust details
    try {
      const addressString = (lat && lng) ? `${lat},${lng}` : `${address}, ${pincode}, India`;
      const mode = (lat && lng) ? "latlng" : "address";
      const geoUrl = `https://maps.googleapis.com/maps/api/geocode/json?${mode}=${encodeURIComponent(addressString)}&key=${process.env.GOOGLE_MAP_API_KEY}`;
      
      const geoResponse = await axios.get(geoUrl, { timeout: 5000 });
      
      if (geoResponse.data.status === "OK" && geoResponse.data.results.length > 0) {
        const result = geoResponse.data.results[0];
        
        if (!lat || !lng) {
          locationData = {
            type: "Point",
            coordinates: [result.geometry.location.lng, result.geometry.location.lat]
          };
        }
        
        // Loop through all results until we find city and state
        for (const res of geoResponse.data.results) {
          const components = res.address_components;
          
          components.forEach(comp => {
            const types = comp.types;
            
            // ✅ IMPROVED CITY EXTRACTION
            if (!cityData) {
              if (types.includes("locality") || 
                  types.includes("administrative_area_level_2") || 
                  types.includes("sublocality_level_1") ||
                  types.includes("sublocality")) {
                cityData = comp.long_name;
              }
            }

            // ✅ IMPROVED STATE EXTRACTION
            if (!stateData) {
              if (types.includes("administrative_area_level_1")) {
                stateData = comp.long_name;
              }
            }
          });

          if (cityData && stateData) break; 
        }

        // Final fallback: if cityData still null, use the most likely component from any result
        if (!cityData) {
          cityData = geoResponse.data.results[0]?.address_components?.find(c => 
            c.types.includes("locality") || 
            c.types.includes("administrative_area_level_2") ||
            c.types.includes("sublocality_level_1")
          )?.long_name || "Unknown City";
        }
        if (!stateData) {
          stateData = geoResponse.data.results[0]?.address_components?.find(c => 
            c.types.includes("administrative_area_level_1")
          )?.long_name || "Unknown State";
        }

        console.log(`📍 Geocoding Success: City=${cityData}, State=${stateData}`);

        // Address redundancy check: 
        // If Google's formatted address is identical to what user typed/selected, we keep fullAddress as null
        const formatted = result.formatted_address;
        if (formatted && formatted.toLowerCase() !== address.toLowerCase()) {
          fullAddressData = formatted;
        }
      }
    } catch (geoErr) {
      console.error("Geocoding error:", geoErr.message);
    }

    const resolvedServiceCategory =
      role === "society service"
        ? await resolveServiceCategoryId(serviceCategory)
        : undefined;

    const user = await User.create({
      profileImage,
      fullName,
      mobileNumber,
      whatsappNumber,
      email,
      password: hash,
      address,
      pincode,
      role,
      serviceCategory: resolvedServiceCategory,
      experience,
      adharCard,
      serviceCharge,
      otherCharges,
      location: locationData,
      fullAddress: fullAddressData,
      empCode: matchedEmpCode,
      onboardedBy: onboardedBy,
      colony: colonyId || colony || null,
      societyCode: societyCode ? societyCode.trim().toUpperCase() : null,
      flatNumber: flatNumber ? String(flatNumber).trim() : null,
      // city: cityData,
      // state: stateData,
    });

    const token = signUserJwt(user);

    return res.status(201).json({
      message: "User registered successfully",
      user: {
        id: user._id,
        registrationID: user.registrationID,
        fullName: user.fullName,
        mobileNumber: user.mobileNumber,
        whatsappNumber: user.whatsappNumber,
        email: user.email,
        address: user.address,
        pincode: user.pincode,
        role: user.role,
        serviceCategory: user.serviceCategory,
        experience: user.experience,
        adharCard: user.adharCard,
        serviceCharge: user.serviceCharge,
        otherCharges: user.otherCharges, // ✅ Changed from perHourCharge to otherCharges
        profileImage: user.profileImage,
        tatkalEnabled: user.tatkalEnabled,
        location: user.location,
        fullAddress: user.fullAddress,
        city: user.city,
        state: user.state,
        colony: user.colony,
        societyCode: user.societyCode,
        flatNumber: user.flatNumber || null,
        isRwaUser: !!user.isRwaUser,
        createdAt: user.createdAt,
      },
      token,
    });
  } catch (err) {
    console.error("registerUser error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Step 1: Verify mobile number and return user name
export const verifyMobileForReset = async (req, res) => {
  try {
    const { mobileNumber } = req.body;

    if (!mobileNumber) {
      return res.status(400).json({ message: "mobileNumber is required" });
    }

    const user = await User.findOne({ mobileNumber }).lean();
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    return res.json({
      message: "User found",
      fullName: user.fullName,
      mobileNumber: user.mobileNumber,
    });
  } catch (err) {
    console.error("verifyMobileForReset error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Step 2: Reset password with mobile number and new password
export const resetPassword = async (req, res) => {
  try {
    const { mobileNumber, newPassword } = req.body;

    if (!mobileNumber || !newPassword) {
      return res.status(400).json({
        message: "mobileNumber and newPassword are required",
      });
    }

    const user = await User.findOne({ mobileNumber });
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    const hash = await bcrypt.hash(newPassword, SALT_ROUNDS);
    user.password = hash;
    await user.save();

    return res.json({
      message: "Password reset successfully",
    });
  } catch (err) {
    console.error("resetPassword error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ User Login (by mobileNumber + password)
export const loginUser = async (req, res) => {
  try {
    const { mobileNumber, password } = req.body;

    if (!mobileNumber || !password) {
      return res
        .status(400)
        .json({ message: "mobileNumber and password are required" });
    }

    const user = await User.findOne({ mobileNumber }).select("+password");
    if (!user) {
      return res.status(401).json({ message: "Invalid credentials" });
    }

    if (user.isBlocked) {
      return res.status(403).json({ message: "User is blocked" });
    }

    const ok = await bcrypt.compare(password, user.password);
    if (!ok) {
      return res.status(401).json({ message: "Invalid credentials" });
    }

    const token = signUserJwt(user);

    // Login notification logic removed

    return res.json({
      message: "Login successful",
      user: {
        id: user._id,
        registrationID: user.registrationID,
        fullName: user.fullName,
        mobileNumber: user.mobileNumber,
        whatsappNumber: user.whatsappNumber,
        email: user.email,
        address: user.address,
        pincode: user.pincode,
        role: user.role,
        serviceCategory: user.serviceCategory,
        experience: user.experience,
        adharCard: user.adharCard,
        serviceCharge: user.serviceCharge,
        otherCharges: user.otherCharges, // ✅ Changed from perHourCharge to otherCharges
        profileImage: user.profileImage,
        tatkalEnabled: user.tatkalEnabled,
        location: user.location,
        fullAddress: user.fullAddress,
        city: user.city,
        state: user.state,
        colony: user.colony,
        societyCode: user.societyCode,
        flatNumber: user.flatNumber || null,
        isRwaUser: !!user.isRwaUser,
      },
      token,
    });
  } catch (err) {
    console.error("loginUser error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Get own profile (User token required)
export const getMyProfile = async (req, res) => {
  try {
    const userId = req.user?.sub;
    if (!userId) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const user = await User.findById(userId).lean();
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    // Get service category name if exists
    let serviceName = null;
    if (user.serviceCategory) {
      const ServiceCategory = (await import("../models/ServiceCategory.js")).default;
      const category = await ServiceCategory.findById(user.serviceCategory).lean();
      serviceName = category?.name || null;
    }

    // Add serviceName field
    const userWithServiceName = {
      ...user,
      serviceName
    };

    return res.json({ user: userWithServiceName });
  } catch (err) {
    console.error("getMyProfile error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ User: update own profile (edit)
export const updateMyProfile = async (req, res) => {
  try {
    const userId = req.user?.sub;
    if (!userId) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const {
      fullName,
      mobileNumber,
      whatsappNumber,
      email,
      password,
      address,
      pincode,
      role,
      serviceCategory,
      experience,
      adharCard,
      serviceCharge,
      otherCharges, // ✅ Changed from perHourCharge to otherCharges
      societyCode,
      flatNumber,
      empCode,
    } = req.body || {};

    const updates = {};

    if (fullName !== undefined) updates.fullName = fullName;
    if (mobileNumber !== undefined && String(mobileNumber).trim() !== "") {
      updates.mobileNumber = Number(mobileNumber);
    }
    if (whatsappNumber !== undefined) {
      const cleanWa = String(whatsappNumber).trim();
      updates.whatsappNumber = cleanWa ? Number(cleanWa) : null;
    }
    if (email !== undefined) {
      const cleanEmail = String(email).trim().toLowerCase();
      updates.email = cleanEmail || null;
    }
    if (address !== undefined) updates.address = address;
    if (pincode !== undefined && String(pincode).trim() !== "") {
      updates.pincode = Number(pincode);
    }
    if (role !== undefined) updates.role = role;
    if (serviceCategory !== undefined) {
      const resolvedCat = await resolveServiceCategoryId(serviceCategory);
      if (resolvedCat) {
        updates.serviceCategory = resolvedCat;
      } else if (!serviceCategory) {
        updates.serviceCategory = null;
      }
    }
    if (experience !== undefined) updates.experience = experience;
    if (adharCard !== undefined) updates.adharCard = adharCard;
    if (serviceCharge !== undefined) updates.serviceCharge = serviceCharge;
    if (otherCharges !== undefined) updates.otherCharges = otherCharges; // ✅ Changed
    if (societyCode !== undefined) updates.societyCode = societyCode ? societyCode.trim().toUpperCase() : null;
    if (flatNumber !== undefined) updates.flatNumber = flatNumber ? String(flatNumber).trim() : null;
    if (empCode !== undefined) {
      const cleanEmp = empCode ? String(empCode).trim().toUpperCase() : "";
      if (cleanEmp) {
        const empObj = await Employee.findOne({ empCode: cleanEmp }).lean();
        if (!empObj) {
          return res.status(400).json({ message: "Invalid Employee Code. No matching employee found." });
        }
        updates.empCode = empObj.empCode;
        updates.onboardedBy = empObj._id;
      } else {
        updates.empCode = null;
        updates.onboardedBy = null;
      }
    }

    // password change (optional)
    if (password) {
      const hash = await bcrypt.hash(password, SALT_ROUNDS);
      updates.password = hash;
    }

    // new profile photo if provided
    const profileImage = req.file?.path || req.file?.secure_url;
    if (profileImage) {
      updates.profileImage = profileImage;
    }

    const user = await User.findByIdAndUpdate(userId, updates, {
      new: true,
      runValidators: true,
    }).select("-password");

    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    return res.json({
      message: "Profile updated successfully",
      user,
    });
  } catch (err) {
    console.error("updateMyProfile error:", err);
    if (err?.code === 11000) {
      return res.status(409).json({ message: "Mobile number or email already exists" });
    }
    if (err?.name === "ValidationError" || err?.name === "CastError") {
      return res.status(400).json({ message: err.message });
    }
    return res.status(500).json({ message: err?.message || "Server error" });
  }
};

// ✅ User: toggle tatkal seva on/off
export const setMyTatkalStatus = async (req, res) => {
  try {
    const userId = req.user?.sub;
    if (!userId) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const { tatkalEnabled } = req.body;

    if (typeof tatkalEnabled === "undefined") {
      return res
        .status(400)
        .json({ message: "tatkalEnabled is required (true/false)" });
    }

    const user = await User.findById(userId);

    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    if (user.role !== "society service") {
      return res.status(400).json({
        message: "Tatkal seva toggle only allowed for society service users",
      });
    }

    // Allow worker to toggle tatkal availability
    user.tatkalEnabled = !!tatkalEnabled;
    await user.save();

    return res.json({
      message: `Tatkal seva ${user.tatkalEnabled ? "enabled" : "disabled"} successfully`,
      tatkalEnabled: user.tatkalEnabled,
    });
  } catch (err) {
    console.error("setMyTatkalStatus error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ PUBLIC: list all tatkal-enabled society service users with nearby range and search
export const listTatkalUsers = async (req, res) => {
  try {
    const { serviceCategoryId, pincode, colonyId, date, lat, lng, radius, search } = req.query;
    console.log(`🔍 listTatkalUsers called with search="${search}", pincode="${pincode}", lat=${lat}, lng=${lng}`);

    const baseFilter = {
      tatkalEnabled: true,
      isBlocked: false,
      role: "society service",
    };

    if (serviceCategoryId) baseFilter.serviceCategory = serviceCategoryId;
    if (pincode) {
      // Handle both string and number pincodes in DB
      baseFilter.pincode = { $in: [pincode, String(pincode), Number(pincode)] };
    }

    // ✅ Search Filtering (Handled in aggregation pipeline below)

    let users;
    const latNum = lat ? parseFloat(lat) : null;
    const lngNum = lng ? parseFloat(lng) : null;
    const radiusInMeters = radius ? parseFloat(radius) * 1000 : 100000; // Default 100km for better testing visibility

    console.log(`🔍 Tatkal Search Request:`, { 
      search, 
      lat: latNum, 
      lng: lngNum, 
      radius: radiusInMeters / 1000 + "km",
      colonyId,
      date 
    });

    // Standard Aggregation Phases
    const lookupStage = {
      $lookup: {
        from: "servicecategories",
        localField: "serviceCategory",
        foreignField: "_id",
        as: "serviceCategory"
      }
    };
    const unwindStage = {
      $unwind: {
        path: "$serviceCategory",
        preserveNullAndEmptyArrays: true
      }
    };

    try {
      if (latNum !== null && lngNum !== null && !isNaN(latNum) && !isNaN(lngNum)) {
        // 📍 PROXIMITY SEARCH (Includes Distance)
        const geoNearStage = {
          $geoNear: {
            near: { type: "Point", coordinates: [lngNum, latNum] },
            distanceField: "distance",
            // Only filter by distance if a specific radius was provided
            ...(req.query.radius ? { maxDistance: radiusInMeters } : {}),
            query: baseFilter,
            spherical: true
          }
        };

        const pipeline = [geoNearStage, lookupStage, unwindStage];

        if (search) {
          const searchRegex = new RegExp(search.trim(), "i");
          pipeline.push({
            $match: {
              $or: [
                { fullName: searchRegex },
                { address: searchRegex },
                { fullAddress: searchRegex },
                { "serviceCategory.name": searchRegex }
              ]
            }
          });
        }

        users = await User.aggregate(pipeline);
        console.log(`📍 Found ${users.length} workers nearby`);
      } else {
        // 🌐 GLOBAL SEARCH (No proximity filtering)
        const pipeline = [{ $match: baseFilter }, lookupStage, unwindStage];

        if (search) {
          const searchRegex = new RegExp(search.trim(), "i");
          pipeline.push({
            $match: {
              $or: [
                { fullName: searchRegex },
                { address: searchRegex },
                { fullAddress: searchRegex },
                { "serviceCategory.name": searchRegex }
              ]
            }
          });
        }

        users = await User.aggregate(pipeline);
        console.log(`🌐 Found ${users.length} workers in total`);
      }
    } catch (aggError) {
      console.error("❌ Aggregation failed:", aggError);
      throw aggError; // caught by outer catch
    }

    // Explicitly hide sensitive data
    users = users.map(u => {
      const { password, otp, ...rest } = u;
      return rest;
    });

    // ✅ Filter by availability if location/date specified (improved logic)
    if (colonyId || date) {
      const { default: Availability } = await import("../models/Availability.js");
      
      const availabilityFilter = { isAvailable: true };
      
      if (colonyId) availabilityFilter.colonies = colonyId;
      
      if (date) {
        const queryDate = new Date(date);
        availabilityFilter.$or = [
          { date: queryDate },
          { availabilityType: "always" },
          { 
            $and: [
              { availabilityType: "range" },
              { startDate: { $lte: queryDate } },
              { endDate: { $gte: queryDate } }
            ]
          }
        ];
      }

      const availableUsers = await Availability.find(availabilityFilter)
        .populate("user", "_id")
        .lean();
      
      const availableUserIds = availableUsers.map(av => av.user ? av.user._id.toString() : null).filter(id => id);
      users = users.filter(user => 
        availableUserIds.includes(user._id.toString()) ||
        (colonyId && user.colony && user.colony.toString() === colonyId.toString())
      );
      console.log(`📅 Availability filtering applied: ${users.length} remain`);
    }

    // Filter/mask contact details for free plan workers
    const allUserIds = users.map(u => (u._id || u.id).toString());
    const subscriptions = await Subscription.find({
      user: { $in: allUserIds },
      status: "active"
    }).lean();

    const subMap = new Map();
    subscriptions.forEach(sub => {
      subMap.set(sub.user.toString(), sub.plan);
    });

    // Collect free category IDs for contact visibility
    const freeCatUserIds = await getFreeCategoryUserIds(allUserIds);

    const sanitizedUsers = users.map(user => {
      const userIdStr = (user._id || user.id).toString();
      const plan = subMap.get(userIdStr) || "free";
      const isFreeCategory = freeCatUserIds.has(userIdStr);
      if (plan === "free" && user.role === "society service" && !isFreeCategory) {
        return {
          ...user,
          mobileNumber: "",
          whatsappNumber: "",
          email: "",
          isFreePlan: true
        };
      }
      return {
        ...user,
        isFreePlan: false
      };
    });

    return res.json({ users: sanitizedUsers });
  } catch (err) {
    console.error("❌ listTatkalUsers server error:", err);
    return res.status(500).json({ 
      success: false, 
      message: "Server error in Tatkal discovery",
      error: err.message 
    });
  }
};

// ✅ PUBLIC: list tatkal-enabled society service users by pincode with availability and search
export const listTatkalUsersByPincode = async (req, res) => {
  try {
    const { pincode, serviceCategoryId, date, colonyId, search } = req.query;

    if (!pincode) {
      return res.status(400).json({
        message: "pincode is required",
      });
    }

    const filter = {
      tatkalEnabled: true,
      isBlocked: false,
      role: "society service",
      pincode: Number(pincode),
    };

    if (serviceCategoryId) {
      filter.serviceCategory = serviceCategoryId;
    }

    const pipeline = [
      { $match: filter },
      {
        $lookup: {
          from: "servicecategories",
          localField: "serviceCategory",
          foreignField: "_id",
          as: "serviceCategory"
        }
      },
      {
        $unwind: {
          path: "$serviceCategory",
          preserveNullAndEmptyArrays: true
        }
      }
    ];

    // ✅ Search Filtering (Name, Address, Service Category)
    if (search) {
      const searchRegex = new RegExp(search.trim(), "i");
      pipeline.push({
        $match: {
          $or: [
            { fullName: searchRegex },
            { address: searchRegex },
            { fullAddress: searchRegex },
            { "serviceCategory.name": searchRegex }
          ]
        }
      });
    }

    let users = await User.aggregate(pipeline);
    console.log(`📍 Pincode Search: Found ${users.length} workers in pincode ${pincode}`);

    // Hide sensitive data
    users = users.map(u => {
      const { password, otp, ...rest } = u;
      return rest;
    });

    // ✅ Filter by availability and location
    const { default: Availability } = await import("../models/Availability.js");
    const { default: Colony } = await import("../models/Colony.js");
    
    const andConditions = [{ isAvailable: true }];
    
    // Filter by colony or pincode-based colonies/direct pincode
    if (colonyId) {
      andConditions.push({ colonies: colonyId });
    } else {
      // Find colonies in this pincode
      const colonies = await Colony.find({ pincode: Number(pincode) }).lean();
      const colonyIds = colonies.map(c => c._id);
      const locOr = [{ pincode: Number(pincode) }, { pincodes: Number(pincode) }];
      if (colonyIds.length > 0) {
        locOr.push({ colonies: { $in: colonyIds } });
      }
      andConditions.push({ $or: locOr });
    }
    
    if (date) {
      const queryDate = new Date(date);
      andConditions.push({
        $or: [
          { date: queryDate },
          { availabilityType: "always" },
          { 
            $and: [
              { availabilityType: "range" },
              { startDate: { $lte: queryDate } },
              { endDate: { $gte: queryDate } }
            ]
          }
        ]
      });
    }

    const availabilityFilter = { $and: andConditions };

    const availableUsers = await Availability.find(availabilityFilter)
      .populate("user", "_id")
      .lean();
    
    const availableUserIds = availableUsers.map(av => av.user ? av.user._id.toString() : null).filter(id => id);
    users = users.filter(user => 
      availableUserIds.includes(user._id.toString()) ||
      Number(user.pincode) === Number(pincode) ||
      (colonyId && user.colony && user.colony.toString() === colonyId.toString())
    );

    // Filter/mask contact details for free plan workers
    const allUserIds = users.map(u => (u._id || u.id).toString());
    const subscriptions = await Subscription.find({
      user: { $in: allUserIds },
      status: "active"
    }).lean();

    const subMap = new Map();
    subscriptions.forEach(sub => {
      subMap.set(sub.user.toString(), sub.plan);
    });

    const freeCatUserIds = await getFreeCategoryUserIds(allUserIds);

    const sanitizedUsers = users.map(user => {
      const userIdStr = (user._id || user.id).toString();
      const plan = subMap.get(userIdStr) || "free";
      const isFreeCategory = freeCatUserIds.has(userIdStr);
      if (plan === "free" && user.role === "society service" && !isFreeCategory) {
        return {
          ...user,
          mobileNumber: "",
          whatsappNumber: "",
          email: "",
          isFreePlan: true
        };
      }
      return {
        ...user,
        isFreePlan: false
      };
    });

    return res.json({ users: sanitizedUsers });
  } catch (err) {
    console.error("listTatkalUsersByPincode error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};


// ✅ Admin: list all users
export const listUsers = async (req, res) => {
  try {
    if (!req.user || !req.user.adminId) {
      return res.status(403).json({ message: "Admins only" });
    }

    const users = await User.find({}, "-password")
      .populate("serviceCategory", "name")
      .populate("onboardedBy", "empCode name mobileNumber designation")
      .sort({ createdAt: -1 })
      .lean();

    const activeSubs = await Subscription.find({ status: "active" }).lean();
    const subMap = {};
    const expiryMap = {};
    activeSubs.forEach(sub => {
      subMap[sub.user.toString()] = sub.plan;
      expiryMap[sub.user.toString()] = sub.endDate;
    });

    const availabilities = await Availability.find({}).lean();
    const availabilityMap = {};
    availabilities.forEach(av => {
      if (av.isAvailable) {
        availabilityMap[av.user.toString()] = true;
      } else if (availabilityMap[av.user.toString()] === undefined) {
        availabilityMap[av.user.toString()] = false;
      }
    });

    const usersWithPlan = users.map(u => ({
      ...u,
      activePlan: subMap[u._id.toString()] || "free",
      planExpiryDate: expiryMap[u._id.toString()] || null,
      isAvailable: availabilityMap[u._id.toString()] !== undefined ? availabilityMap[u._id.toString()] : true
    }));

    return res.json({ users: usersWithPlan });
  } catch (err) {
    console.error("listUsers error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Admin: block / unblock user
export const setUserBlockStatus = async (req, res) => {
  try {
    if (!req.user || !req.user.adminId) {
      return res.status(403).json({ message: "Admins only" });
    }

    const { id } = req.params;
    const { isBlocked } = req.body;

    const user = await User.findByIdAndUpdate(
      id,
      { isBlocked: !!isBlocked },
      { new: true }
    ).lean();

    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    return res.json({
      message: `User ${isBlocked ? "blocked" : "unblocked"} successfully`,
      user,
    });
  } catch (err) {
    console.error("setUserBlockStatus error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Admin: grant / revoke RWA status
export const setUserRwaStatus = async (req, res) => {
  try {
    if (!req.user || !req.user.adminId) {
      return res.status(403).json({ message: "Admins only" });
    }

    const { id } = req.params;
    const { isRwaUser } = req.body;

    const user = await User.findByIdAndUpdate(
      id,
      { isRwaUser: !!isRwaUser },
      { new: true }
    ).lean();

    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    return res.json({
      message: `User RWA access ${isRwaUser ? "granted" : "revoked"} successfully`,
      user,
    });
  } catch (err) {
    console.error("setUserRwaStatus error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Admin: update any user (edit)
export const adminUpdateUser = async (req, res) => {
  try {
    if (!req.user || !req.user.adminId) {
      return res.status(403).json({ message: "Admins only" });
    }

    const { id } = req.params;
    const {
      fullName,
      mobileNumber,
      whatsappNumber,
      email,
      password,
      address,
      pincode,
      role,
      serviceCategory,
      experience,
      adharCard,
      serviceCharge,
      otherCharges, // ✅ Changed from perHourCharge to otherCharges
      isBlocked,
      isRwaUser,
      tatkalEnabled,
      societyCode,
      flatNumber,
      empCode,
    } = req.body;

    const updates = {};

    if (fullName !== undefined) updates.fullName = fullName;
    if (mobileNumber !== undefined && String(mobileNumber).trim() !== "") {
      updates.mobileNumber = Number(mobileNumber);
    }
    if (whatsappNumber !== undefined) {
      const cleanWa = String(whatsappNumber).trim();
      updates.whatsappNumber = cleanWa ? Number(cleanWa) : null;
    }
    if (email !== undefined) {
      const cleanEmail = String(email).trim().toLowerCase();
      updates.email = cleanEmail || null;
    }
    if (address !== undefined) updates.address = address;
    if (pincode !== undefined && String(pincode).trim() !== "") {
      updates.pincode = Number(pincode);
    }
    if (role !== undefined) updates.role = role;
    if (serviceCategory !== undefined) {
      const resolvedCat = await resolveServiceCategoryId(serviceCategory);
      if (resolvedCat) {
        updates.serviceCategory = resolvedCat;
      } else if (!serviceCategory) {
        updates.serviceCategory = null;
      }
    }
    if (experience !== undefined) updates.experience = experience;
    if (adharCard !== undefined) updates.adharCard = adharCard;
    if (serviceCharge !== undefined) updates.serviceCharge = serviceCharge;
    if (otherCharges !== undefined) updates.otherCharges = otherCharges; // ✅ Changed
    if (isBlocked !== undefined) updates.isBlocked = !!isBlocked;
    if (isRwaUser !== undefined) updates.isRwaUser = !!isRwaUser;
    if (tatkalEnabled !== undefined) updates.tatkalEnabled = !!tatkalEnabled;
    if (societyCode !== undefined) updates.societyCode = societyCode ? societyCode.trim().toUpperCase() : null;
    if (flatNumber !== undefined) updates.flatNumber = flatNumber ? String(flatNumber).trim() : null;
    if (empCode !== undefined) {
      const cleanEmp = empCode ? String(empCode).trim().toUpperCase() : "";
      if (cleanEmp) {
        const empObj = await Employee.findOne({ empCode: cleanEmp }).lean();
        if (!empObj) {
          return res.status(400).json({ message: "Invalid Employee Code. No matching employee found." });
        }
        updates.empCode = empObj.empCode;
        updates.onboardedBy = empObj._id;
      } else {
        updates.empCode = null;
        updates.onboardedBy = null;
      }
    }

    if (password) {
      const hash = await bcrypt.hash(password, SALT_ROUNDS);
      updates.password = hash;
    }

    const user = await User.findByIdAndUpdate(id, updates, {
      new: true,
      runValidators: true,
    }).select("-password");

    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    return res.json({
      message: "User updated successfully",
      user,
    });
  } catch (err) {
    console.error("adminUpdateUser error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Admin: delete user (hard delete)
export const deleteUser = async (req, res) => {
  try {
    if (!req.user || !req.user.adminId) {
      return res.status(403).json({ message: "Admins only" });
    }

    const { id } = req.params;

    const user = await User.findByIdAndDelete(id).lean();

    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    return res.json({
      message: "User deleted successfully",
      user,
    });
  } catch (err) {
    console.error("deleteUser error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ User: delete own account and clean up all associated data
export const deleteMyAccount = async (req, res) => {
  try {
    const userId = req.user?.sub;
    if (!userId) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const user = await User.findByIdAndDelete(userId);
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    // Clean up related documents to prevent dangling records
    await Promise.all([
      Availability.deleteMany({ user: userId }),
      Holiday.deleteMany({ user: userId }),
      ServiceTemplate.deleteMany({ user: userId }),
      Subscription.deleteMany({ user: userId }),
      Need.deleteMany({ user: userId })
    ]);

    return res.json({
      message: "Account and all associated data deleted successfully.",
    });
  } catch (err) {
    console.error("deleteMyAccount error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

/* ------------------------------------------------------------------ */
/* ✅ NEW: Get full user details by userId (public)
   - basic user detail
   - availability[]
   - holidays[]
   - templates[]
   - hasActiveHoliday (aaj chhutti pe hai ya nahi)
   - hasTemplates
   URL: GET /api/users/:id/details
/* ------------------------------------------------------------------ */

export const getUserDetailsById = async (req, res) => {
  try {
    const { id } = req.params;
    const { lat, lng } = req.query; // ✅ For distance calculation

    const user = await User.findById(id).populate("serviceCategory", "name").lean();
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    let availabilityList = await Availability.find({ user: id })
        .populate("colonies", "name address city pincode")
        .sort({ date: 1, startTime: 1 })
        .lean();

    // ✅ Calculate distance for each availability if lat/lng is provided
    if (lat && lng) {
      const lat1 = parseFloat(lat);
      const lng1 = parseFloat(lng);

      availabilityList = availabilityList.map(av => {
        if (av.location && av.location.coordinates && 
            av.location.coordinates[0] !== 0 && av.location.coordinates[1] !== 0) {
          
          const lng2 = av.location.coordinates[0];
          const lat2 = av.location.coordinates[1];
          
          // Haversine formula for distance in KM
          const R = 6371; // Earth's radius in km
          const dLat = (lat2 - lat1) * Math.PI / 180;
          const dLng = (lng2 - lng1) * Math.PI / 180;
          const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
                    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
                    Math.sin(dLng / 2) * Math.sin(dLng / 2);
          const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
          const distance = R * c * 1000; // Distance in meters
          
          return { ...av, distance: distance };
        }
        return av;
      });
    }

    const [holidays, templates] = await Promise.all([
      Holiday.find({ user: id })
        .sort({ startDate: -1 })
        .lean(),
      ServiceTemplate.find({ user: id, isActive: true })
        .sort({ createdAt: -1 })
        .lean(),
    ]);

    const now = new Date();

    const hasActiveHoliday = holidays.some((h) => {
      if (!h.startDate || !h.endDate) return false;
      const start = new Date(h.startDate);
      const end = new Date(h.endDate);
      return start <= now && end >= now && h.status !== "rejected";
    });

    const hasTemplates = templates.length > 0;

    const subscription = await Subscription.findOne({ user: id, status: "active" })
      .sort({ createdAt: -1 })
      .lean();
    const plan = subscription?.plan || "free";

    // Check if user's service category is free (household services)
    let isFreeCategory = false;
    if (user.serviceCategory && user.role === "society service") {
      const cat = await ServiceCategory.findById(user.serviceCategory._id || user.serviceCategory).lean();
      isFreeCategory = cat?.isFree === true;
    }

    if (plan === "free" && user.role === "society service" && !isFreeCategory) {
      user.mobileNumber = "";
      user.whatsappNumber = "";
      user.email = "";
      user.isFreePlan = true;
    } else {
      user.isFreePlan = false;
    }

    return res.json({
      user,
      availability: availabilityList,
      holidays,
      templates,
      hasActiveHoliday,
      hasTemplates,
    });
  } catch (err) {
    console.error("getUserDetailsById error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ PUBLIC: get all users (safe public data only)
export const getAllUsersPublic = async (req, res) => {
  try {
    const users = await User.find(
      { isBlocked: false }, // sirf non-blocked users
      `fullName mobileNumber whatsappNumber email registrationID 
       profileImage role serviceCategory experience tatkalEnabled 
       pincode address otherCharges serviceCharge serialNumber createdAt` // ✅ Added otherCharges & serialNumber here
    )
      .populate("serviceCategory", "name description")
      .sort({ createdAt: -1 })
      .lean();

    const allUserIds = users.map(u => u._id.toString());
    const subscriptions = await Subscription.find({
      user: { $in: allUserIds },
      status: "active"
    }).lean();

    const subMap = new Map();
    subscriptions.forEach(sub => {
      subMap.set(sub.user.toString(), sub.plan);
    });

    const freeCatUserIds = await getFreeCategoryUserIds(allUserIds);

    const sanitizedUsers = users
      .map(user => {
        const plan = subMap.get(user._id.toString()) || "free";
        const isFreeCategory = freeCatUserIds.has(user._id.toString());
        if (plan === "free" && user.role === "society service" && !isFreeCategory) {
          return {
            ...user,
            mobileNumber: "",
            whatsappNumber: "",
            email: "",
            isFreePlan: true
          };
        }
        return {
          ...user,
          isFreePlan: false
        };
      })
      .sort((a, b) => {
        const sa = a.serialNumber > 0 ? Number(a.serialNumber) : Number.MAX_SAFE_INTEGER;
        const sb = b.serialNumber > 0 ? Number(b.serialNumber) : Number.MAX_SAFE_INTEGER;
        if (sa !== sb) return sa - sb;
        return new Date(b.createdAt || 0) - new Date(a.createdAt || 0);
      });

    return res.json({ users: sanitizedUsers });
  } catch (err) {
    console.error("getAllUsersPublic error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};


// ✅ DEBUG: Get all society service users (for debugging)
export const getAllSocietyServiceUsers = async (req, res) => {
  try {
    const users = await User.find(
      { 
        role: "society service",
        isBlocked: false 
      },
      `fullName mobileNumber pincode role serviceCategory address`
    )
      .populate("serviceCategory", "name")
      .sort({ createdAt: -1 })
      .lean();

    console.log(`📋 Found ${users.length} society service users in database`);
    
    return res.json({
      count: users.length,
      users: users.map(user => ({
        fullName: user.fullName,
        mobileNumber: user.mobileNumber,
        pincode: user.pincode,
        role: user.role,
        serviceCategory: user.serviceCategory,
        address: user.address
      }))
    });
  } catch (err) {
    console.error("getAllSocietyServiceUsers error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ PUBLIC: get society service users by location with availability filtering
export const getSocietyServiceUsersByLocation = async (req, res) => {
  try {
    const { pincode, serviceCategoryId } = req.query;

    if (!pincode) {
      return res.status(400).json({
        message: "pincode is required",
      });
    }

    const filter = {
      isBlocked: false,
      role: "society service",
      pincode: Number(pincode),
    };

    // Filter by service category ID (optional)
    if (serviceCategoryId) {
      filter.serviceCategory = serviceCategoryId;
    }

    console.log('🔍 Searching for users with filter:', filter);

    // Get users registered in this pincode
    const registeredUsers = await User.find(
      filter,
      `fullName mobileNumber whatsappNumber email registrationID
       profileImage role serviceCategory experience tatkalEnabled
       pincode address otherCharges serviceCharge serialNumber createdAt`
    )
      .populate("serviceCategory", "name description")
      .sort({ createdAt: -1 })
      .lean();

    // Get users who have availability in this pincode's colonies or pincode directly
    const { default: Availability } = await import("../models/Availability.js");
    const { default: Colony } = await import("../models/Colony.js");
    
    const colonies = await Colony.find({ pincode: Number(pincode) }).lean();
    const colonyIds = colonies.map(c => c._id);
    
    const locOr = [{ pincode: Number(pincode) }, { pincodes: Number(pincode) }];
    if (colonyIds.length > 0) {
      locOr.push({ colonies: { $in: colonyIds } });
    }
    
    const availabilityFilter = {
      isAvailable: true,
      $or: locOr
    };
    
    const availabilities = await Availability.find(availabilityFilter)
      .populate({
        path: "user",
        match: { isBlocked: false, role: "society service" },
        select: `fullName mobileNumber whatsappNumber email registrationID
                 profileImage role serviceCategory experience tatkalEnabled
                 pincode address otherCharges serviceCharge serialNumber createdAt`,
        populate: {
          path: "serviceCategory",
          select: "name description"
        }
      })
      .lean();
    
    const availableUsers = availabilities
      .filter(av => av.user && (!serviceCategoryId || av.user.serviceCategory?._id?.toString() === serviceCategoryId))
      .map(av => av.user);

    // Combine and deduplicate users (registeredUsers + availableUsers)
    const userMap = new Map();
    
    registeredUsers.forEach(user => {
      userMap.set(user._id.toString(), user);
    });

    availableUsers.forEach(user => {
      if (user) {
        userMap.set(user._id.toString(), user);
      }
    });
    
    const allUsers = Array.from(userMap.values());

    // Filter/mask contact details for free plan workers
    const allUserIds = allUsers.map(u => u._id.toString());
    const subscriptions = await Subscription.find({
      user: { $in: allUserIds },
      status: "active"
    }).lean();

    const subMap = new Map();
    subscriptions.forEach(sub => {
      subMap.set(sub.user.toString(), sub.plan);
    });

    const allUserIdStrs = allUsers.map(u => u._id.toString());
    const freeCatUserIds = await getFreeCategoryUserIds(allUserIdStrs);

    const sanitizedUsers = allUsers
      .map(user => {
        const plan = subMap.get(user._id.toString()) || "free";
        const isFreeCategory = freeCatUserIds.has(user._id.toString());
        if (plan === "free" && user.role === "society service" && !isFreeCategory) {
          return {
            ...user,
            mobileNumber: "",
            whatsappNumber: "",
            email: "",
            isFreePlan: true
          };
        }
        return {
          ...user,
          isFreePlan: false
        };
      })
      .sort((a, b) => {
        const sa = a.serialNumber > 0 ? Number(a.serialNumber) : Number.MAX_SAFE_INTEGER;
        const sb = b.serialNumber > 0 ? Number(b.serialNumber) : Number.MAX_SAFE_INTEGER;
        if (sa !== sb) return sa - sb;
        return new Date(b.createdAt || 0) - new Date(a.createdAt || 0);
      });

    console.log(`✅ Found ${allUsers.length} users for pincode ${pincode}`);

    return res.json({
      count: sanitizedUsers.length,
      users: sanitizedUsers,
      filters: {
        pincode: Number(pincode),
        serviceCategoryId
      }
    });
  } catch (err) {
    console.error("getSocietyServiceUsersByLocation error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ PUBLIC: get all users for map display
export const getUsersForMap = async (req, res) => {
  try {
    const users = await User.find(
      { isBlocked: false },
      "fullName mobileNumber registrationID profileImage role location serviceCategory"
    )
      .populate("serviceCategory", "name")
      .lean();

    const allUserIds = users.map(u => u._id.toString());
    const subscriptions = await Subscription.find({
      user: { $in: allUserIds },
      status: "active"
    }).lean();

    const subMap = new Map();
    subscriptions.forEach(sub => {
      subMap.set(sub.user.toString(), sub.plan);
    });

    const freeCatUserIds = await getFreeCategoryUserIds(allUserIds);

    const sanitizedUsers = users
      .map(user => {
        const plan = subMap.get(user._id.toString()) || "free";
        const isFreeCategory = freeCatUserIds.has(user._id.toString());
        if (plan === "free" && user.role === "society service" && !isFreeCategory) {
          return {
            ...user,
            mobileNumber: "",
            whatsappNumber: "",
            email: "",
            isFreePlan: true
          };
        }
        return {
          ...user,
          isFreePlan: false
        };
      })
      .sort((a, b) => {
        const sa = a.serialNumber > 0 ? Number(a.serialNumber) : Number.MAX_SAFE_INTEGER;
        const sb = b.serialNumber > 0 ? Number(b.serialNumber) : Number.MAX_SAFE_INTEGER;
        if (sa !== sb) return sa - sb;
        return new Date(b.createdAt || 0) - new Date(a.createdAt || 0);
      });

    return res.json({ users: sanitizedUsers });
  } catch (err) {
    console.error("getUsersForMap error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Save/Update FCM token for push notifications
export const saveFcmToken = async (req, res) => {
  try {
    const userId = req.user?.sub;
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    const { fcmToken } = req.body;
    if (!fcmToken) return res.status(400).json({ message: "fcmToken is required" });

    await User.findByIdAndUpdate(userId, { fcmToken });
    return res.json({ message: "FCM token saved successfully" });
  } catch (err) {
    console.error("saveFcmToken error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Admin-only: Bulk update serialNumber for service providers
export const reorderProviders = async (req, res) => {
  try {
    if (req.user?.role && req.user.role !== "admin") {
      return res.status(403).json({ message: "Only Admin can reorder providers" });
    }

    const { updates } = req.body;
    if (!Array.isArray(updates) || updates.length === 0) {
      return res.status(400).json({ message: "updates array is required" });
    }

    const ops = updates
      .filter((u) => u?.userId)
      .map((u) => ({
        updateOne: {
          filter: { _id: u.userId },
          update: { $set: { serialNumber: Number(u.serialNumber) || 0 } },
        },
      }));

    if (ops.length > 0) {
      await User.bulkWrite(ops);
    }

    return res.json({
      message: "Provider sequence updated successfully",
      updatedCount: ops.length,
    });
  } catch (err) {
    console.error("reorderProviders error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ SOS Alert: Send urgent notification to all users with the same societyCode
export const sendSocietySos = async (req, res) => {
  try {
    const userId = req.user?.sub || req.user?._id || req.user?.id;
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    const sender = await User.findById(userId).lean();
    if (!sender) return res.status(404).json({ message: "User not found" });

    const societyCode = sender.societyCode ? sender.societyCode.trim().toUpperCase() : "";
    if (!societyCode) {
      return res.status(400).json({
        message: "Please set your Society Code in your profile before sending an SOS alert.",
      });
    }

    const targets = await User.find({
      societyCode,
      fcmToken: { $exists: true, $ne: null },
      isBlocked: false,
    })
      .select("fcmToken")
      .lean();

    const tokens = targets
      .map((u) => u.fcmToken)
      .filter((t) => t && typeof t === "string" && t.trim().length > 0);

    const sentAtIST = new Date().toLocaleString("en-IN", {
      timeZone: "Asia/Kolkata",
      hour12: true,
    });

    const alertDoc = await SosAlert.create({
      sender: sender._id,
      societyCode,
      senderName: sender.fullName || "Society Member",
      senderPhone: String(sender.mobileNumber || ""),
      senderWhatsapp: String(sender.whatsappNumber || sender.mobileNumber || ""),
      senderAddress: sender.address || "",
      senderCity: sender.city || "",
      senderPincode: String(sender.pincode || ""),
      senderRegId: sender.registrationID || "",
      sentAtIST,
      notifiedCount: tokens.length,
    });

    if (tokens.length > 0) {
      const locationText = sender.address ? ` (${sender.address})` : "";
      const phoneText = sender.mobileNumber ? ` | Call: ${sender.mobileNumber}` : "";
      await sendMulticastNotification(
        tokens,
        `🚨 SOS EMERGENCY ALERT!`,
        `${sender.fullName || "Society Member"}${locationText} needs urgent help!${phoneText}`,
        {
          type: "sos_alert",
          sosId: alertDoc._id.toString(),
          societyCode,
          senderName: alertDoc.senderName,
          senderPhone: alertDoc.senderPhone,
          senderWhatsapp: alertDoc.senderWhatsapp,
          senderAddress: alertDoc.senderAddress,
          senderCity: alertDoc.senderCity,
          senderPincode: alertDoc.senderPincode,
          senderRegId: alertDoc.senderRegId,
          sentAtIST,
        }
      );
    }

    return res.json({
      message: `SOS alert sent to ${tokens.length} phone(s) in society ${societyCode}`,
      societyCode,
      notifiedCount: tokens.length,
      alert: alertDoc,
    });
  } catch (err) {
    console.error("sendSocietySos error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// Helper: get SOS auto-delete duration in hours (default: 48)
export const getSosAutoDeleteHours = async () => {
  try {
    const setting = await SystemSetting.findOne({ key: "sos_auto_delete_hours" }).lean();
    if (setting && typeof setting.value === "number") {
      return setting.value;
    }
    return 48;
  } catch {
    return 48;
  }
};

// ✅ Get recent SOS Alerts for the logged-in user's societyCode
export const getSocietySosAlerts = async (req, res) => {
  try {
    const userId = req.user?.sub || req.user?._id || req.user?.id;
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    const user = await User.findById(userId).select("societyCode").lean();
    if (!user) return res.status(404).json({ message: "User not found" });

    const societyCode = user.societyCode ? user.societyCode.trim().toUpperCase() : "";
    if (!societyCode) {
      return res.json({ alerts: [], societyCode: "" });
    }

    const autoDeleteHours = await getSosAutoDeleteHours();
    const filter = { societyCode };
    if (autoDeleteHours > 0) {
      const cutoff = new Date(Date.now() - autoDeleteHours * 60 * 60 * 1000);
      filter.createdAt = { $gte: cutoff };
    }

    const alerts = await SosAlert.find(filter)
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();

    return res.json({ alerts, societyCode, sosAutoDeleteHours: autoDeleteHours });
  } catch (err) {
    console.error("getSocietySosAlerts error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Admin: Get all SOS Alerts + auto-delete hours setting
export const adminGetSosAlerts = async (req, res) => {
  try {
    if (!req.user?.adminId) return res.status(403).json({ message: "Admins only" });
    const autoDeleteHours = await getSosAutoDeleteHours();
    const cutoffDate = autoDeleteHours > 0 ? new Date(Date.now() - autoDeleteHours * 60 * 60 * 1000) : null;

    // Auto-purge expired SOS alerts if autoDeleteHours > 0 and ?autoPurge=true
    if (cutoffDate && req.query.autoPurge === "true") {
      await SosAlert.deleteMany({ createdAt: { $lt: cutoffDate } });
    }

    const alerts = await SosAlert.find({})
      .sort({ createdAt: -1 })
      .limit(500)
      .lean();

    const enriched = alerts.map((a) => ({
      ...a,
      isExpired: cutoffDate ? new Date(a.createdAt) < cutoffDate : false,
    }));

    return res.json({
      alerts: enriched,
      sosAutoDeleteHours: autoDeleteHours,
    });
  } catch (err) {
    console.error("adminGetSosAlerts error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Admin: Delete a single SOS Alert manually
export const adminDeleteSosAlert = async (req, res) => {
  try {
    if (!req.user?.adminId) return res.status(403).json({ message: "Admins only" });
    const deleted = await SosAlert.findByIdAndDelete(req.params.id);
    if (!deleted) return res.status(404).json({ message: "SOS record not found" });
    return res.json({ message: "SOS record deleted successfully" });
  } catch (err) {
    console.error("adminDeleteSosAlert error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Admin: Delete all expired SOS Alerts older than sosAutoDeleteHours
export const adminDeleteExpiredSosAlerts = async (req, res) => {
  try {
    if (!req.user?.adminId) return res.status(403).json({ message: "Admins only" });
    const autoDeleteHours = await getSosAutoDeleteHours();
    if (autoDeleteHours <= 0) {
      return res.json({ message: "Auto-delete is Off (0h); no expired SOS deleted.", deletedCount: 0 });
    }
    const cutoffDate = new Date(Date.now() - autoDeleteHours * 60 * 60 * 1000);
    const result = await SosAlert.deleteMany({ createdAt: { $lt: cutoffDate } });
    return res.json({
      message: `Deleted ${result.deletedCount || 0} expired SOS record(s) older than ${autoDeleteHours}h`,
      deletedCount: result.deletedCount || 0,
    });
  } catch (err) {
    console.error("adminDeleteExpiredSosAlerts error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Admin: Get / Update SOS auto-delete settings (24h / 48h / custom / 0=Off)
export const getSosSettings = async (req, res) => {
  try {
    if (!req.user?.adminId) return res.status(403).json({ message: "Admins only" });
    const sosAutoDeleteHours = await getSosAutoDeleteHours();
    return res.json({ sosAutoDeleteHours });
  } catch (err) {
    console.error("getSosSettings error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

export const updateSosSettings = async (req, res) => {
  try {
    if (!req.user?.adminId) return res.status(403).json({ message: "Admins only" });
    const { sosAutoDeleteHours } = req.body;
    const hours = Number(sosAutoDeleteHours);
    if (Number.isNaN(hours) || hours < 0) {
      return res.status(400).json({ message: "Valid non-negative hours required" });
    }
    await SystemSetting.findOneAndUpdate(
      { key: "sos_auto_delete_hours" },
      {
        key: "sos_auto_delete_hours",
        value: hours,
        description: "Auto-delete / expiry duration in hours for SOS alerts (0 = never)",
      },
      { upsert: true, new: true }
    );
    return res.json({
      message: `SOS auto-delete duration set to ${hours === 0 ? "Off (Never)" : `${hours} hours`}`,
      sosAutoDeleteHours: hours,
    });
  } catch (err) {
    console.error("updateSosSettings error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};
