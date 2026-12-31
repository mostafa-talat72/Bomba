import mongoose from "mongoose";
import MenuCategory from "../models/MenuCategory.js";
import MenuItem from "../models/MenuItem.js";
import Order from "../models/Order.js";

// ── فلتر المنيو (أقسام/فئات/أصناف) — مشترك بين قائمة الفواتير ودليل العملاء ──
// باراميترات الطلب: menuSectionIds / menuCategoryIds / menuItemIds
// (قوائم مفصولة بفواصل)، وتُقبل أيضًا الأسماء المختصرة sectionIds إلخ.
// الدلالة: تقاطع (AND) بين المستويات — الصنف الفعّال يجب أن يكون ضمن
// الأصناف المختارة (إن وُجدت) وفئته ضمن الفئات المختارة (إن وُجدت)
// وفئة الصنف ضمن أقسام الفئات المختارة (إن وُجدت).

export function parseIdList(value) {
    const raw = Array.isArray(value)
        ? value
        : String(value ?? "").split(",");
    const out = [];
    const seen = new Set();
    for (const part of raw) {
        const s = String(part ?? "").trim();
        if (!s || !mongoose.Types.ObjectId.isValid(s) || seen.has(s)) continue;
        seen.add(s);
        out.push(s);
    }
    return out;
}

export function parseMenuFilter(query = {}) {
    return {
        sectionIds: parseIdList(query.menuSectionIds ?? query.sectionIds),
        categoryIds: parseIdList(query.menuCategoryIds ?? query.categoryIds),
        itemIds: parseIdList(query.menuItemIds ?? query.itemIds),
    };
}

export function hasMenuFilter(query = {}) {
    const f = parseMenuFilter(query);
    return f.sectionIds.length > 0 || f.categoryIds.length > 0 || f.itemIds.length > 0;
}

// يحلّ الفلتر إلى قائمة ObjectId للأصناف الفعلية المطابقة.
// null = لا يوجد فلتر مينيو، [] = الفلتر لا يطابق أي صنف.
// orgFilter: ناتج organizationFilter(req.user) — يضمن عزل المنشأة.
export async function resolveMenuItemIds(orgFilter, query = {}) {
    const { sectionIds, categoryIds, itemIds } = parseMenuFilter(query);
    if (!sectionIds.length && !categoryIds.length && !itemIds.length) return null;

    // أصناف مختارة فقط (بلا قيود فئة/قسم): مطابقة مباشرة بالمعرّفات —
    // تعمل حتى لو حُذف الصنف من المنيو لاحقًا (التاريخ يبقى قابلًا للفلترة).
    if (!sectionIds.length && !categoryIds.length) return itemIds;

    let allowedCategoryIds = categoryIds.length ? [...categoryIds] : null;
    if (sectionIds.length) {
        const cats = await MenuCategory.find({
            ...orgFilter,
            section: { $in: sectionIds },
        }).select("_id").lean();
        const sectionCategoryIds = cats.map((c) => String(c._id));
        allowedCategoryIds = allowedCategoryIds
            ? allowedCategoryIds.filter((id) => sectionCategoryIds.includes(id))
            : sectionCategoryIds;
    }

    const itemQuery = { ...orgFilter, category: { $in: allowedCategoryIds } };
    if (itemIds.length) itemQuery._id = { $in: itemIds };
    const docs = await MenuItem.find(itemQuery).select("_id").lean();
    return docs.map((d) => String(d._id));
}

// الطلبات التي تحتوي أيًا من الأصناف الفعالة (الأصناف محفوظة داخل الطلبات).
export async function matchingOrderIds(orgFilter, menuItemIds) {
    if (!menuItemIds?.length) return [];
    const orders = await Order.find({
        ...orgFilter,
        "items.menuItem": { $in: menuItemIds },
    }).select("_id").lean();
    return orders.map((o) => o._id);
}

// شرط فاتورة: طلباتها تحتوي الأصناف، أو itemPayments تحملها (مسار احتياطي
// للفواتير التي لم تُبنَ طلباتها بعد/بلا ربط طلبات).
export function menuBillCondition(orderIds, menuItemIds) {
    const or = [{ "itemPayments.menuItemId": { $in: menuItemIds } }];
    if (orderIds?.length) or.push({ orders: { $in: orderIds } });
    return { $or: or };
}
