import express from "express";
import {
  listEmployeeSheetRows,
  saveEmployeeSheetBulk,
  deleteEmployeeSheetRow,
} from "../controllers/employeeSheetController.js";
import { requireAuth } from "../middleware/auth.js";

const router = express.Router();

router.get("/", requireAuth, listEmployeeSheetRows);
router.post("/bulk", requireAuth, saveEmployeeSheetBulk);
router.delete("/:id", requireAuth, deleteEmployeeSheetRow);

export default router;
