import express from "express";
import {
    getDashboardStats,
    getSalesReport,
    getInventoryReport,
    getFinancialReport,
    getSessionsReport,
    getConsumptionReport,
    getRecentActivity,
    exportReportToExcel,
    exportReportToPDF,
    exportConsumptionReportPDF,
    exportConsumptionReportExcel,
    getPaymentsByMethod,
} from "../controllers/reportController.js";
import { protect, authorize } from "../middleware/auth.js";
import Bill from "../models/Bill.js";
import Session from "../models/Session.js";
import Order from "../models/Order.js";
import InventoryItem from "../models/InventoryItem.js";
import Cost from "../models/Cost.js";
import { getDateRange } from "../utils/helpers.js";
import { orgTzFromReq } from "../utils/tzDay.js";
import { getReportEligibleOrderIds } from "../utils/reportOrderFilter.js";

const router = express.Router();

// All routes require authentication
router.use(protect);

// All routes require reports permission
router.use(authorize("reports", "all"));

// Dashboard stats
router.get("/dashboard", getDashboardStats);

// Recent activity
router.get("/recent-activity", getRecentActivity);

// Export routes
router.get("/export/excel", exportReportToExcel);
router.get("/export/pdf", exportReportToPDF);
router.get("/export/consumption/excel", exportConsumptionReportExcel);
router.get("/export/consumption/pdf", exportConsumptionReportPDF);

// @desc    Get sales report
// @route   GET /api/reports/sales
// @access  Private (Reports permission)
router.get("/sales", getSalesReport);

// @desc    Get sessions report
// @route   GET /api/reports/sessions
// @access  Private (Reports permission)
router.get("/sessions", getSessionsReport);

// @desc    Get inventory report
// @route   GET /api/reports/inventory
// @access  Private (Reports permission)
router.get("/inventory", getInventoryReport);

// @desc    Get financial report
// @route   GET /api/reports/financial
// @access  Private (Reports permission)
router.get("/financial", getFinancialReport);

// @desc    Get consumption report (unified server-side aggregation)
// @route   GET /api/reports/consumption
// @access  Private (Reports permission)
router.get("/consumption", getConsumptionReport);
router.get("/payments-by-method", getPaymentsByMethod);

// @desc    Get sold items report (hierarchical: section -> category -> item)
// @route   GET /api/reports/sold-items
// @access  Private (SoldItems permission)
router.get("/sold-items", authorize("soldItems", "all"), async (req, res) => {
    try {
        const { dateFilter, startDate: rawStart, endDate: rawEnd } = req.query;
        
        // Build date filter using shared getDateRange (org timezone for presets)
        const rtz = await orgTzFromReq(req).catch(() => null);
        let dateQuery = {};
        if (dateFilter === 'custom' && rawStart && rawEnd) {
            const { startDate, endDate } = getDateRange({ startDate: rawStart, endDate: rawEnd }, rtz);
            dateQuery = {
                createdAt: { $gte: startDate, $lte: endDate }
            };
        } else if (dateFilter && dateFilter !== 'all') {
            const { startDate, endDate } = getDateRange(dateFilter, rtz);
            dateQuery = {
                createdAt: { $gte: startDate, $lte: endDate }
            };
        }
        
        // Get all orders (excluding cancelled) with populated data - scoped to organization.
        // Eligibility is scoped to the requested dates — an org-wide scan took ~35s.
        const reportOrderIds = await getReportEligibleOrderIds(req.user.organization, {
            startDate: dateQuery.createdAt?.$gte,
            endDate: dateQuery.createdAt?.$lte,
        });
        const orders = await Order.find({
            organization: req.user.organization,
            isDeleted: { $in: [false, null] },
            _id: { $in: reportOrderIds },
            status: { $ne: 'cancelled' },
            items: { $exists: true, $ne: [], $type: 'array' },
            ...dateQuery
        })
        .select('items orderNumber bill table createdAt customerName customerPhone fulfillmentType fixedDiscount discount')
        .populate({
            path: 'table',
            select: 'number section',
            populate: {
                path: 'section',
                select: 'name'
            }
        })
        .populate('bill', 'billNumber fulfillmentType customerName customerPhone deliveryInfo')
        .sort({ createdAt: -1 })
        .lean();
        
        
        // Resolve current section/category labels only for legacy items that do not
        // contain a section reference. Product identity and price always come from
        // the order snapshot.
        const MenuItem = (await import('../models/MenuItem.js')).default;
        const menuItems = await MenuItem.find({ organization: req.user.organization })
            .select('name category')
            .populate({
                path: 'category',
                select: 'name section sortOrder',
                populate: {
                    path: 'section',
                    select: 'name sortOrder'
                }
            })
            .lean();
        
        const itemMenuMap = new Map();
        const itemIdMenuMap = new Map();
        menuItems.forEach(item => {
            if (item.category && item.category.section) {
                const menuInfo = {
                    sectionId: item.category.section._id.toString(),
                    sectionName: item.category.section.name,
                    sectionSortOrder: item.category.section.sortOrder || 0,
                    categoryId: item.category._id.toString(),
                    categoryName: item.category.name,
                    categorySortOrder: item.category.sortOrder || 0,
                    itemId: item._id.toString()
                };
                itemMenuMap.set(item.name, menuInfo);
                itemIdMenuMap.set(item._id.toString(), menuInfo);
            }
        });
        
        // Build hierarchical structure: sections -> categories -> items -> details
        const sectionsMap = new Map();
        let totalOrderRevenue = 0;
        let totalOrderDiscounts = 0;
        
        orders.forEach(order => {
            if (!order.items || !Array.isArray(order.items) || order.items.length === 0) {
                return;
            }
            
            // Calculate order-level totals for discount distribution
            const orderFixedDiscount = Number(order.fixedDiscount?.amount) || 0;
            const orderManualDiscount = Number(order.discount) || 0;
            const orderTotalDiscount = orderFixedDiscount + orderManualDiscount;
            let orderItemTotal = 0;
            order.items.forEach(item => {
                if (!item || !item.name) return;
                const qty = Number(item.quantity) || 0;
                const prc = Number(item.price) || 0;
                if (qty > 0 && prc >= 0) orderItemTotal += prc * qty;
            });
            if (orderItemTotal > 0) totalOrderRevenue += orderItemTotal;
            if (orderTotalDiscount > 0) totalOrderDiscounts += orderTotalDiscount;
            
            order.items.forEach(item => {
                if (!item || !item.name) return;
                
                const quantity = Number(item.quantity) || 0;
                const price = Number(item.price) || 0;
                
                if (quantity <= 0 || price < 0) return;
                
                const itemName = item.name;
                const variant = item.variant || '';
                const menuItemId = item.menuItem?._id || item.menuItemId || item.menuItem;
                const itemKey = `${menuItemId ? String(menuItemId) : itemName}|${variant}`;
                const orderSectionId = item.section?._id || item.section;
                const menuInfo = (menuItemId && itemIdMenuMap.get(String(menuItemId))) || itemMenuMap.get(itemName);
                
                // If item not found in menu, skip it or put in "غير مصنف"
                const sectionId = menuInfo?.sectionId || (orderSectionId ? String(orderSectionId) : 'uncategorized');
                const sectionName = menuInfo?.sectionName || 'غير مصنف';
                const sectionSortOrder = menuInfo?.sectionSortOrder || 999;
                const categoryId = menuInfo?.categoryId || 'uncategorized';
                const categoryName = menuInfo?.categoryName || 'غير مصنف';
                const categorySortOrder = menuInfo?.categorySortOrder || 999;
                
                // Get or create section
                if (!sectionsMap.has(sectionId)) {
                    sectionsMap.set(sectionId, {
                        sectionId,
                        sectionName,
                        sectionSortOrder,
                        totalQuantity: 0,
                        totalRevenue: 0,
                        totalDiscount: 0,
                        categories: new Map()
                    });
                }
                
                const section = sectionsMap.get(sectionId);
                section.totalQuantity += quantity;
                const itemRevenue = price * quantity;
                section.totalRevenue += itemRevenue;
                
                // Distribute order discount proportionally to this item
                const itemDiscount = orderItemTotal > 0 && orderTotalDiscount > 0
                    ? Math.round((itemRevenue / orderItemTotal) * orderTotalDiscount)
                    : 0;
                section.totalDiscount += itemDiscount;
                
                // Get or create category
                if (!section.categories.has(categoryId)) {
                    section.categories.set(categoryId, {
                        categoryId,
                        categoryName,
                        categorySortOrder,
                        totalQuantity: 0,
                        totalRevenue: 0,
                        totalDiscount: 0,
                        items: new Map()
                    });
                }
                
                const category = section.categories.get(categoryId);
                category.totalQuantity += quantity;
                category.totalRevenue += itemRevenue;
                category.totalDiscount += itemDiscount;
                
                // Get or create item - variant-aware: different sizes of same menu item are separate rows
                if (!category.items.has(itemKey)) {
                    category.items.set(itemKey, {
                        itemName,
                        variant,
                        totalQuantity: 0,
                        totalRevenue: 0,
                        totalDiscount: 0,
                        orderCount: 0,
                        details: []
                    });
                }
                
                const soldItem = category.items.get(itemKey);
                soldItem.totalQuantity += quantity;
                soldItem.totalRevenue += itemRevenue;
                soldItem.totalDiscount += itemDiscount;
                soldItem.orderCount += 1;
                
                // Add detail
                soldItem.details.push({
                    orderId: order._id,
                    orderNumber: order.orderNumber || '',
                    billId: order.bill?._id || '',
                    billNumber: order.bill?.billNumber || '',
                    tableName: order.table?.number ? String(order.table.number) : '',
                    tableSection: order.table?.section?.name || '',
                    quantity: quantity,
                    price: price,
                    total: itemRevenue,
                    discount: itemDiscount,
                    orderDate: order.createdAt,
                    customerName: order.customerName || order.bill?.customerName || '',
                    // نوع الفاتورة (طاولة/تيك أوي/دليفري) + هاتف العميل للدليفري
                    fulfillmentType: order.fulfillmentType || order.bill?.fulfillmentType || 'dine_in',
                    customerPhone: order.customerPhone || order.bill?.deliveryInfo?.phone || order.bill?.customerPhone || ''
                });
            });
        });
        
        // Convert maps to arrays and sort
        const sections = Array.from(sectionsMap.values()).map(section => ({
            ...section,
            categories: Array.from(section.categories.values()).map(category => ({
                ...category,
                items: Array.from(category.items.values())
            })).sort((a, b) => a.categorySortOrder - b.categorySortOrder)
        })).sort((a, b) => a.sectionSortOrder - b.sectionSortOrder);
        
        
        res.json({
            success: true,
            data: sections,
            discounts: {
                subtotalBeforeDiscount: totalOrderRevenue,
                totalDiscounts: totalOrderDiscounts,
                finalTotal: totalOrderRevenue - totalOrderDiscounts,
            },
            count: sections.length
        });
        
    } catch (error) {
        console.error('Error fetching sold items:', error);
        res.status(500).json({
            success: false,
            message: 'خطأ في جلب بيانات الأصناف المباعة',
            error: error.message
        });
    }
});

export default router;
