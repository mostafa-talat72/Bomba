import { useEffect } from 'react';
import { toast } from 'react-toastify';
import { isDesktopApp } from '../utils/apiBase';
import { api } from '../services/api';

// نسخة الإغلاق (برنامج الديسكتوب فقط):
// Main يعترض الإغلاق ويسأل المستخدم؛ عند اختيار النسخ يطلب من هنا التنفيذ
// (التوكن هنا) عبر POST /api/backup/create ثم الرد عبر IPC ليكمل Main الخروج.
export default function DesktopExitBackup() {
  useEffect(() => {
    if (!isDesktopApp) return;
    const bd: any = (window as any)?.bombaDesktop;
    if (!bd || typeof bd.onExitBackupRequest !== 'function') return;
    let alive = true;
    try {
      bd.onExitBackupRequest(async () => {
        if (!alive) return;
        const t = toast.info('💾 جارٍ إنشاء نسخة احتياطية قبل الإغلاق...', { autoClose: false });
        const done = (ok: boolean, message?: string) => {
          try {
            bd.exitBackupDone({ ok, message });
          } catch {}
        };
        try {
          const r: any = await api.post('/backup/create', {});
          if (r?.success) {
            const fn = String(r?.data?.fileName || r?.fileName || '');
            try {
              toast.update(t, {
                render: `✅ تم حفظ النسخة الاحتياطية${fn ? ` (${fn})` : ''}`,
                type: 'success',
                autoClose: 4000,
              });
            } catch {}
            done(true);
          } else {
            try {
              toast.dismiss(t);
            } catch {}
            done(false, String(r?.message || 'فشل غير معروف'));
          }
        } catch (e: any) {
          try {
            toast.dismiss(t);
          } catch {}
          done(false, String((e && e.message) || 'تعذر الاتصال بالسيرفر'));
        }
      });
    } catch {}
    return () => {
      alive = false;
    };
  }, []);
  return null;
}
