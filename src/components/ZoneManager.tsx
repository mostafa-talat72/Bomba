import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useApp } from '../context/AppContext';
import api from '../services/api';
import { canEditDelivery } from '../utils/permissionHelper';
import { safeGetJSON, safeSetJSON } from '../utils/safeStorage';

export interface DeliveryZone {
  _id?: string;
  name: string;
  fee: number;
}

/**
 * إدارة مناطق التوصيل (إضافة/تعديل/حذف) — كانت داخل نافذة الدليفري،
 * انتقلت لصفحة العملاء. الاختيار للطلب يبقى داخل نافذة الأصناف.
 * الإجراءات لمن يملك تعديل الدليفري؛ العرض لمن يرى العملاء.
 */
const ZoneManager: React.FC = () => {
  const { t } = useTranslation();
  const { user } = useApp() as any;
  const [zones, setZones] = useState<DeliveryZone[]>([]);
  const [newZone, setNewZone] = useState({ name: '', fee: '' });
  const [editingZone, setEditingZone] = useState<any | null>(null);

  const saveZonesLocal = (z: DeliveryZone[]) => {
    try {
      safeSetJSON('deliveryZones', z);
    } catch {}
  };

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res: any = await (api as any).getDeliveryZones?.();
        if (alive && res?.success && Array.isArray(res.data) && res.data.length > 0) {
          setZones(res.data);
          return;
        }
      } catch {}
      try {
        const local = safeGetJSON<any[] | null>('deliveryZones', null);
        if (alive && Array.isArray(local)) setZones(local.filter((z: any) => z && z.name));
      } catch {}
    })();
    return () => {
      alive = false;
    };
  }, []);

  const canManage = canEditDelivery(user);

  const addZone = async () => {
    if (!canManage || !newZone.name.trim()) return;
    const fee = Number(newZone.fee) || 0;
    const wasEditing: any = editingZone;
    if (wasEditing) {
      if (!wasEditing._id) {
        const z = zones.map((zz) => (zz.name === wasEditing.name ? { name: newZone.name.trim(), fee } : zz));
        setZones(z);
        saveZonesLocal(z);
        setNewZone({ name: '', fee: '' });
        setEditingZone(null);
        return;
      }
      try {
        const res: any = await (api as any).updateDeliveryZone(wasEditing._id, { name: newZone.name.trim(), fee });
        if (res?.success && res.data) {
          setZones((prev) =>
            prev
              .map((zz) => ((zz._id || zz.name) === (wasEditing._id || wasEditing.name) ? res.data : zz))
              .sort((a, b) => a.name.localeCompare(b.name, 'ar'))
          );
        } else {
          const z = zones.map((zz) =>
            (zz._id || zz.name) === (wasEditing._id || wasEditing.name) ? { ...zz, name: newZone.name.trim(), fee } : zz
          );
          setZones(z);
          saveZonesLocal(z);
        }
      } catch {
        const z = zones.map((zz) =>
          (zz._id || zz.name) === (wasEditing._id || wasEditing.name) ? { ...zz, name: newZone.name.trim(), fee } : zz
        );
        setZones(z);
        saveZonesLocal(z);
      }
      setNewZone({ name: '', fee: '' });
      setEditingZone(null);
      return;
    }
    try {
      const res: any = await (api as any).createDeliveryZone({ name: newZone.name.trim(), fee });
      if (res?.success && res.data) {
        setZones((prev) => [...prev, res.data].sort((a, b) => a.name.localeCompare(b.name, 'ar')));
      } else {
        const z = [...zones, { name: newZone.name.trim(), fee }];
        setZones(z);
        saveZonesLocal(z);
      }
    } catch {
      const z = [...zones, { name: newZone.name.trim(), fee }];
      setZones(z);
      saveZonesLocal(z);
    }
    setNewZone({ name: '', fee: '' });
    setEditingZone(null);
  };

  const removeZone = async (z: any) => {
    if (!canManage) return;
    setZones((prev) => prev.filter((zz) => (zz._id || zz.name) !== (z._id || z.name)));
    try {
      if (z._id) await (api as any).deleteDeliveryZone(z._id);
      else saveZonesLocal(zones.filter((zz) => zz.name !== z.name));
    } catch {
      saveZonesLocal(zones.filter((zz) => zz.name !== z.name));
    }
  };

  const startEditZone = (z: any) => {
    if (!canManage) return;
    setEditingZone(z);
    setNewZone({ name: z.name || '', fee: String(z.fee ?? '') });
  };
  const cancelEditZone = () => {
    setEditingZone(null);
    setNewZone({ name: '', fee: '' });
  };

  return (
    <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-sm border border-gray-200 dark:border-gray-700 p-4">
      <div className="flex items-center justify-between mb-3">
        <span className="font-extrabold text-gray-800 dark:text-gray-100 text-sm flex items-center gap-1.5">
          📍 {t('delivery.zones.title', 'مناطق التوصيل')}
        </span>
        <span className="min-w-[22px] h-[22px] px-1.5 bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-200 text-xs font-bold rounded-full flex items-center justify-center">
          {zones.length}
        </span>
      </div>
      {canManage ? (
        <div className="rounded-xl bg-gray-50 dark:bg-gray-700/60 border border-gray-200 dark:border-gray-600 p-2 space-y-2 mb-3">
          <input
            type="text"
            placeholder={t('delivery.form.newZonePlaceholder', 'اسم منطقة جديدة')}
            value={newZone.name}
            onChange={(e) => setNewZone({ ...newZone, name: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void addZone();
              }
            }}
            className="w-full px-3 py-2 text-sm border border-gray-200 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 placeholder-gray-400 outline-none focus:ring-2 focus:ring-blue-500"
          />
          <div className="flex gap-2">
            <input
              type="number"
              placeholder={t('delivery.form.newZoneFeePlaceholder', 'الرسوم')}
              value={newZone.fee}
              onChange={(e) => setNewZone({ ...newZone, fee: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void addZone();
                }
              }}
              className="flex-1 min-w-0 px-3 py-2 text-sm border border-gray-200 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 placeholder-gray-400 outline-none focus:ring-2 focus:ring-blue-500"
            />
            <button
              onClick={addZone}
              title={editingZone ? t('common.save', 'حفظ') : t('delivery.zones.add', 'إضافة')}
              className={`px-4 py-2 text-sm rounded-lg font-bold transition-colors ${
                editingZone
                  ? 'bg-blue-600 hover:bg-blue-700 text-white'
                  : 'bg-gray-200 hover:bg-gray-300 dark:bg-gray-600 dark:hover:bg-gray-500 text-gray-700 dark:text-gray-200'
              }`}
            >
              {editingZone ? '✓' : '＋'}
            </button>
            {editingZone ? (
              <button
                onClick={cancelEditZone}
                title={t('common.cancel', 'إلغاء')}
                className="px-3 py-2 text-sm bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-200 rounded-lg font-bold transition-colors"
              >
                ×
              </button>
            ) : null}
          </div>
          {editingZone ? (
            <div className="text-[11px] text-blue-600 dark:text-blue-300 font-bold">
              {t('delivery.zones.editing', 'تعديل:')} {editingZone.name}
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-col gap-1.5 overflow-y-auto max-h-64">
        {zones.length === 0 ? (
          <div className="text-center text-xs text-gray-400 dark:text-gray-500 py-4">
            {t('delivery.zones.empty', 'لا توجد مناطق بعد')}
          </div>
        ) : (
          zones.map((z) => {
            const isEditing = editingZone && (editingZone._id || editingZone.name) === (z._id || z.name);
            return (
              <div
                key={z._id || z.name}
                className={`flex items-center gap-2 rounded-xl border px-3 py-2 transition-colors ${
                  isEditing
                    ? 'bg-blue-50 dark:bg-blue-900/30 border-blue-300 dark:border-blue-700'
                    : 'bg-gray-50 dark:bg-gray-700/60 border-gray-200 dark:border-gray-600'
                }`}
              >
                <span className="flex-1 min-w-0 truncate font-bold text-sm text-gray-800 dark:text-gray-100">{z.name}</span>
                <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400 whitespace-nowrap">{z.fee} ج.م</span>
                {canManage ? (
                  <>
                    <button
                      onClick={() => startEditZone(z)}
                      title={t('common.edit', 'تعديل')}
                      className="w-7 h-7 rounded-lg flex items-center justify-center bg-blue-50 hover:bg-blue-100 dark:bg-blue-900/30 dark:hover:bg-blue-900/50 text-blue-600 dark:text-blue-300 transition-colors"
                    >
                      ✎
                    </button>
                    <button
                      onClick={() => void removeZone(z)}
                      title={t('common.delete', 'حذف')}
                      className="w-7 h-7 rounded-lg flex items-center justify-center bg-red-50 hover:bg-red-100 dark:bg-red-900/30 dark:hover:bg-red-900/50 text-red-500 transition-colors"
                    >
                      ×
                    </button>
                  </>
                ) : null}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};

export default ZoneManager;
