import MenuSection from "../models/MenuSection.js";
import MenuCategory from "../models/MenuCategory.js";
import MenuItem from "../models/MenuItem.js";
import { organizationFilter } from "../utils/organization.js";

// GET /api/menu/filter-options
// خيارات فلتر المنيو (أقسام/فئات/أصناف) لصفحتي الفواتير والعملاء.
// منفصل عن endpoints إدارة المنيو (التي تتطلب صلاحية menu) حتى يعمل الفلتر
// لأي مستخدم له حق عرض الفواتير/العملاء — أسماء وعلاقات فقط، بلا أسعار/مخزون.
// يشمل غير النشط (للفلترة التاريخية) ويستبعد المحذوف.
export const getMenuFilterOptions = async (req, res) => {
    try {
        const orgFilter = { ...organizationFilter(req.user) };
        const live = { isDeleted: { $in: [false, null] } };
        const sort = { sortOrder: 1, name: 1 };

        const [sections, categories, items] = await Promise.all([
            MenuSection.find({ ...orgFilter, ...live })
                .select("_id name sortOrder isActive")
                .sort(sort)
                .lean(),
            MenuCategory.find({ ...orgFilter, ...live })
                .select("_id name section sortOrder isActive")
                .sort(sort)
                .lean(),
            MenuItem.find({ ...orgFilter, ...live })
                .select("_id name category sortOrder isAvailable")
                .sort(sort)
                .lean(),
        ]);

        res.json({ success: true, data: { sections, categories, items } });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};
