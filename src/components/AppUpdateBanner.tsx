import { useEffect, useState } from 'react';
import { DownloadCloud, RefreshCw, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { UPDATE_AVAILABLE_EVENT } from '../utils/startupRecovery';
import { safeSessionRemove } from '../utils/safeStorage';

/**
 * Non-forced update prompt for the web/desktop build itself.
 *
 * Shown when a newer deployment is detected while the user is actively working
 * (or when an automatic reload is unsafe). Nothing reloads or logs out on its
 * own — the user decides when to apply the update. Device settings and server
 * data are untouched by a reload.
 *
 * Separate from UpdateBanner (that one tracks newer installer versions across
 * LAN peers); this one tracks the running dist's build id.
 */
const AppUpdateBanner = () => {
  const { t } = useTranslation();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const onUpdate = () => setVisible(true);
    window.addEventListener(UPDATE_AVAILABLE_EVENT, onUpdate);
    return () => window.removeEventListener(UPDATE_AVAILABLE_EVENT, onUpdate);
  }, []);

  if (!visible) return null;

  const reload = () => {
    // A user-initiated refresh is allowed to reload even if a guarded
    // automatic reload already happened in this tab.
    safeSessionRemove('mte.chunkReloaded');
    safeSessionRemove('mte.versionReloaded');
    window.location.reload();
  };

  return (
    <div className="fixed inset-x-0 bottom-0 z-[9999] p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pointer-events-none">
      <div className="mx-auto flex max-w-xl items-center gap-3 rounded-xl bg-gray-900 px-3 py-3 text-white shadow-2xl ring-1 ring-black/20 pointer-events-auto sm:px-4">
        <DownloadCloud className="h-6 w-6 flex-shrink-0 text-amber-400" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold leading-snug">
            {t('updateBanner.title', 'يوجد إصدار جديد من التطبيق')}
          </p>
          <p className="mt-0.5 text-xs leading-snug text-gray-300">
            {t(
              'updateBanner.message',
              'أكمل عملك الحالي أولاً، ثم اضغط تحديث لتحميل أحدث إصدار. لن تتأثر بياناتك.'
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={reload}
          className="flex flex-shrink-0 items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-2 text-xs font-bold text-gray-900 transition-colors hover:bg-amber-400"
        >
          <RefreshCw className="h-4 w-4" />
          {t('updateBanner.refresh', 'تحديث الآن')}
        </button>
        <button
          type="button"
          onClick={() => setVisible(false)}
          className="flex-shrink-0 rounded-lg p-1.5 text-gray-400 transition-colors hover:bg-gray-800 hover:text-white"
          aria-label={t('updateBanner.later', 'لاحقاً')}
          title={t('updateBanner.later', 'لاحقاً')}
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
};

export default AppUpdateBanner;
