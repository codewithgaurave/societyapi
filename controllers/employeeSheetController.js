import EmployeeSheetRow from "../models/EmployeeSheetRow.js";

export const listEmployeeSheetRows = async (_req, res) => {
  try {
    const rows = await EmployeeSheetRow.find({}).sort({ createdAt: 1 }).lean();
    return res.json({ rows });
  } catch (err) {
    console.error("listEmployeeSheetRows error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

export const saveEmployeeSheetBulk = async (req, res) => {
  try {
    const { rows } = req.body;
    if (!Array.isArray(rows)) {
      return res.status(400).json({ message: "rows array is required" });
    }

    const savedRows = [];
    for (const row of rows) {
      const data = {
        employeeName: String(row.employeeName || "").trim(),
        designation: String(row.designation || "").trim(),
        joiningDate: String(row.joiningDate || "").trim(),
        monthlySalary: String(row.monthlySalary || "").trim(),
        incentiveDetails: String(row.incentiveDetails || "").trim(),
        mobileNumber: String(row.mobileNumber || "").trim(),
        status: row.status === "Inactive" ? "Inactive" : "Active",
      };

      if (row._id && !String(row._id).startsWith("temp_")) {
        const updated = await EmployeeSheetRow.findByIdAndUpdate(row._id, data, {
          new: true,
        }).lean();
        if (updated) savedRows.push(updated);
      } else {
        const created = await EmployeeSheetRow.create(data);
        savedRows.push(created.toObject());
      }
    }

    return res.json({ message: "Employee sheet saved successfully", rows: savedRows });
  } catch (err) {
    console.error("saveEmployeeSheetBulk error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

export const deleteEmployeeSheetRow = async (req, res) => {
  try {
    const { id } = req.params;
    await EmployeeSheetRow.findByIdAndDelete(id);
    return res.json({ message: "Row deleted successfully" });
  } catch (err) {
    console.error("deleteEmployeeSheetRow error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};
