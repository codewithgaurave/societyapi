import mongoose from "mongoose";

const sosAlertSchema = new mongoose.Schema(
  {
    sender: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    societyCode: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
      index: true,
    },
    senderName: { type: String, default: "Society Member" },
    senderPhone: { type: String, default: "" },
    senderWhatsapp: { type: String, default: "" },
    senderAddress: { type: String, default: "" },
    senderCity: { type: String, default: "" },
    senderPincode: { type: String, default: "" },
    senderRegId: { type: String, default: "" },
    sentAtIST: { type: String, default: "" },
    notifiedCount: { type: Number, default: 0 },
  },
  { timestamps: true }
);

export default mongoose.model("SosAlert", sosAlertSchema);
