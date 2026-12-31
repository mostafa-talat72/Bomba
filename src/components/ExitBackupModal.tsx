import React from 'react';
import { useTranslation } from 'react-i18next';
import { phaseLabel } from '../utils/exitBackup';

export interface ExitModalProgress {
  percent: number;
  phase: string;
  detail: string;
}

/**
 * نافذة النسخ الاحتياطي عند الإغلاق/تسجيل الخروج — بتصميم الموقع (لا حوار ويندوز):
 * [نسخ احتياطي ومتابعة | متابعة بدون نسخ | إلغاء] + تذكر الاختيار +
 * شريط نسبة حية أثناء النسخ + تحذير الطاولات المشغولة.
 */
const ExitBackupModal: React.FC<{
  open: boolean;
  mode: 'quit' | 'logout';
  busy: boolean;
  progress: ExitModalProgress;
  error: string;
  occupied: boolean;
  remember: boolean;
  setRemember: (v: boolean) => void;
  onBackup: () => void;
  onSkip: () => void;
  onCancel: () => void;
}> = ({ open, mode, busy, progress, error, occupied, remember, setRemember, onBackup, onSkip, onCancel }) => {
  const { t } = useTranslation();
  if (!open) return null;
  const title =
    mode === 'quit'
      ? t('exitBackup.quitTitle', 'إغلاق البرنامج؟')
      : t('exitBackup.logoutTitle', 'تسجيل الخروج؟');
  const ask =
    mode === 'quit'
      ? t('exitBackup.quitAsk', 'هل تريد إنشاء نسخة احتياطية من قاعدة البيانات قبل الإغلاق؟')
      : t('exitBackup.logoutAsk', 'هل تريد إنشاء نسخة احتياطية قبل تسجيل الخروج؟');
  const goLabel =
    mode === 'quit'
      ? t('exitBackup.backupQuit', 'نسخ احتياطي وإغلاق')
      : t('exitBackup.backupLogout', 'نسخ احتياطي وخروج');
  const skipLabel =
    mode === 'quit'
      ? t('exitBackup.quitNoBackup', 'إغلاق بدون نسخ')
      : t('exitBackup.logoutNoBackup', 'خروج بدون نسخ');

  return (
    <div
      className="fixed inset-0 z-[3000] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={() => {
        if (!busy) onCancel();
      }}
      dir="rtl"
    >
      <div
        className="w-full max-w-md rounded-2xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 shadow-2xl p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 mb-2">
          <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-600 flex items-center justify-center text-2xl shadow">
            💾
          </div>
          <div>
            <h3 className="text-lg font-extrabold text-gray-900 dark:text-white">{title}</h3>
            <p className="text-xs text-gray-500 dark:text-gray-400">{ask}</p>
          </div>
        </div>

        {occupied ? (
          <div className="mt-2 rounded-xl bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 px-3 py-2 text-xs font-bold text-amber-700 dark:text-amber-300">
            ⚠️ {t('exitBackup.occupiedWarn', 'تنبيه: توجد طاولات مشغولة أو جلسات نشطة حاليًا.')}
          </div>
        ) : null}

        {busy || progress.percent > 0 ? (
          <div className="mt-4">
            <div className="flex items-center justify-between text-xs font-bold text-gray-600 dark:text-gray-300 mb-1">
              <span>{phaseLabel(t as any, progress.phase)}</span>
              <span dir="ltr">{progress.percent}%</span>
            </div>
            <div className="h-3 rounded-full bg-gray-100 dark:bg-gray-700 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-l from-emerald-500 to-teal-500 transition-all duration-300"
                style={{ width: `${progress.percent}%` }}
              />
            </div>
            {progress.detail ? (
              <div className="text-[11px] text-gray-400 dark:text-gray-500 mt-1 font-mono" dir="ltr">
                {progress.detail}
              </div>
            ) : null}
          </div>
        ) : null}

        {error ? (
          <div className="mt-3 rounded-xl bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 px-3 py-2 text-xs font-bold text-red-600 dark:text-red-300">
            ❌ {error}
          </div>
        ) : null}

        <div className="grid gap-2 mt-5">
          <button
            type="button"
            onClick={onBackup}
            disabled={busy}
            className="w-full py-2.5 rounded-xl bg-gradient-to-l from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 disabled:opacity-50 text-white text-sm font-extrabold shadow transition-all"
          >
            {busy ? t('exitBackup.working', 'جارٍ إنشاء النسخة...') : goLabel}
          </button>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={onSkip}
              disabled={busy}
              className="py-2 rounded-xl bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 dark:hover:bg-gray-600 disabled:opacity-50 text-gray-700 dark:text-gray-200 text-sm font-bold transition-colors"
            >
              {skipLabel}
            </button>
            <button
              type="button"
              onClick={onCancel}
              disabled={busy}
              className="py-2 rounded-xl border border-gray-200 dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-700/50 disabled:opacity-50 text-gray-600 dark:text-gray-300 text-sm font-bold transition-colors"
            >
              {t('exitBackup.cancel', 'إلغاء')}
            </button>
          </div>
          {mode === 'quit' ? (
            <label className="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400 cursor-pointer select-none mt-1">
              <input
                type="checkbox"
                checked={remember}
                disabled={busy}
                onChange={(e) => setRemember(e.target.checked)}
                className="w-4 h-4 accent-emerald-600"
              />
              {t('exitBackup.remember', 'تذكر اختياري دائمًا')}
            </label>
          ) : null}
        </div>
      </div>
    </div>
  );
};

export default ExitBackupModal;
