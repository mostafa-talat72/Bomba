import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'react-toastify';
import { isDesktopApp } from '../utils/apiBase';
import { api } from '../services/api';

// نسخة الإغلاق (برنامج الديسكتوب فقط):
// Main يعترض الإغلاق ويسأل المستخدم؛ عند اختيار النسخ يطلب من هنا التنفيذ
// (التوكن هنا) عبر POST /api/backup/create ثم الرد عبر IPC ليكمل Main الخروج.
export default function DesktopExitBackup() {
  const { t } = useTranslation();
  useEffect(() => {
    if (!isDesktopApp) return;
    const bd: any = (window as any)?.bombaDesktop;
    if (!bd || typeof bd.onExitBackupRequest !== 'function') return;
    let alive = true;
    try {
      bd.onExitBackupRequest(async () => {
        if (!alive) return;
        const toastId = toast.info(t('exitBackup.creating'), { autoClose: false });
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
              toast.update(toastId, {
                render: t('exitBackup.saved', { file: fn ? ` (${fn})` : '' }),
                type: 'success',
                autoClose: 4000,
              });
            } catch {}
            done(true);
          } else {
            try {
              toast.dismiss(toastId);
            } catch {}
            done(false, String(r?.message || t('exitBackup.unknownFailure')));
          }
        } catch (e: any) {
          try {
            toast.dismiss(toastId);
          } catch {}
          done(false, String((e && e.message) || t('exitBackup.noServer')));
        }
      });
    } catch {}
    return () => {
      alive = false;
    };
  }, []);
  return null;
}
