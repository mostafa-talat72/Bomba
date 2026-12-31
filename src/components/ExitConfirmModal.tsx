import React from 'react';
import { useTranslation } from 'react-i18next';
import { phaseLabel } from '../utils/exitBackup';
import type { ExitModalProgress } from './ExitBackupModal';

export interface ExitBlockers {
  occCount: number;
  occNames: string[];
  dCount: number;
  dLabels: string[];
  tCount: number;
  tLabels: string[];
}

export const EMPTY_BLOCKERS: ExitBlockers = {
  occCount: 0,
  occNames: [],
  dCount: 0,
  dLabels: [],
  tCount: 0,
  tLabels: [],
};

const MAX_CHIPS = 8;

const Chips: React.FC<{ labels: string[] }> = ({ labels }) => {
  if (!labels || labels.length === 0) return null;
  const shown = labels.slice(0, MAX_CHIPS);
  const rest = labels.length - shown.length;
  return (
    <div className="flex flex-wrap gap-1.5 mt-2">
      {shown.map((name, idx) => (
        <span
          key={idx}
          className="inline-block px-2.5 py-1 bg-red-100 dark:bg-red-900/50 text-red-700 dark:text-red-300 rounded-full text-xs font-medium"
        >
          {name}
        </span>
      ))}
      {rest > 0 && (
        <span className="inline-block px-2.5 py-1 bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300 rounded-full text-xs font-medium">
          +{rest}
        </span>
      )}
    </div>
  );
};

/**
 * نافذة التأكيد الموحدة للخروج/الإغلاق — تدمج في نافذة واحدة:
 * الموانع (طاولات مشغولة + دليفري/تيك أوي غير مدفوع) + سؤال النسخ الاحتياطي
 * + شريط التقدم + أزرار (نسخ ومتابعة | متابعة بدون نسخ | بقاء).
 */
const ExitConfirmModal: React.FC<{
  open: boolean;
  mode: 'quit' | 'logout';
  busy: boolean;
  progress: ExitModalProgress;
  error: string;
  blockers: ExitBlockers;
  remember: boolean;
  setRemember: (v: boolean) => void;
  showRemember?: boolean;
  onBackup: () => void;
  onSkip: () => void;
  onCancel: () => void;
}> = ({ open, mode, busy, progress, error, blockers, remember, setRemember, showRemember = false, onBackup, onSkip, onCancel }) => {
  const { t } = useTranslation();
  if (!open) return null;

  const isQuit = mode === 'quit';
  const title = isQuit
    ? t('exitBackup.quitTitle', 'إغلاق البرنامج؟')
    : t('exitBackup.logoutTitle', 'تسجيل الخروج؟');
  const ask = isQuit
    ? t('exitBackup.quitAsk', 'هل تريد إنشاء نسخة احتياطية من قاعدة البيانات قبل الإغلاق؟')
    : t('exitBackup.logoutAsk', 'هل تريد إنشاء نسخة احتياطية قبل تسجيل الخروج؟');
  const goLabel = isQuit
    ? t('exitBackup.backupQuit', 'نسخ احتياطي وإغلاق')
    : t('exitBackup.backupLogout', 'نسخ احتياطي وخروج');
  const skipLabel = isQuit
    ? t('exitBackup.quitNoBackup', 'إغلاق بدون نسخ')
    : t('exitBackup.logoutNoBackup', 'خروج بدون نسخ');
  const stayLabel = isQuit
    ? t('tables.stayOpen', 'البقاء')
    : t('common.cancel', 'إلغاء');

  const hasBlockers = blockers.occCount > 0 || blockers.dCount > 0 || blockers.tCount > 0;
  const confirmLine = blockers.occCount > 0
    ? (isQuit
      ? t('tables.confirmCloseWithOccupied', 'هل تريد فعلاً إغلاق التطبيق؟ قد تفقد البيانات غير المحفوظة.')
      : t('tables.confirmLogoutWithOccupied', 'هل تريد فعلاً تسجيل الخروج؟ ستبقى الطاولات مشغولة.'))
    : (isQuit
      ? t('tables.confirmCloseWithUnpaid', 'هل تريد فعلاً إغلاق التطبيق؟ توجد طلبات غير مدفوعة بالكامل.')
      : t('tables.confirmLogoutWithUnpaid', 'هل تريد فعلاً تسجيل الخروج؟ توجد طلبات غير مدفوعة بالكامل.'));

  return (
    <div
      className="fixed inset-0 z-[3000] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={() => {
        if (!busy) onCancel();
      }}
      dir="rtl"
    >
      <div
        className="w-full max-w-md rounded-2xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 shadow-2xl p-6 max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 mb-2">
          <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-600 flex items-center justify-center text-2xl shadow flex-shrink-0">
            💾
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="text-lg font-extrabold text-gray-900 dark:text-white">{title}</h3>
            <p className="text-xs text-gray-500 dark:text-gray-400">{ask}</p>
          </div>
          {/* زر × — يعمل دائمًا: يلغي النسخ الجارية أيضًا ويبقيك في البرنامج */}
          <button
            type="button"
            onClick={onCancel}
            title={t('exitConfirm.closeBtn', 'إلغاء والبقاء')}
            className="flex-shrink-0 w-8 h-8 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 font-extrabold text-lg leading-none transition-colors"
          >
            ×
          </button>
        </div>

        {hasBlockers ? (
          <div className="mt-3 space-y-2">
            <div className="rounded-xl bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 px-3 py-2 text-xs font-bold text-red-700 dark:text-red-300">
              ⚠️ {t('exitConfirm.blockersTitle', 'تنبيه: توجد بنود معلقة — راجعها قبل المتابعة.')}
            </div>
            {blockers.occCount > 0 ? (
              <div className="rounded-xl bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 px-3 py-2">
                <p className="text-xs font-bold text-amber-800 dark:text-amber-300">
                  {t('tables.occupiedCount', { count: blockers.occCount })}
                </p>
                <Chips labels={blockers.occNames} />
              </div>
            ) : null}
            {blockers.dCount > 0 ? (
              <div className="rounded-xl bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 px-3 py-2">
                <p className="text-xs font-bold text-amber-800 dark:text-amber-300">
                  {t('tables.unpaidDeliveryCount', 'دليفري غير مدفوع: {{count}}', { count: blockers.dCount })}
                </p>
                <Chips labels={blockers.dLabels} />
              </div>
            ) : null}
            {blockers.tCount > 0 ? (
              <div className="rounded-xl bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 px-3 py-2">
                <p className="text-xs font-bold text-amber-800 dark:text-amber-300">
                  {t('tables.unpaidTakeawayCount', 'تيك أوي غير مدفوع: {{count}}', { count: blockers.tCount })}
                </p>
                <Chips labels={blockers.tLabels} />
              </div>
            ) : null}
            <div className="rounded-xl bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 px-3 py-2 text-xs font-bold text-yellow-800 dark:text-yellow-300">
              {confirmLine}
            </div>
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
              className="py-2 rounded-xl border border-gray-200 dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-700/50 text-gray-600 dark:text-gray-300 text-sm font-bold transition-colors"
            >
              {busy ? t('exitConfirm.cancelBackup', 'إلغاء النسخ والبقاء') : stayLabel}
            </button>
          </div>
          {showRemember ? (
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

export default ExitConfirmModal;
