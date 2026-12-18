import mongoose from "mongoose";

const employeeSheetRowSchema = new mongoose.Schema(
  {
    employeeName: { type: String, default: "", trim: true },
    designation: { type: String, default: "", trim: true },
    joiningDate: { type: String, default: "", trim: true },
    monthlySalary: { type: String, default: "", trim: true },
    incentiveDetails: { type: String, default: "", trim: true },
    mobileNumber: { type: String, default: "", trim: true },
    status: {
      type: String,
      enum: ["Active", "Inactive"],
      default: "Active",
    },
  },
  { timestamps: true }
);

export default mongoose.model("EmployeeSheetRow", employeeSheetRowSchema);
