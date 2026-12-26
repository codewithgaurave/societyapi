// server.js
import "dotenv/config";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import rateLimit from "express-rate-limit";
import connectDB from "./config/db.js";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Routes
import adminRoutes from "./routes/adminRoutes.js";
import serviceCategoryRoutes from "./routes/serviceCategoryRoutes.js";
import userRoutes from "./routes/userRoutes.js";
import sliderRoutes from "./routes/sliderRoutes.js";
import serviceTemplateRoutes from "./routes/serviceTemplateRoutes.js";
import holidayRoutes from "./routes/holidayRoutes.js";
import colonyRoutes from "./routes/colonyRoutes.js";
import availabilityRoutes from "./routes/availabilityRoutes.js";
import needRoutes from "./routes/needRoutes.js";
import basicUserRoutes from "./routes/basicUserRoutes.js";
import subscriptionRoutes from "./routes/subscriptionRoutes.js";
import mainCategoryRoutes from "./routes/mainCategoryRoutes.js";
import appVersionRoutes from "./routes/appVersionRoutes.js";
import planRoutes from "./routes/planRoutes.js"; 
import employeeRoutes from "./routes/employeeRoutes.js";
import communityRoutes from "./routes/communityRoutes.js";
import communityCategoryRoutes from "./routes/communityCategoryRoutes.js";
import employeeSheetRoutes from "./routes/employeeSheetRoutes.js";
import { ensureDefaultPanelAccounts } from "./controllers/adminController.js";

const app = express();

// Security & logs
app.use(helmet({ crossOriginResourcePolicy: false }));
app.use(
  cors({
    origin: function (origin, callback) {
      callback(null, true); // Allow all origins dynamically
    },
    credentials: true,
  })
);
app.use(morgan("dev"));

// Body parsers
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));

// Serve uploaded files statically
app.use("/uploads", express.static(path.join(__dirname, "uploads")));

// Rate limit for login endpoints
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
});

app.use("/api/admin/login", authLimiter);
app.use("/api/users/login", authLimiter);

// Connect DB
await connectDB();
await ensureDefaultPanelAccounts();

// Mount routes
app.use("/api/admin", adminRoutes);
app.use("/api/service-category", serviceCategoryRoutes);
app.use("/api/users", userRoutes);
app.use("/api/sliders", sliderRoutes);
app.use("/api/service-templates", serviceTemplateRoutes);
app.use("/api/holidays", holidayRoutes);
app.use("/api/colonies", colonyRoutes);
app.use("/api/availability", availabilityRoutes);
app.use("/api/needs", needRoutes);
app.use("/api/basic-users", basicUserRoutes);
app.use("/api/main-categories", mainCategoryRoutes);
app.use("/api/subscriptions", subscriptionRoutes);
app.use("/api/plans", planRoutes); 
app.use("/api/app-version", appVersionRoutes);
app.use("/api/employees", employeeRoutes);
app.use("/api/community", communityRoutes);
app.use("/api/community-categories", communityCategoryRoutes);
app.use("/api/employee-sheet", employeeSheetRoutes);

// Health / root
app.get("/", (_req, res) => res.send("✅ API is running..."));

app.get("/health", (_req, res) =>
  res.json({ status: "OK", time: new Date().toISOString() })
);

// 404 handler
app.use((req, res) =>
  res
    .status(404)
    .json({ message: `Route not found: ${req.method} ${req.originalUrl}` })
);

// Global error handler
app.use((err, _req, res, _next) => {
  console.error("Unhandled error:", err);
  res.status(500).json({ message: "Internal server error" });
});

const PORT = 5001;
app.listen(PORT, () => console.log(`🚀 Server on :${PORT}`));
