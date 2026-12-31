import Order from "../models/Order.js";
import Session from "../models/Session.js";
import Bill from "../models/Bill.js";
import Cost from "../models/Cost.js";
import InventoryItem from "../models/InventoryItem.js";
import MenuItem from "../models/MenuItem.js";
import MenuCategory from "../models/MenuCategory.js";
import MenuSection from "../models/MenuSection.js";
import Organization from "../models/Organization.js";
import mongoose from "mongoose";
import { getDateRange } from "../utils/helpers.js";
import { orgTzFromReq } from "../utils/tzDay.js";
// منطقة المنشأة للفلاتر الزمنية (كاش دقيقة) — تُمرر لـ getDateRange
const reqTz = (req) => orgTzFromReq(req).catch(() => null);
import {
    buildReportPdf,
    buildReportExcel,
    buildReportModel,
    createExportContext,
    REPORT_TITLES,
} from "../services/reportExportService.js";
import { getUserLocale } from "../utils/localeHelper.js";
import { getReportEligibleOrderIds } from "../utils/reportOrderFilter.js";
import { getOrganizationId } from "../utils/organization.js";

// @desc    Get dashboard statistics
// @route   GET /api/reports/dashboard
// @access  Private
export const getDashboardStats = async (req, res) => {
    try {
        const filter = req.query;
        const { startDate, endDate } = getDateRange(filter, await reqTz(req));
        const reportOrderIds = await getReportEligibleOrderIds(req.user.organization, { startDate, endDate });

        // كل التجميعات متوازية بلا تسلسل — نفس البيانات الكاملة لكن 150ms بدل 800ms
        const [revenueData, ordersData, sessionsData] = await Promise.all([
            Bill.aggregate([
                {
                    $match: {
                        createdAt: { $gte: startDate, $lte: endDate },
                        status: { $in: ["partial", "paid"] },
                        organization: getOrganizationId(req.user),
                    },
                },
                {
                    $group: {
                        _id: null,
                        totalRevenue: { $sum: "$total" },
                        totalBills: { $sum: 1 },
                        avgBillValue: { $avg: "$total" },
                    },
                },
            ]),
            Order.aggregate([
                {
                    $match: {
                        createdAt: { $gte: startDate, $lte: endDate },
                        isDeleted: { $in: [false, null] },
                        organization: getOrganizationId(req.user),
                        _id: { $in: reportOrderIds },
                    },
                },
                {
                    $group: {
                        _id: "$status",
                        count: { $sum: 1 },
                        totalAmount: { $sum: "$finalAmount" },
                    },
                },
            ]),
            Session.aggregate([
                {
                    $match: {
                        endTime: { $gte: startDate, $lte: endDate },
                        status: "completed",
                        totalCost: { $gt: 0 },
                        organization: getOrganizationId(req.user),
                },
            },
            {
                $group: {
                    _id: "$deviceType",
                    count: { $sum: 1 },
                    totalRevenue: { $sum: "$finalCost" },
                    avgDuration: {
                        $avg: { $subtract: ["$endTime", "$startTime"] },
                    },
                },
            },
        ])]);

        // باقي التجميعات متوازية أيضاً بلا limit
        const [costsData, activeSessions, lowStockItems, todayBills, activePendingOrders] = await Promise.all([
            Cost.aggregate([
            {
                $match: {
                    date: { $gte: startDate, $lte: endDate },
                    organization: getOrganizationId(req.user),
                },
            },
            {
                $group: {
                    _id: "$category",
                    totalAmount: { $sum: "$amount" },
                    count: { $sum: 1 },
                },
            },
            ]),
            Session.countDocuments({
                status: "active",
                organization: getOrganizationId(req.user),
            }),
            InventoryItem.countDocuments({
                isActive: true,
                organization: getOrganizationId(req.user),
                $expr: { $lte: ["$currentStock", "$minStock"] },
            }),
            Bill.countDocuments({
                createdAt: { $gte: startDate, $lte: endDate },
                organization: getOrganizationId(req.user),
            }),
            Order.countDocuments({
                status: { $in: ["pending", "preparing", "ready"] },
                organization: getOrganizationId(req.user),
                isDeleted: { $in: [false, null] },
                _id: { $in: reportOrderIds },
            })
        ]);

        const result = {
            filter,
            revenue: revenueData[0] || {
                totalRevenue: 0,
                totalBills: 0,
                avgBillValue: 0,
            },
            orders: ordersData,
            sessions: sessionsData,
            costs: costsData,
            realTime: {
                activeSessions,
                activePendingOrders,
                lowStockItems,
            },
            today: {
                bills: todayBills,
                revenue: revenueData[0]?.totalRevenue || 0,
            },
        };

        res.json({
            success: true,
            data: result,
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "خطأ في جلب إحصائيات لوحة التحكم",
            error: error.message,
        });
    }
};

// @desc    Get sales report
// @route   GET /api/reports/sales
// @access  Private
export const getSalesReport = async (req, res) => {
    try {
        const { groupBy = "day", ...filter } = req.query;
        const { startDate, endDate } = getDateRange(filter, await reqTz(req));
        // Calculate previous period for comparison
        const periodDuration = endDate - startDate;
        const previousStartDate = new Date(startDate.getTime() - periodDuration);
        // نهاية حصرية (−1ms) — مستند الثانية الفاصلة كان يُحتسب في الفترتين معًا
        const previousEndDate = new Date(startDate.getTime() - 1);
        // Both eligible-order scans resolve together (each scoped to its own period).
        const [reportOrderIds, previousOrderIds] = await Promise.all([
            getReportEligibleOrderIds(req.user.organization, { startDate, endDate }),
            getReportEligibleOrderIds(req.user.organization, { startDate: previousStartDate, endDate: previousEndDate }),
        ]);

        // NOTE: salesByPeriod / topItems / revenueBySource aggregates were removed —
        // the frontend never reads them and revenueBySource's double-$lookup over
        // all bills was one of the slowest stages. Keys are kept below as empty
        // defaults for API compatibility.

        // Helpers run in parallel. Each period uses its own eligible-order id set
        // (scoped to that period's dates, resolved together above).
        const [
            currentData,
            previousData,
            topProductsBySection,
            peakHours,
            staffPerformance,
        ] = await Promise.all([
            getSalesReportData(req.user.organization, startDate, endDate, reportOrderIds),
            getSalesReportData(req.user.organization, previousStartDate, previousEndDate, previousOrderIds),
            getTopProductsBySection(req.user.organization, startDate, endDate, reportOrderIds),
            getPeakHoursData(req.user.organization, startDate, endDate, reportOrderIds),
            getStaffPerformanceData(req.user.organization, startDate, endDate, reportOrderIds),
        ]);

        // Calculate comparison metrics
        const comparison = calculateComparison(currentData, previousData);

        res.json({
            success: true,
            data: {
                // Main data at root level for frontend compatibility
                totalRevenue: currentData.totalRevenue || 0,
                totalOrders: currentData.totalOrders || 0,
                totalSessions: currentData.totalSessions || 0,
                avgOrderValue: currentData.avgOrderValue || 0,
                revenueByType: currentData.revenueBreakdown || {
                    playstation: 0,
                    computer: 0,
                    cafe: 0
                },
                topProductsBySection,
                peakHours,
                staffPerformance,
                comparison: {
                    revenue: comparison.revenue,
                    orders: comparison.orders,
                    sessions: comparison.sessions,
                    avgOrderValue: comparison.avgOrderValue
                },
                // Additional detailed data
                filter,
                groupBy,
                salesByPeriod: [],
                topItems: currentData.topProducts || [],
                revenueBySource: {
                    totalCafeRevenue: currentData.revenueBreakdown?.cafe || 0,
                    totalGamingRevenue: (currentData.revenueBreakdown?.playstation || 0) + (currentData.revenueBreakdown?.computer || 0),
                    totalRevenue: currentData.totalRevenue || 0,
                },
                current: currentData,
                previous: previousData,
            },
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "خطأ في جلب تقرير المبيعات",
            error: error.message,
        });
    }
};

// @desc    Get inventory report
// @route   GET /api/reports/inventory
// @access  Private
export const getInventoryReport = async (req, res) => {
    try {
        const { category } = req.query;

        const query = { isActive: true, organization: req.user.organization };
        if (category) query.category = category;

        // Current inventory status — the three aggregates resolve together below
        const inventoryStatusPromise = InventoryItem.aggregate([
            { $match: query },
            {
                $project: {
                    name: 1,
                    category: 1,
                    currentStock: 1,
                    minStock: 1,
                    unit: 1,
                    price: 1,
                    cost: 1,
                    totalValue: { $multiply: ["$currentStock", "$price"] },
                    totalCost: { $multiply: ["$currentStock", "$cost"] },
                    isLowStock: { $lte: ["$currentStock", "$minStock"] },
                    isOutOfStock: { $eq: ["$currentStock", 0] },
                },
            },
        ]);

        // Inventory summary by category
        const categoryStatsPromise = InventoryItem.aggregate([
            { $match: query },
            {
                $group: {
                    _id: "$category",
                    itemCount: { $sum: 1 },
                    totalValue: {
                        $sum: { $multiply: ["$currentStock", "$price"] },
                    },
                    totalCost: {
                        $sum: { $multiply: ["$currentStock", "$cost"] },
                    },
                    lowStockCount: {
                        $sum: {
                            $cond: [
                                { $lte: ["$currentStock", "$minStock"] },
                                1,
                                0,
                            ],
                        },
                    },
                    outOfStockCount: {
                        $sum: {
                            $cond: [{ $eq: ["$currentStock", 0] }, 1, 0],
                        },
                    },
                },
            },
            {
                $sort: { totalValue: -1 },
            },
        ]);

        // Recent stock movements
        const recentMovementsPromise = InventoryItem.aggregate([
            { $match: query },
            { $unwind: "$stockMovements" },
            {
                $lookup: {
                    from: "users",
                    localField: "stockMovements.user",
                    foreignField: "_id",
                    as: "user",
                },
            },
            {
                $project: {
                    itemName: "$name",
                    movement: "$stockMovements",
                    userName: { $arrayElemAt: ["$user.name", 0] },
                },
            },
            {
                $sort: { "movement.timestamp": -1 },
            },
            {
                $limit: 50,
            },
        ]);

        const [inventoryStatus, categoryStats, recentMovements] = await Promise.all([
            inventoryStatusPromise,
            categoryStatsPromise,
            recentMovementsPromise,
        ]);

        res.json({
            success: true,
            data: {
                inventoryStatus,
                categoryStats,
                recentMovements,
            },
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "خطأ في جلب تقرير المخزون",
            error: error.message,
        });
    }
};

// @desc    Get financial report
// @route   GET /api/reports/financial
// @access  Private
export const getFinancialReport = async (req, res) => {
    try {
        const filter = req.query;
        const { startDate, endDate } = getDateRange(filter, await reqTz(req));
        
        // Get organization ID correctly
        const organizationId = getOrganizationId(req.user);
        const reportOrderIds = await getReportEligibleOrderIds(organizationId, { startDate, endDate });

        // Revenue from Bills (source of truth) — promises resolve together below
        const billRevenuePromise = Bill.aggregate([
            {
                $match: {
                    createdAt: { $gte: startDate, $lte: endDate },
                    status: { $in: ["paid", "partial"] },
                    organization: organizationId,
                },
            },
            {
                $group: {
                    _id: null,
                    totalRevenue: { $sum: "$total" },
                    totalPaid: { $sum: "$paid" },
                    totalBills: { $sum: 1 },
                },
            },
        ]);

        // Costs - إضافة جميع التكاليف المدفوعة والمعلقة
        const costsPromise = Cost.aggregate([
            {
                $match: {
                    date: { $gte: startDate, $lte: endDate },
                    status: { $in: ["paid", "partially_paid", "pending"] },
                    organization: organizationId,
                },
            },
            {
                $group: {
                    _id: "$category",
                    totalAmount: { $sum: "$amount" },
                    paidAmount: { $sum: "$paidAmount" },
                    count: { $sum: 1 },
                },
            },
        ]);

        // All independent queries resolve together (were 5 sequential awaits).
        const [billRevenue, costs] = await Promise.all([billRevenuePromise, costsPromise]);

        const totalRevenue = billRevenue[0]?.totalRevenue || 0;
        const totalPaid = billRevenue[0]?.totalPaid || 0;

        // حساب التكاليف الإجمالية (المدفوعة فقط)
        const totalCostsAmount = costs.reduce(
            (sum, cost) => sum + cost.paidAmount,
            0
        );

        // حساب التكاليف المعلقة
        const pendingCosts = costs.reduce(
            (sum, cost) => sum + (cost.totalAmount - cost.paidAmount),
            0
        );

        const netProfit = totalPaid - totalCostsAmount;
        const profitMargin = totalPaid > 0 ? (netProfit / totalPaid) * 100 : 0;

        // Previous period comparison — نفس مدة النطاق (موحد مع المبيعات/الجلسات)
        // ونهاية حصرية (−1ms) حتى لا يُحتسب مستند الثانية الفاصلة مرتين
        const periodDuration = endDate.getTime() - startDate.getTime();
        const previousPeriod = {
            startDate: new Date(startDate.getTime() - periodDuration),
            endDate: new Date(startDate.getTime() - 1),
        };

        const previousBillRevenuePromise = Bill.aggregate([
            {
                $match: {
                    createdAt: {
                        $gte: previousPeriod.startDate,
                        $lte: previousPeriod.endDate,
                    },
                    status: { $in: ["paid", "partial"] },
                    organization: organizationId,
                },
            },
            {
                $group: {
                    _id: null,
                    totalRevenue: { $sum: "$total" },
                    totalPaid: { $sum: "$paid" },
                },
            },
        ]);

        // Count orders and sessions without summing revenue (just for counts)
        const totalOrdersPromise = Order.countDocuments({
            createdAt: { $gte: startDate, $lte: endDate },
            status: { $ne: "cancelled" },
            organization: organizationId,
            isDeleted: { $in: [false, null] },
            _id: { $in: reportOrderIds },
        });

        const totalSessionsPromise = Session.countDocuments({
            endTime: { $gte: startDate, $lte: endDate },
            status: "completed",
            totalCost: { $gt: 0 },
            organization: organizationId,
        });

        const paymentsByMethodPromise = getPaymentsByMethodData(organizationId, startDate, endDate, reportOrderIds);

        const [previousBillRevenue, totalOrders, totalSessions, paymentsByMethod] = await Promise.all([
            previousBillRevenuePromise,
            totalOrdersPromise,
            totalSessionsPromise,
            paymentsByMethodPromise,
        ]);

        const previousTotal = previousBillRevenue[0]?.totalPaid || 0;

        const revenueGrowth =
            previousTotal > 0
                ? ((totalPaid - previousTotal) / previousTotal) * 100
                : 0;

        const totalTransactions = totalOrders + totalSessions;

        const responseData = {
            filter,
            summary: {
                totalRevenue,
                totalPaid,
                totalCosts: totalCostsAmount,
                pendingCosts,
                netProfit,
                profitMargin,
                revenueGrowth,
                totalTransactions,
            },
            paymentsByMethod,
            revenue: {
                totalRevenue,
                totalPaid,
                totalOrders,
                totalSessions,
            },
            costs,
            comparison: {
                currentPeriod: totalPaid,
                previousPeriod: previousTotal,
                growth: revenueGrowth,
            },
        };
        res.json({
            success: true,
            data: responseData,
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "خطأ في جلب التقرير المالي",
            error: error.message,
        });
    }
};

// @desc    Get payments grouped by method within a date range
// @route   GET /api/reports/payments-by-method
// @access  Private
export const getPaymentsByMethod = async (req, res) => {
    try {
        const { startDate, endDate } = getDateRange(req.query, await reqTz(req));
        const organizationId = getOrganizationId(req.user);
        const data = await getPaymentsByMethodData(organizationId, startDate, endDate);
        res.json({
            success: true,
            data: { ...data, startDate, endDate },
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "خطأ في جلب المدفوعات حسب النوع",
            error: error.message,
        });
    }
};

// @desc    Get sessions report
// @route   GET /api/reports/sessions
// @access  Private
export const getSessionsReport = async (req, res) => {
    try {
        const { ...filter } = req.query;
        const { startDate, endDate } = getDateRange(filter, await reqTz(req));
        
        // Calculate previous period for comparison
        const periodDuration = endDate - startDate;
        const previousStartDate = new Date(startDate.getTime() - periodDuration);
        // نهاية حصرية (−1ms) — مستند الثانية الفاصلة كان يُحتسب في الفترتين معًا
        const previousEndDate = new Date(startDate.getTime() - 1);

        // Separate PlayStation and Computer sessions — all four scans in parallel
        // (were 4 sequential full-collection scans).
        const [
            playstationData,
            computerData,
            prevPlaystationData,
            prevComputerData,
        ] = await Promise.all([
            getSessionsDataByType(
                req.user.organization,
                startDate,
                endDate,
                'playstation'
            ),
            getSessionsDataByType(
                req.user.organization,
                startDate,
                endDate,
                'computer'
            ),
            getSessionsDataByType(
                req.user.organization,
                previousStartDate,
                previousEndDate,
                'playstation'
            ),
            getSessionsDataByType(
                req.user.organization,
                previousStartDate,
                previousEndDate,
                'computer'
            ),
        ]);

        const currentTotal = (playstationData.totalSessions || 0) + (computerData.totalSessions || 0);
        const previousTotal = (prevPlaystationData.totalSessions || 0) + (prevComputerData.totalSessions || 0);

        const change = currentTotal - previousTotal;
        const changePercent = previousTotal > 0 ? parseFloat(((change / previousTotal) * 100).toFixed(2)) : (currentTotal > 0 ? 100 : 0);

        res.json({
            success: true,
            data: {
                filter,
                totalSessions: currentTotal,
                playstation: playstationData,
                computer: computerData,
                comparison: {
                    sessions: {
                        current: currentTotal,
                        previous: previousTotal,
                        change,
                        changePercent
                    }
                }
            },
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "خطأ في جلب تقرير الجلسات",
            error: error.message,
        });
    }
};

// @desc    Get consumption report (single server-side aggregation for the
//          Consumption page and the Reports page — same shape the frontend
//          used to build locally with processOrdersAndSessions)
// @route   GET /api/reports/consumption?startDate&endDate
// @access  Private
/**
 * التجميع الخادمي لتقرير الاستهلاك — مشترك بين العرض والتصدير.
 * @returns {{ data: Object, discounts: Object, sectionDiscounts: Object }}
 */
const computeConsumptionReport = async (organizationInput, startDate, endDate) => {
    const organization = organizationInput;
        // Server-side mirror of the client's getId() (src/utils/id.ts):
        // canonical string for _id / id / ObjectId / populated-object refs.
        const toIdString = (v) => {
            if (v === null || v === undefined) return "";
            if (typeof v === "string") return v;
            if (typeof v === "number") return String(v);
            if (typeof v === "object") {
                const inner = v._id ?? v.id;
                if (inner !== null && inner !== undefined && typeof inner === "object") {
                    try {
                        const s = String(inner.toString?.() ?? "");
                        if (s && s !== "[object Object]") return s;
                    } catch { /* fall through */ }
                    return "";
                }
                if (typeof inner === "string" || typeof inner === "number") return String(inner);
                try {
                    const s = String(v.toString?.() ?? "");
                    if (s && s !== "[object Object]") return s;
                } catch { /* fall through */ }
                return "";
            }
            try {
                return String(v);
            } catch {
                return "";
            }
        };

        const OTHER_SECTION_KEY = "__OTHER__";
        const PLAYSTATION_SECTION_KEY = "__PLAYSTATION__";
        const COMPUTER_SECTION_KEY = "__COMPUTER__";

        const ids = await getReportEligibleOrderIds(organization, { startDate, endDate });
        const [orders, sessions, menuItems, menuSections] = await Promise.all([
            Order.find({
                createdAt: { $gte: startDate, $lte: endDate },
                isDeleted: { $in: [false, null] },
                organization,
                _id: { $in: ids },
            }).select("items fixedDiscount discount").lean(),
            Session.find({
                endTime: { $gte: startDate, $lte: endDate },
                status: "completed",
                organization,
            }).select("deviceId deviceName deviceNumber deviceType status startTime endTime finalCost controllersHistory").lean(),
            MenuItem.find({ organization }).select("name category").populate({
                path: "category",
                select: "name section",
                populate: { path: "section", select: "name" },
            }).lean(),
            MenuSection.find({ organization }).select("name").lean(),
        ]);

        // O(1) lookups: menu item by id (+by name, kept for parity), section by id.
        const menuItemById = new Map();
        const menuItemByName = new Map();
        menuItems.forEach((m) => {
            const mid = toIdString(m._id);
            if (mid && !menuItemById.has(mid)) menuItemById.set(mid, m);
            if (m.name && !menuItemByName.has(m.name)) menuItemByName.set(m.name, m);
        });
        const sectionById = new Map();
        menuSections.forEach((s) => {
            const sid = toIdString(s._id);
            if (sid && !sectionById.has(sid)) sectionById.set(sid, s);
        });

        const itemsBySection = {};
        const rowByKey = new Map();
        let totalFixedDiscount = 0;
        let totalManualDiscount = 0;
        // تتبع الخصومات لكل قسم
        const sectionDiscounts = {};

        // ---- Items: same rules as the former client aggregation ----
        orders.forEach((order) => {
            if (!order.items || !Array.isArray(order.items)) return;

            const orderFixedDiscount = Number(order.fixedDiscount?.amount) || 0;
            const orderManualDiscount = Number(order.discount) || 0;
            const orderTotalDiscount = orderFixedDiscount + orderManualDiscount;
            // تتبع الخصومات على مستوى الطلب
            totalFixedDiscount += orderFixedDiscount;
            totalManualDiscount += orderManualDiscount;

            // حساب إجمالي أصناف الطلب لكل قسم
            const orderSectionTotals = {};
            let orderItemTotal = 0;
            order.items.forEach((item) => {
                if (!item?.name) return;
                const itemQuantity = Number(item.quantity) || 0;
                const itemPrice = Number(item.price ?? ((Number(item.itemTotal) || 0) / (Number(item.quantity) || 1))) || 0;
                if (itemQuantity <= 0 || itemPrice < 0) return;
                const itemTotal = itemPrice * itemQuantity;

                // تحديد القسم
                const menuId = toIdString(item.menuItem?._id || item.menuItemId || item.menuItem) || null;
                let sectionName = OTHER_SECTION_KEY;
                if (menuId) {
                    const menuItem = menuItemById.get(menuId);
                    if (menuItem?.category && typeof menuItem.category === "object" && menuItem.category !== null) {
                        const sectionRef = menuItem.category.section;
                        let sectionObj = null;
                        if (typeof sectionRef === "string") {
                            sectionObj = sectionById.get(sectionRef) || null;
                        } else if (sectionRef && typeof sectionRef === "object") {
                            sectionObj = sectionRef.name ? sectionRef : (sectionById.get(toIdString(sectionRef)) || null);
                        }
                        if (sectionObj?.name) sectionName = sectionObj.name;
                    }
                }
                if (sectionName === OTHER_SECTION_KEY && item.section) {
                    const snapId = toIdString(item.section);
                    const snapSection = (snapId && sectionById.get(snapId)) || (typeof item.section === "object" && item.section !== null ? item.section : null);
                    if (snapSection?.name) sectionName = snapSection.name;
                }

                if (!orderSectionTotals[sectionName]) orderSectionTotals[sectionName] = 0;
                orderSectionTotals[sectionName] += itemTotal;
                orderItemTotal += itemTotal;
            });

            // توزيع الخصم على الأقسام بنسبة إجمالي القسم من إجمالي الطلب
            if (orderTotalDiscount > 0 && orderItemTotal > 0) {
                Object.entries(orderSectionTotals).forEach(([sectionName, sectionTotal]) => {
                    if (!sectionDiscounts[sectionName]) {
                        sectionDiscounts[sectionName] = { fixedDiscount: 0, manualDiscount: 0, totalDiscount: 0, subtotalBeforeDiscount: 0 };
                    }
                    const ratio = sectionTotal / orderItemTotal;
                    const sectionFixedDiscount = Math.round(orderFixedDiscount * ratio);
                    const sectionManualDiscount = Math.round(orderManualDiscount * ratio);
                    sectionDiscounts[sectionName].fixedDiscount += sectionFixedDiscount;
                    sectionDiscounts[sectionName].manualDiscount += sectionManualDiscount;
                    sectionDiscounts[sectionName].totalDiscount += sectionFixedDiscount + sectionManualDiscount;
                    sectionDiscounts[sectionName].subtotalBeforeDiscount += sectionTotal;
                });
            } else {
                // بدون خصم — فقط تتبع المجموع قبل الخصم
                Object.entries(orderSectionTotals).forEach(([sectionName, sectionTotal]) => {
                    if (!sectionDiscounts[sectionName]) {
                        sectionDiscounts[sectionName] = { fixedDiscount: 0, manualDiscount: 0, totalDiscount: 0, subtotalBeforeDiscount: 0 };
                    }
                    sectionDiscounts[sectionName].subtotalBeforeDiscount += sectionTotal;
                });
            }

            order.items.forEach((item) => {
                if (!item?.name) return;

                const itemQuantity = Number(item.quantity) || 0;
                const itemPrice = Number(item.price ?? ((Number(item.itemTotal) || 0) / (Number(item.quantity) || 1))) || 0;
                if (itemQuantity <= 0 || itemPrice < 0) return;

                const menuId = toIdString(item.menuItem?._id || item.menuItemId || item.menuItem) || null;
                const rawVariant = item.variant || "default";
                const normalizedVariant = typeof rawVariant === "string" && rawVariant.trim() ? rawVariant : "default";
                const keyBase = menuId || String(item.name || "unknown");
                const key = `${keyBase}|${normalizedVariant}`;

                // Ids are authoritative: resolve the section via the menu item id
                // only (no name fallback), then the saved snapshot section.
                let sectionName = OTHER_SECTION_KEY;
                if (menuId) {
                    const menuItem = menuItemById.get(menuId);
                    if (menuItem?.category && typeof menuItem.category === "object" && menuItem.category !== null) {
                        const sectionRef = menuItem.category.section;
                        let sectionObj = null;
                        if (typeof sectionRef === "string") {
                            sectionObj = sectionById.get(sectionRef) || null;
                        } else if (sectionRef && typeof sectionRef === "object") {
                            sectionObj = sectionRef.name
                                ? sectionRef
                                : (sectionById.get(toIdString(sectionRef)) || null);
                        }
                        if (sectionObj?.name) sectionName = sectionObj.name;
                    }
                }
                if (sectionName === OTHER_SECTION_KEY && item.section) {
                    const snapId = toIdString(item.section);
                    const snapSection = (snapId && sectionById.get(snapId))
                        || (typeof item.section === "object" && item.section !== null ? item.section : null);
                    if (snapSection?.name) sectionName = snapSection.name;
                }

                if (!itemsBySection[sectionName]) itemsBySection[sectionName] = [];

                // Menu category (فئة المنيو) for category-level grouping on the client.
                // Falls back to null — the client then groups under the section itself.
                let menuCategoryName = null;
                if (menuId) {
                    const menuItem = menuItemById.get(menuId);
                    if (menuItem?.category && typeof menuItem.category === "object" && menuItem.category !== null) {
                        if (menuItem.category.name) menuCategoryName = menuItem.category.name;
                    }
                }

                const hit = rowByKey.get(`${sectionName}||${key}`);
                const existingItem = hit ? itemsBySection[hit.section]?.[hit.index] : undefined;
                if (existingItem && existingItem.key === key) {
                    existingItem.quantity += itemQuantity;
                    existingItem.total += itemPrice * itemQuantity;
                    existingItem.price = existingItem.total / existingItem.quantity;
                    if (!existingItem.menuCategory && menuCategoryName) existingItem.menuCategory = menuCategoryName;
                } else {
                    const variantText = normalizedVariant && normalizedVariant !== "default" && normalizedVariant !== "عادي"
                        ? ` (${normalizedVariant})`
                        : "";
                    itemsBySection[sectionName].push({
                        id: toIdString(item._id) || `${key}-${Math.random().toString(16).slice(2)}`,
                        name: `${item.name}${variantText}`,
                        price: itemPrice,
                        quantity: itemQuantity,
                        total: itemPrice * itemQuantity,
                        category: sectionName,
                        menuCategory: menuCategoryName,
                        key,
                    });
                    rowByKey.set(`${sectionName}||${key}`, { section: sectionName, index: itemsBySection[sectionName].length - 1 });
                }
            });
        });

        // ---- Sessions: playstation/computer, completed, with endTime ----
        sessions.forEach((session) => {
            if (session.deviceType !== "playstation" && session.deviceType !== "computer") return;
            if (session.status !== "completed") return;
            if (!session.endTime) return;

            const deviceName = session.deviceName || `جهاز ${session.deviceNumber}`;
            const sessionCost = Number(session.finalCost) || 0;

            let totalHours = 0;
            if (session.controllersHistory && Array.isArray(session.controllersHistory) && session.controllersHistory.length > 0) {
                session.controllersHistory.forEach((period) => {
                    const periodStart = new Date(period.from).getTime();
                    const periodEnd = period.to
                        ? new Date(period.to).getTime()
                        : (session.endTime ? new Date(session.endTime).getTime() : Date.now());
                    totalHours += (periodEnd - periodStart) / (1000 * 60 * 60);
                });
            } else {
                const startTime = new Date(session.startTime).getTime();
                const endTime = new Date(session.endTime).getTime();
                totalHours = (endTime - startTime) / (1000 * 60 * 60);
            }

            const sectionName = session.deviceType === "computer" ? COMPUTER_SECTION_KEY : PLAYSTATION_SECTION_KEY;
            const deviceKey = toIdString(session.deviceId?._id ?? session.deviceId)
                || String(session.deviceNumber || deviceName || "");

            if (!itemsBySection[sectionName]) itemsBySection[sectionName] = [];
            const existingItem = itemsBySection[sectionName].find((i) => i.key === deviceKey);
            if (existingItem) {
                existingItem.quantity += totalHours;
                existingItem.total += sessionCost;
            } else {
                itemsBySection[sectionName].push({
                    id: String(session._id || session.id || Math.random().toString()),
                    name: deviceName,
                    price: 0,
                    quantity: totalHours,
                    total: sessionCost,
                    category: sectionName,
                    key: deviceKey,
                });
            }

            // تتبع خصم القسم للجلسات
            if (!sectionDiscounts[sectionName]) {
                sectionDiscounts[sectionName] = { fixedDiscount: 0, manualDiscount: 0, totalDiscount: 0, subtotalBeforeDiscount: 0 };
            }
            const sessionSubtotal = Number(session.totalCost) || sessionCost;
            const sessionDiscount = sessionSubtotal - sessionCost;
            sectionDiscounts[sectionName].subtotalBeforeDiscount += sessionSubtotal;
            if (sessionDiscount > 0) {
                sectionDiscounts[sectionName].fixedDiscount += sessionDiscount;
                sectionDiscounts[sectionName].totalDiscount += sessionDiscount;
            }
        });

        // Sort each section by total desc; drop empty sections.
        Object.values(itemsBySection).forEach((rows) => {
            rows.sort((a, b) => b.total - a.total);
        });
        Object.keys(itemsBySection).forEach((section) => {
            if (itemsBySection[section].length === 0) delete itemsBySection[section];
        });

        return {
            data: itemsBySection,
            discounts: {
                fixedDiscount: totalFixedDiscount || 0,
                manualDiscount: totalManualDiscount || 0,
                totalDiscounts: (totalFixedDiscount + totalManualDiscount) || 0,
            },
            sectionDiscounts,
        };
};

export const getConsumptionReport = async (req, res) => {
    try {
        const { startDate: rawStart, endDate: rawEnd } = req.query;
        if (!rawStart || !rawEnd) {
            return res.status(400).json({
                success: false,
                message: "startDate و endDate مطلوبان",
            });
        }
        const startDate = new Date(rawStart);
        const endDate = new Date(rawEnd);
        if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
            return res.status(400).json({
                success: false,
                message: "صيغة التاريخ غير صالحة",
            });
        }
        const result = await computeConsumptionReport(getOrganizationId(req.user), startDate, endDate);
        res.json({ success: true, ...result });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "خطأ في جلب تقرير الاستهلاك",
            error: error.message,
        });
    }
};

// @desc    Get recent activity
// @route   GET /api/reports/recent-activity
// @access  Private
export const getRecentActivity = async (req, res) => {
    try {
        const { limit = 10 } = req.query;
        const perType = Math.max(1, Math.floor(parseInt(limit) / 2));

        // The two small recent lists resolve together (were sequential awaits).
        // Orders walk back in batches until `perType` bill-linked ones are found —
        // same result as the old eligible-ids query, with NO hard truncation and
        // NO 1.8s eligibility scan (one small batched Bill lookup per batch).
        const [recentSessions, recentBills] = await Promise.all([
            // Get recent sessions
            Session.find({
                organization: getOrganizationId(req.user),
            })
                .sort({ createdAt: -1 })
                .limit(perType)
                .populate("createdBy", "name")
                .lean(),
            // Get recent bills
            Bill.find({
                organization: getOrganizationId(req.user),
            })
                .sort({ createdAt: -1 })
                .limit(perType)
                .populate("createdBy", "name")
                .populate("table", "number name")
                .lean(),
        ]);

        // Keep only orders still linked to a live bill that still contains them
        // (same semantics as the eligibility filter, indexed queries only).
        const recentOrders = [];
        const LINK_BATCH = 50;
        // Generous back-scan (up to 1000 recent orders ≈ weeks of volume): the loop
        // stops as soon as enough linked orders are found (normally batch 1).
        for (let page = 0; page < 20 && recentOrders.length < perType; page++) {
            const batch = await Order.find({
                organization: getOrganizationId(req.user),
                isDeleted: { $in: [false, null] },
            })
                .sort({ createdAt: -1 })
                .skip(page * LINK_BATCH)
                .limit(LINK_BATCH)
                .populate("createdBy", "name")
                .populate("table", "number name")
                .lean();
            if (batch.length === 0) break;
            const batchBillIds = [
                ...new Set(
                    batch
                        .map((o) => String(o.bill?._id || o.bill || ""))
                        .filter((id) => id && id !== "undefined" && id !== "null")
                ),
            ];
            const batchBills = batchBillIds.length > 0
                ? await Bill.find({
                    _id: { $in: batchBillIds },
                    organization: getOrganizationId(req.user),
                    isDeleted: { $ne: true },
                }).select("orders").lean()
                : [];
            const batchSets = new Map(
                batchBills.map((b) => [
                    String(b._id),
                    new Set((b.orders || []).map((o) => String(o?._id || o))),
                ])
            );
            for (const o of batch) {
                if (recentOrders.length >= perType) break;
                const set = batchSets.get(String(o.bill?._id || o.bill));
                if (set && set.has(String(o._id))) recentOrders.push(o);
            }
        }

        // Combine and format activities
        const activities = [];

        // Add session activities
        recentSessions.forEach((session) => {
            let type = "session";
            let status = session.status;
            let color = "text-blue-600";

            if (session.status === "completed") {
                color = "text-purple-600";
            } else if (session.status === "cancelled") {
                color = "text-red-600";
            }

            activities.push({
                id: session._id,
                type,
                status,
                time: new Date(session.createdAt).toLocaleTimeString(getUserLocale(req.user), {
                    hour: "2-digit",
                    minute: "2-digit",
                }),
                date: session.createdAt,
                color,
                icon: "Gamepad2",
                details: {
                    deviceName: session.deviceName,
                    deviceType: session.deviceType,
                    status: session.status,
                    totalCost: session.totalCost,
                },
            });
        });

        // Add order activities
        recentOrders.forEach((order) => {
            let type = "order";
            let status = order.status;
            let color = "text-orange-600";

            const tableNumber = order.table?.number || null;
            
            if (order.status === "preparing") {
                color = "text-yellow-600";
            } else if (order.status === "ready") {
                color = "text-green-600";
            } else if (order.status === "delivered") {
                color = "text-blue-600";
            } else if (order.status === "cancelled") {
                color = "text-red-600";
            }

            activities.push({
                id: order._id,
                type,
                status,
                time: new Date(order.createdAt).toLocaleTimeString(getUserLocale(req.user), {
                    hour: "2-digit",
                    minute: "2-digit",
                }),
                date: order.createdAt,
                color,
                icon: "Coffee",
                details: {
                    customerName: order.customerName,
                    tableNumber: tableNumber,
                    status: order.status,
                    totalAmount: order.finalAmount,
                },
            });
        });

        // Add bill activities
        recentBills.forEach((bill) => {
            let type = "bill";
            let status = bill.status;
            let color = "text-green-600";
            
            const billTableNumber = bill.table?.number || null;

            if (bill.status === "partial") {
                color = "text-yellow-600";
            } else if (bill.status === "cancelled") {
                color = "text-red-600";
            }

            activities.push({
                id: bill._id,
                type,
                status,
                time: new Date(bill.createdAt).toLocaleTimeString(getUserLocale(req.user), {
                    hour: "2-digit",
                    minute: "2-digit",
                }),
                date: bill.createdAt,
                color,
                icon: "Receipt",
                details: {
                    customerName: bill.customerName,
                    tableNumber: billTableNumber,
                    status: bill.status,
                    total: bill.total,
                    paid: bill.paid,
                },
            });
        });

        // Sort by date and limit
        activities.sort((a, b) => new Date(b.date) - new Date(a.date));
        const limitedActivities = activities.slice(0, parseInt(limit));

        res.json({
            success: true,
            data: limitedActivities,
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "خطأ في جلب النشاط الأخير",
            error: error.message,
        });
    }
};

// ---------- تصدير التقارير (PDF / Excel) — خدمة موحدة ----------

const EXPORT_FILENAME_BASE = {
    sales: "sales",
    financial: "financial",
    inventory: "inventory",
    sessions: "sessions",
    peakHours: "peak-hours",
    staffPerformance: "staff-performance",
    all: "complete",
    consumption: "consumption",
};

const EXPORTABLE_REPORTS = new Set([
    "sales",
    "financial",
    "inventory",
    "sessions",
    "peakHours",
    "staffPerformance",
    "all",
]);

function exportFileStamp(startDate, endDate) {
    const fmt = (value) => {
        const x = new Date(value);
        const p = (n) => String(n).padStart(2, "0");
        return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}`;
    };
    return `${fmt(startDate)}_${fmt(endDate)}`;
}

function sendExportFile(res, { buffer, filename, contentType, count }) {
    res.setHeader("Content-Type", contentType);
    res.setHeader(
        "Content-Disposition",
        `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`
    );
    if (Number.isFinite(count)) res.setHeader("X-Export-Count", String(count));
    res.setHeader("Access-Control-Expose-Headers", "Content-Disposition, X-Export-Count");
    res.setHeader("Cache-Control", "no-store");
    return res.send(Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer));
}

async function loadExportOrganization(req) {
    return Organization.findById(getOrganizationId(req.user))
        .select("name currency timezone")
        .lean()
        .catch(() => null);
}

function makeExportContext(org, reportType, startDate, endDate) {
    return createExportContext({
        organizationName: org?.name || "",
        currency: org?.currency || "EGP",
        timezone: org?.timezone || "Africa/Cairo",
        startDate,
        endDate,
        title: REPORT_TITLES[reportType] || "تقرير",
    });
}

/**
 * يجمع بيانات التقرير المطلوب تصديره (نفس مصادر صفحة التقارير)، بقراءة فقط.
 */
async function collectReportExportData(req, reportType) {
    const filter = { ...req.query };
    delete filter.reportType;
    const { startDate, endDate } = getDateRange(filter, await reqTz(req));
    const orgId = getOrganizationId(req.user);
    const organization = req.user.organization;

    const periodDuration = endDate - startDate;
    const previousStartDate = new Date(startDate.getTime() - periodDuration);
    const previousEndDate = new Date(startDate.getTime() - 1);

    if (reportType === "all") {
        const [orderIds, prevOrderIds] = await Promise.all([
            getReportEligibleOrderIds(orgId, { startDate, endDate }),
            getReportEligibleOrderIds(orgId, { startDate: previousStartDate, endDate: previousEndDate }),
        ]);
        const [
            salesData,
            previousData,
            topProductsBySection,
            peakHours,
            staffPerformance,
            playstation,
            computer,
            financial,
            inventory,
            payments,
        ] = await Promise.all([
            getSalesReportData(organization, startDate, endDate, orderIds),
            getSalesReportData(organization, previousStartDate, previousEndDate, prevOrderIds),
            getTopProductsBySection(organization, startDate, endDate, orderIds),
            getPeakHoursData(organization, startDate, endDate, orderIds),
            getStaffPerformanceData(organization, startDate, endDate, orderIds),
            getSessionsDataByType(organization, startDate, endDate, "playstation"),
            getSessionsDataByType(organization, startDate, endDate, "computer"),
            getFinancialReportData(organization, startDate, endDate),
            getInventoryReportData(organization),
            getPaymentsByMethodData(orgId, startDate, endDate, orderIds).catch(() => null),
        ]);

        return {
            reportType,
            startDate,
            endDate,
            payments,
            data: {
                sales: {
                    ...salesData,
                    topProductsBySection,
                    peakHours,
                    staffPerformance,
                    comparison: calculateComparison(salesData, previousData),
                },
                sessions: { playstation, computer },
                financial,
                inventory,
            },
            count:
                (salesData.totalOrders || 0) +
                (salesData.totalSessions || 0) +
                (playstation.totalSessions || 0) +
                (computer.totalSessions || 0),
        };
    }

    switch (reportType) {
        case "sales": {
            const [orderIds, prevOrderIds] = await Promise.all([
                getReportEligibleOrderIds(orgId, { startDate, endDate }),
                getReportEligibleOrderIds(orgId, { startDate: previousStartDate, endDate: previousEndDate }),
            ]);
            const [salesData, previousData, topProductsBySection, peakHours, staffPerformance] = await Promise.all([
                getSalesReportData(organization, startDate, endDate, orderIds),
                getSalesReportData(organization, previousStartDate, previousEndDate, prevOrderIds),
                getTopProductsBySection(organization, startDate, endDate, orderIds),
                getPeakHoursData(organization, startDate, endDate, orderIds),
                getStaffPerformanceData(organization, startDate, endDate, orderIds),
            ]);
            return {
                reportType,
                startDate,
                endDate,
                data: {
                    ...salesData,
                    topProductsBySection,
                    peakHours,
                    staffPerformance,
                    comparison: calculateComparison(salesData, previousData),
                },
                count: (salesData.totalOrders || 0) + (salesData.totalSessions || 0),
            };
        }
        case "sessions": {
            const [playstation, computer] = await Promise.all([
                getSessionsDataByType(organization, startDate, endDate, "playstation"),
                getSessionsDataByType(organization, startDate, endDate, "computer"),
            ]);
            return {
                reportType,
                startDate,
                endDate,
                data: { playstation, computer },
                count: (playstation.totalSessions || 0) + (computer.totalSessions || 0),
            };
        }
        case "financial": {
            const [financial, payments] = await Promise.all([
                getFinancialReportData(organization, startDate, endDate),
                getPaymentsByMethodData(orgId, startDate, endDate).catch(() => null),
            ]);
            return {
                reportType,
                startDate,
                endDate,
                data: financial,
                payments,
                count: Number(financial.totalTransactions) || 0,
            };
        }
        case "inventory": {
            const inventory = await getInventoryReportData(organization);
            return {
                reportType,
                startDate,
                endDate,
                data: inventory,
                count: inventory.totalItems || 0,
            };
        }
        case "peakHours": {
            const peakHours = await getPeakHoursData(organization, startDate, endDate);
            return { reportType, startDate, endDate, data: peakHours, count: 24 };
        }
        case "staffPerformance": {
            const staff = await getStaffPerformanceData(organization, startDate, endDate);
            return { reportType, startDate, endDate, data: staff, count: Array.isArray(staff) ? staff.length : 0 };
        }
        default:
            return null;
    }
}

// @desc    Export report to Excel
// @route   GET /api/reports/export/excel
// @access  Private
export const exportReportToExcel = async (req, res) => {
    try {
        const reportType = String(req.query.reportType || "sales");
        if (!EXPORTABLE_REPORTS.has(reportType)) {
            return res.status(400).json({ success: false, message: "نوع التقرير غير صحيح" });
        }
        const collected = await collectReportExportData(req, reportType);
        const org = await loadExportOrganization(req);
        const ctx = makeExportContext(org, reportType, collected.startDate, collected.endDate);
        const model = buildReportModel(reportType, collected.data, ctx, { payments: collected.payments });
        const buffer = await buildReportExcel(model, ctx);
        const filename = `report-${EXPORT_FILENAME_BASE[reportType]}-${exportFileStamp(
            collected.startDate,
            collected.endDate
        )}.xlsx`;
        return sendExportFile(res, {
            buffer,
            filename,
            contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            count: collected.count,
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "خطأ في تصدير التقرير",
            error: error.message,
            stack: process.env.NODE_ENV === "development" ? error.stack : undefined,
        });
    }
};

// @desc    Export report to PDF
// @route   GET /api/reports/export/pdf
// @access  Private
export const exportReportToPDF = async (req, res) => {
    try {
        const reportType = String(req.query.reportType || "sales");
        if (!EXPORTABLE_REPORTS.has(reportType)) {
            return res.status(400).json({ success: false, message: "نوع التقرير غير صحيح" });
        }
        const collected = await collectReportExportData(req, reportType);
        const org = await loadExportOrganization(req);
        const ctx = makeExportContext(org, reportType, collected.startDate, collected.endDate);
        const model = buildReportModel(reportType, collected.data, ctx, { payments: collected.payments });
        const buffer = await buildReportPdf(model, ctx);
        const filename = `report-${EXPORT_FILENAME_BASE[reportType]}-${exportFileStamp(
            collected.startDate,
            collected.endDate
        )}.pdf`;
        return sendExportFile(res, {
            buffer,
            filename,
            contentType: "application/pdf",
            count: collected.count,
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "خطأ في تصدير التقرير",
            error: error.message,
        });
    }
};

// @desc    Export consumption report to PDF
// @route   GET /api/reports/export/consumption/pdf
// @access  Private
export const exportConsumptionReportPDF = async (req, res) => {
    try {
        const { startDate: rawStart, endDate: rawEnd } = req.query;
        if (!rawStart || !rawEnd) {
            return res.status(400).json({ success: false, message: "startDate و endDate مطلوبان" });
        }
        const startDate = new Date(rawStart);
        const endDate = new Date(rawEnd);
        if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
            return res.status(400).json({ success: false, message: "صيغة التاريخ غير صالحة" });
        }
        const orgId = getOrganizationId(req.user);
        const [payload, org, payments] = await Promise.all([
            computeConsumptionReport(orgId, startDate, endDate),
            loadExportOrganization(req),
            getPaymentsByMethodData(orgId, startDate, endDate).catch(() => null),
        ]);
        if (!Object.keys(payload.data || {}).length) {
            return res.status(404).json({ success: false, message: "لا توجد بيانات استهلاك للفترة المحددة" });
        }
        const ctx = makeExportContext(org, "consumption", startDate, endDate);
        const model = buildReportModel("consumption", payload, ctx, { payments });
        const buffer = await buildReportPdf(model, ctx);
        const count = Object.values(payload.data).reduce((s, rows) => s + rows.length, 0);
        return sendExportFile(res, {
            buffer,
            filename: `consumption-${exportFileStamp(startDate, endDate)}.pdf`,
            contentType: "application/pdf",
            count,
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "خطأ في تصدير تقرير الاستهلاك",
            error: error.message,
        });
    }
};

// @desc    Export consumption report to Excel
// @route   GET /api/reports/export/consumption/excel
// @access  Private
export const exportConsumptionReportExcel = async (req, res) => {
    try {
        const { startDate: rawStart, endDate: rawEnd } = req.query;
        if (!rawStart || !rawEnd) {
            return res.status(400).json({ success: false, message: "startDate و endDate مطلوبان" });
        }
        const startDate = new Date(rawStart);
        const endDate = new Date(rawEnd);
        if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
            return res.status(400).json({ success: false, message: "صيغة التاريخ غير صالحة" });
        }
        const orgId = getOrganizationId(req.user);
        const [payload, org, payments] = await Promise.all([
            computeConsumptionReport(orgId, startDate, endDate),
            loadExportOrganization(req),
            getPaymentsByMethodData(orgId, startDate, endDate).catch(() => null),
        ]);
        if (!Object.keys(payload.data || {}).length) {
            return res.status(404).json({ success: false, message: "لا توجد بيانات استهلاك للفترة المحددة" });
        }
        const ctx = makeExportContext(org, "consumption", startDate, endDate);
        const model = buildReportModel("consumption", payload, ctx, { payments });
        const buffer = await buildReportExcel(model, ctx);
        const count = Object.values(payload.data).reduce((s, rows) => s + rows.length, 0);
        return sendExportFile(res, {
            buffer,
            filename: `consumption-${exportFileStamp(startDate, endDate)}.xlsx`,
            contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            count,
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "خطأ في تصدير تقرير الاستهلاك",
            error: error.message,
        });
    }
};

// Helper functions to get report data
const getSalesReportData = async (organization, startDate, endDate, eligibleOrderIds = null) => {
    // Ensure organization is an ObjectId, not an object
    const organizationId = getOrganizationId(organization);
    const reportOrderIds = eligibleOrderIds || await getReportEligibleOrderIds(organizationId);
    
    // Get ALL orders using the same logic as ConsumptionReport
    // Projection: only fields used below (items/finalAmount/fixedDiscount/discount) — full docs are ~10x bigger.
    const orders = await Order.find({
        createdAt: { $gte: startDate, $lte: endDate },
        isDeleted: { $in: [false, null] },
        organization: organizationId,
        _id: { $in: reportOrderIds },
    }).select('items finalAmount fixedDiscount discount').lean();

    // Get completed sessions using endTime (same as ConsumptionReport and /api/sessions endpoint)
    const sessions = await Session.find({
        endTime: { $gte: startDate, $lte: endDate },
        status: "completed",
        totalCost: { $gt: 0 },
        organization: organizationId,
    }).select('finalCost deviceType').lean();

    // Calculate cafe revenue from orders using finalAmount
    const cafeRevenue = orders.reduce((sum, order) => sum + (Number(order.finalAmount) || 0), 0);
    const totalOrders = orders.length;

    // تتبع الخصومات
    const totalFixedDiscount = orders.reduce((sum, order) => sum + (Number(order.fixedDiscount?.amount) || 0), 0);
    const totalManualDiscount = orders.reduce((sum, order) => sum + (Number(order.discount) || 0), 0);

    // Calculate gaming revenue from sessions using finalCost (after discount)
    const playstationSessions = sessions.filter(s => s.deviceType === "playstation");
    const computerSessions = sessions.filter(s => s.deviceType === "computer");
    
    const playstationRevenue = playstationSessions.reduce((sum, session) => sum + (Number(session.finalCost) || 0), 0);
    const computerRevenue = computerSessions.reduce((sum, session) => sum + (Number(session.finalCost) || 0), 0);
    const gamingRevenue = playstationRevenue + computerRevenue;

    // Total revenue
    const totalRevenue = cafeRevenue + gamingRevenue;
    const totalTransactions = totalOrders + sessions.length;
    const avgOrderValue = totalTransactions > 0 ? totalRevenue / totalTransactions : 0;

    const revenueBreakdown = {
        playstation: playstationRevenue,
        computer: computerRevenue,
        cafe: cafeRevenue,
    };

    // Top products from order snapshots - group by menu item id + variant.
    const productSales = {};
    orders.forEach((order) => {
        if (!order.items || !Array.isArray(order.items)) return;
        
        order.items.forEach((item) => {
            if (!item.name) return;
            
            const variant = item.variant || '';
            const menuItemId = item.menuItem?._id || item.menuItemId || item.menuItem;
            const key = `${menuItemId ? String(menuItemId) : item.name}|${variant}`;
            const variantText = variant && variant !== 'عادي' ? ` (${variant})` : '';
            const displayName = `${item.name}${variantText}`;
            if (!productSales[key]) {
                productSales[key] = { 
                    name: displayName,
                    quantity: 0, 
                    revenue: 0 
                };
            }
            
            const itemQuantity = Number(item.quantity) || 0;
            const itemPrice = Number(item.price) || 0;
            const itemTotal = Number(item.itemTotal) || (itemPrice * itemQuantity);
            
            productSales[key].quantity += itemQuantity;
            productSales[key].revenue += itemTotal;
        });
    });

    const topProducts = Object.values(productSales)
        .sort((a, b) => b.revenue - a.revenue)
        .slice(0, 10);

    return {
        totalRevenue,
        totalOrders,
        totalSessions: sessions.length,
        avgOrderValue,
        revenueBreakdown,
        topProducts,
        discounts: {
            fixedDiscount: totalFixedDiscount || 0,
            manualDiscount: totalManualDiscount || 0,
            totalDiscounts: (totalFixedDiscount + totalManualDiscount) || 0,
        },
    };
};

const getFinancialReportData = async (organization, startDate, endDate) => {
    // Ensure organization is an ObjectId, not an object
    const organizationId = getOrganizationId(organization);
    
    const [bills, costs] = await Promise.all([
        Bill.find({
            createdAt: { $gte: startDate, $lte: endDate },
            status: { $in: ["paid", "partial"] },
            organization: organizationId,
        }).select('total paid').lean(),
        Cost.find({
            date: { $gte: startDate, $lte: endDate },
            status: { $in: ["paid", "partially_paid", "pending"] }, // إضافة فلتر للحالة
            organization: organizationId,
        }).select('category amount paidAmount').lean(),
    ]);

    const totalRevenue = bills.reduce((sum, bill) => sum + bill.total, 0);
    const totalPaid = bills.reduce((sum, bill) => sum + bill.paid, 0);
    const totalCosts = costs.reduce((sum, cost) => sum + cost.paidAmount, 0);
    const pendingCosts = costs.reduce(
        (sum, cost) => sum + (cost.amount - cost.paidAmount),
        0
    );
    const netProfit = totalPaid - totalCosts; // استخدام المدفوع فعلياً
    const profitMargin = totalPaid > 0 ? (netProfit / totalPaid) * 100 : 0;

    // Costs by category
    const costsByCategory = {};
    costs.forEach((cost) => {
        if (!costsByCategory[cost.category]) {
            costsByCategory[cost.category] = {
                amount: 0,
                paidAmount: 0,
                count: 0,
            };
        }
        costsByCategory[cost.category].amount += cost.amount;
        costsByCategory[cost.category].paidAmount += cost.paidAmount;
        costsByCategory[cost.category].count += 1;
    });

    const costsBreakdown = Object.entries(costsByCategory).map(
        ([category, data]) => ({
            category,
            amount: data.amount,
            paidAmount: data.paidAmount,
            percentage:
                totalCosts > 0 ? (data.paidAmount / totalCosts) * 100 : 0,
        })
    );

    // Monthly comparison (re-adding this logic) — نفس مدة النطاق ونهاية حصرية
    const prevDuration = endDate.getTime() - startDate.getTime();
    const previousPeriod = {
        startDate: new Date(startDate.getTime() - prevDuration),
        endDate: new Date(startDate.getTime() - 1),
    };
    const previousRevenueData = await Bill.aggregate([
        {
            $match: {
                createdAt: {
                    $gte: previousPeriod.startDate,
                    $lte: previousPeriod.endDate,
                },
                status: { $in: ["partial", "paid"] },
                organization: organizationId,
            },
        },
        {
            $group: {
                _id: null,
                totalRevenue: { $sum: "$total" }, // تغيير من paid إلى total
                totalPaid: { $sum: "$paid" },
            },
        },
    ]);
    const previousRevenue = previousRevenueData[0]?.totalPaid || 0;

    const revenueGrowth =
        previousRevenue > 0
            ? ((totalPaid - previousRevenue) / previousRevenue) * 100
            : 0;

    return {
        totalRevenue,
        totalPaid,
        totalCosts,
        pendingCosts,
        netProfit,
        profitMargin,
        costsByCategory: costsBreakdown,
        comparison: {
            currentPeriodRevenue: totalPaid,
            previousPeriodRevenue: previousRevenue,
            revenueGrowth: revenueGrowth,
        },
    };
};

// طرق الدفع النقدية الحقيقية — أي قيمة أخرى (adjustment/mixed) تُجمّع تحت other
const PAYMENT_MONEY_METHODS = ["cash", "card", "transfer", "e_wallet"];

// الأدراج الخمسة — أي قيمة ناقصة/قديمة تُحسب على الخزينة
const PAYMENT_DRAWERS = ["cashier", "hall", "takeaway", "delivery", "safe"];

// إجماليات المدفوعات حسب النوع والدرج داخل فترة: الدفعات الكاملة (payments)
// + الجزئية الموحدة (paymentHistory) + جلسات قديمة غير معكوسة (الازدواج يُنزع بالمفتاح).
const getPaymentsByMethodData = async (organizationId, startDate, endDate, eligibleOrderIds = null) => {
    const [agg] = await Bill.aggregate([
        {
            $match: {
                organization: organizationId,
                status: { $ne: "cancelled" },
                // أي دفعة داخل الفترة تعني حفظ الفاتورة وقتها أو بعدها — فلتر موسّع آمن
                updatedAt: { $gte: startDate },
            },
        },
        {
            $facet: {
                full: [
                    { $project: { _p: "$payments" } },
                    { $unwind: "$_p" },
                    {
                        $match: {
                            "_p.timestamp": { $gte: startDate, $lte: endDate },
                            // الرصيد من أصناف محذوفة ليس نقدًا جديدًا (منع ازدواج مع السجل الموحد)
                            "_p.type": { $nin: ["credit", "credit-from-deleted-items"] },
                        },
                    },
                    {
                        $group: {
                            _id: {
                                m: {
                                    $cond: [
                                        { $in: ["$_p.method", PAYMENT_MONEY_METHODS] },
                                        "$_p.method",
                                        "other",
                                    ],
                                },
                                d: {
                                    $cond: [
                                        { $in: ["$_p.drawer", PAYMENT_DRAWERS] },
                                        "$_p.drawer",
                                        "safe",
                                    ],
                                },
                            },
                            total: { $sum: "$_p.amount" },
                            count: { $sum: 1 },
                        },
                    },
                ],
                partial: [
                    { $project: { _h: "$paymentHistory" } },
                    { $unwind: "$_h" },
                    {
                        $match: {
                            "_h.timestamp": { $gte: startDate, $lte: endDate },
                        },
                    },
                    {
                        $group: {
                            _id: {
                                m: {
                                    $cond: [
                                        { $in: ["$_h.method", PAYMENT_MONEY_METHODS] },
                                        "$_h.method",
                                        "other",
                                    ],
                                },
                                d: {
                                    $cond: [
                                        { $in: ["$_h.drawer", PAYMENT_DRAWERS] },
                                        "$_h.drawer",
                                        "safe",
                                    ],
                                },
                            },
                            total: { $sum: "$_h.amount" },
                            count: { $sum: 1 },
                        },
                    },
                ],
                // أموال الجلسات: تُحسب فقط الدفعات غير المعكوسة في payments/paymentHistory.
                // الجزئي الحديث له سجل موحد (partial-session) والتسوية الكاملة لها دفعة أم
                // بنفس المفتاح — عدّهما هنا ثانيةً كان يضاعف الإيراد. القديم بلا مفتاح يبقى.
                session: [
                    {
                        $project: {
                            _s: "$sessionPayments",
                            _mirrorKeys: {
                                $concatArrays: [
                                    { $map: { input: { $ifNull: ["$payments", []] }, as: "p", in: "$$p.idempotencyKey" } },
                                    { $map: { input: { $ifNull: ["$paymentHistory", []] }, as: "h", in: "$$h.idempotencyKey" } },
                                ],
                            },
                        },
                    },
                    { $unwind: "$_s" },
                    { $project: { _p: "$_s.payments", _mirrorKeys: 1 } },
                    { $unwind: "$_p" },
                    {
                        $match: {
                            $or: [
                                { "_p.paidAt": { $gte: startDate, $lte: endDate } },
                                { "_p.paidAt": { $exists: false } },
                            ],
                        },
                    },
                    {
                        $match: {
                            $expr: {
                                $cond: [
                                    { $in: [{ $ifNull: ["$_p.idempotencyKey", null] }, [null, ""]] },
                                    true,
                                    { $not: [{ $in: ["$_p.idempotencyKey", { $ifNull: ["$_mirrorKeys", []] }] }] },
                                ],
                            },
                        },
                    },
                    {
                        $group: {
                            _id: {
                                m: {
                                    $cond: [
                                        { $in: ["$_p.method", PAYMENT_MONEY_METHODS] },
                                        "$_p.method",
                                        "other",
                                    ],
                                },
                                d: {
                                    $cond: [
                                        { $in: ["$_p.drawer", PAYMENT_DRAWERS] },
                                        "$_p.drawer",
                                        "safe",
                                    ],
                                },
                            },
                            total: { $sum: "$_p.amount" },
                            count: { $sum: 1 },
                        },
                    },
                ],
                // المرتجعات خلال الفترة — تُخصم من التحصيل (نفس منطق الوردية)
                refunds: [
                    { $project: { _r: "$refunds" } },
                    { $unwind: "$_r" },
                    { $match: { "_r.timestamp": { $gte: startDate, $lte: endDate } } },
                    {
                        $group: {
                            _id: {
                                m: {
                                    $cond: [
                                        { $in: ["$_r.method", PAYMENT_MONEY_METHODS] },
                                        "$_r.method",
                                        "other",
                                    ],
                                },
                                d: {
                                    $cond: [
                                        { $in: ["$_r.drawer", PAYMENT_DRAWERS] },
                                        "$_r.drawer",
                                        "safe",
                                    ],
                                },
                            },
                            total: { $sum: "$_r.amount" },
                            count: { $sum: 1 },
                        },
                    },
                ],
            },
        },
    ]);

    const methods = {
        cash: { total: 0, count: 0 },
        card: { total: 0, count: 0 },
        transfer: { total: 0, count: 0 },
        e_wallet: { total: 0, count: 0 },
        other: { total: 0, count: 0 },
    };
    const drawers = {
        cashier: { total: 0, count: 0 },
        hall: { total: 0, count: 0 },
        takeaway: { total: 0, count: 0 },
        delivery: { total: 0, count: 0 },
        safe: { total: 0, count: 0 },
    };
    let total = 0;
    let count = 0;
    for (const bucket of [
        ...((agg && agg.full) || []),
        ...((agg && agg.partial) || []),
        ...((agg && agg.session) || []),
    ]) {
        const mKey = PAYMENT_MONEY_METHODS.includes(bucket._id && bucket._id.m) ? bucket._id.m : "other";
        const dKey = PAYMENT_DRAWERS.includes(bucket._id && bucket._id.d) ? bucket._id.d : "safe";
        const t = Number(bucket.total) || 0;
        const c = Number(bucket.count) || 0;
        methods[mKey].total += t;
        methods[mKey].count += c;
        drawers[dKey].total += t;
        drawers[dKey].count += c;
        total += t;
        count += c;
    }
    // خصم المرتجعات من التحصيل حسب الطريقة/الدرج (اتساقًا مع الوردية والسجل المالي)
    let refundsTotal = 0;
    for (const bucket of (agg && agg.refunds) || []) {
        const mKey = PAYMENT_MONEY_METHODS.includes(bucket._id && bucket._id.m) ? bucket._id.m : "other";
        const dKey = PAYMENT_DRAWERS.includes(bucket._id && bucket._id.d) ? bucket._id.d : "safe";
        const t = Number(bucket.total) || 0;
        methods[mKey].total -= t;
        drawers[dKey].total -= t;
        total -= t;
        refundsTotal += t;
    }
    // أموال الأصناف غير المعكوسة فاتوريًا: بند بهيستوري بعيد زمنيًا (>60ث) عن أي
    // سجل فاتوري = مال حقيقي مستقل (القريب = علامة ترحيل مكررة تُتجاهل).
    // يغطي: اليتيم (بلا سجلات) + المختلط (داخل فواتير لها A/B).
    const MIRROR_MS = 60000;
    const scopedBills = await Bill.find(
        {
            organization: organizationId,
            status: { $ne: "cancelled" },
            updatedAt: { $gte: startDate },
            "itemPayments.0": { $exists: true },
        },
        { payments: 1, paymentHistory: 1, itemPayments: 1 }
    ).lean();
    const startMs = new Date(startDate).getTime();
    const endMs = new Date(endDate).getTime();
    const bucket = (amt, m, d) => {
        const mKey = PAYMENT_MONEY_METHODS.includes(m) ? m : "other";
        const dKey = PAYMENT_DRAWERS.includes(d) ? d : "safe";
        methods[mKey].total += amt;
        methods[mKey].count += 1;
        drawers[dKey].total += amt;
        drawers[dKey].count += 1;
        total += amt;
        count += 1;
    };
    const nearAB = (abTimes, t) =>
        !Number.isNaN(t) && abTimes.some((at) => Math.abs(at - t) <= MIRROR_MS);
    for (const b of scopedBills) {
        const abTimes = [];
        for (const p of b.payments || []) {
            // الرصيد ليس دفعة — لا يدخل بصمة المرآة
            if (p.type === 'credit' || p.type === 'credit-from-deleted-items') continue;
            const t = new Date(p.timestamp).getTime();
            if (!Number.isNaN(t)) abTimes.push(t);
        }
        for (const h of b.paymentHistory || []) {
            const t = new Date(h.timestamp).getTime();
            if (!Number.isNaN(t)) abTimes.push(t);
        }
        for (const ip of b.itemPayments || []) {
            let histSum = 0;
            for (const h of ip.paymentHistory || []) {
                const amt = Number(h.amount) || 0;
                if (amt > 0) histSum += amt;
                if (!(amt > 0)) continue;
                // ترحيل إعادة التوزيع ليس نقدًا جديدًا (المال في السجل الموحد أصلًا)
                if (h.type === 'redistribution') continue;
                const t = new Date(h.timestamp || h.paidAt).getTime();
                if (!Number.isNaN(t)) {
                    if (t < startMs || t > endMs) continue;
                    if (nearAB(abTimes, t)) continue;
                } else if (abTimes.length > 0) {
                    continue;
                }
                bucket(amt, h.method, h.drawer);
            }
            // مبلغ عارٍ: paidAmount بلا هيستوري — حقيقي إن لم يجاور سجلًا فاتوريًا
            const bare = (Number(ip.paidAmount) || 0) - histSum;
            if (bare > 0.005) {
                const t = new Date(ip.paidAt).getTime();
                if (!Number.isNaN(t)) {
                    if (t < startMs || t > endMs) continue;
                    if (nearAB(abTimes, t)) continue;
                } else if (abTimes.length > 0) {
                    continue;
                }
                bucket(bare, ip.paymentMethod, null);
            }
        }
    }
    // رسوم التوصيل: مجموع deliveryFee لفواتير الدليفري المنشأة داخل الفترة.
    const [df] = await Bill.aggregate([
        {
            $match: {
                organization: organizationId,
                fulfillmentType: "delivery",
                createdAt: { $gte: startDate, $lte: endDate },
            },
        },
        {
            $group: {
                _id: null,
                total: { $sum: "$deliveryInfo.deliveryFee" },
                count: { $sum: 1 },
            },
        },
    ]);
    const deliveryFees = {
        total: Number(df?.total) || 0,
        count: Number(df?.count) || 0,
    };
    // الخصم: نفس تعريف تقرير الاستهلاك حرفيًا (طلبات ثابت+يدوي بنطاق الإنشاء)
    // — رقم واحد متطابق في كل البطاقات بدل تعريفين مختلفين
    let discOrderIds = eligibleOrderIds;
    if (!discOrderIds) {
        discOrderIds = await getReportEligibleOrderIds(organizationId, { startDate, endDate });
    }
    const [dd] = await Order.aggregate([
        { $match: { _id: { $in: discOrderIds } } },
        {
            $group: {
                _id: null,
                fixedDiscount: { $sum: "$fixedDiscount.amount" },
                manualDiscount: { $sum: "$discount" },
            },
        },
    ]);
    const discounts = {
        fixedDiscount: Number(dd?.fixedDiscount) || 0,
        manualDiscount: Number(dd?.manualDiscount) || 0,
        totalDiscounts: (Number(dd?.fixedDiscount) || 0) + (Number(dd?.manualDiscount) || 0),
    };
    // المستحق الحالي لفواتير النطاق (غير ملغاة) — يفسّر فرق المبيعات عن المحصّل
    const [ost] = await Bill.aggregate([
        {
            $match: {
                organization: organizationId,
                status: { $ne: "cancelled" },
                createdAt: { $gte: startDate, $lte: endDate },
            },
        },
        { $group: { _id: null, outstanding: { $sum: "$remaining" } } },
    ]);
    const outstanding = Number(ost?.outstanding) || 0;
    return { methods, drawers, deliveryFees, discounts, outstanding, total, count, refundsTotal };
};

const getInventoryReportData = async (organization) => {
    // Ensure organization is an ObjectId, not an object
    const organizationId = getOrganizationId(organization);
    
    const items = await InventoryItem.find({ organization: organizationId }).select('name category currentStock minStock price').lean();

    const totalItems = items.length;
    const totalQuantity = items.reduce(
        (sum, item) => sum + (Number(item.currentStock) || 0),
        0
    );
    const totalValue = items.reduce(
        (sum, item) => sum + item.currentStock * item.price,
        0
    );
    const lowStockItems = items.filter(
        (item) => item.currentStock <= item.minStock
    ).length;

    return {
        totalItems,
        totalQuantity,
        totalValue,
        lowStockItems,
        items: items.map((item) => ({
            name: item.name,
            category: item.category,
            currentStock: item.currentStock,
            minStock: item.minStock,
            price: item.price,
        })),
    };
};

const getSessionsReportData = async (organization, startDate, endDate) => {
    // Ensure organization is an ObjectId, not an object
    const organizationId = getOrganizationId(organization);
    
    // Filter by endTime for completed sessions, only include completed sessions
    const sessions = await Session.find({
        endTime: { $gte: startDate, $lte: endDate },
        status: "completed",
        totalCost: { $gt: 0 },
        organization: organizationId,
    }).select('finalCost deviceType controllersHistory startTime endTime').lean();

    const totalSessions = sessions.length;
    // Use finalCost (after discount) instead of totalCost
    const totalRevenue = sessions.reduce(
        (sum, session) => sum + (Number(session.finalCost) || 0),
        0
    );

    let totalDuration = 0;
    sessions.forEach((session) => {
        // Calculate duration from controllersHistory if available for more accuracy
        if (session.controllersHistory && Array.isArray(session.controllersHistory) && session.controllersHistory.length > 0) {
            session.controllersHistory.forEach((period) => {
                const periodStart = new Date(period.from).getTime();
                const periodEnd = period.to ? new Date(period.to).getTime() : (session.endTime ? new Date(session.endTime).getTime() : Date.now());
                const periodDurationMs = periodEnd - periodStart;
                totalDuration += periodDurationMs / (1000 * 60 * 60); // Convert to hours
            });
        } else if (session.startTime && session.endTime) {
            // Fallback to simple calculation
            const duration = new Date(session.endTime) - new Date(session.startTime);
            totalDuration += duration / (1000 * 60 * 60); // Convert to hours
        }
    });

    const avgSessionDuration =
        totalSessions > 0 ? totalDuration / totalSessions : 0;

    // Device statistics
    const deviceStats = {};
    sessions.forEach((session) => {
        const deviceType = session.deviceType || "unknown";
        if (!deviceStats[deviceType]) {
            deviceStats[deviceType] = {
                sessions: 0,
                revenue: 0,
                totalDuration: 0,
            };
        }
        deviceStats[deviceType].sessions += 1;
        deviceStats[deviceType].revenue += (Number(session.finalCost) || 0);
        
        // Calculate duration from controllersHistory if available
        if (session.controllersHistory && Array.isArray(session.controllersHistory) && session.controllersHistory.length > 0) {
            session.controllersHistory.forEach((period) => {
                const periodStart = new Date(period.from).getTime();
                const periodEnd = period.to ? new Date(period.to).getTime() : (session.endTime ? new Date(session.endTime).getTime() : Date.now());
                const periodDurationMs = periodEnd - periodStart;
                deviceStats[deviceType].totalDuration += periodDurationMs / (1000 * 60 * 60);
            });
        } else if (session.startTime && session.endTime) {
            const duration = new Date(session.endTime) - new Date(session.startTime);
            deviceStats[deviceType].totalDuration += duration / (1000 * 60 * 60);
        }
    });

    // Calculate average duration for each device
    Object.keys(deviceStats).forEach((device) => {
        const stats = deviceStats[device];
        stats.avgDuration =
            stats.sessions > 0 ? stats.totalDuration / stats.sessions : 0;
    });

    return {
        totalSessions,
        totalRevenue,
        avgSessionDuration,
        deviceStats,
    };
};

// Helper to determine previous period string for getDateRange
const getPreviousPeriodString = (startDate, endDate) => {
    const diffTime = Math.abs(endDate.getTime() - startDate.getTime());
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

    if (diffDays <= 1) return "today"; // If period is today
    if (diffDays <= 7) return "week"; // If period is week
    if (diffDays <= 30) return "month"; // If period is month
    if (diffDays <= 90) return "quarter"; // If period is quarter
    if (diffDays <= 365) return "year"; // If period is year
    return "month"; // Default to month if unknown
};

// ==================== NEW HELPER FUNCTIONS ====================

/**
 * Get top products by menu section
 * @param {ObjectId} organization - Organization ID
 * @param {Date} startDate - Start date
 * @param {Date} endDate - End date
 * @returns {Array} Top products grouped by menu section
 */
const getTopProductsBySection = async (organization, startDate, endDate, eligibleOrderIds = null) => {
    try {
        // Ensure organization is an ObjectId, not an object
        const organizationId = getOrganizationId(organization);
        const reportOrderIds = eligibleOrderIds || await getReportEligibleOrderIds(organizationId);
        
        // Get ALL orders in the date range (not just delivered)
        // Projection: items, fixedDiscount, discount for discount distribution.
        const orders = await Order.find({
            createdAt: { $gte: startDate, $lte: endDate },
            isDeleted: { $in: [false, null] },
            organization: organizationId,
            _id: { $in: reportOrderIds }
        }).select('items fixedDiscount discount').lean();


        // Get all menu items with their categories and sections
        const menuItems = await MenuItem.find({ organization: organizationId }).select('name category').populate({
            path: 'category',
            select: 'name section sortOrder',
            populate: {
                path: 'section',
                select: 'name sortOrder'
            }
        }).lean();

        // Create maps for legacy section lookup. Order item identity remains
        // based on the saved menu item id whenever it is available.
        const menuItemMap = {};
        const menuItemIdMap = {};
        menuItems.forEach(item => {
            menuItemMap[item.name] = item;
            menuItemIdMap[String(item._id)] = item;
        });

        const sectionData = {};

        // Process each order
        orders.forEach(order => {
            if (!order.items || !Array.isArray(order.items)) return;

            // Calculate order-level item total for discount distribution
            const orderFixedDiscount = Number(order.fixedDiscount?.amount) || 0;
            const orderManualDiscount = Number(order.discount) || 0;
            const orderTotalDiscount = orderFixedDiscount + orderManualDiscount;
            let orderItemTotal = 0;
            const orderSectionTotals = {};
            order.items.forEach(item => {
                if (!item.name) return;
                const itemQuantity = Number(item.quantity) || 0;
                const itemPrice = Number(item.price) || 0;
                const itemTotal = Number(item.itemTotal) || (itemPrice * itemQuantity);
                if (itemQuantity > 0) orderItemTotal += itemTotal;
            });

            order.items.forEach(item => {
                if (!item.name) return;

                const menuItemId = item.menuItem?._id || item.menuItemId || item.menuItem;
                const menuItem = (menuItemId && menuItemIdMap[String(menuItemId)]) || menuItemMap[item.name];
                
                // Get section info
                let sectionId = 'other';
                let sectionName = 'أخرى';

                if (menuItem && menuItem.category) {
                    const category = menuItem.category;
                    if (category.section) {
                        const section = category.section;
                        sectionId = section._id ? section._id.toString() : 'other';
                        sectionName = section.name || 'أخرى';
                    }
                } else if (item.section) {
                    sectionId = String(item.section?._id || item.section);
                }

                // Initialize section if not exists
                if (!sectionData[sectionId]) {
                    sectionData[sectionId] = {
                        sectionId,
                        sectionName,
                        products: {},
                        totalRevenue: 0,
                        totalQuantity: 0,
                        totalDiscount: 0,
                    };
                }

                // Calculate item total (variant-aware)
                const variant = item.variant || '';
                const key = `${menuItemId ? String(menuItemId) : item.name}|${variant}`;
                const variantText = variant && variant !== 'عادي' ? ` (${variant})` : '';
                const displayName = `${item.name}${variantText}`;
                const itemPrice = Number(item.price) || 0;
                const itemQuantity = Number(item.quantity) || 0;
                const itemTotal = Number(item.itemTotal) || (itemPrice * itemQuantity);

                // Initialize product if not exists (variant-aware key)
                if (!sectionData[sectionId].products[key]) {
                    sectionData[sectionId].products[key] = {
                        name: displayName,
                        quantity: 0,
                        revenue: 0
                    };
                }

                // Accumulate product data
                sectionData[sectionId].products[key].quantity += itemQuantity;
                sectionData[sectionId].products[key].revenue += itemTotal;
                sectionData[sectionId].totalRevenue += itemTotal;
                sectionData[sectionId].totalQuantity += itemQuantity;

                // Distribute order discount proportionally
                if (orderTotalDiscount > 0 && orderItemTotal > 0) {
                    const itemDiscount = Math.round((itemTotal / orderItemTotal) * orderTotalDiscount);
                    sectionData[sectionId].totalDiscount += itemDiscount;
                }
            });
        });

        // Convert to array and sort products within each section
        const result = Object.values(sectionData).map(section => ({
            sectionId: section.sectionId,
            sectionName: section.sectionName,
            totalRevenue: section.totalRevenue,
            totalQuantity: section.totalQuantity,
            totalDiscount: section.totalDiscount || 0,
            products: Object.values(section.products)
                .sort((a, b) => b.revenue - a.revenue)
                .slice(0, 10)  // Top 10 products per section
        })).sort((a, b) => b.totalRevenue - a.totalRevenue);

     
        return result;
    } catch (error) {
        console.error('❌ Error in getTopProductsBySection:', error);
        throw error;
    }
};

/**
 * Get sessions data by device type (PlayStation or Computer)
 * @param {ObjectId} organization - Organization ID
 * @param {Date} startDate - Start date
 * @param {Date} endDate - End date
 * @param {String} deviceType - Device type ('playstation' or 'computer')
 * @returns {Object} Sessions statistics for the device type
 */
const getSessionsDataByType = async (organization, startDate, endDate, deviceType) => {
    try {
        // Ensure organization is an ObjectId, not an object
        const organizationId = getOrganizationId(organization);
        // Filter by endTime for completed sessions — only consumed fields.
        const sessions = await Session.find({
            endTime: { $gte: startDate, $lte: endDate },
            deviceType,
            status: 'completed',
            totalCost: { $gt: 0 },
                organization: organizationId
            }).select('finalCost deviceType deviceName deviceNumber controllers controllersHistory startTime endTime').lean();

        const totalSessions = sessions.length;
        const totalRevenue = sessions.reduce((sum, s) => sum + (Number(s.finalCost) || 0), 0);
        
        // Calculate total duration using controllersHistory if available
        const totalDuration = sessions.reduce((sum, s) => {
            if (s.controllersHistory && Array.isArray(s.controllersHistory) && s.controllersHistory.length > 0) {
                let sessionDuration = 0;
                s.controllersHistory.forEach((period) => {
                    const periodStart = new Date(period.from).getTime();
                    const periodEnd = period.to ? new Date(period.to).getTime() : (s.endTime ? new Date(s.endTime).getTime() : Date.now());
                    sessionDuration += (periodEnd - periodStart);
                });
                return sum + sessionDuration;
            } else if (s.startTime && s.endTime) {
                return sum + (new Date(s.endTime) - new Date(s.startTime));
            }
            return sum;
        }, 0);
        
        const avgDuration = totalSessions > 0 ? (totalDuration / totalSessions / (1000 * 60 * 60)) : 0; // in hours
        const avgRevenue = totalSessions > 0 ? totalRevenue / totalSessions : 0;

        // Device usage statistics
        const deviceStats = {};
        sessions.forEach(session => {
            const deviceName = session.deviceName || session.deviceNumber;
            if (!deviceStats[deviceName]) {
                deviceStats[deviceName] = {
                    deviceName,
                    sessionsCount: 0,
                    revenue: 0,
                    totalDuration: 0
                };
            }
            deviceStats[deviceName].sessionsCount++;
            deviceStats[deviceName].revenue += Number(session.finalCost) || 0;
            
            // Calculate duration using controllersHistory if available
            if (session.controllersHistory && Array.isArray(session.controllersHistory) && session.controllersHistory.length > 0) {
                session.controllersHistory.forEach((period) => {
                    const periodStart = new Date(period.from).getTime();
                    const periodEnd = period.to ? new Date(period.to).getTime() : (session.endTime ? new Date(session.endTime).getTime() : Date.now());
                    deviceStats[deviceName].totalDuration += (periodEnd - periodStart);
                });
            } else if (session.startTime && session.endTime) {
                deviceStats[deviceName].totalDuration += (new Date(session.endTime) - new Date(session.startTime));
            }
        });

        // Calculate usage rate for each device
        const periodDuration = endDate - startDate; // in milliseconds
        const deviceUsage = Object.values(deviceStats)
            .map(device => ({
                ...device,
                usageRate: periodDuration > 0 ? ((device.totalDuration / periodDuration) * 100).toFixed(2) : 0
            }))
            .sort((a, b) => b.sessionsCount - a.sessionsCount);

        const result = {
            totalSessions,
            totalRevenue,
            avgDuration: avgDuration.toFixed(2),
            avgRevenue: avgRevenue.toFixed(2),
            deviceUsage
        };

        // Add controller distribution for PlayStation
        if (deviceType === 'playstation') {
            const controllerDistribution = {
                single: sessions.filter(s => s.controllers === 1).length,
                dual: sessions.filter(s => s.controllers === 2).length,
                triple: sessions.filter(s => s.controllers === 3).length,
                quad: sessions.filter(s => s.controllers === 4).length
            };
            result.controllerDistribution = controllerDistribution;
        }

        return result;
    } catch (error) {
        throw error;
    }
};

/**
 * Get peak hours data
 * @param {ObjectId} organization - Organization ID
 * @param {Date} startDate - Start date
 * @param {Date} endDate - End date
 * @returns {Object} Peak hours analysis
 */
const getPeakHoursData = async (organization, startDate, endDate, eligibleOrderIds = null) => {
    try {
        // Ensure organization is an ObjectId, not an object
        const organizationId = getOrganizationId(organization);
        const reportOrderIds = eligibleOrderIds || await getReportEligibleOrderIds(organizationId);
        
        // Get ALL orders (not just specific statuses) — only consumed fields.
        const orders = await Order.find({
            createdAt: { $gte: startDate, $lte: endDate },
            isDeleted: { $in: [false, null] },
            organization: organizationId,
            _id: { $in: reportOrderIds }
        }).select('finalAmount createdAt').lean();

        // Get completed sessions - filter by endTime
        const sessions = await Session.find({
            endTime: { $gte: startDate, $lte: endDate },
            status: 'completed',
            totalCost: { $gt: 0 },
            organization: organizationId
        }).select('finalCost createdAt endTime').lean();

        // ساعات الحائط بتوقيت المنشأة — الجلسة تُنسب لساعة نهايتها (نفس حقل الفلترة)
        const { wallHourInTz, orgTzById } = await import('../utils/tzDay.js');
        const peakTz = await orgTzById(organizationId).catch(() => 'Africa/Cairo');

        // Initialize hourly data (24 hours)
        const hourlyData = Array.from({ length: 24 }, (_, i) => ({
            hour: i,
            sales: 0,
            sessions: 0,
            revenue: 0
        }));

        // Process orders
        orders.forEach(order => {
            const hour = wallHourInTz(order.createdAt, peakTz);
            hourlyData[hour].sales++;
            hourlyData[hour].revenue += Number(order.finalAmount) || 0;
        });

        // Process sessions
        sessions.forEach(session => {
            const hour = wallHourInTz(session.endTime || session.createdAt, peakTz);
            hourlyData[hour].sessions++;
            hourlyData[hour].revenue += Number(session.finalCost) || 0;
        });

        // Find top 3 peak hours based on revenue
        const peakHours = [...hourlyData]
            .sort((a, b) => b.revenue - a.revenue)
            .slice(0, 3)
            .map(h => h.hour);

        return {
            hourlyData,
            peakHours
        };
    } catch (error) {
        console.error('❌ Error in getPeakHoursData:', error);
        throw error;
    }
};

/**
 * Get staff performance data
 * @param {ObjectId} organization - Organization ID
 * @param {Date} startDate - Start date
 * @param {Date} endDate - End date
 * @returns {Array} Staff performance statistics
 */
const getStaffPerformanceData = async (organization, startDate, endDate, eligibleOrderIds = null) => {
    try {
        // Ensure organization is an ObjectId, not an object
        const organizationId = getOrganizationId(organization);
        const reportOrderIds = eligibleOrderIds || await getReportEligibleOrderIds(organizationId);
        
        // Get ALL orders (not just delivered) — only consumed fields.
        const orders = await Order.find({
            createdAt: { $gte: startDate, $lte: endDate },
            isDeleted: { $in: [false, null] },
            organization: organizationId,
            _id: { $in: reportOrderIds }
        }).select('finalAmount createdBy').populate('createdBy', 'name').lean();

        // Get completed sessions - filter by endTime
        const sessions = await Session.find({
            endTime: { $gte: startDate, $lte: endDate },
            status: 'completed',
            totalCost: { $gt: 0 },
            organization: organizationId
        }).select('finalCost createdBy').populate('createdBy', 'name').lean();


        const staffStats = {};

        // Process orders
        orders.forEach(order => {
            if (!order.createdBy) return;

            const staffId = order.createdBy._id.toString();
            if (!staffStats[staffId]) {
                staffStats[staffId] = {
                    staffId,
                    staffName: order.createdBy.name,
                    ordersCount: 0,
                    sessionsCount: 0,
                    totalRevenue: 0
                };
            }

            staffStats[staffId].ordersCount++;
            staffStats[staffId].totalRevenue += Number(order.finalAmount) || 0;
        });

        // Process sessions
        sessions.forEach(session => {
            if (!session.createdBy) return;

            const staffId = session.createdBy._id.toString();
            if (!staffStats[staffId]) {
                staffStats[staffId] = {
                    staffId,
                    staffName: session.createdBy.name,
                    ordersCount: 0,
                    sessionsCount: 0,
                    totalRevenue: 0
                };
            }

            staffStats[staffId].sessionsCount++;
            staffStats[staffId].totalRevenue += Number(session.finalCost) || 0;
        });

        // Calculate average transaction value (orders + sessions) and sort by total revenue
        const result = Object.values(staffStats)
            .map(staff => ({
                ...staff,
                avgOrderValue: (staff.ordersCount + staff.sessionsCount) > 0 ? (staff.totalRevenue / (staff.ordersCount + staff.sessionsCount)).toFixed(2) : 0
            }))
            .sort((a, b) => b.totalRevenue - a.totalRevenue);


        return result;
    } catch (error) {
        console.error('❌ Error in getStaffPerformanceData:', error);
        throw error;
    }
};

/**
 * Calculate comparison between current and previous period
 * @param {Object} currentData - Current period data
 * @param {Object} previousData - Previous period data
 * @returns {Object} Comparison metrics
 */
const calculateComparison = (currentData, previousData) => {
    try {
        const comparison = {};

        // Helper function to calculate change
        const calculateChange = (current, previous) => {
            if (!previous || previous === 0) {
                return {
                    change: current,
                    changePercent: current > 0 ? 100 : 0
                };
            }
            const change = current - previous;
            const changePercent = ((change / previous) * 100).toFixed(2);
            return {
                change: change.toFixed(2),
                changePercent: parseFloat(changePercent)
            };
        };

        // Compare revenue
        if (currentData.totalRevenue !== undefined && previousData.totalRevenue !== undefined) {
            comparison.revenue = {
                current: currentData.totalRevenue,
                previous: previousData.totalRevenue,
                ...calculateChange(currentData.totalRevenue, previousData.totalRevenue)
            };
        }

        // Compare orders
        if (currentData.totalOrders !== undefined && previousData.totalOrders !== undefined) {
            comparison.orders = {
                current: currentData.totalOrders,
                previous: previousData.totalOrders,
                ...calculateChange(currentData.totalOrders, previousData.totalOrders)
            };
        }

        // Compare sessions
        if (currentData.totalSessions !== undefined && previousData.totalSessions !== undefined) {
            comparison.sessions = {
                current: currentData.totalSessions,
                previous: previousData.totalSessions,
                ...calculateChange(currentData.totalSessions, previousData.totalSessions)
            };
        }

        // Compare average order value
        if (currentData.avgOrderValue !== undefined && previousData.avgOrderValue !== undefined) {
            comparison.avgOrderValue = {
                current: currentData.avgOrderValue,
                previous: previousData.avgOrderValue,
                ...calculateChange(currentData.avgOrderValue, previousData.avgOrderValue)
            };
        }

        return comparison;
    } catch (error) {
        throw error;
    }
};
