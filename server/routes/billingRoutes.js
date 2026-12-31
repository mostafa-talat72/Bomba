import express from "express";
import {
    getBills,
    getBillsTotals,
    getBill,
    getPublicBill,
    createBill,
    updateBill,
    addPayment,
    addOrderToBill,
    removeOrderFromBill,
    addSessionToBill,
    getBillByQR,
    cancelBill,
    deleteBill,
    addPartialPayment,
    cleanupBillPayments,
    getBillItems,
    getSubscriptionStatus,
    createSubscriptionPayment,
    fawryWebhook,
    payForItems,
    paySessionPartial,
    getBillAggregatedItems,
    addPartialPaymentAggregated,
    updateBillAggregatedItems,
    recalculateBillTotals,
} from "../controllers/billingController.js";
import { protect, authorize, adminOnly } from "../middleware/auth.js";
import { withKeyLock } from "../utils/asyncLock.js";
import { round2 } from "../utils/money.js";
import { organizationFilter } from "../utils/organization.js";

const router = express.Router();

/**
 * قفل لكل فاتورة على حدة أثناء عمليات الدفع/التعديل المالي.
 * يمنع جهازين من تطبيق دفعتين متزامنتين على نفس الفاتورة: الطلب الثاني
 * ينتظر دوره ثم يعيد التحقق من المتبقي على الخادم، أو يفشل بـ409 عند المهلة.
 * القفل داخل العملية الواحدة فقط ولا يمس قاعدة البيانات.
 */
const withBillLock = (handler) => async (req, res, next) => {
    const billId = req.params.id || req.params.billId;
    try {
        await withKeyLock(`bill:${String(billId)}`, () => handler(req, res, next));
    } catch (error) {
        if (error?.code === "LOCK_TIMEOUT") {
            return res.status(409).json({
                success: false,
                code: "BILL_BUSY",
                message: "الفاتورة قيد التحديث على جهاز آخر — أعد المحاولة بعد لحظة",
            });
        }
        next(error);
    }
};

// Public routes for customer access
router.get("/qr/:billId", getBillByQR);
router.get("/public/:id", getPublicBill); // Route للعملاء بدون authentication

// All other routes require authentication
router.use(protect);

// Subscription routes (after protect middleware)
router.get("/subscription/status", getSubscriptionStatus);
router.post("/subscription/payment", createSubscriptionPayment);
router.post("/subscription/fawry-webhook", fawryWebhook);

router
    .route("/")
    .get(authorize("billing", "tables", "staff", "bills", "all"), getBills)
    .post(authorize("billing", "tables", "staff", "bills", "all"), createBill);

// إجماليات الفترة كاملة (بلا سقف ترقيم) — قبل "/:id" حتى لا تُلتقط totals كمعرف
router.get("/totals", authorize("billing", "tables", "staff", "bills", "all"), getBillsTotals);

router
    .route("/:id")
    .get(authorize("billing", "tables", "bills", "all"), getBill)
    .put(authorize("billing", "tables", "bills", "all", "canApplyManualDiscount"), updateBill)
    .delete(
        authorize("canDeleteBill", "billing", "tables", "bills", "all"),
        deleteBill
    );

// Accounting repair is restricted to administrators.
router.post(
    "/:id/recalculate",
    authorize("billing", "tables", "bills", "all"),
    recalculateBillTotals
);

router.post("/:id/payment", authorize("billing", "tables", "bills", "all"), withBillLock(addPayment));
router.put("/:id/payment", authorize("billing", "tables", "bills", "all"), withBillLock(addPayment));
router.post("/:id/orders", authorize("billing", "tables", "bills", "all"), withBillLock(addOrderToBill));
router.delete("/:id/orders/:orderId", authorize("billing", "tables", "bills", "all"), withBillLock(removeOrderFromBill));
router.post("/:id/sessions", authorize("billing", "tables", "bills", "all"), withBillLock(addSessionToBill));
// إلغاء الفاتورة - للمدير فقط
router.put("/:id/cancel", protect, adminOnly, withBillLock(cancelBill));
router.get("/:id/items", authorize("billing", "tables", "bills", "all"), getBillItems);
router.post(
    "/:id/partial-payment",
    authorize("billing", "tables", "bills", "all"),
    withBillLock(addPartialPayment)
);
// Backend aggregated partial payment (NEW)
router.get("/:id/aggregated-items", authorize("billing", "tables", "bills", "all"), getBillAggregatedItems);
router.post("/:id/partial-payment-aggregated", authorize("billing", "tables", "bills", "all"), withBillLock(addPartialPaymentAggregated));
router.put("/:id/items-aggregated", authorize("billing", "tables", "bills", "all"), withBillLock(updateBillAggregatedItems));
// تنظيف دفعات الأصناف المحذوفة
router.post("/:id/cleanup-payments", authorize("billing", "tables", "bills", "all"), withBillLock(cleanupBillPayments));
// دفع أصناف محددة من الفاتورة
router.post("/:id/pay-items", authorize("billing", "tables", "bills", "all"), withBillLock(payForItems));
// دفع جزئي لجلسة محددة
router.post("/:id/pay-session-partial", authorize("billing", "tables", "bills", "all"), withBillLock(paySessionPartial));
// تعديل دفعة جزئية لجلسة
router.put("/:billId/session-payments/:sessionId/:paymentIndex", authorize("billing", "tables", "bills", "all"), withBillLock(async (req, res) => {
  try {
    const { billId, sessionId, paymentIndex } = req.params;
    const { amount, method, reference, drawer } = req.body;
    
    // التحقق من الصلاحية
    if (!req.user.hasPermission('canEditPartialPayment') && !req.user.hasPermission('all')) {
      return res.status(403).json({
        success: false,
        message: 'ليس لديك صلاحية لتعديل الدفعات الجزئية'
      });
    }
    
    // التحقق من البيانات
    if (!amount || amount <= 0) {
      return res.status(400).json({
        success: false,
        message: 'المبلغ غير صحيح'
      });
    }
    
    if (!method || !['cash', 'card', 'transfer', 'e_wallet'].includes(method)) {
      return res.status(400).json({
        success: false,
        message: 'طريقة الدفع غير صحيحة'
      });
    }
    
    // الحصول على الفاتورة (ضمن مؤسسة المستخدم فقط)
    const Bill = (await import('../models/Bill.js')).default;
    const bill = await Bill.findOne({ _id: billId, ...organizationFilter(req.user) });

    if (!bill) {
      return res.status(404).json({
        success: false,
        message: 'الفاتورة غير موجودة'
      });
    }

    // البحث عن دفعات الجلسة
    const sessionPayment = bill.sessionPayments?.find(
      sp => sp.sessionId.toString() === sessionId
    );
    
    if (!sessionPayment || !sessionPayment.payments || !sessionPayment.payments[paymentIndex]) {
      return res.status(404).json({
        success: false,
        message: 'الدفعة غير موجودة'
      });
    }
    
    // حفظ المبلغ القديم (بالتقريب الموحّد)
    const entry = sessionPayment.payments[paymentIndex];
    const oldAmount = round2(Number(entry.amount) || 0);
    const newAmount = round2(Number(amount));
    const amountDifference = round2(newAmount - oldAmount);

    // التحقق من أن المبلغ الجديد لا يتجاوز الحد المسموح
    const newRemaining = round2((Number(sessionPayment.remainingAmount) || 0) - amountDifference);
    if (newRemaining < -0.005) {
      return res.status(400).json({
        success: false,
        message: 'المبلغ يتجاوز الحد المسموح'
      });
    }

    // تحديث الدفعة
    entry.amount = newAmount;
    entry.method = method;
    if (drawer) {
      entry.drawer = drawer;
    }
    if (reference) {
      entry.reference = reference;
    }
    entry.editedAt = new Date();
    entry.editedBy = req.user._id;

    // إعادة حساب مبالغ الجلسة
    sessionPayment.paidAmount = round2(sessionPayment.payments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0));
    sessionPayment.remainingAmount = round2(Math.max(0, (Number(sessionPayment.sessionCost) || 0) - sessionPayment.paidAmount));
    sessionPayment.isPaid = sessionPayment.remainingAmount <= 0.01;

    // مزامنة السجل الموحد (تقارير/وردية): نفس مفتاح الدفعة، نوع partial-session
    if (entry.idempotencyKey && Array.isArray(bill.paymentHistory)) {
      const uhIdx = bill.paymentHistory.findIndex(
        (h) => h.idempotencyKey === entry.idempotencyKey && h.type === 'partial-session'
      );
      if (uhIdx >= 0) {
        const uh = bill.paymentHistory[uhIdx];
        uh.amount = round2((Number(uh.amount) || 0) + amountDifference);
        uh.method = method;
        if (drawer) uh.drawer = drawer;
        if (Array.isArray(uh.details?.paidSessions)) {
          const d = uh.details.paidSessions.find((s) => String(s.sessionId) === String(sessionId));
          if (d) {
            d.amount = round2((Number(d.amount) || 0) + amountDifference);
            d.remainingAfter = sessionPayment.remainingAmount;
          }
        }
        if (uh.amount <= 0.005) bill.paymentHistory.splice(uhIdx, 1);
        bill.markModified('paymentHistory');
      }
    }

    // المدفوع/المتبقي/الحالة تُشتق في pre-save من كل مصادر الدفع
    // (دفعات كاملة + أصناف + جلسات + تقريب − مرتجعات) وليس يدويًا هنا.
    await bill.save();
    
    res.json({
      success: true,
      message: 'تم تعديل الدفعة بنجاح',
      data: bill
    });
    
  } catch (error) {
    console.error('Error updating session payment:', error);
    res.status(500).json({
      success: false,
      message: 'حدث خطأ أثناء تعديل الدفعة'
    });
  }
}));

// تعديل دفعة جزئية للأصناف
router.put("/:billId/item-payments/:itemPaymentId/:paymentIndex", authorize("billing", "tables", "bills", "all"), withBillLock(async (req, res) => {
  try {
    const { billId, itemPaymentId, paymentIndex } = req.params;
    const { quantity, method, reference, drawer } = req.body;
    
    // التحقق من الصلاحية
    if (!req.user.hasPermission('canEditPartialPayment') && !req.user.hasPermission('all')) {
      return res.status(403).json({
        success: false,
        message: 'ليس لديك صلاحية لتعديل الدفعات الجزئية'
      });
    }
    
    // التحقق من البيانات
    if (quantity === undefined || quantity === null || quantity < 0) {
      return res.status(400).json({
        success: false,
        message: 'الكمية غير صحيحة'
      });
    }
    
    // التحقق من أن الكمية رقم صحيح
    if (!Number.isInteger(quantity)) {
      return res.status(400).json({
        success: false,
        message: 'يجب أن تكون الكمية رقماً صحيحاً'
      });
    }
    
    if (!method || !['cash', 'card', 'transfer', 'e_wallet'].includes(method)) {
      return res.status(400).json({
        success: false,
        message: 'طريقة الدفع غير صحيحة'
      });
    }
    
    // الحصول على الفاتورة (مع الطلبات لحساب خصم الصنف عند تعديل الدفعة، وضمن مؤسسة المستخدم)
    const Bill = (await import('../models/Bill.js')).default;
    const bill = await Bill.findOne({ _id: billId, ...organizationFilter(req.user) }).populate('orders');
    
    if (!bill) {
      return res.status(404).json({
        success: false,
        message: 'الفاتورة غير موجودة'
      });
    }
    
    // البحث عن itemPayment
    const itemPayment = bill.itemPayments.find(ip => 
      (ip._id && ip._id.toString() === itemPaymentId) || 
      (ip.id && ip.id.toString() === itemPaymentId)
    );
    
    if (!itemPayment) {
      return res.status(404).json({
        success: false,
        message: 'الصنف غير موجود'
      });
    }
    
    // التحقق من وجود الدفعة في paymentHistory
    if (!itemPayment.paymentHistory || !itemPayment.paymentHistory[paymentIndex]) {
      return res.status(404).json({
        success: false,
        message: 'الدفعة غير موجودة'
      });
    }
    
    // حفظ الكمية القديمة
    const oldPayment = itemPayment.paymentHistory[paymentIndex];
    const oldQuantity = oldPayment.quantity;

    // صافي سعر الوحدة بعد خصم الطلب — نفس منطق التحصيل في addPartialPaymentAggregated
    let netUnitPrice = Number(itemPayment.pricePerUnit) || 0;
    try {
      const ord = (bill.orders || []).find((o) => String(o._id || o.id) === String(itemPayment.orderId));
      const sub = (ord?.items || []).reduce((s, it) => s + (Number(it.price) || 0) * (Number(it.quantity) || 0), 0);
      if (sub > 0) {
        const d = (Number(ord?.fixedDiscount?.amount) || 0) + (Number(ord?.discount) || 0);
        netUnitPrice *= 1 - Math.min(1, Math.max(0, d / sub));
      }
    } catch {}

    // مزامنة السجل الموحد للفاتورة: تعديل/إزالة الدفعة المقابلة بمفتاح منع التكرار
    const syncUnifiedHistory = (entryKey, amountDiff, detailOldAmount, newDetailQty, newMethod, newDrawer) => {
      if (!entryKey || !Array.isArray(bill.paymentHistory)) return;
      const uhIdx = bill.paymentHistory.findIndex((h) => h.idempotencyKey === entryKey);
      if (uhIdx < 0) return;
      const uh = bill.paymentHistory[uhIdx];
      uh.amount = round2((Number(uh.amount) || 0) + amountDiff);
      if (Array.isArray(uh.details?.paidItems)) {
        const dIdx = uh.details.paidItems.findIndex((d) =>
          d.itemName === itemPayment.itemName && Math.abs((Number(d.amount) || 0) - detailOldAmount) < 0.01);
        if (dIdx >= 0) {
          if (newDetailQty === 0) {
            uh.details.paidItems.splice(dIdx, 1);
          } else {
            uh.details.paidItems[dIdx].amount = round2((Number(uh.details.paidItems[dIdx].amount) || 0) + amountDiff);
            uh.details.paidItems[dIdx].quantity = newDetailQty;
          }
        }
      }
      // طريقة/درج جديدين يُزامنان فقط لو القيد الموحد يغطي سطرًا واحدًا —
      // قيد مجمّع لعدة أصناف لا يمكن نسبته لطريقة واحدة بعد تعديل صنف منه.
      const singleLine = !Array.isArray(uh.details?.paidItems) || uh.details.paidItems.length <= 1;
      if (singleLine && newMethod) uh.method = newMethod;
      if (singleLine && newDrawer) uh.drawer = newDrawer;
      if (uh.amount <= 0.005) bill.paymentHistory.splice(uhIdx, 1);
      bill.markModified('paymentHistory');
    };
    
    // التحقق من أن الكمية الجديدة لا تتجاوز الكمية المدفوعة في هذه الدفعة
    if (quantity > oldQuantity) {
      return res.status(400).json({
        success: false,
        message: 'الكمية الجديدة تتجاوز الكمية المدفوعة في هذه الدفعة'
      });
    }
    
    // إذا كانت الكمية 0، احذف الدفعة من paymentHistory
    if (quantity === 0) {
      const oldAmount = oldPayment.amount;
      
      // حذف الدفعة من paymentHistory
      itemPayment.paymentHistory.splice(paymentIndex, 1);

      // إزالة الدفعة المقابلة من السجل الموحد (حتى لا تُحتسب في التقارير والوردية)
      syncUnifiedHistory(oldPayment.idempotencyKey, -oldAmount, oldAmount, 0);
      
      // إعادة حساب paidAmount و paidQuantity للصنف
      itemPayment.paidAmount = itemPayment.paymentHistory.reduce((sum, p) => sum + p.amount, 0);
      itemPayment.paidQuantity = itemPayment.paymentHistory.reduce((sum, p) => sum + p.quantity, 0);
      
      // تحديث حالة الصنف
      itemPayment.isPaid = itemPayment.paidQuantity >= itemPayment.quantity;
      
      // إعادة حساب إجمالي الفاتورة
      bill.calculateRemainingAmount();
      
      // حفظ التغييرات
      await bill.save();
      
      // Populate bill data
      await bill.populate([
        { path: "table", select: "number name section" },
        { path: "orders", select: "orderNumber items status total" },
        { path: "sessions", select: "deviceName deviceNumber status totalCost" },
        { path: "createdBy", select: "name" },
        { path: "updatedBy", select: "name" }
      ]);
      
      return res.json({
        success: true,
        message: 'تم حذف الدفعة بنجاح',
        data: bill
      });
    }
    
    const quantityDifference = quantity - oldQuantity;
    
    // التحقق من أن الكمية الجديدة لا تتجاوز الكمية الكلية
    const newPaidQuantity = itemPayment.paidQuantity + quantityDifference;
    if (newPaidQuantity > itemPayment.quantity) {
      return res.status(400).json({
        success: false,
        message: 'الكمية تتجاوز الكمية المتاحة للصنف'
      });
    }
    
    // حساب المبلغ الجديد بالصافي بعد خصم الطلب (وليس السعر الأصلي)
    const newAmount = round2(quantity * netUnitPrice);
    const oldAmount = oldPayment.amount;
    const amountDifference = round2(newAmount - oldAmount);
    
    // التحقق من أن المبلغ الجديد لا يتجاوز الحد المسموح
    const newRemaining = bill.remaining - amountDifference;
    if (newRemaining < 0) {
      return res.status(400).json({
        success: false,
        message: 'المبلغ يتجاوز الحد المسموح'
      });
    }
    
    // تحديث الدفعة في paymentHistory
      if (drawer) {
        itemPayment.paymentHistory[paymentIndex].drawer = drawer;
      }
      itemPayment.paymentHistory[paymentIndex].quantity = quantity;
    itemPayment.paymentHistory[paymentIndex].amount = newAmount;
    itemPayment.paymentHistory[paymentIndex].method = method;
    if (reference) {
      itemPayment.paymentHistory[paymentIndex].reference = reference;
    }
    itemPayment.paymentHistory[paymentIndex].editedAt = new Date();
    itemPayment.paymentHistory[paymentIndex].editedBy = req.user._id;

    // مزامنة السجل الموحد بفرق المبلغ (تقارير/وردية متسقة مع الصنف)
    syncUnifiedHistory(oldPayment.idempotencyKey, amountDifference, oldAmount, quantity, method, drawer);
    
    // إعادة حساب paidAmount و paidQuantity للصنف
    itemPayment.paidAmount = itemPayment.paymentHistory.reduce((sum, p) => sum + p.amount, 0);
    itemPayment.paidQuantity = itemPayment.paymentHistory.reduce((sum, p) => sum + p.quantity, 0);
    
    // تحديث حالة الصنف
    itemPayment.isPaid = itemPayment.paidQuantity >= itemPayment.quantity;
    
    // إعادة حساب إجمالي الفاتورة
    bill.calculateRemainingAmount();
    
    // حفظ التغييرات
    await bill.save();
    
    // Populate bill data
    await bill.populate([
      { path: "table", select: "number name section" },
      { path: "orders", select: "orderNumber items status total" },
      { path: "sessions", select: "deviceName deviceNumber status totalCost" },
      { path: "createdBy", select: "name" },
      { path: "updatedBy", select: "name" }
    ]);
    
    res.json({
      success: true,
      message: 'تم تعديل الدفعة بنجاح',
      data: bill
    });
    
  } catch (error) {
    console.error('Error updating item payment:', error);
    res.status(500).json({
      success: false,
      message: 'حدث خطأ أثناء تعديل الدفعة'
    });
  }
}));

export default router;
