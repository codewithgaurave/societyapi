// models/Plan.js
import mongoose from "mongoose";

const planSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
    },
    displayName: { type: String, required: true },
    userType: {
      type: String,
      required: true,
      enum: ["society service", "society member"],
    },
    price: { type: Number, required: true, default: 0 },
    durationDays: { type: Number, default: 30 },
    features: [{ type: String }],
    customLimits: [
      {
        name: { type: String, trim: true, required: true },
        limit: { type: Number, default: 0 }, // -1 = unlimited
        unit: { type: String, default: "" },
        enabled: { type: Boolean, default: true },
      },
    ],
    limits: {
      // For Society Service (Providers) & General
      maxAppliesPerMonth: { type: Number, default: 0 }, // 0 = cannot apply (Free plan), -1 = unlimited
      tatkalEnabled: { type: Boolean, default: false },
      availabilityEnabled: { type: Boolean, default: true },
      templatesAllowed: { type: Number, default: 0 },
      priorityListing: { type: Boolean, default: false },
      verifiedBadge: { type: Boolean, default: false },
      canViewDirectContact: { type: Boolean, default: false },
      maxPostsPerMonth: { type: Number, default: 5 },
      maxAvailabilityLocations: { type: Number, default: 1 },
      maxServices: { type: Number, default: 1 },
      maxPhotos: { type: Number, default: 5 },
      maxVideos: { type: Number, default: 0 },
      maxEnquiriesPerMonth: { type: Number, default: 5 },
      maxOffersPerMonth: { type: Number, default: 2 },
      analyticsAccess: { type: Boolean, default: false },
      whatsappAlerts: { type: Boolean, default: false },
      sosAlertsAccess: { type: Boolean, default: true },
      customBranding: { type: Boolean, default: false },

      // For Society Member
      maxNeedsPerMonth: { type: Number, default: 3 }, // -1 = unlimited
      maxApplicationsPerNeed: { type: Number, default: 5 }, // -1 = unlimited applications
      directWorkerContact: { type: Boolean, default: false },
      featuredNeed: { type: Boolean, default: false },
    },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export default mongoose.model("Plan", planSchema);
