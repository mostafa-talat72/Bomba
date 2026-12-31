import React from "react";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Document, Page, Text, View, StyleSheet, Font, renderToBuffer } from "@react-pdf/renderer";
import ExcelJS from "exceljs";
import { getCurrencySymbol } from "../utils/localeHelper.js";

/**
 * خدمة تصدير التقارير (PDF / Excel) — شكل موحّد لصفحتي التقارير وتقرير الاستهلاك:
 * A4 عربي RTL بخط Tajawal المحلي، رأس داكن، بطاقات ملخص، جداول متوسطة الخلايا،
 * ترقيم صفحات في PDF، وورقة Excel احترافية لكل قسم مع فلتر وتثبيت رأس وطباعة A4.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const FONT_DIR = path.join(here, "..", "assets", "fonts");

let fontsRegistered = false;
function ensureFonts() {
    if (fontsRegistered) return;
    Font.register({
        family: "Tajawal",
        fonts: [
            { src: path.join(FONT_DIR, "Tajawal-Regular.ttf"), fontWeight: "normal" },
            { src: path.join(FONT_DIR, "Tajawal-Bold.ttf"), fontWeight: "bold" },
        ],
    });
    fontsRegistered = true;
}

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const PAD_X = 28;
const PAD_TOP = 26;
const PAD_BOTTOM = 34;
const CONTENT_W = PAGE_W - PAD_X * 2;
const CONTENT_H = PAGE_H - PAD_TOP - PAD_BOTTOM;

// ارتفاعات ثابتة لضمان عدم انقسام الجداول بين الصفحات.
const SECTION_TITLE_H = 24;
const NOTE_H = 12;
const TABLE_HEAD_H = 22;
const ROW_H = 21;
const TOTAL_ROW_H = 22;
const CARD_H = 50;
const CARD_GAP = 6;

const pdfStyles = StyleSheet.create({
    page: {
        paddingTop: PAD_TOP,
        paddingBottom: PAD_BOTTOM,
        paddingHorizontal: PAD_X,
        fontFamily: "Tajawal",
        fontSize: 9.5,
        color: "#111827",
        backgroundColor: "#ffffff",
    },
    title: { fontSize: 22, textAlign: "right", direction: "rtl", fontWeight: "bold", color: "#0f172a" },
    org: { fontSize: 12, textAlign: "right", direction: "rtl", color: "#374151", marginTop: 2 },
    metaRow: { flexDirection: "row-reverse", justifyContent: "space-between", marginTop: 5 },
    metaText: { fontSize: 8.5, color: "#4b5563", direction: "rtl", textAlign: "right" },
    divider: { height: 1.2, backgroundColor: "#111827", marginTop: 6, marginBottom: 10 },
    summaryGrid: { flexDirection: "row-reverse", flexWrap: "wrap", gap: CARD_GAP, marginBottom: 4 },
    card: {
        height: CARD_H,
        paddingVertical: 6,
        paddingHorizontal: 6,
        backgroundColor: "#f8fafc",
        borderWidth: 0.6,
        borderColor: "#cbd5e1",
        borderRadius: 3,
        alignItems: "center",
        justifyContent: "center",
    },
    cardLabel: { fontSize: 8, color: "#64748b", direction: "rtl", textAlign: "center" },
    cardValue: { fontSize: 12, fontWeight: "bold", color: "#0f172a", direction: "rtl", textAlign: "center", marginTop: 2 },
    cardSub: { fontSize: 7, color: "#64748b", direction: "rtl", textAlign: "center", marginTop: 1 },
    sectionTitle: {
        height: SECTION_TITLE_H,
        backgroundColor: "#111827",
        color: "#ffffff",
        fontSize: 11,
        fontWeight: "bold",
        direction: "rtl",
        textAlign: "center",
        paddingVertical: 4,
        paddingHorizontal: 8,
        marginTop: 6,
    },
    note: { fontSize: 8, color: "#4b5563", direction: "rtl", textAlign: "right", height: NOTE_H, paddingTop: 2 },
    tableHead: { flexDirection: "row-reverse", backgroundColor: "#1d4ed8", height: TABLE_HEAD_H },
    th: { color: "#ffffff", fontWeight: "bold", fontSize: 9, textAlign: "center", direction: "rtl", paddingVertical: 5, paddingHorizontal: 2 },
    row: {
        flexDirection: "row-reverse",
        height: ROW_H,
        borderBottomWidth: 0.4,
        borderBottomColor: "#dbe4f0",
        alignItems: "center",
    },
    td: { fontSize: 8.8, direction: "rtl", textAlign: "center", paddingHorizontal: 2 },
    totalRow: {
        flexDirection: "row-reverse",
        height: TOTAL_ROW_H,
        backgroundColor: "#dbeafe",
        borderTopWidth: 0.8,
        borderTopColor: "#1e3a8a",
        alignItems: "center",
    },
    totalTd: { fontSize: 9, fontWeight: "bold", direction: "rtl", textAlign: "center", paddingHorizontal: 2, color: "#0f172a" },
    footer: {
        position: "absolute",
        bottom: 14,
        left: 0,
        right: 0,
        textAlign: "center",
        direction: "rtl",
        fontSize: 8,
        color: "#6b7280",
    },
});

// ---------- أدوات تنسيق ----------

const nf0 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const nf2 = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function num(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
}

function toFloat(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
}

function clip(value, max) {
    const text = String(value ?? "").replace(/\s+/g, " ").trim();
    const chars = Array.from(text);
    return chars.length > max ? `${chars.slice(0, Math.max(1, max - 1)).join("")}…` : text;
}

function cleanText(value, fallback = "—") {
    const text = String(value ?? "").replace(/\s+/g, " ").trim();
    return text || fallback;
}

function formatDateTime(value, timezone) {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return "—";
    try {
        // إزالة علامات الاتجاه المخفية حتى تظهر الأرقام والتواريخ بترتيبها الصحيح (يوم/شهر/سنة).
        return new Intl.DateTimeFormat("ar-EG-u-nu-latn", {
            timeZone: timezone || "Africa/Cairo",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            hour12: true,
        })
            .format(date)
            .replace(/[\u200e\u200f\u061c]/g, "");
    } catch {
        return date.toISOString().slice(0, 16).replace("T", " ");
    }
}

function formatDurationHours(hours) {
    const total = Math.max(0, num(hours));
    const h = Math.floor(total);
    const m = Math.round((total - h) * 60);
    if (h > 0 && m > 0) return `${h} س ${m} د`;
    if (h > 0) return `${h} س`;
    return `${m} د`;
}

function createExportContext({ organizationName, currency, timezone, startDate, endDate, title }) {
    const symbol = getCurrencySymbol(currency || "EGP", "ar");
    const start = startDate instanceof Date ? startDate : new Date(startDate);
    const end = endDate instanceof Date ? endDate : new Date(endDate);
    const periodLabel = `الفترة: من ${formatDateTime(start, timezone)} إلى ${formatDateTime(end, timezone)}`;
    const dateLabel = formatDateTime(new Date(), timezone);
    return {
        organizationName: organizationName || "",
        currency: currency || "EGP",
        symbol,
        timezone: timezone || "Africa/Cairo",
        title,
        startDate: start,
        endDate: end,
        periodLabel,
        dateLabel,
        fmtInt: (v) => nf0.format(Math.round(num(v))),
        fmtMoney: (v) => `${nf2.format(num(v))} ${symbol}`,
        fmtPercent: (v) => `${num(v).toFixed(2)}%`,
        fmtDuration: formatDurationHours,
    };
}

const REPORT_TITLES = {
    sales: "تقرير المبيعات",
    sessions: "تقرير الجلسات",
    financial: "التقرير المالي",
    inventory: "تقرير المخزون",
    peakHours: "تقرير ساعات الذروة",
    staffPerformance: "تقرير أداء الموظفين",
    all: "التقرير الشامل",
    consumption: "تقرير الاستهلاك",
};

function comparisonSub(ctx, comparison) {
    if (!comparison) return "";
    const pct = num(comparison.changePercent);
    const sign = pct > 0 ? "+" : "";
    return `مقابل الفترة السابقة: ${sign}${pct.toFixed(2)}%`;
}

// ---------- نماذج التقارير ----------

function section(title, columns, rows, options = {}) {
    return {
        title,
        columns,
        rows: Array.isArray(rows) ? rows : [],
        totalRow: options.totalRow || null,
        notes: Array.isArray(options.notes) ? options.notes.filter(Boolean) : [],
    };
}

const COL_TYPES = {
    TEXT: "text",
    INT: "int",
    MONEY: "money",
    PERCENT: "percent",
    HOURS: "hours",
    DURATION: "duration",
};

export function buildSalesModel(data = {}, ctx) {
    const revenue = data.revenueByType || {};
    const comparison = data.comparison || {};
    const totalRevenue = num(data.totalRevenue);
    const ps = num(revenue.playstation);
    const pc = num(revenue.computer);
    const cafe = num(revenue.cafe);

    const summary = [
        { label: "إجمالي الإيرادات", value: ctx.fmtMoney(totalRevenue), sub: comparisonSub(ctx, comparison.revenue) },
        { label: "عدد الطلبات", value: ctx.fmtInt(data.totalOrders), sub: comparisonSub(ctx, comparison.orders) },
        { label: "عدد الجلسات", value: ctx.fmtInt(data.totalSessions), sub: comparisonSub(ctx, comparison.sessions) },
        { label: "متوسط المعاملة", value: ctx.fmtMoney(data.avgOrderValue), sub: comparisonSub(ctx, comparison.avgOrderValue) },
        { label: "البلايستيشن", value: ctx.fmtMoney(ps) },
        { label: "الكمبيوتر", value: ctx.fmtMoney(pc) },
        { label: "مبيعات الكافيه", value: ctx.fmtMoney(cafe) },
        { label: "إجمالي الخصومات", value: ctx.fmtMoney(data.discounts?.totalDiscounts) },
    ];

    const sections = [
        section(
            "توزيع الإيرادات",
            [
                { label: "البند", weight: 2, type: COL_TYPES.TEXT },
                { label: "الإيراد", weight: 1.4, type: COL_TYPES.MONEY },
                { label: "النسبة", weight: 0.9, type: COL_TYPES.PERCENT },
            ],
            [
                ["البلايستيشن", ps, totalRevenue > 0 ? (ps / totalRevenue) * 100 : 0],
                ["الكمبيوتر", pc, totalRevenue > 0 ? (pc / totalRevenue) * 100 : 0],
                ["مبيعات الكافيه", cafe, totalRevenue > 0 ? (cafe / totalRevenue) * 100 : 0],
            ],
            {
                totalRow: ["الإجمالي", totalRevenue, totalRevenue > 0 ? 100 : 0],
            }
        ),
    ];

    (data.topProductsBySection || []).forEach((group) => {
        const products = Array.isArray(group?.products) ? group.products : [];
        if (!products.length) return;
        const discount = num(group.totalDiscount);
        sections.push(
            section(
                `المنتجات الأكثر مبيعًا — ${cleanText(group.sectionName, "بدون قسم")}`,
                [
                    { label: "المنتج", weight: 2.6, type: COL_TYPES.TEXT },
                    { label: "الكمية", weight: 0.9, type: COL_TYPES.INT },
                    { label: "الإيراد", weight: 1.4, type: COL_TYPES.MONEY },
                ],
                products.map((p) => [cleanText(p.name), num(p.quantity), num(p.revenue)]),
                {
                    totalRow: ["إجمالي القسم", num(group.totalQuantity), num(group.totalRevenue)],
                    notes: discount > 0
                        ? [`خصم القسم: -${ctx.fmtMoney(discount)} — الصافي: ${ctx.fmtMoney(num(group.totalRevenue) - discount)}`]
                        : [],
                }
            )
        );
    });

    const hourly = Array.isArray(data.peakHours?.hourlyData) ? data.peakHours.hourlyData : [];
    if (hourly.length) {
        const peaks = new Set((data.peakHours?.peakHours || []).map((h) => Number(h)));
        sections.push(
            section(
                "ساعات الذروة",
                [
                    { label: "الساعة", weight: 0.8, type: COL_TYPES.TEXT },
                    { label: "الطلبات", weight: 0.9, type: COL_TYPES.INT },
                    { label: "الجلسات", weight: 0.9, type: COL_TYPES.INT },
                    { label: "الإيراد", weight: 1.4, type: COL_TYPES.MONEY },
                ],
                hourly.map((h) => [
                    `${num(h.hour)}:00${peaks.has(Number(h.hour)) ? " ★" : ""}`,
                    num(h.sales),
                    num(h.sessions),
                    num(h.revenue),
                ]),
                {
                    totalRow: [
                        "الإجمالي",
                        hourly.reduce((s, h) => s + num(h.sales), 0),
                        hourly.reduce((s, h) => s + num(h.sessions), 0),
                        hourly.reduce((s, h) => s + num(h.revenue), 0),
                    ],
                    notes: peaks.size
                        ? [`أكثر الساعات ازدحامًا: ${[...peaks].sort((a, b) => a - b).map((h) => `${h}:00`).join("، ")}`]
                        : [],
                }
            )
        );
    }

    const staff = Array.isArray(data.staffPerformance) ? data.staffPerformance : [];
    if (staff.length) {
        sections.push(
            section(
                "أداء الموظفين",
                [
                    { label: "الموظف", weight: 2, type: COL_TYPES.TEXT },
                    { label: "الطلبات", weight: 0.8, type: COL_TYPES.INT },
                    { label: "الجلسات", weight: 0.8, type: COL_TYPES.INT },
                    { label: "الإيراد", weight: 1.3, type: COL_TYPES.MONEY },
                    { label: "المتوسط", weight: 1.1, type: COL_TYPES.MONEY },
                ],
                staff.map((s) => [
                    cleanText(s.staffName),
                    num(s.ordersCount),
                    num(s.sessionsCount),
                    num(s.totalRevenue),
                    num(s.avgOrderValue),
                ]),
                {
                    totalRow: [
                        "الإجمالي",
                        staff.reduce((s, x) => s + num(x.ordersCount), 0),
                        staff.reduce((s, x) => s + num(x.sessionsCount), 0),
                        staff.reduce((s, x) => s + num(x.totalRevenue), 0),
                        null,
                    ],
                }
            )
        );
    }

    return {
        title: ctx.title || REPORT_TITLES.sales,
        summary,
        sections,
    };
}

export function buildSessionsModel(data = {}, ctx) {
    const ps = data.playstation || null;
    const pc = data.computer || null;
    const totalSessions = num(ps?.totalSessions) + num(pc?.totalSessions);
    const totalRevenue = num(ps?.totalRevenue) + num(pc?.totalRevenue);
    const avgPsDuration = toFloat(ps?.avgDuration);
    const avgPcDuration = toFloat(pc?.avgDuration);

    const summary = [
        { label: "إجمالي الجلسات", value: ctx.fmtInt(totalSessions) },
        { label: "إجمالي الإيرادات", value: ctx.fmtMoney(totalRevenue) },
        { label: "بلايستيشن", value: ctx.fmtMoney(ps?.totalRevenue), sub: `${ctx.fmtInt(ps?.totalSessions)} جلسة` },
        { label: "كمبيوتر", value: ctx.fmtMoney(pc?.totalRevenue), sub: `${ctx.fmtInt(pc?.totalSessions)} جلسة` },
    ];

    const sections = [];

    if (ps) {
        sections.push(
            section(
                "ملخص جلسات البلايستيشن",
                [
                    { label: "المؤشر", weight: 2, type: COL_TYPES.TEXT },
                    { label: "القيمة", weight: 1.6, type: COL_TYPES.TEXT },
                ],
                [
                    ["إجمالي الجلسات", ctx.fmtInt(ps.totalSessions)],
                    ["إجمالي الإيرادات", ctx.fmtMoney(ps.totalRevenue)],
                    ["متوسط المدة", `${ctx.fmtDuration(avgPsDuration)} (${avgPsDuration.toFixed(2)} ساعة)`],
                    ["متوسط إيراد الجلسة", ctx.fmtMoney(ps.avgRevenue)],
                ]
            )
        );

        const dist = ps.controllerDistribution || {};
        sections.push(
            section(
                "توزيع عدد الدراعات",
                [
                    { label: "الفئة", weight: 2, type: COL_TYPES.TEXT },
                    { label: "عدد الجلسات", weight: 1.2, type: COL_TYPES.INT },
                ],
                [
                    ["دراع واحد / دراعان", num(dist.single)],
                    ["ثلاثة دراعات", num(dist.triple)],
                    ["أربعة دراعات", num(dist.quad)],
                ],
                {
                    totalRow: ["الإجمالي", num(dist.single) + num(dist.triple) + num(dist.quad)],
                }
            )
        );

        const devices = Array.isArray(ps.deviceUsage) ? ps.deviceUsage : [];
        if (devices.length) {
            sections.push(
                section(
                    "استخدام أجهزة البلايستيشن",
                    [
                        { label: "الجهاز", weight: 2.2, type: COL_TYPES.TEXT },
                        { label: "الجلسات", weight: 0.9, type: COL_TYPES.INT },
                        { label: "الإيراد", weight: 1.4, type: COL_TYPES.MONEY },
                        { label: "معدل الاستخدام", weight: 1.1, type: COL_TYPES.PERCENT },
                    ],
                    devices.map((d) => [
                        cleanText(d.deviceName),
                        num(d.sessionsCount),
                        num(d.revenue),
                        toFloat(d.usageRate),
                    ]),
                    {
                        totalRow: [
                            "الإجمالي",
                            devices.reduce((s, x) => s + num(x.sessionsCount), 0),
                            devices.reduce((s, x) => s + num(x.revenue), 0),
                            null,
                        ],
                    }
                )
            );
        }
    }

    if (pc) {
        sections.push(
            section(
                "ملخص جلسات الكمبيوتر",
                [
                    { label: "المؤشر", weight: 2, type: COL_TYPES.TEXT },
                    { label: "القيمة", weight: 1.6, type: COL_TYPES.TEXT },
                ],
                [
                    ["إجمالي الجلسات", ctx.fmtInt(pc.totalSessions)],
                    ["إجمالي الإيرادات", ctx.fmtMoney(pc.totalRevenue)],
                    ["متوسط المدة", `${ctx.fmtDuration(avgPcDuration)} (${avgPcDuration.toFixed(2)} ساعة)`],
                    ["متوسط إيراد الجلسة", ctx.fmtMoney(pc.avgRevenue)],
                ]
            )
        );

        const devices = Array.isArray(pc.deviceUsage) ? pc.deviceUsage : [];
        if (devices.length) {
            sections.push(
                section(
                    "استخدام أجهزة الكمبيوتر",
                    [
                        { label: "الجهاز", weight: 2.2, type: COL_TYPES.TEXT },
                        { label: "الجلسات", weight: 0.9, type: COL_TYPES.INT },
                        { label: "الإيراد", weight: 1.4, type: COL_TYPES.MONEY },
                        { label: "معدل الاستخدام", weight: 1.1, type: COL_TYPES.PERCENT },
                    ],
                    devices.map((d) => [
                        cleanText(d.deviceName),
                        num(d.sessionsCount),
                        num(d.revenue),
                        toFloat(d.usageRate),
                    ]),
                    {
                        totalRow: [
                            "الإجمالي",
                            devices.reduce((s, x) => s + num(x.sessionsCount), 0),
                            devices.reduce((s, x) => s + num(x.revenue), 0),
                            null,
                        ],
                    }
                )
            );
        }
    }

    return {
        title: ctx.title || REPORT_TITLES.sessions,
        summary,
        sections,
    };
}

const PAYMENT_LABELS = {
    cash: "نقدي",
    card: "بطاقة",
    transfer: "تحويل",
    e_wallet: "محفظة إلكترونية",
    other: "أخرى",
};

const DRAWER_LABELS = {
    cashier: "الكاشير",
    hall: "الصالة",
    takeaway: "التيك أواي",
    delivery: "الدليفري",
    safe: "الخزينة",
};

function paymentsSections(payments, ctx) {
    const sections = [];
    if (!payments) return sections;
    const methods = payments.methods || {};
    const methodRows = ["cash", "card", "transfer", "e_wallet", "other"]
        .map((key) => [PAYMENT_LABELS[key], num(methods[key]?.total), num(methods[key]?.count)])
        .filter((row) => row[1] !== 0 || row[2] !== 0);
    if (methodRows.length) {
        const total = methodRows.reduce((s, r) => s + r[1], 0);
        const count = methodRows.reduce((s, r) => s + r[2], 0);
        sections.push(
            section(
                "المدفوعات حسب النوع",
                [
                    { label: "النوع", weight: 2, type: COL_TYPES.TEXT },
                    { label: "الإجمالي", weight: 1.4, type: COL_TYPES.MONEY },
                    { label: "العدد", weight: 0.9, type: COL_TYPES.INT },
                ],
                methodRows,
                { totalRow: ["الإجمالي", total, count] }
            )
        );
    }
    const drawers = payments.drawers || {};
    const drawerRows = ["cashier", "hall", "takeaway", "delivery", "safe"]
        .map((key) => [DRAWER_LABELS[key], num(drawers[key]?.total), num(drawers[key]?.count)])
        .filter((row) => row[1] !== 0 || row[2] !== 0);
    if (drawerRows.length) {
        const total = drawerRows.reduce((s, r) => s + r[1], 0);
        const count = drawerRows.reduce((s, r) => s + r[2], 0);
        sections.push(
            section(
                "المدفوعات حسب الدرج",
                [
                    { label: "الدرج", weight: 2, type: COL_TYPES.TEXT },
                    { label: "الإجمالي", weight: 1.4, type: COL_TYPES.MONEY },
                    { label: "العدد", weight: 0.9, type: COL_TYPES.INT },
                ],
                drawerRows,
                { totalRow: ["الإجمالي", total, count] }
            )
        );
    }
    const delivery = payments.deliveryFees;
    if (delivery && (num(delivery.total) > 0 || num(delivery.count) > 0)) {
        sections.push(
            section(
                "رسوم التوصيل",
                [
                    { label: "البند", weight: 2, type: COL_TYPES.TEXT },
                    { label: "الإجمالي", weight: 1.4, type: COL_TYPES.MONEY },
                    { label: "عدد الفواتير", weight: 0.9, type: COL_TYPES.INT },
                ],
                [["رسوم التوصيل", num(delivery.total), num(delivery.count)]]
            )
        );
    }
    return sections;
}

export function buildFinancialModel(data = {}, ctx, payments = null) {
    const comparison = data.comparison || {};
    const summary = [
        { label: "إجمالي المبيعات", value: ctx.fmtMoney(data.totalRevenue) },
        { label: "المحصّل", value: ctx.fmtMoney(data.totalPaid), sub: comparisonSub(ctx, { changePercent: comparison.revenueGrowth }) },
        { label: "إجمالي التكاليف", value: ctx.fmtMoney(data.totalCosts) },
        { label: "صافي الربح", value: ctx.fmtMoney(data.netProfit) },
        { label: "هامش الربح", value: ctx.fmtPercent(data.profitMargin) },
        { label: "تكاليف غير مسددة", value: ctx.fmtMoney(data.pendingCosts) },
    ];

    const sections = [
        section(
            "الملخص المالي",
            [
                { label: "المؤشر", weight: 2.2, type: COL_TYPES.TEXT },
                { label: "القيمة", weight: 1.5, type: COL_TYPES.TEXT },
            ],
            [
                ["إجمالي المبيعات", ctx.fmtMoney(data.totalRevenue)],
                ["المبلغ المحصّل", ctx.fmtMoney(data.totalPaid)],
                ["إجمالي التكاليف", ctx.fmtMoney(data.totalCosts)],
                ["تكاليف غير مسددة", ctx.fmtMoney(data.pendingCosts)],
                ["صافي الربح", ctx.fmtMoney(data.netProfit)],
                ["هامش الربح", ctx.fmtPercent(data.profitMargin)],
                ["نمو الإيراد", ctx.fmtPercent(comparison.revenueGrowth)],
            ]
        ),
    ];

    const costs = Array.isArray(data.costsByCategory) ? data.costsByCategory : [];
    if (costs.length) {
        sections.push(
            section(
                "التكاليف حسب الفئة",
                [
                    { label: "الفئة", weight: 2, type: COL_TYPES.TEXT },
                    { label: "الإجمالي", weight: 1.3, type: COL_TYPES.MONEY },
                    { label: "المدفوع", weight: 1.3, type: COL_TYPES.MONEY },
                    { label: "النسبة", weight: 0.9, type: COL_TYPES.PERCENT },
                ],
                costs.map((c) => [
                    cleanText(c.category),
                    num(c.amount),
                    num(c.paidAmount),
                    toFloat(c.percentage),
                ]),
                {
                    totalRow: [
                        "الإجمالي",
                        costs.reduce((s, c) => s + num(c.amount), 0),
                        costs.reduce((s, c) => s + num(c.paidAmount), 0),
                        costs.length ? 100 : 0,
                    ],
                }
            )
        );
    }

    sections.push(...paymentsSections(payments, ctx));
    if (payments && (num(payments.outstanding) > 0 || num(payments.discounts?.totalDiscounts) > 0)) {
        sections.push(
            section(
                "تسويات المدفوعات",
                [
                    { label: "البند", weight: 2, type: COL_TYPES.TEXT },
                    { label: "القيمة", weight: 1.4, type: COL_TYPES.MONEY },
                ],
                [
                    ["الخصومات", num(payments.discounts?.totalDiscounts)],
                    ["المستحق على العملاء", num(payments.outstanding)],
                ]
            )
        );
    }

    return {
        title: ctx.title || REPORT_TITLES.financial,
        summary,
        sections,
    };
}

export function buildInventoryModel(data = {}, ctx) {
    const items = Array.isArray(data.items) ? [...data.items] : [];
    items.sort((a, b) => num(b.currentStock) * num(b.price) - num(a.currentStock) * num(a.price));

    const summary = [
        { label: "عدد الأصناف", value: ctx.fmtInt(data.totalItems) },
        { label: "إجمالي الكميات", value: ctx.fmtInt(data.totalQuantity) },
        { label: "قيمة المخزون", value: ctx.fmtMoney(data.totalValue) },
        { label: "أصناف منخفضة", value: ctx.fmtInt(data.lowStockItems) },
    ];

    const sections = [];
    if (items.length) {
        sections.push(
            section(
                "تفاصيل المخزون",
                [
                    { label: "الصنف", weight: 2, type: COL_TYPES.TEXT },
                    { label: "الفئة", weight: 1.2, type: COL_TYPES.TEXT },
                    { label: "المخزون", weight: 0.8, type: COL_TYPES.INT },
                    { label: "الحد الأدنى", weight: 1.05, type: COL_TYPES.INT },
                    { label: "السعر", weight: 0.95, type: COL_TYPES.MONEY },
                    { label: "القيمة", weight: 1.15, type: COL_TYPES.MONEY },
                    { label: "الحالة", weight: 0.8, type: COL_TYPES.TEXT },
                ],
                items.map((item) => {
                    const stock = num(item.currentStock);
                    const min = num(item.minStock);
                    return [
                        cleanText(item.name),
                        cleanText(item.category),
                        stock,
                        min,
                        num(item.price),
                        stock * num(item.price),
                        stock <= min ? (stock <= 0 ? "نافد" : "منخفض") : "طبيعي",
                    ];
                }),
                {
                    totalRow: [
                        "الإجمالي",
                        "",
                        items.reduce((s, i) => s + num(i.currentStock), 0),
                        "",
                        "",
                        items.reduce((s, i) => s + num(i.currentStock) * num(i.price), 0),
                        "",
                    ],
                }
            )
        );
    }

    return {
        title: ctx.title || REPORT_TITLES.inventory,
        summary,
        sections,
    };
}

export function buildPeakHoursModel(data = {}, ctx) {
    const hourly = Array.isArray(data.hourlyData) ? data.hourlyData : [];
    const peaks = new Set((data.peakHours || []).map((h) => Number(h)));
    const summary = [
        { label: "إجمالي الطلبات", value: ctx.fmtInt(hourly.reduce((s, h) => s + num(h.sales), 0)) },
        { label: "إجمالي الجلسات", value: ctx.fmtInt(hourly.reduce((s, h) => s + num(h.sessions), 0)) },
        { label: "إجمالي الإيراد", value: ctx.fmtMoney(hourly.reduce((s, h) => s + num(h.revenue), 0)) },
        { label: "ساعات الذروة", value: [...peaks].sort((a, b) => a - b).map((h) => `${h}:00`).join("، ") || "—" },
    ];
    return {
        title: ctx.title || REPORT_TITLES.peakHours,
        summary,
        sections: hourly.length
            ? [
                  section(
                      "توزيع الساعات",
                      [
                          { label: "الساعة", weight: 0.8, type: COL_TYPES.TEXT },
                          { label: "الطلبات", weight: 0.9, type: COL_TYPES.INT },
                          { label: "الجلسات", weight: 0.9, type: COL_TYPES.INT },
                          { label: "الإيراد", weight: 1.4, type: COL_TYPES.MONEY },
                      ],
                      hourly.map((h) => [
                          `${num(h.hour)}:00${peaks.has(Number(h.hour)) ? " ★" : ""}`,
                          num(h.sales),
                          num(h.sessions),
                          num(h.revenue),
                      ]),
                      {
                          totalRow: [
                              "الإجمالي",
                              hourly.reduce((s, h) => s + num(h.sales), 0),
                              hourly.reduce((s, h) => s + num(h.sessions), 0),
                              hourly.reduce((s, h) => s + num(h.revenue), 0),
                          ],
                      }
                  ),
              ]
            : [],
    };
}

export function buildStaffModel(data = [], ctx) {
    const staff = Array.isArray(data) ? data : [];
    return {
        title: ctx.title || REPORT_TITLES.staffPerformance,
        summary: [
            { label: "عدد الموظفين", value: ctx.fmtInt(staff.length) },
            { label: "إجمالي الطلبات", value: ctx.fmtInt(staff.reduce((s, x) => s + num(x.ordersCount), 0)) },
            { label: "إجمالي الجلسات", value: ctx.fmtInt(staff.reduce((s, x) => s + num(x.sessionsCount), 0)) },
            { label: "إجمالي الإيراد", value: ctx.fmtMoney(staff.reduce((s, x) => s + num(x.totalRevenue), 0)) },
        ],
        sections: staff.length
            ? [
                  section(
                      "أداء الموظفين",
                      [
                          { label: "الموظف", weight: 2, type: COL_TYPES.TEXT },
                          { label: "الطلبات", weight: 0.8, type: COL_TYPES.INT },
                          { label: "الجلسات", weight: 0.8, type: COL_TYPES.INT },
                          { label: "الإيراد", weight: 1.3, type: COL_TYPES.MONEY },
                          { label: "المتوسط", weight: 1.1, type: COL_TYPES.MONEY },
                      ],
                      staff.map((s) => [
                          cleanText(s.staffName),
                          num(s.ordersCount),
                          num(s.sessionsCount),
                          num(s.totalRevenue),
                          num(s.avgOrderValue),
                      ])
                  ),
              ]
            : [],
    };
}

const CONSUMPTION_LABELS = {
    __PLAYSTATION__: "البلايستيشن",
    __COMPUTER__: "الكمبيوتر",
    __OTHER__: "أخرى",
};

export function buildConsumptionModel(payload = {}, ctx, payments = null) {
    const sectionsData = payload.data || {};
    const discounts = payload.discounts || {};
    const sectionDiscounts = payload.sectionDiscounts || {};

    const entries = Object.entries(sectionsData).filter(([, rows]) => Array.isArray(rows) && rows.length);
    const gross = entries.reduce(
        (sum, [, rows]) => sum + rows.reduce((s, r) => s + num(r.total), 0),
        0
    );
    const totalDiscount = num(discounts.totalDiscounts);
    const net = gross - totalDiscount;
    const itemsCount = entries.reduce((sum, [, rows]) => sum + rows.length, 0);

    const summary = [
        { label: "إجمالي المبيعات", value: ctx.fmtMoney(gross) },
        { label: "إجمالي الخصومات", value: ctx.fmtMoney(totalDiscount) },
        { label: "الصافي", value: ctx.fmtMoney(net) },
        { label: "عدد الأصناف", value: ctx.fmtInt(itemsCount) },
        { label: "عدد الأقسام", value: ctx.fmtInt(entries.length) },
        {
            label: "عدد المدفوعات",
            value: payments ? ctx.fmtInt(payments.count) : "—",
            sub: payments ? `المحصّل: ${ctx.fmtMoney(payments.total)}` : "",
        },
    ];

    const sections = entries.map(([key, rows]) => {
        const display = CONSUMPTION_LABELS[key] || key;
        const isGaming = key === "__PLAYSTATION__" || key === "__COMPUTER__";
        const sectionTotal = rows.reduce((s, r) => s + num(r.total), 0);
        const sectionDiscount = num(sectionDiscounts?.[key]?.totalDiscount);
        return section(
            display,
            [
                { label: "الصنف", weight: 2.6, type: COL_TYPES.TEXT },
                { label: isGaming ? "المدة" : "الكمية", weight: 1, type: isGaming ? COL_TYPES.DURATION : COL_TYPES.INT },
                { label: "سعر الوحدة", weight: 1.2, type: COL_TYPES.MONEY },
                { label: "الإجمالي", weight: 1.3, type: COL_TYPES.MONEY },
            ],
            rows.map((r) => [
                cleanText(r.name),
                isGaming ? num(r.quantity) : Math.round(num(r.quantity)),
                isGaming ? null : num(r.price),
                num(r.total),
            ]),
            {
                totalRow: ["إجمالي القسم", "", "", sectionTotal],
                notes: sectionDiscount > 0
                    ? [`خصم القسم: -${ctx.fmtMoney(sectionDiscount)} — صافي القسم: ${ctx.fmtMoney(sectionTotal - sectionDiscount)}`]
                    : [],
            }
        );
    });

    sections.push(...paymentsSections(payments, ctx));

    return {
        title: ctx.title || REPORT_TITLES.consumption,
        summary,
        sections,
    };
}

/**
 * يجمع نماذج التقارير حسب النوع. النوع "all" يشمل المبيعات + الجلسات + المالية + المخزون.
 */
export function buildReportModel(reportType, data, ctx, extras = {}) {
    switch (reportType) {
        case "sales":
            return buildSalesModel(data, ctx);
        case "sessions":
            return buildSessionsModel(data, ctx);
        case "financial":
            return buildFinancialModel(data, ctx, extras.payments);
        case "inventory":
            return buildInventoryModel(data, ctx);
        case "peakHours":
            return buildPeakHoursModel(data, ctx);
        case "staffPerformance":
            return buildStaffModel(data, ctx);
        case "consumption":
            return buildConsumptionModel(data, ctx, extras.payments);
        case "all": {
            const sales = buildSalesModel(data.sales || {}, { ...ctx, title: "المبيعات" });
            const sessions = buildSessionsModel(data.sessions || {}, { ...ctx, title: "الجلسات" });
            const financial = buildFinancialModel(data.financial || {}, { ...ctx, title: "المالية" }, extras.payments);
            const inventory = buildInventoryModel(data.inventory || {}, { ...ctx, title: "المخزون" });
            const prefix = (model, label) => {
                let productCounter = 0;
                return model.sections.map((s) => {
                    let short = s.title
                        .replace("المنتجات الأكثر مبيعًا", "الأكثر مبيعًا")
                        .replace("ملخص جلسات البلايستيشن", "ملخص البلايستيشن")
                        .replace("استخدام أجهزة البلايستيشن", "أجهزة البلايستيشن")
                        .replace("ملخص جلسات الكمبيوتر", "ملخص الكمبيوتر")
                        .replace("استخدام أجهزة الكمبيوتر", "أجهزة الكمبيوتر")
                        .replace("المدفوعات حسب النوع", "مدفوعات بالنوع")
                        .replace("المدفوعات حسب الدرج", "مدفوعات بالدرج");
                    if (short.includes("الأكثر مبيعًا")) {
                        productCounter += 1;
                        short = `الأكثر مبيعًا ${productCounter}`;
                    }
                    return {
                        ...s,
                        title: s.title ? `${label} — ${s.title}` : label,
                        sheetTitle: `${label} — ${short}`,
                    };
                });
            };
            return {
                title: ctx.title || REPORT_TITLES.all,
                summary: sales.summary,
                sections: [
                    ...prefix(sales, "المبيعات"),
                    ...prefix(sessions, "الجلسات"),
                    ...prefix(financial, "المالية"),
                    ...prefix(inventory, "المخزون"),
                ],
            };
        }
        default:
            return buildSalesModel(data, ctx);
    }
}

// ---------- PDF ----------

function formatCell(value, column, ctx) {
    if (value === null || value === undefined || value === "") return "—";
    switch (column.type) {
        case COL_TYPES.INT:
            return ctx.fmtInt(value);
        case COL_TYPES.MONEY:
            return ctx.fmtMoney(value);
        case COL_TYPES.PERCENT:
            return ctx.fmtPercent(value);
        case COL_TYPES.HOURS:
            return `${num(value).toFixed(2)} س`;
        case COL_TYPES.DURATION:
            return ctx.fmtDuration(value);
        default:
            return String(value);
    }
}

function computeWidths(columns) {
    const totalWeight = columns.reduce((sum, c) => sum + (Number(c.weight) || 1), 0) || 1;
    let used = 0;
    return columns.map((column, index) => {
        if (index === columns.length - 1) return CONTENT_W - used;
        const width = Math.floor((CONTENT_W * (Number(column.weight) || 1)) / totalWeight);
        used += width;
        return width;
    });
}

function renderTableHead(section, widths) {
    return React.createElement(
        View,
        { style: pdfStyles.tableHead },
        ...section.columns.map((column, index) =>
            React.createElement(
                Text,
                { key: `th-${index}`, style: [pdfStyles.th, { width: widths[index] }], numberOfLines: 1 },
                clip(column.label, Math.max(6, Math.floor(widths[index] / 5)))
            )
        )
    );
}

function renderPdfRow(section, row, rowIndex, widths, ctx, isTotal = false) {
    const rowStyle = isTotal ? pdfStyles.totalRow : [pdfStyles.row, rowIndex % 2 === 1 ? { backgroundColor: "#f1f5f9" } : {}];
    const cellStyle = isTotal ? pdfStyles.totalTd : pdfStyles.td;
    return React.createElement(
        View,
        { key: `r-${rowIndex}`, style: rowStyle },
        ...section.columns.map((column, index) => {
            const display = formatCell(row[index], column, ctx);
            const maxChars = Math.max(4, Math.floor(widths[index] / 4.8));
            return React.createElement(
                Text,
                { key: `c-${index}`, style: [cellStyle, { width: widths[index] }], numberOfLines: 1 },
                clip(display, maxChars)
            );
        })
    );
}

function renderPdfSectionTitle(title, continuation) {
    return React.createElement(
        Text,
        { style: pdfStyles.sectionTitle },
        continuation ? `${title} (تابع)` : title
    );
}

function renderPdfHeader(model, ctx) {
    const nodes = [
        React.createElement(Text, { key: "title", style: pdfStyles.title }, clip(model.title, 60)),
    ];
    if (ctx.organizationName) {
        nodes.push(React.createElement(Text, { key: "org", style: pdfStyles.org }, clip(ctx.organizationName, 70)));
    }
    nodes.push(
        React.createElement(
            View,
            { key: "meta", style: pdfStyles.metaRow },
            React.createElement(Text, { style: pdfStyles.metaText }, clip(ctx.periodLabel, 95)),
            React.createElement(Text, { style: pdfStyles.metaText }, `تاريخ التصدير: ${ctx.dateLabel}`)
        )
    );
    nodes.push(React.createElement(View, { key: "divider", style: pdfStyles.divider }));
    if (model.summary.length) {
        const cards = model.summary.map((item, index) =>
            React.createElement(
                View,
                { key: `card-${index}`, style: [pdfStyles.card, { width: (CONTENT_W - CARD_GAP * 2) / 3 }] },
                React.createElement(Text, { style: pdfStyles.cardLabel }, clip(item.label, 30)),
                React.createElement(Text, { style: pdfStyles.cardValue }, clip(item.value, 24)),
                item.sub ? React.createElement(Text, { style: pdfStyles.cardSub }, clip(item.sub, 34)) : null
            )
        );
        nodes.push(React.createElement(View, { key: "summary", style: pdfStyles.summaryGrid }, ...cards));
    }
    return nodes;
}

function estimateHeaderHeight(model, ctx) {
    const rows = Math.ceil(model.summary.length / 3);
    return (
        30 +
        (ctx.organizationName ? 16 : 0) +
        16 +
        18 +
        rows * (CARD_H + CARD_GAP) +
        8
    );
}

function paginatePdf(model, ctx) {
    const pages = [];
    let current = { nodes: [], used: 0 };
    const pushPage = () => {
        pages.push(current);
        current = { nodes: [], used: 0 };
    };

    current.nodes.push(...renderPdfHeader(model, ctx));
    current.used = estimateHeaderHeight(model, ctx);

    model.sections.forEach((section) => {
        if (!section.rows.length) return;
        const widths = computeWidths(section.columns);
        let remaining = section.rows.slice();
        let continuation = false;
        let rowCounter = 0;
        let guard = 0;

        while (guard < 500) {
            guard += 1;
            const titleH = SECTION_TITLE_H + 6;
            const notesH = continuation ? 0 : section.notes.length * NOTE_H;
            const totalH = section.totalRow ? TOTAL_ROW_H : 0;
            const rowsH = remaining.length * ROW_H;
            const fullNeeded = titleH + notesH + TABLE_HEAD_H + rowsH + totalH;
            const available = CONTENT_H - current.used;

            if (fullNeeded <= available) {
                current.nodes.push(renderPdfSectionTitle(section.title, continuation));
                if (!continuation) {
                    section.notes.forEach((note, i) =>
                        current.nodes.push(React.createElement(Text, { key: `note-${i}`, style: pdfStyles.note }, clip(note, 150)))
                    );
                }
                current.nodes.push(renderTableHead(section, widths));
                remaining.forEach((row, i) => {
                    current.nodes.push(renderPdfRow(section, row, rowCounter + i, widths, ctx));
                });
                rowCounter += remaining.length;
                if (section.totalRow) {
                    current.nodes.push(renderPdfRow(section, section.totalRow, 0, widths, ctx, true));
                }
                current.used += fullNeeded;
                return;
            }

            const capacity = Math.floor((available - titleH - notesH - TABLE_HEAD_H) / ROW_H);
            if (capacity >= remaining.length) {
                // الصفوف تتسع لكن صف الإجمالي لا — نبدأ صفحة جديدة بالكامل.
                pushPage();
                continue;
            }
            if (capacity < 1) {
                pushPage();
                continue;
            }
            let take = Math.min(capacity, remaining.length);
            if (take <= 0) {
                pushPage();
                continue;
            }

            current.nodes.push(renderPdfSectionTitle(section.title, continuation));
            if (!continuation) {
                section.notes.forEach((note, i) =>
                    current.nodes.push(React.createElement(Text, { key: `note-${i}`, style: pdfStyles.note }, clip(note, 150)))
                );
            }
            current.nodes.push(renderTableHead(section, widths));
            remaining.slice(0, take).forEach((row, i) => {
                current.nodes.push(renderPdfRow(section, row, rowCounter + i, widths, ctx));
            });
            rowCounter += take;
            current.used += titleH + notesH + TABLE_HEAD_H + take * ROW_H;
            remaining = remaining.slice(take);
            continuation = true;
            pushPage();
        }
    });

    pages.push(current);
    return pages.filter((page) => page.nodes.length > 0);
}

/**
 * يولّد PDF احترافيًا من النموذج الموحّد.
 */
export async function buildReportPdf(model, ctx) {
    ensureFonts();
    const pages = paginatePdf(model, ctx);
    const footerLabel = clip(ctx.organizationName || model.title, 60);

    const pageElements = (pages.length ? pages : [{ nodes: renderPdfHeader(model, ctx) }]).map((page, index) =>
        React.createElement(
            Page,
            { key: `page-${index}`, size: "A4", style: pdfStyles.page },
            ...page.nodes,
            React.createElement(Text, {
                style: pdfStyles.footer,
                fixed: true,
                render: ({ pageNumber, totalPages }) =>
                    `${footerLabel}   •   صفحة ${pageNumber} من ${totalPages}`,
            })
        )
    );

    return renderToBuffer(
        React.createElement(
            Document,
            {
                title: model.title,
                author: "MTE Systems",
                subject: model.title,
                creator: "MTE Systems",
                language: "ar",
                pageLayout: "singlePage",
            },
            ...pageElements
        )
    );
}

// ---------- Excel ----------

const COLORS = {
    titleBand: "FF1E3A8A",
    orgBand: "FF1E40AF",
    metaBand: "FFDBEAFE",
    headBand: "FF1D4ED8",
    zebra: "FFE0E7FF",
    total: "FFDBEAFE",
    border: "FFBFDBFE",
    text: "FF1E293B",
    muted: "FF64748B",
};

function sheetNameSafe(name, used) {
    let base = String(name || "ورقة")
        .replace(/[\\/*?:[\]]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    if (base.length > 28) {
        base = base.slice(0, 28);
        const space = base.lastIndexOf(" ");
        if (space > 12) base = base.slice(0, space);
    }
    if (!base) base = "ورقة";
    let candidate = base;
    let counter = 2;
    while (used.has(candidate)) {
        candidate = `${base.slice(0, 25)} ${counter}`;
        counter += 1;
    }
    used.add(candidate);
    return candidate;
}

function styleRange(sheet, row, fromCol, toCol, apply) {
    for (let col = fromCol; col <= toCol; col += 1) {
        apply(sheet.getRow(row).getCell(col));
    }
}

function addSheetBands(sheet, { title, organizationName, metaLine, colCount }) {
    sheet.mergeCells(1, 1, 1, colCount);
    sheet.getCell(1, 1).value = title;
    styleRange(sheet, 1, 1, colCount, (cell) => {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.titleBand } };
        cell.alignment = { horizontal: "center", vertical: "middle", readingOrder: "rtl" };
    });
    sheet.getCell(1, 1).font = { name: "Tajawal", size: 18, bold: true, color: { argb: "FFFFFFFF" } };
    sheet.getRow(1).height = 40;

    sheet.mergeCells(2, 1, 2, colCount);
    sheet.getCell(2, 1).value = organizationName || "";
    styleRange(sheet, 2, 1, colCount, (cell) => {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.orgBand } };
        cell.alignment = { horizontal: "center", vertical: "middle", readingOrder: "rtl" };
    });
    sheet.getCell(2, 1).font = { name: "Tajawal", size: 11, color: { argb: "FFE0E7FF" } };
    sheet.getRow(2).height = 24;

    sheet.mergeCells(3, 1, 3, colCount);
    sheet.getCell(3, 1).value = metaLine;
    styleRange(sheet, 3, 1, colCount, (cell) => {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.metaBand } };
        cell.alignment = { horizontal: "center", vertical: "middle", readingOrder: "rtl" };
    });
    sheet.getCell(3, 1).font = { name: "Tajawal", size: 9.5, bold: true, color: { argb: COLORS.titleBand } };
    sheet.getRow(3).height = 22;
    sheet.getRow(4).height = 8;
    return 5;
}

function applySheetChrome(sheet, headerRow, lastRow, colCount) {
    sheet.views = [{ rightToLeft: true, state: "frozen", ySplit: headerRow, showGridLines: false }];
    sheet.autoFilter = {
        from: { row: headerRow, column: 1 },
        to: { row: Math.max(headerRow, lastRow), column: colCount },
    };
    sheet.pageSetup = {
        printArea: `A1:${sheet.getColumn(colCount).letter}${Math.max(headerRow, lastRow)}`,
        paperSize: 9,
        orientation: colCount > 5 ? "landscape" : "portrait",
        fitToPage: true,
        fitToWidth: 1,
        fitToHeight: 0,
        horizontalCentered: true,
        printTitlesRow: `${headerRow}:${headerRow}`,
        margins: { left: 0.3, right: 0.3, top: 0.55, bottom: 0.55, header: 0.2, footer: 0.2 },
    };
    sheet.headerFooter = {
        oddFooter: '&C&"Tajawal, Arial"&9صفحة &P من &N',
        evenFooter: '&C&"Tajawal, Arial"&9صفحة &P من &N',
    };
}

function excelNumFmt(column, ctx) {
    switch (column.type) {
        case COL_TYPES.MONEY:
            return `#,##0.00 "${ctx.symbol}"`;
        case COL_TYPES.PERCENT:
            return '0.00"%"';
        case COL_TYPES.HOURS:
            return '0.00" س"';
        case COL_TYPES.DURATION:
            return '0.00" س"';
        case COL_TYPES.INT:
            return "#,##0";
        default:
            return undefined;
    }
}

function writeSectionSheet(workbook, model, section, ctx) {
    const colCount = section.columns.length;
    const totalWeight = section.columns.reduce((sum, c) => sum + (Number(c.weight) || 1), 0) || 1;
    const sheet = workbook.addWorksheet(sheetNameSafe(section.sheetTitle || section.title, model.__usedNames), {
        properties: { defaultRowHeight: 20, tabColor: { argb: COLORS.headBand } },
    });

    sheet.columns = section.columns.map((column) => ({
        key: Math.random().toString(36).slice(2),
        width: Math.max(9, Math.round(((Number(column.weight) || 1) / totalWeight) * 110)),
    }));

    const headerRowNumber = addSheetBands(sheet, {
        title: section.title,
        organizationName: ctx.organizationName,
        metaLine: `${ctx.periodLabel}     •     تاريخ التصدير: ${ctx.dateLabel}`,
        colCount,
    });

    const headerRow = sheet.getRow(headerRowNumber);
    section.columns.forEach((column, index) => {
        const cell = headerRow.getCell(index + 1);
        cell.value = column.label;
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.headBand } };
        cell.font = { name: "Tajawal", size: 10.5, bold: true, color: { argb: "FFFFFFFF" } };
        cell.alignment = { horizontal: "center", vertical: "middle", readingOrder: "rtl", wrapText: false };
        cell.border = { bottom: { style: "thin", color: { argb: COLORS.titleBand } } };
    });
    headerRow.height = 26;

    let rowNumber = headerRowNumber + 1;
    section.rows.forEach((row, rowIndex) => {
        const excelRow = sheet.getRow(rowNumber);
        const zebra = rowIndex % 2 === 1;
        section.columns.forEach((column, colIndex) => {
            const cell = excelRow.getCell(colIndex + 1);
            const raw = row[colIndex];
            const isNumeric = column.type !== COL_TYPES.TEXT;
            cell.value = isNumeric && raw !== null && raw !== "" && raw !== undefined ? num(raw) : (raw ?? "—");
            const numFmt = excelNumFmt(column, ctx);
            if (isNumeric && numFmt) cell.numFmt = numFmt;
            cell.font = { name: "Tajawal", size: 10, color: { argb: COLORS.text } };
            cell.alignment = { horizontal: "center", vertical: "middle", readingOrder: "rtl" };
            cell.border = { bottom: { style: "thin", color: { argb: COLORS.border } } };
            if (zebra) {
                cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF8FAFC" } };
            }
        });
        excelRow.height = 21;
        rowNumber += 1;
    });

    if (section.totalRow) {
        const totalRowEx = sheet.getRow(rowNumber);
        section.columns.forEach((column, colIndex) => {
            const cell = totalRowEx.getCell(colIndex + 1);
            const raw = section.totalRow[colIndex];
            const isNumeric = column.type !== COL_TYPES.TEXT;
            cell.value = isNumeric && raw !== null && raw !== "" && raw !== undefined ? num(raw) : (raw ?? "");
            const numFmt = excelNumFmt(column, ctx);
            if (isNumeric && numFmt) cell.numFmt = numFmt;
            cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.total } };
            cell.font = { name: "Tajawal", size: 10.5, bold: true, color: { argb: COLORS.titleBand } };
            cell.alignment = { horizontal: "center", vertical: "middle", readingOrder: "rtl" };
            cell.border = {
                top: { style: "medium", color: { argb: COLORS.titleBand } },
                bottom: { style: "thin", color: { argb: COLORS.border } },
            };
        });
        totalRowEx.height = 24;
        rowNumber += 1;
    }

    section.notes.forEach((note) => {
        sheet.mergeCells(rowNumber, 1, rowNumber, colCount);
        const cell = sheet.getCell(rowNumber, 1);
        cell.value = note;
        for (let col = 1; col <= colCount; col += 1) {
            const c = sheet.getCell(rowNumber, col);
            c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFF7ED" } };
        }
        cell.font = { name: "Tajawal", size: 9, italic: true, color: { argb: "FF7C2D12" } };
        cell.alignment = { horizontal: "center", vertical: "middle", readingOrder: "rtl" };
        sheet.getRow(rowNumber).height = 20;
        rowNumber += 1;
    });

    applySheetChrome(sheet, headerRowNumber, rowNumber - 1, colCount);
    return sheet;
}

function writeSummarySheet(workbook, model, ctx) {
    const sheet = workbook.addWorksheet(sheetNameSafe("الملخص", model.__usedNames), {
        properties: { defaultRowHeight: 22, tabColor: { argb: COLORS.titleBand } },
    });
    sheet.columns = [{ width: 36 }, { width: 28 }, { width: 52 }];

    const headerRowNumber = addSheetBands(sheet, {
        title: model.title,
        organizationName: ctx.organizationName,
        metaLine: `${ctx.periodLabel}     •     تاريخ التصدير: ${ctx.dateLabel}`,
        colCount: 3,
    });

    ["المؤشر", "القيمة", "ملاحظات"].forEach((label, index) => {
        const cell = sheet.getRow(headerRowNumber).getCell(index + 1);
        cell.value = label;
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.headBand } };
        cell.font = { name: "Tajawal", size: 10.5, bold: true, color: { argb: "FFFFFFFF" } };
        cell.alignment = { horizontal: "center", vertical: "middle", readingOrder: "rtl" };
    });
    sheet.getRow(headerRowNumber).height = 26;

    let rowNumber = headerRowNumber + 1;
    model.summary.forEach((item, index) => {
        const row = sheet.getRow(rowNumber);
        row.getCell(1).value = item.label;
        row.getCell(2).value = item.value;
        row.getCell(3).value = item.sub || "";
        for (let col = 1; col <= 3; col += 1) {
            const cell = row.getCell(col);
            cell.font = { name: "Tajawal", size: 10.5, color: { argb: COLORS.text } };
            cell.alignment = { horizontal: "center", vertical: "middle", readingOrder: "rtl" };
            cell.border = { bottom: { style: "thin", color: { argb: COLORS.border } } };
            if (index % 2 === 1) {
                cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF8FAFC" } };
            }
        }
        row.getCell(1).font = { name: "Tajawal", size: 10.5, bold: true, color: { argb: COLORS.titleBand } };
        row.getCell(2).font = { name: "Tajawal", size: 11, bold: true, color: { argb: COLORS.text } };
        row.getCell(3).font = { name: "Tajawal", size: 9, color: { argb: COLORS.muted } };
        row.height = 23;
        rowNumber += 1;
    });

    rowNumber += 1;
    sheet.mergeCells(rowNumber, 1, rowNumber, 3);
    sheet.getCell(rowNumber, 1).value = "أقسام التقرير";
    for (let col = 1; col <= 3; col += 1) {
        const c = sheet.getCell(rowNumber, col);
        c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.titleBand } };
        c.alignment = { horizontal: "center", vertical: "middle", readingOrder: "rtl" };
    }
    sheet.getCell(rowNumber, 1).font = { name: "Tajawal", size: 12, bold: true, color: { argb: "FFFFFFFF" } };
    sheet.getRow(rowNumber).height = 28;
    rowNumber += 1;

    model.sections.forEach((section, index) => {
        const row = sheet.getRow(rowNumber);
        row.getCell(1).value = `${index + 1}. ${section.title}`;
        row.getCell(2).value = `${section.rows.length} صف`;
        row.getCell(3).value = section.totalRow ? "يتضمن صف إجمالي" : "";
        for (let col = 1; col <= 3; col += 1) {
            const cell = row.getCell(col);
            cell.font = { name: "Tajawal", size: 10, color: { argb: COLORS.text } };
            cell.alignment = { horizontal: "center", vertical: "middle", readingOrder: "rtl" };
            cell.border = { bottom: { style: "thin", color: { argb: COLORS.border } } };
            if (index % 2 === 1) {
                cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF8FAFC" } };
            }
        }
        row.height = 22;
        rowNumber += 1;
    });

    applySheetChrome(sheet, headerRowNumber, rowNumber - 1, 3);
    return sheet;
}

/**
 * يولّد مصنّف Excel احترافيًا: ورقة ملخص + ورقة لكل قسم.
 */
export async function buildReportExcel(model, ctx) {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "MTE Systems";
    workbook.lastModifiedBy = "MTE Systems";
    workbook.created = new Date();
    workbook.modified = new Date();
    workbook.title = model.title;

    model.__usedNames = new Set();
    writeSummarySheet(workbook, model, ctx);
    model.sections.forEach((section) => writeSectionSheet(workbook, model, section, ctx));

    return workbook.xlsx.writeBuffer();
}

export { REPORT_TITLES, createExportContext, formatDateTime };
