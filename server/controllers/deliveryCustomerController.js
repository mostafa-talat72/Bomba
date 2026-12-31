import DeliveryCustomer from "../models/DeliveryCustomer.js";
import Bill from "../models/Bill.js";
import Organization from "../models/Organization.js";
import { organizationFilter, getOrganizationId } from "../utils/organization.js";
import { buildCustomersPdf, buildCustomersExcel } from "../services/customerExportService.js";
import { resolveMenuItemIds, matchingOrderIds } from "../utils/menuFilter.js";

function digits(phone) {
    return String(phone || "").replace(/\D/g, "");
}

function canonicalPhone(phone) {
    const s = digits(phone);
    if (/^0020\d{10}$/.test(s)) return "0" + s.slice(4);
    if (/^20\d{10}$/.test(s)) return "0" + s.slice(2);
    return s;
}

// كل الصيغ الكاملة لنفس الرقم (محلي/دولي) — للمطابقة عبر الصيغ.
function fullVariantsOf(canonical) {
    const out = new Set([canonical]);
    if (/^01\d{9}$/.test(canonical)) {
        out.add("20" + canonical.slice(1));
        out.add("0020" + canonical.slice(1));
    }
    return Array.from(out);
}

// فلتر المنيو للدليل/التصدير: فواتير الأصناف المطابقة مجمعة برقم الهاتف الموحّد.
// null = لا يوجد فلتر مينيو في الطلب.
async function loadMenuMatchingBills(orgFilter, query) {
    const menuItemIds = await resolveMenuItemIds(orgFilter, query || {});
    if (menuItemIds === null) return null;
    if (menuItemIds.length === 0) return { byCanonical: new Map(), bills: [] };
    const orderIds = await matchingOrderIds(orgFilter, menuItemIds);
    const bills = await Bill.find({
        ...orgFilter,
        status: { $ne: "cancelled" },
        $or: [
            { orders: { $in: orderIds } },
            { "itemPayments.menuItemId": { $in: menuItemIds } },
        ],
    })
        .select("customerPhone deliveryInfo.phone total createdAt")
        .lean();
    const byCanonical = new Map();
    for (const b of bills) {
        const key = canonicalPhone(b?.deliveryInfo?.phone || b?.customerPhone);
        if (!key) continue;
        const agg = byCanonical.get(key) || { orders: 0, total: 0, lastAt: null };
        agg.orders += 1;
        agg.total += Number(b.total) || 0;
        const at = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        if (at && (!agg.lastAt || at > agg.lastAt)) agg.lastAt = at;
        byCanonical.set(key, agg);
    }
    return { byCanonical, bills };
}

// GET /api/delivery-customers/search?q=011...
export const searchDeliveryCustomers = async (req, res) => {
    try {
        const q = String(req.query.q || "").trim();
        if (!q || q.length < 2) {
            return res.json({ success: true, data: [] });
        }
        const d = digits(q);
        const query = { ...organizationFilter(req.user) };
        if (d.length >= 2) {
            // رقم أو جزء منه + اسم/عنوان بالبحث النصي
            const or = [{ phoneDigits: { $regex: d } }];
            if (q.length >= 2) {
                // نص: اسم/عنوان (case-insensitive)
                const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
                or.push({ customerName: { $regex: escaped, $options: "i" } });
                or.push({ address: { $regex: escaped, $options: "i" } });
            }
            query.$or = or;
        } else {
            const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            query.$or = [
                { customerName: { $regex: escaped, $options: "i" } },
                { address: { $regex: escaped, $options: "i" } },
            ];
        }
        const docs = await DeliveryCustomer.find(query).sort({ updatedAt: -1 }).limit(8).lean();
        res.json({ success: true, data: docs });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

export const listDeliveryCustomers = async (req, res) => {
    try {
        const docs = await DeliveryCustomer.find({ ...organizationFilter(req.user) })
            .sort({ updatedAt: -1 })
            .limit(50)
            .lean();
        res.json({ success: true, data: docs });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// GET /api/delivery-customers/directory?page&limit&search=
// سجل العملاء مُثرى بإحصائيات الفواتير (طلبات/إجمالي/متوسط/آخر طلب) + ملخص عام.
export const getCustomersDirectory = async (req, res) => {
    try {
        const orgFilter = { ...organizationFilter(req.user) };
        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 25));
        const search = String(req.query.search || "").trim();

        const filter = { ...orgFilter };
        if (search) {
            const d = digits(search);
            const or = [];
            if (d.length >= 2) or.push({ phoneDigits: { $regex: d } });
            const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            or.push({ customerName: { $regex: escaped, $options: "i" } });
            or.push({ address: { $regex: escaped, $options: "i" } });
            filter.$or = or;
        }

        // فلتر المنيو: العملاء الذين لديهم فواتير بأصناف مطابقة (وإحصائياتهم من تلك
        // الفواتير فقط) — بدون فلتر يبقى السلوك السابق كما هو.
        const menuMatch = await loadMenuMatchingBills(orgFilter, req.query);
        const menuActive = menuMatch !== null;
        let menuFilteredCanonical = null;

        let total, docs;
        if (menuActive) {
            const filteredDocs = (await DeliveryCustomer.find(filter).sort({ updatedAt: -1 }).lean())
                .filter((doc) => menuMatch.byCanonical.has(canonicalPhone(doc.phoneDigits || doc.phone)));
            total = filteredDocs.length;
            docs = filteredDocs.slice((page - 1) * limit, page * limit);
            menuFilteredCanonical = new Set(
                filteredDocs.map((doc) => canonicalPhone(doc.phoneDigits || doc.phone))
            );
        } else {
            [total, docs] = await Promise.all([
                DeliveryCustomer.countDocuments(filter),
                DeliveryCustomer.find(filter)
                    .sort({ updatedAt: -1 })
                    .skip((page - 1) * limit)
                    .limit(limit)
                    .lean(),
            ]);
        }

        // إحصائيات الفواتير للصفحة الحالية (استعلام واحد، مطابقة عبر الصيغ).
        const variantSet = new Set();
        for (const doc of docs) {
            for (const v of fullVariantsOf(canonicalPhone(doc.phoneDigits || doc.phone))) {
                variantSet.add(v);
            }
        }
        const variants = Array.from(variantSet);
        // مع فلتر المينيو: الإحصائيات من فواتير الأصناف المطابقة فقط (محسوبة مسبقًا).
        const byCanonical = menuActive ? menuMatch.byCanonical : new Map();
        if (!menuActive && variants.length > 0) {
            const bills = await Bill.find({
                ...orgFilter,
                status: { $ne: "cancelled" },
                $or: [{ customerPhone: { $in: variants } }, { "deliveryInfo.phone": { $in: variants } }],
            })
                .select("customerPhone deliveryInfo.phone total createdAt")
                .lean();
            for (const b of bills) {
                const key = canonicalPhone(b?.deliveryInfo?.phone || b?.customerPhone);
                if (!key) continue;
                const agg = byCanonical.get(key) || { orders: 0, total: 0, lastAt: null };
                agg.orders += 1;
                agg.total += Number(b.total) || 0;
                const at = b.createdAt ? new Date(b.createdAt).getTime() : 0;
                if (at && (!agg.lastAt || at > agg.lastAt)) agg.lastAt = at;
                byCanonical.set(key, agg);
            }
        }
        const data = docs.map((doc) => {
            const key = canonicalPhone(doc.phoneDigits || doc.phone);
            const st = byCanonical.get(key) || { orders: 0, total: 0, lastAt: null };
            return {
                ...doc,
                stats: {
                    orders: st.orders,
                    totalSpent: Math.round(st.total * 100) / 100,
                    avg: st.orders > 0 ? Math.round((st.total / st.orders) * 100) / 100 : 0,
                    lastOrderAt: st.lastAt ? new Date(st.lastAt).toISOString() : null,
                },
            };
        });

        // ملخص عام: نفس نطاق الصفوف — فواتير العملاء المسجلين فقط (كل السجل لا الصفحة).
        // (كان يحسب كل فاتورة بها أي هاتف — صالة/تيك أوي غير مسجلين — فلا يطابق مجموع الصفوف)
        // مع فلتر المينيو يُحسب الملخص من النتائج المُصفّاة وفواتيرها المطابقة فقط (أدناه).
        let customerCount = 0, allDocs = [];
        if (!menuActive) {
            [customerCount, allDocs] = await Promise.all([
                DeliveryCustomer.countDocuments(orgFilter),
                DeliveryCustomer.find(orgFilter).select("phoneDigits phone").lean(),
            ]);
        }
        const allVariantSet = new Set();
        for (const d of allDocs) {
            for (const v of fullVariantsOf(canonicalPhone(d.phoneDigits || d.phone))) allVariantSet.add(v);
        }
        const allVariants = Array.from(allVariantSet);
        let sumOrders = 0, sumRevenue = 0;
        if (allVariants.length > 0) {
            const sumAgg = await Bill.aggregate([
                {
                    $match: {
                        ...orgFilter,
                        status: { $ne: "cancelled" },
                        $or: [
                            { customerPhone: { $in: allVariants } },
                            { "deliveryInfo.phone": { $in: allVariants } },
                        ],
                    },
                },
                { $group: { _id: null, orders: { $sum: 1 }, revenue: { $sum: "$total" } } },
            ]);
            sumOrders = Number(sumAgg?.[0]?.orders) || 0;
            sumRevenue = Math.round((Number(sumAgg?.[0]?.revenue) || 0) * 100) / 100;
        }
        let orders = sumOrders;
        let revenue = sumRevenue;
        let summaryCustomers = customerCount;
        if (menuActive) {
            summaryCustomers = total;
            orders = 0;
            revenue = 0;
            for (const b of menuMatch.bills) {
                const key = canonicalPhone(b?.deliveryInfo?.phone || b?.customerPhone);
                if (!key || !menuFilteredCanonical?.has(key)) continue;
                orders += 1;
                revenue += Number(b.total) || 0;
            }
            revenue = Math.round(revenue * 100) / 100;
        }

        res.json({
            success: true,
            data,
            total,
            page,
            pages: Math.max(1, Math.ceil(total / limit)),
            summary: {
                customers: summaryCustomers,
                orders,
                revenue,
                avg: orders > 0 ? Math.round((revenue / orders) * 100) / 100 : 0,
            },
        });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// POST /api/delivery-customers — إضافة عميل يدويًا (عداد صفر).
export const createDeliveryCustomer = async (req, res) => {
    try {
        const phone = String(req.body?.phone || "").trim();
        const customerName = String(req.body?.customerName || "").trim() || null;
        const address = String(req.body?.address || "").trim() || null;
        const d = digits(phone);
        if (d.length < 7) {
            return res.status(400).json({ success: false, message: "رقم الهاتف غير صحيح" });
        }
        const orgFilter = { ...organizationFilter(req.user) };
        const clash = await DeliveryCustomer.findOne({
            ...orgFilter,
            phoneDigits: { $in: fullVariantsOf(canonicalPhone(d)) },
        }).lean();
        if (clash) {
            return res.status(409).json({ success: false, message: "العميل مسجل بالفعل", data: clash });
        }
        const doc = await DeliveryCustomer.create({
            ...orgFilter,
            phoneDigits: d,
            phone: phone.trim(),
            customerName,
            address,
            orderCount: 0,
        });
        res.status(201).json({ success: true, data: doc });
    } catch (error) {
        if (error?.code === 11000) {
            return res.status(409).json({ success: false, message: "العميل مسجل بالفعل" });
        }
        res.status(500).json({ success: false, message: error.message });
    }
};

// PUT /api/delivery-customers/:id — تعديل (تغيير الرقم يدمج في الموجود عند التعارض).
export const updateDeliveryCustomer = async (req, res) => {
    try {
        const doc = await DeliveryCustomer.findOne({ _id: req.params.id, ...organizationFilter(req.user) });
        if (!doc) {
            return res.status(404).json({ success: false, message: "العميل غير موجود" });
        }
        const { customerName, address, phone } = req.body || {};
        if (customerName !== undefined) doc.customerName = String(customerName || "").trim() || null;
        if (address !== undefined) doc.address = String(address || "").trim() || null;
        if (phone !== undefined && String(phone).trim() && digits(phone) !== doc.phoneDigits) {
            const d = digits(phone);
            if (d.length < 7) {
                return res.status(400).json({ success: false, message: "رقم الهاتف غير صحيح" });
            }
            const clash = await DeliveryCustomer.findOne({
                organization: doc.organization,
                _id: { $ne: doc._id },
                phoneDigits: { $in: fullVariantsOf(canonicalPhone(d)) },
            });
            if (clash) {
                clash.orderCount = Math.max(0, (clash.orderCount || 0) + (doc.orderCount || 0));
                if (!clash.customerName && doc.customerName) clash.customerName = doc.customerName;
                if (!clash.address && doc.address) clash.address = doc.address;
                await clash.save();
                await DeliveryCustomer.deleteOne({ _id: doc._id });
                return res.json({ success: true, data: clash, merged: true });
            }
            doc.phoneDigits = d;
            doc.phone = String(phone).trim();
        }
        await doc.save();
        res.json({ success: true, data: doc });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// DELETE /api/delivery-customers/:id — حذف سجل العميل (الفواتير لا تُمس).
export const deleteDeliveryCustomer = async (req, res) => {
    try {
        const doc = await DeliveryCustomer.findOne({ _id: req.params.id, ...organizationFilter(req.user) });
        if (!doc) {
            return res.status(404).json({ success: false, message: "العميل غير موجود" });
        }
        await DeliveryCustomer.deleteOne({ _id: doc._id });
        try {
            const { createTombstone } = await import("../utils/tombstoneHelper.js");
            await createTombstone("deliverycustomers", doc._id, doc.organization, req.user?._id);
        } catch {}
        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// ── تصدير دليل العملاء (PDF / Excel) ─────────────────────────────────────────

// يجمع نفس بيانات الدليل مع فلتر البحث الحالي (بدون ترقيم صفحات).
async function loadCustomersExportContext(req) {
    const orgFilter = { ...organizationFilter(req.user) };
    const filter = { ...orgFilter };
    const search = String(req.query.search || "").trim();

    if (search) {
        const d = digits(search);
        const or = [];
        if (d.length >= 2) or.push({ phoneDigits: { $regex: d } });
        const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        or.push({ customerName: { $regex: escaped, $options: "i" } });
        or.push({ address: { $regex: escaped, $options: "i" } });
        filter.$or = or;
    }

    const [allDocs, organization] = await Promise.all([
        DeliveryCustomer.find(filter)
            .select("customerName phone address phoneDigits")
            .lean(),
        Organization.findById(getOrganizationId(req.user))
            .select("name timezone")
            .lean(),
    ]);

    // نفس فلتر المينيو المعروض في الدليل — التصدير يطابق القائمة الظاهرة.
    const menuMatch = await loadMenuMatchingBills(orgFilter, req.query);
    const docs = menuMatch
        ? allDocs.filter((doc) => menuMatch.byCanonical.has(canonicalPhone(doc.phoneDigits || doc.phone)))
        : allDocs;

    const timezone = organization?.timezone || "Africa/Cairo";
    let dateLabel;
    try {
        dateLabel = new Intl.DateTimeFormat("en-GB", {
            timeZone: timezone,
            day: "2-digit",
            month: "2-digit",
            year: "numeric",
        }).format(new Date());
    } catch {
        dateLabel = new Date().toLocaleDateString("en-GB");
    }

    return {
        docs,
        search,
        organizationName: organization?.name || "",
        dateLabel,
    };
}

function sendCustomersExport(res, { buffer, filename, contentType, count }) {
    res.setHeader("Content-Type", contentType);
    res.setHeader(
        "Content-Disposition",
        `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`
    );
    res.setHeader("X-Export-Count", String(count));
    res.setHeader("Access-Control-Expose-Headers", "Content-Disposition, X-Export-Count");
    res.setHeader("Cache-Control", "no-store");
    return res.send(buffer);
}

// GET /api/delivery-customers/export/pdf?search=
export const exportCustomersPdf = async (req, res) => {
    try {
        const { docs, search, organizationName, dateLabel } = await loadCustomersExportContext(req);
        if (!docs.length) {
            return res.status(404).json({ success: false, message: "لا يوجد عملاء للتصدير" });
        }
        const buffer = await buildCustomersPdf({ docs, organizationName, dateLabel, search });
        const filename = `customers-${dateLabel.replace(/\//g, "-")}.pdf`;
        return sendCustomersExport(res, {
            buffer,
            filename,
            contentType: "application/pdf",
            count: docs.length,
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "تعذر تصدير قائمة العملاء كـ PDF",
            error: error.message,
        });
    }
};

// GET /api/delivery-customers/export/excel?search=
export const exportCustomersExcel = async (req, res) => {
    try {
        const { docs, search, organizationName, dateLabel } = await loadCustomersExportContext(req);
        if (!docs.length) {
            return res.status(404).json({ success: false, message: "لا يوجد عملاء للتصدير" });
        }
        const buffer = await buildCustomersExcel({ docs, organizationName, dateLabel, search });
        const filename = `customers-${dateLabel.replace(/\//g, "-")}.xlsx`;
        return sendCustomersExport(res, {
            buffer,
            filename,
            contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            count: docs.length,
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: "تعذر تصدير قائمة العملاء كـ Excel",
            error: error.message,
        });
    }
};
