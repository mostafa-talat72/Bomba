import React from "react";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Document, Page, Text, View, StyleSheet, Font, renderToBuffer } from "@react-pdf/renderer";
import ExcelJS from "exceljs";

// خدمة تصدير دليل العملاء (PDF / Excel) بنفس شكل تقرير العملاء المعتمد:
// م / الاسم / الهاتف / العنوان — بترتيب عربي، وزebra وترقيم صفحات في PDF.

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

// عدد الصفوف في كل صفحة (تم قياسه على A4 مع هذا التنسيق لضمان عدم انقسام الجدول).
const ROWS_FIRST_PAGE = 27;
const ROWS_PER_PAGE = 32;

// عرض عمود العنوان صريحًا حتى يتمركز نصه داخل الخلية (A4: 595.28pt − الهوامش − بقية الأعمدة).
const COL_INDEX_WIDTH = 26;
const COL_NAME_WIDTH = 150;
const COL_PHONE_WIDTH = 82;
const ADDRESS_COLUMN_WIDTH = 595.28 - 28 * 2 - (COL_INDEX_WIDTH + COL_NAME_WIDTH + COL_PHONE_WIDTH);

const AR_COLLATOR = new Intl.Collator("ar", { numeric: true, sensitivity: "base" });
const HAS_TEXT_RE = /[\p{L}\p{N}]/u;
const TRAILING_PHONE_PUNCT = /[.,;:،؛\s]+$/;

function clean(value) {
    return String(value ?? "").replace(/\s+/g, " ").trim();
}

function clip(value, max) {
    const chars = Array.from(value);
    return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : value;
}

function displayName(value) {
    const name = clean(value);
    return HAS_TEXT_RE.test(name) ? name : "—";
}

function displayPhone(value) {
    const phone = clean(value).replace(TRAILING_PHONE_PUNCT, "");
    return phone || "—";
}

/**
 * ترتيب وتنظيف صفوف التصدير — مطابق لتقرير العملاء:
 * الأسماء الحقيقية أولًا، ثم الأسماء الرمزية (—)، وترتيب عربي طبيعي.
 */
export function prepareCustomersForExport(docs = []) {
    const rows = (Array.isArray(docs) ? docs : []).map((doc) => ({
        name: displayName(doc?.customerName),
        phone: displayPhone(doc?.phone),
        address: clean(doc?.address) || "—",
    }));

    rows.sort((a, b) => {
        const aPlaceholder = a.name === "—" ? 1 : 0;
        const bPlaceholder = b.name === "—" ? 1 : 0;
        if (aPlaceholder !== bPlaceholder) return aPlaceholder - bPlaceholder;
        return AR_COLLATOR.compare(a.name, b.name) || AR_COLLATOR.compare(a.phone, b.phone);
    });

    return rows;
}

const pdfStyles = StyleSheet.create({
    page: {
        paddingTop: 26,
        paddingBottom: 34,
        paddingHorizontal: 28,
        fontFamily: "Tajawal",
        fontSize: 9.5,
        color: "#111827",
        backgroundColor: "#ffffff",
    },
    title: { fontSize: 22, textAlign: "right", direction: "rtl", fontWeight: "bold", color: "#0f172a" },
    org: { fontSize: 12, textAlign: "right", direction: "rtl", color: "#374151", marginTop: 2 },
    divider: { height: 1.2, backgroundColor: "#111827", marginTop: 6, marginBottom: 10 },
    statsRow: {
        flexDirection: "row-reverse",
        justifyContent: "flex-start",
        gap: 22,
        marginTop: 6,
        marginBottom: 10,
    },
    statBox: { alignItems: "center" },
    statLabel: { fontSize: 8, color: "#6b7280", direction: "rtl", textAlign: "center" },
    statValue: { fontSize: 12, fontWeight: "bold", color: "#111827", direction: "rtl", textAlign: "center" },
    // الأعمدة بترتيب عربي: م يمينًا ثم الاسم ثم الهاتف ثم العنوان يسارًا.
    tableHead: { flexDirection: "row-reverse", backgroundColor: "#111827", paddingVertical: 6 },
    th: { color: "#ffffff", fontWeight: "bold", fontSize: 9.5, textAlign: "center", direction: "rtl" },
    row: {
        flexDirection: "row-reverse",
        paddingVertical: 4,
        borderBottomWidth: 0.4,
        borderBottomColor: "#e5e7eb",
        minHeight: 21,
    },
    cIdx: { width: COL_INDEX_WIDTH, textAlign: "center" },
    cName: { width: COL_NAME_WIDTH },
    cPhone: { width: COL_PHONE_WIDTH },
    cAddr: { width: ADDRESS_COLUMN_WIDTH },
    idxText: { fontSize: 9, color: "#6b7280", textAlign: "center" },
    // كل خلايا الجدول في المنتصف (مع الحفاظ على اتجاه النص العربي).
    nameText: { textAlign: "center", direction: "rtl", paddingHorizontal: 4 },
    // أرقام الهواتف تُقرأ من اليسار مثل الكتابة اللاتينية حتى داخل جدول عربي.
    phoneText: { textAlign: "center", direction: "ltr", paddingHorizontal: 4, fontSize: 9.5 },
    addrText: { textAlign: "center", direction: "rtl", paddingHorizontal: 4, color: "#4b5563" },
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

function renderTableHeader() {
    return React.createElement(
        View,
        { style: pdfStyles.tableHead },
        React.createElement(Text, { style: [pdfStyles.th, pdfStyles.cIdx] }, "م"),
        React.createElement(Text, { style: [pdfStyles.th, pdfStyles.cName] }, "الاسم"),
        React.createElement(Text, { style: [pdfStyles.th, pdfStyles.cPhone] }, "الهاتف"),
        React.createElement(Text, { style: [pdfStyles.th, pdfStyles.cAddr] }, "العنوان")
    );
}

function renderRow(row, absoluteIndex, pageIndex) {
    return React.createElement(
        View,
        {
            key: `r-${pageIndex}-${absoluteIndex}`,
            style: [pdfStyles.row, absoluteIndex % 2 === 1 ? { backgroundColor: "#f8fafc" } : {}],
        },
        React.createElement(Text, { style: [pdfStyles.cIdx, pdfStyles.idxText] }, String(absoluteIndex + 1)),
        React.createElement(
            Text,
            { style: [pdfStyles.cName, pdfStyles.nameText], numberOfLines: 1 },
            clip(row.name, 42)
        ),
        React.createElement(Text, { style: [pdfStyles.cPhone, pdfStyles.phoneText] }, clip(row.phone, 22)),
        React.createElement(
            Text,
            { style: [pdfStyles.cAddr, pdfStyles.addrText], numberOfLines: 1 },
            clip(row.address, 72)
        )
    );
}

/**
 * يولّد ملف PDF مطابقًا لشكل تقرير العملاء (A4، رأس داكن، تظليل متبادل، ترقيم صفحات).
 */
export async function buildCustomersPdf({ docs = [], organizationName = "", dateLabel = "", search = "" }) {
    ensureFonts();

    const rows = prepareCustomersForExport(docs);
    const pages = [];
    let cursor = 0;
    while (cursor < rows.length) {
        const capacity = pages.length === 0 ? ROWS_FIRST_PAGE : ROWS_PER_PAGE;
        pages.push(rows.slice(cursor, cursor + capacity));
        cursor += capacity;
    }
    const totalPages = Math.max(1, pages.length);
    const countLabel = search ? "نتائج البحث" : "إجمالي العملاء";

    const pageElements = pages.map((pageRows, pageIndex) => {
        const startIndex = pageIndex === 0 ? 0 : ROWS_FIRST_PAGE + (pageIndex - 1) * ROWS_PER_PAGE;
        return React.createElement(
            Page,
            { key: `page-${pageIndex}`, size: "A4", style: pdfStyles.page },
            pageIndex === 0
                ? React.createElement(
                      View,
                      {},
                      React.createElement(Text, { style: pdfStyles.title }, "قائمة العملاء"),
                      organizationName
                          ? React.createElement(Text, { style: pdfStyles.org }, organizationName)
                          : null,
                      React.createElement(View, { style: pdfStyles.divider }),
                      React.createElement(
                          View,
                          { style: pdfStyles.statsRow },
                          React.createElement(
                              View,
                              { style: pdfStyles.statBox },
                              React.createElement(Text, { style: pdfStyles.statLabel }, countLabel),
                              React.createElement(Text, { style: pdfStyles.statValue }, String(rows.length))
                          ),
                          React.createElement(
                              View,
                              { style: pdfStyles.statBox },
                              React.createElement(Text, { style: pdfStyles.statLabel }, "تاريخ التصدير"),
                              React.createElement(Text, { style: pdfStyles.statValue }, dateLabel)
                          )
                      )
                  )
                : null,
            renderTableHeader(),
            ...pageRows.map((row, offset) => renderRow(row, startIndex + offset, pageIndex)),
            React.createElement(Text, { style: pdfStyles.footer }, `صفحة ${pageIndex + 1} من ${totalPages}`)
        );
    });

    return renderToBuffer(
        React.createElement(
            Document,
            {
                title: "قائمة العملاء",
                author: "MTE Systems",
                subject: "قائمة العملاء",
                creator: "MTE Systems",
                // ملف عربي: يعلن اللغة والاتجاه للمستعرض/قارئ الشاشة.
                language: "ar",
                pageLayout: "singlePage",
            },
            ...pageElements
        )
    );
}

function styleCells(worksheet, fromRow, fromCol, toRow, toCol, apply) {
    for (let r = fromRow; r <= toRow; r += 1) {
        for (let c = fromCol; c <= toCol; c += 1) {
            apply(worksheet.getCell(r, c));
        }
    }
}

/**
 * يولّد ملف Excel احترافيًا بنفس الأعمدة: م / الاسم / الهاتف / العنوان.
 * ورقة RTL، رأس مثبّت، فلتر تلقائي، تظليل متبادل، وإعداد طباعة A4.
 */
export async function buildCustomersExcel({ docs = [], organizationName = "", dateLabel = "", search = "" }) {
    const rows = prepareCustomersForExport(docs);

    const workbook = new ExcelJS.Workbook();
    workbook.creator = "MTE Systems";
    workbook.lastModifiedBy = "MTE Systems";
    workbook.created = new Date();
    workbook.modified = new Date();
    workbook.title = "قائمة العملاء";

    const sheet = workbook.addWorksheet("العملاء", {
        views: [{ rightToLeft: true, state: "frozen", ySplit: 5, showGridLines: false }],
        properties: { defaultRowHeight: 22, tabColor: { argb: "FF1E3A8A" } },
    });

    // عرض الأعمدة مضبوط بحيث يكون (م + الاسم) = (الهاتف + العنوان) = نصف عرض الجدول،
    // حتى يتقاسم "إجمالي العملاء" و"تاريخ التصدير" العرض مناصفةً.
    sheet.columns = [
        { key: "index", width: 6 },
        { key: "name", width: 48 },
        { key: "phone", width: 18 },
        { key: "address", width: 36 },
    ];

    // العنوان — شريط داكن بعرض الجدول بالكامل
    sheet.mergeCells("A1:D1");
    const titleCell = sheet.getCell("A1");
    titleCell.value = "قائمة العملاء";
    styleCells(sheet, 1, 1, 1, 4, (cell) => {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E3A8A" } };
        cell.alignment = { horizontal: "center", vertical: "middle", readingOrder: "rtl" };
    });
    titleCell.font = { name: "Tajawal", size: 20, bold: true, color: { argb: "FFFFFFFF" } };
    sheet.getRow(1).height = 44;

    // اسم المؤسسة — امتداد للشريط بعرض الجدول
    sheet.mergeCells("A2:D2");
    const orgCell = sheet.getCell("A2");
    orgCell.value = organizationName || "";
    styleCells(sheet, 2, 1, 2, 4, (cell) => {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E40AF" } };
        cell.alignment = { horizontal: "center", vertical: "middle", readingOrder: "rtl" };
    });
    orgCell.font = { name: "Tajawal", size: 12, color: { argb: "FFE0E7FF" } };
    sheet.getRow(2).height = 26;

    // ملخص التصدير — كتلتان متساويتان في العرض (نصف الجدول لكل منهما)
    const countLabel = search ? "نتائج البحث" : "إجمالي العملاء";
    sheet.mergeCells("A3:B3");
    sheet.mergeCells("C3:D3");
    const countCell = sheet.getCell("A3");
    countCell.value = `${countLabel}: ${rows.length}`;
    const dateCell = sheet.getCell("C3");
    dateCell.value = `تاريخ التصدير: ${dateLabel}`;
    styleCells(sheet, 3, 1, 3, 4, (cell) => {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFDBEAFE" } };
        cell.font = { name: "Tajawal", size: 10, bold: true, color: { argb: "FF1E3A8A" } };
        cell.alignment = { horizontal: "center", vertical: "middle", readingOrder: "rtl" };
    });
    sheet.getRow(3).height = 28;
    sheet.getRow(4).height = 8;

    // رأس الجدول
    const headerRow = sheet.getRow(5);
    ["م", "الاسم", "الهاتف", "العنوان"].forEach((label, i) => {
        headerRow.getCell(i + 1).value = label;
    });
    headerRow.height = 28;
    styleCells(sheet, 5, 1, 5, 4, (cell) => {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1D4ED8" } };
        cell.font = { name: "Tajawal", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
        cell.alignment = { horizontal: "center", vertical: "middle", readingOrder: "rtl" };
        cell.border = { bottom: { style: "thin", color: { argb: "FF1E3A8A" } } };
    });

    // الصفوف
    rows.forEach((row, offset) => {
        const excelRow = sheet.getRow(6 + offset);
        const indexCell = excelRow.getCell(1);
        const nameCell = excelRow.getCell(2);
        const phoneCell = excelRow.getCell(3);
        const addressCell = excelRow.getCell(4);

        indexCell.value = offset + 1;
        nameCell.value = clip(row.name, 60);
        phoneCell.value = row.phone;
        phoneCell.numFmt = "@";
        addressCell.value = clip(row.address, 110);

        excelRow.height = 23;
        const zebra = offset % 2 === 1;
        styleCells(sheet, excelRow.number, 1, excelRow.number, 4, (cell) => {
            cell.font = { name: "Tajawal", size: 10, color: { argb: "FF1E293B" } };
            cell.alignment = { vertical: "middle", readingOrder: "rtl" };
            cell.border = { bottom: { style: "thin", color: { argb: "FFBFDBFE" } } };
            if (zebra) {
                cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE0E7FF" } };
            }
        });

        indexCell.alignment = { horizontal: "center", vertical: "middle" };
        indexCell.font = { name: "Tajawal", size: 9, color: { argb: "FF64748B" } };
        nameCell.alignment = { horizontal: "center", vertical: "middle", readingOrder: "rtl" };
        nameCell.font = { name: "Tajawal", size: 10, bold: true, color: { argb: "FF0F172A" } };
        phoneCell.alignment = { horizontal: "center", vertical: "middle", readingOrder: "ltr" };
        phoneCell.font = { name: "Tajawal", size: 10, bold: true, color: { argb: "FF1D4ED8" } };
        addressCell.alignment = { horizontal: "center", vertical: "middle", readingOrder: "rtl" };
        addressCell.font = { name: "Tajawal", size: 10, color: { argb: "FF334155" } };
    });

    const lastRow = Math.max(5, 5 + rows.length);
    sheet.autoFilter = {
        from: { row: 5, column: 1 },
        to: { row: lastRow, column: 4 },
    };

    // إعدادات الطباعة — A4 رأسي، تكرار الرأس، وترقيم الصفحات
    sheet.pageSetup = {
        printArea: `A1:D${lastRow}`,
        paperSize: 9,
        orientation: "portrait",
        fitToPage: true,
        fitToWidth: 1,
        fitToHeight: 0,
        horizontalCentered: true,
        printTitlesRow: "5:5",
        margins: { left: 0.3, right: 0.3, top: 0.55, bottom: 0.55, header: 0.2, footer: 0.2 },
    };
    sheet.headerFooter = {
        oddFooter: '&C&"Tajawal, Arial"&9صفحة &P من &N',
        evenFooter: '&C&"Tajawal, Arial"&9صفحة &P من &N',
    };

    return workbook.xlsx.writeBuffer();
}
