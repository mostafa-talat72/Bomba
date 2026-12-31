import React, { useEffect, useMemo, useState } from 'react';
import { ConfigProvider, Select } from 'antd';
import arEG from 'antd/locale/ar_EG';
import enUS from 'antd/locale/en_US';
import frFR from 'antd/locale/fr_FR';
import { useTranslation } from 'react-i18next';
import { RotateCcw } from 'lucide-react';
import api from '../services/api';

export interface MenuFilterValue {
  sectionIds: string[];
  categoryIds: string[];
  itemIds: string[];
}

type EntityRef = string | { _id?: string; id?: string } | null | undefined;

interface MenuEntity {
  _id?: string;
  id?: string;
  name?: string;
  sortOrder?: number;
  isActive?: boolean;
  isDeleted?: boolean;
  section?: EntityRef;
  category?: EntityRef;
}

interface Props {
  sections: MenuEntity[];
  categories: MenuEntity[];
  items: MenuEntity[];
  value: MenuFilterValue;
  onChange: (value: MenuFilterValue) => void;
}

const eid = (x: MenuEntity | EntityRef | undefined | null): string => {
  if (x && typeof x === 'object') return String(x._id || x.id || '');
  return String(x || '');
};
const refId = (v: EntityRef): string => eid(v);
const bySortThenName = (a: MenuEntity, b: MenuEntity): number => {
  const d = (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0);
  return d !== 0 ? d : String(a.name || '').localeCompare(String(b.name || ''), 'ar');
};
const isLive = (x: MenuEntity): boolean => x.isDeleted !== true && x.isActive !== false;

/**
 * فلتر مينيو متدرج من ٣ مستويات: القسم ← الفئة ← الصنف.
 * اختيار الأقسام يصفّي الفئات المعروضة، واختيار الفئات يصفّي الأصناف،
 * وأي اختيار لا يطابق المستوى الأعلى يُحذف تلقائيًا.
 * (قيم مرجعية خام: category.section / item.category قد تكون id أو كائنًا.)
 */
interface FetchedOptions {
  sections: MenuEntity[];
  categories: MenuEntity[];
  items: MenuEntity[];
}

const MenuHierarchyFilter: React.FC<Props> = ({ sections, categories, items, value, onChange }) => {
  const { t, i18n } = useTranslation();
  const { sectionIds, categoryIds, itemIds } = value;

  // يجلب خياراته بنفسه من endpoint مخصص (بلا صلاحية إدارة المنيو) حتى يشتغل
  // الفلتر لأي مستخدم يعرض الفواتير/العملاء — ويرجع لبيانات الصفحة كاحتياطي.
  const [fetched, setFetched] = useState<FetchedOptions | null>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const r = await api.getMenuFilterOptions();
        if (!cancelled && r?.success && r.data) {
          setFetched(r.data as unknown as FetchedOptions);
        }
      } catch { /* الاحتياطي: بيانات الصفحة الممررة */ }
    })();
    return () => { cancelled = true; };
  }, []);

  const effSections = fetched?.sections?.length ? fetched.sections : sections;
  const effCategories = fetched?.categories?.length ? fetched.categories : categories;
  const effItems = fetched?.items?.length ? fetched.items : items;

  const liveSections = useMemo(
    () => [...(effSections || [])].filter(isLive).sort(bySortThenName),
    [effSections]
  );
  const liveCategories = useMemo(
    () => [...(effCategories || [])].filter(isLive).sort(bySortThenName),
    [effCategories]
  );
  // الأصناف غير المتاحة حاليًا تبقى قابلة للفلترة (تاريخ المبيعات أُنشئ بها).
  const liveItems = useMemo(
    () => [...(effItems || [])].filter((x) => x.isDeleted !== true).sort(bySortThenName),
    [effItems]
  );

  const categoryById = useMemo(() => {
    const m = new Map<string, MenuEntity>();
    for (const c of liveCategories) m.set(eid(c), c);
    return m;
  }, [liveCategories]);
  const itemSectionOf = (item: MenuEntity): string => {
    const direct = refId(item.section);
    if (direct) return direct;
    const cat = categoryById.get(refId(item.category));
    return cat ? refId(cat.section) : '';
  };

  const visibleCategories = useMemo(() => {
    if (!sectionIds.length) return liveCategories;
    const allowed = new Set(sectionIds);
    return liveCategories.filter((c) => allowed.has(refId(c.section)));
  }, [liveCategories, sectionIds]);

  const itemAllowed = (item: MenuEntity, secs: string[], cats: string[]): boolean => {
    if (cats.length) return cats.includes(refId(item.category));
    if (secs.length) return secs.includes(itemSectionOf(item));
    return true;
  };

  const itemOptions = useMemo(() => {
    const allowed = liveItems.filter((it) => itemAllowed(it, sectionIds, categoryIds));
    const groups = new Map<string, { label: string; options: { value: string; label: string }[] }>();
    for (const it of allowed) {
      const catId = refId(it.category);
      const catName = categoryById.get(catId)?.name || '';
      const g = groups.get(catId) || {
        label: catName || t('menuFilter.uncategorized', 'بدون فئة'),
        options: [],
      };
      g.options.push({ value: eid(it), label: String(it.name || '') });
      groups.set(catId, g);
    }
    return [...groups.values()];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveItems, sectionIds, categoryIds, categoryById]);

  const pruneItems = (ids: string[], secs: string[], cats: string[]): string[] => {
    const allowedIds = new Set(
      liveItems.filter((it) => itemAllowed(it, secs, cats)).map((it) => eid(it))
    );
    return ids.filter((id) => allowedIds.has(id));
  };

  const handleSections = (next: string[]) => {
    const nextCats = next.length
      ? categoryIds.filter((id) => {
          const c = categoryById.get(id);
          return c ? next.includes(refId(c.section)) : false;
        })
      : categoryIds;
    onChange({
      sectionIds: next,
      categoryIds: nextCats,
      itemIds: pruneItems(itemIds, next, nextCats),
    });
  };

  const handleCategories = (next: string[]) => {
    onChange({
      sectionIds,
      categoryIds: next,
      itemIds: pruneItems(itemIds, sectionIds, next),
    });
  };

  const hasAny = sectionIds.length > 0 || categoryIds.length > 0 || itemIds.length > 0;
  const antdLocale = i18n.language === 'ar' ? arEG : i18n.language === 'fr' ? frFR : enUS;

  const field = (label: string, node: React.ReactNode) => (
    <label className="block min-w-0">
      <span className="block text-xs font-bold text-gray-500 dark:text-gray-400 mb-1">{label}</span>
      {node}
    </label>
  );

  return (
    <ConfigProvider locale={antdLocale} direction={i18n.language === 'ar' ? 'rtl' : 'ltr'}>
      <div className="grid gap-2 sm:grid-cols-3">
        {field(
          t('menuFilter.sections', 'الأقسام'),
          <Select
            mode="multiple"
            allowClear
            showSearch
            optionFilterProp="label"
            maxTagCount="responsive"
            className="w-full"
            placeholder={t('menuFilter.allSections', 'كل الأقسام')}
            value={sectionIds}
            onChange={(v: string[]) => handleSections(v || [])}
            options={liveSections.map((s) => ({ value: eid(s), label: String(s.name || '') }))}
          />
        )}
        {field(
          t('menuFilter.categories', 'الفئات'),
          <Select
            mode="multiple"
            allowClear
            showSearch
            optionFilterProp="label"
            maxTagCount="responsive"
            className="w-full"
            placeholder={t('menuFilter.allCategories', 'كل الفئات')}
            value={categoryIds}
            onChange={(v: string[]) => handleCategories(v || [])}
            options={visibleCategories.map((c) => ({
              value: eid(c),
              label: String(c.name || ''),
            }))}
          />
        )}
        {field(
          t('menuFilter.items', 'الأصناف'),
          <Select
            mode="multiple"
            allowClear
            showSearch
            optionFilterProp="label"
            maxTagCount="responsive"
            className="w-full"
            placeholder={t('menuFilter.allItems', 'كل الأصناف')}
            value={itemIds}
            onChange={(v: string[]) => onChange({ sectionIds, categoryIds, itemIds: v || [] })}
            options={itemOptions}
          />
        )}
      </div>
      {hasAny ? (
        <button
          type="button"
          onClick={() => onChange({ sectionIds: [], categoryIds: [], itemIds: [] })}
          className="mt-2 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-900/30 transition-colors"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          {t('menuFilter.clear', 'مسح فلتر المنيو')}
        </button>
      ) : null}
    </ConfigProvider>
  );
};

export default MenuHierarchyFilter;
