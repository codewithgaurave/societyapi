// controllers/subscriptionController.js
import Subscription from "../models/Subscription.js";
import Plan from "../models/Plan.js";
import User from "../models/User.js";
import Employee from "../models/Employee.js";
import Razorpay from "razorpay";
import crypto from "crypto";

const resolveEmployeeCode = async (rawCode) => {
  if (!rawCode || !String(rawCode).trim()) {
    return { empCode: null, onboardedBy: null };
  }
  const cleanCode = String(rawCode).trim().toUpperCase();
  const emp = await Employee.findOne({ empCode: cleanCode, isActive: true }).lean();
  if (emp) {
    return { empCode: emp.empCode, onboardedBy: emp._id };
  }
  // Also allow User Registration ID (e.g. USR-XXXXXX) as referral code without failing
  const refUser = await User.findOne({ registrationID: cleanCode }).lean();
  if (refUser) {
    return { empCode: refUser.registrationID, onboardedBy: null };
  }
  throw new Error(`Invalid or inactive Employee Code '${cleanCode}'`);
};

const getRazorpay = () => new Razorpay({
  key_id: process.env.RAZORPAY_KEY_ID,
  key_secret: process.env.RAZORPAY_KEY_SECRET,
});

const cachedPlans = {};

const getOrCreateRazorpayPlanId = async (planDetails) => {
  let razorpayPlanId = cachedPlans[planDetails.name];
  if (!razorpayPlanId) {
    try {
      const response = await getRazorpay().plans.all({ count: 100 });
      const existingPlan = response.items?.find(
        (p) => p.item?.name === planDetails.displayName && p.item?.amount === planDetails.price * 100
      );
      if (existingPlan) {
        razorpayPlanId = existingPlan.id;
      } else {
        const newPlan = await getRazorpay().plans.create({
          period: "monthly",
          interval: 1,
          item: {
            name: planDetails.displayName,
            amount: planDetails.price * 100,
            currency: "INR",
            description: `${planDetails.displayName} Subscription Plan`,
          },
        });
        razorpayPlanId = newPlan.id;
      }
      cachedPlans[planDetails.name] = razorpayPlanId;
    } catch (e) {
      console.error("Error in getOrCreateRazorpayPlanId:", e);
      throw e;
    }
  }
  return razorpayPlanId;
};

// ✅ Plan definitions

// ✅ Get Plan Details Helper
export const getPlanDetails = async (planName, userType) => {
  let plan = await Plan.findOne({ name: planName, userType }).lean();
  if (!plan) {
    // Fallback to free plan
    plan = await Plan.findOne({ name: "free", userType }).lean();
  }
  return plan;
};

// ✅ Get all plans for a user type
export const getPlans = async (req, res) => {
  try {
    const { userType } = req.query;
    if (!userType) return res.status(400).json({ message: "userType required" });

    const plans = await Plan.find({ userType, isActive: true }).lean();
    return res.json({ plans });
  } catch (err) {
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Get current subscription of logged-in user
export const getMySubscription = async (req, res) => {
  try {
    const userId = req.user?.sub;
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    let subscription = await Subscription.findOne({ user: userId, status: "active" })
      .sort({ createdAt: -1 })
      .lean();

    // If no subscription, auto-assign basic (free) for society service, free for member
    if (!subscription) {
      const user = await User.findById(userId).lean();
      if (!user) return res.status(404).json({ message: "User not found" });

      const defaultPlan = "free";
      subscription = await Subscription.create({
        user: userId,
        plan: defaultPlan,
        userType: user.role,
        status: "active",
        price: 0,
      });
    }

    // Check if expired (free is no-expiry, skip it)
    if (subscription.plan !== "free" && subscription.endDate && new Date() > new Date(subscription.endDate)) {
      await Subscription.findByIdAndUpdate(subscription._id, { status: "expired" });
      // Downgrade to free for both service and member
      const fallbackPlan = "free";
      subscription = await Subscription.create({
        user: userId,
        plan: fallbackPlan,
        userType: subscription.userType,
        status: "active",
        price: 0,
      });
    }

    // Get plan details
    const planDetails = await getPlanDetails(subscription.plan, subscription.userType);

    return res.json({ subscription, planDetails });
  } catch (err) {
    console.error("getMySubscription error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Upgrade subscription (after payment)
export const upgradeSubscription = async (req, res) => {
  try {
    const userId = req.user?.sub;
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    const { plan, paymentId, orderId, empCode } = req.body;
    if (!plan) return res.status(400).json({ message: "plan is required" });

    let empData = { empCode: null, onboardedBy: null };
    if (empCode && String(empCode).trim()) {
      try {
        empData = await resolveEmployeeCode(empCode);
      } catch (e) {
        return res.status(400).json({ message: e.message });
      }
    }

    const user = await User.findById(userId).lean();
    if (!user) return res.status(404).json({ message: "User not found" });

    // Validate plan for user type
    const planDetails = await getPlanDetails(plan, user.role);
    if (!planDetails) return res.status(400).json({ message: "Invalid plan" });
    if (planDetails.userType !== user.role) return res.status(400).json({ message: "Plan not available for your role" });

    // Cancel existing active subscription
    await Subscription.updateMany({ user: userId, status: "active" }, { status: "cancelled" });

    // free has no expiry
    const endDate = (plan === "free") ? null : new Date(Date.now() + planDetails.durationDays * 24 * 60 * 60 * 1000);

    const subscription = await Subscription.create({
      user: userId,
      plan,
      userType: user.role,
      status: "active",
      startDate: new Date(),
      endDate,
      price: planDetails.price,
      paymentId: paymentId || null,
      orderId: orderId || null,
      empCode: empData.empCode,
      onboardedBy: empData.onboardedBy,
    });

    return res.status(201).json({
      message: `Subscription upgraded to ${planDetails.displayName} successfully`,
      subscription,
      planDetails,
    });
  } catch (err) {
    console.error("upgradeSubscription error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Check if user can post need (member limit check)
export const checkNeedLimit = async (req, res) => {
  try {
    const userId = req.user?.sub;
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    const subscription = await Subscription.findOne({ user: userId, status: "active" }).lean();
    if (!subscription) return res.json({ canPost: true, remaining: 3 });

    const planDetails = await getPlanDetails(subscription.plan, subscription.userType);
    const limit = planDetails?.limits?.maxNeedsPerMonth ?? 3;

    if (limit === -1) return res.json({ canPost: true, remaining: -1 });

    // Reset monthly count if needed
    const now = new Date();
    const resetDate = new Date(subscription.needsResetDate);
    let usedCount = subscription.needsUsedThisMonth;

    if (now.getMonth() !== resetDate.getMonth() || now.getFullYear() !== resetDate.getFullYear()) {
      await Subscription.findByIdAndUpdate(subscription._id, { needsUsedThisMonth: 0, needsResetDate: now });
      usedCount = 0;
    }

    const remaining = limit - usedCount;
    return res.json({ canPost: remaining > 0, remaining, limit, used: usedCount });
  } catch (err) {
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Increment need count after posting
export const incrementNeedCount = async (userId) => {
  try {
    await Subscription.findOneAndUpdate(
      { user: userId, status: "active" },
      { $inc: { needsUsedThisMonth: 1 } }
    );
  } catch (err) {
    console.error("incrementNeedCount error:", err);
  }
};

// ✅ Admin: get all subscriptions
export const getAllSubscriptions = async (req, res) => {
  try {
    if (!req.admin) return res.status(403).json({ message: "Admins only" });
    const { empCode } = req.query || {};
    const filter = {};
    if (empCode && String(empCode).trim()) {
      filter.empCode = String(empCode).trim().toUpperCase();
    }
    const subs = await Subscription.find(filter)
      .populate("user", "fullName mobileNumber role")
      .populate("onboardedBy", "name empCode")
      .sort({ createdAt: -1 })
      .lean();
    return res.json({ subscriptions: subs });
  } catch (err) {
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Create Razorpay order
export const createOrder = async (req, res) => {
  try {
    const userId = req.user?.sub;
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    const { plan } = req.body;
    if (!plan) return res.status(400).json({ message: "plan is required" });

    const user = await User.findById(userId).lean();
    if (!user) return res.status(404).json({ message: "User not found" });

    const planDetails = await getPlanDetails(plan, user.role);
    if (!planDetails) return res.status(400).json({ message: "Invalid plan" });
    if (planDetails.userType !== user.role) return res.status(400).json({ message: "Plan not available for your role" });
    if (planDetails.price === 0) return res.status(400).json({ message: "This plan is free, no payment required" });

    const order = await getRazorpay().orders.create({
      amount: planDetails.price * 100, // paise
      currency: "INR",
      receipt: `sub_${Date.now()}`,
      notes: { userId, plan, userType: user.role },
    });

    return res.json({
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      keyId: process.env.RAZORPAY_KEY_ID,
      planDetails,
    });
  } catch (err) {
    console.error("createOrder error:", JSON.stringify(err?.error || err));
    return res.status(500).json({
      message: "Server error",
      detail: err?.error?.description || err?.message || String(err),
    });
  }
};

// ✅ Verify Razorpay payment & activate subscription
export const verifyPayment = async (req, res) => {
  try {
    const userId = req.user?.sub;
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    const { razorpay_order_id, razorpay_subscription_id, razorpay_payment_id, razorpay_signature, plan, empCode } = req.body;
    if (!razorpay_payment_id || !plan) {
      return res.status(400).json({ message: "Missing paymentId or plan" });
    }

    const user = await User.findById(userId).lean();
    if (!user) return res.status(404).json({ message: "User not found" });

    const planDetails = await getPlanDetails(plan, user.role);
    if (!planDetails) return res.status(400).json({ message: "Invalid plan" });

    // Verify signature first; if missing/mismatch (e.g. some UPI flows), fallback to Razorpay payment fetch
    let verified = false;
    if (razorpay_signature && (razorpay_order_id || razorpay_subscription_id)) {
      const expectedSignature = razorpay_order_id
        ? crypto
            .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
            .update(`${razorpay_order_id}|${razorpay_payment_id}`)
            .digest("hex")
        : crypto
            .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
            .update(`${razorpay_payment_id}|${razorpay_subscription_id}`)
            .digest("hex");

      if (expectedSignature === razorpay_signature) {
        verified = true;
      }
    }

    if (!verified) {
      try {
        const payment = await getRazorpay().payments.fetch(razorpay_payment_id);
        if (
          payment &&
          (payment.status === "captured" || payment.status === "authorized") &&
          Number(payment.amount) >= Number(planDetails.price) * 100
        ) {
          verified = true;
        }
      } catch (rzpErr) {
        console.error("Razorpay payment fetch fallback error:", rzpErr?.message || rzpErr);
      }
    }

    if (!verified) {
      return res.status(400).json({ message: "Payment verification failed" });
    }

    // Cancel existing active subscriptions
    await Subscription.updateMany({ user: userId, status: "active" }, { status: "cancelled" });

    const endDate = new Date(Date.now() + planDetails.durationDays * 24 * 60 * 60 * 1000);

    let empData = { empCode: null, onboardedBy: null };
    if (empCode && String(empCode).trim()) {
      try {
        empData = await resolveEmployeeCode(empCode);
      } catch (_) {}
    }

    const subscription = await Subscription.create({
      user: userId,
      plan,
      userType: user.role,
      status: "active",
      startDate: new Date(),
      endDate,
      price: planDetails.price,
      paymentId: razorpay_payment_id,
      orderId: razorpay_order_id || null,
      subscriptionId: razorpay_subscription_id || null,
      empCode: empData.empCode,
      onboardedBy: empData.onboardedBy,
    });

    return res.status(201).json({
      message: `Subscription activated: ${planDetails.displayName}`,
      subscription,
      planDetails,
    });
  } catch (err) {
    console.error("verifyPayment error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// ✅ Create Razorpay Subscription (Autopay)
export const createSubscription = async (req, res) => {
  try {
    const userId = req.user?.sub;
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    const { plan } = req.body;
    if (!plan) return res.status(400).json({ message: "plan is required" });

    const user = await User.findById(userId).lean();
    if (!user) return res.status(404).json({ message: "User not found" });

    const planDetails = await getPlanDetails(plan, user.role);
    if (!planDetails) return res.status(400).json({ message: "Invalid plan" });
    if (planDetails.userType !== user.role) return res.status(400).json({ message: "Plan not available for your role" });
    if (planDetails.price === 0) return res.status(400).json({ message: "This plan is free, no payment required" });

    const rzpPlanId = await getOrCreateRazorpayPlanId(planDetails);

    const subscription = await getRazorpay().subscriptions.create({
      plan_id: rzpPlanId,
      total_count: 12, // 1 year mandate
      quantity: 1,
      customer_notify: 1,
      notes: { userId, plan, userType: user.role },
    });

    return res.json({
      subscriptionId: subscription.id,
      keyId: process.env.RAZORPAY_KEY_ID,
      planDetails,
    });
  } catch (err) {
    console.error("createSubscription error:", JSON.stringify(err?.error || err));
    return res.status(500).json({
      message: "Server error",
      detail: err?.error?.description || err?.message || String(err),
    });
  }
};

// ✅ Create Razorpay QR Code
export const createQRCode = async (req, res) => {
  try {
    const userId = req.user?.sub;
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    const { plan } = req.body;
    if (!plan) return res.status(400).json({ message: "plan is required" });

    const user = await User.findById(userId).lean();
    if (!user) return res.status(404).json({ message: "User not found" });

    const planDetails = await getPlanDetails(plan, user.role);
    if (!planDetails) return res.status(400).json({ message: "Invalid plan" });
    if (planDetails.userType !== user.role) return res.status(400).json({ message: "Plan not available for your role" });
    if (planDetails.price === 0) return res.status(400).json({ message: "This plan is free, no payment required" });

    const qr = await getRazorpay().qrCode.create({
      type: "upi_qr",
      name: "HOODLY",
      usage: "single_use",
      fixed_amount: true,
      payment_amount: planDetails.price * 100, // paise
      description: `${planDetails.displayName} Plan - ${user.fullName}`,
      notes: { userId, plan, userType: user.role },
    });

    return res.json({
      qrCodeId: qr.id,
      qrImageUrl: qr.image_url,
      qrString: qr.payment_code,
      amount: planDetails.price,
      keyId: process.env.RAZORPAY_KEY_ID,
      planDetails,
    });
  } catch (err) {
    console.error("createQRCode error:", JSON.stringify(err?.error || err));
    let detail = err?.error?.description || err?.message || String(err);
    if (detail.includes("not found on the server")) {
      detail = "QR Code (Smart Collect) feature is not enabled on your Razorpay merchant account. Please enable 'Smart Collect' or 'QR Codes' in the Product Settings of your Razorpay Dashboard.";
    }
    return res.status(500).json({
      message: "Server error",
      detail: detail,
    });
  }
};

// ✅ Verify Razorpay QR Code payment & activate subscription
export const verifyQRCodePayment = async (req, res) => {
  try {
    const userId = req.user?.sub;
    if (!userId) return res.status(401).json({ message: "Unauthorized" });

    const { qrCodeId, plan } = req.body;
    if (!qrCodeId || !plan) {
      return res.status(400).json({ message: "Missing QR Code ID or plan" });
    }

    const qr = await getRazorpay().qrCode.fetch(qrCodeId);
    if (!qr) {
      return res.status(404).json({ message: "QR Code not found" });
    }

    const user = await User.findById(userId).lean();
    if (!user) return res.status(404).json({ message: "User not found" });

    const planDetails = await getPlanDetails(plan, user.role);
    if (!planDetails) return res.status(400).json({ message: "Invalid plan" });

    const expectedAmount = planDetails.price * 100; // in paise
    const receivedAmount = qr.payments_amount_received || 0;

    if (receivedAmount < expectedAmount) {
      return res.status(400).json({
        message: "Payment not received yet",
        receivedAmount,
        expectedAmount,
      });
    }

    // Payment is verified! Get the last payment ID if available
    let paymentId = `qr_pay_${qrCodeId}`;
    try {
      const paymentsResponse = await getRazorpay().qrCode.fetchPayments(qrCodeId);
      if (paymentsResponse?.items && paymentsResponse.items.length > 0) {
        paymentId = paymentsResponse.items[0].id;
      }
    } catch (e) {
      console.warn("Could not fetch payments list for QR code, using placeholder ID:", e.message);
    }

    // Cancel existing active subscriptions
    await Subscription.updateMany({ user: userId, status: "active" }, { status: "cancelled" });

    const endDate = new Date(Date.now() + planDetails.durationDays * 24 * 60 * 60 * 1000);

    let empData = { empCode: null, onboardedBy: null };
    if (req.body?.empCode && String(req.body.empCode).trim()) {
      try {
        empData = await resolveEmployeeCode(req.body.empCode);
      } catch (_) {}
    }

    const subscription = await Subscription.create({
      user: userId,
      plan,
      userType: user.role,
      status: "active",
      startDate: new Date(),
      endDate,
      price: planDetails.price,
      paymentId: paymentId,
      orderId: qrCodeId, // Store QR code ID under orderId so we know how it was paid
      empCode: empData.empCode,
      onboardedBy: empData.onboardedBy,
    });

    return res.status(201).json({
      message: `Subscription activated: ${planDetails.displayName}`,
      subscription,
      planDetails,
    });
  } catch (err) {
    console.error("verifyQRCodePayment error:", err);
    return res.status(500).json({ message: "Server error", detail: err.message });
  }
};

// ✅ Admin: Create Subscription
export const createAdminSubscription = async (req, res) => {
  try {
    if (!req.admin) return res.status(403).json({ message: "Admins only" });
    const { user, plan, userType, status, startDate, endDate, price, empCode } = req.body;
    
    if (!user || !plan || !userType) {
      return res.status(400).json({ message: "user, plan, and userType are required" });
    }

    let empData = { empCode: null, onboardedBy: null };
    if (empCode && String(empCode).trim()) {
      try {
        empData = await resolveEmployeeCode(empCode);
      } catch (e) {
        return res.status(400).json({ message: e.message });
      }
    }

    const subscription = await Subscription.create({
      user,
      plan,
      userType,
      status: status || "active",
      startDate: startDate || new Date(),
      endDate: endDate || null,
      price: price || 0,
      empCode: empData.empCode,
      onboardedBy: empData.onboardedBy,
    });
    
    // Cancel other active subscriptions for this user if we are creating an active one
    if (subscription.status === "active") {
      await Subscription.updateMany({ user, _id: { $ne: subscription._id }, status: "active" }, { status: "cancelled" });
    }
    
    return res.status(201).json({ message: "Subscription created successfully", subscription });
  } catch (err) {
    console.error("createAdminSubscription error:", err);
    return res.status(500).json({ message: "Server error", detail: err.message });
  }
};

// ✅ Admin: Edit Subscription
export const editAdminSubscription = async (req, res) => {
  try {
    if (!req.admin) return res.status(403).json({ message: "Admins only" });
    const { id } = req.params;
    const { plan, userType, status, startDate, endDate, price, empCode } = req.body;
    
    const subscription = await Subscription.findById(id);
    if (!subscription) {
      return res.status(404).json({ message: "Subscription not found" });
    }
    
    if (plan) subscription.plan = plan;
    if (userType) subscription.userType = userType;
    if (status) subscription.status = status;
    if (startDate) subscription.startDate = startDate;
    if (endDate !== undefined) subscription.endDate = endDate;
    if (price !== undefined) subscription.price = price;
    if (empCode !== undefined) {
      if (empCode && String(empCode).trim()) {
        try {
          const empData = await resolveEmployeeCode(empCode);
          subscription.empCode = empData.empCode;
          subscription.onboardedBy = empData.onboardedBy;
        } catch (e) {
          return res.status(400).json({ message: e.message });
        }
      } else {
        subscription.empCode = null;
        subscription.onboardedBy = null;
      }
    }
    
    await subscription.save();
    
    // If made active, cancel others
    if (subscription.status === "active") {
      await Subscription.updateMany({ user: subscription.user, _id: { $ne: subscription._id }, status: "active" }, { status: "cancelled" });
    }
    
    return res.json({ message: "Subscription updated successfully", subscription });
  } catch (err) {
    console.error("editAdminSubscription error:", err);
    return res.status(500).json({ message: "Server error", detail: err.message });
  }
};

// ✅ Admin: Delete Subscription
export const deleteAdminSubscription = async (req, res) => {
  try {
    if (!req.admin) return res.status(403).json({ message: "Admins only" });
    const { id } = req.params;
    
    const subscription = await Subscription.findByIdAndDelete(id);
    if (!subscription) {
      return res.status(404).json({ message: "Subscription not found" });
    }
    
    return res.json({ message: "Subscription deleted successfully" });
  } catch (err) {
    console.error("deleteAdminSubscription error:", err);
    return res.status(500).json({ message: "Server error", detail: err.message });
  }
};


