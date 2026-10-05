import React from 'react';
import { useTranslation } from 'react-i18next';
import { X, Calendar } from 'lucide-react';
import ModalPortal from '../ModalPortal';
import { DrawerSelect } from '../ui/DrawerSelect';
import { PAYMENT_METHODS, paymentMethodIcon, paymentMethodLabel, type PaymentMethod } from '../../utils/paymentMethod';
import type { CashDrawer } from '../../utils/paymentDrawer';
import { canEditSessionTime, canPartialPayment, canEditPartialPayment } from '../../utils/permissionHelper';

export interface SessPayPref {
  method: PaymentMethod;
  drawer: CashDrawer;
}

interface SessionPayModalProps {
  bill: any;
  user: any;
  getSessionCost: (s: any) => number;
  formatCurrency: (n: number) => string;
  /** ذاكرة الطريقة/الدرج لكل جلسة */
  prefs: Record<string, SessPayPref>;
  onPrefChange: (sid: string, patch: Partial<SessPayPref>) => void;
  /** مبلغ الجلسة المحددة + تحديدها */
  amount: string;
  onAmountChange: (v: string, session: any) => void;
  selectedId: string | null;
  onSelect: (session: any | null) => void;
  /** دفع/تعديل وقت/تعديل دفعة — تُمرر من الصفحة (الطاولات/الفواتير) */
  onPay: (session: any) => void;
  onEditTime?: (session: any) => void;
  onEditPayment?: (session: any, payment: any, idx: number) => void;
  /** صلاحية زر الدفع */
  canPay: boolean;
  onClose: () => void;
}

/**
 * نافذة دفع الجلسات — مشتركة حرفيًا بين الطاولات والفواتير (نفس الشكل والمنطق).
 * أي تعديل هنا ينعكس عليهما معًا.
 */
const SessionPayModal: React.FC<SessionPayModalProps> = ({
  bill: selectedBill,
  user,
  getSessionCost,
  formatCurrency,
  prefs,
  onPrefChange,
  amount,
  onAmountChange,
  selectedId,
  onSelect,
  onPay,
  onEditTime,
  onEditPayment,
  canPay,
  onClose,
}) => {
  const { t } = useTranslation();
  if (!selectedBill) return null;

  const prefOf = (sid: string): SessPayPref =>
    prefs[sid] || { method: 'cash', drawer: 'hall' };

  return (
    <ModalPortal>
    <div className="fixed inset-0 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4 z-[400]">
      <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-2xl w-full max-w-4xl max-h-[95vh] sm:max-h-[90vh] flex flex-col overflow-hidden border border-gray-200 dark:border-gray-700">
        {/* ══ HEADER ══ */}
        <div className="flex-shrink-0 bg-gradient-to-l from-indigo-700 to-violet-800 px-4 sm:px-5 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 bg-white/15 rounded-xl flex items-center justify-center flex-shrink-0 border border-white/20">
              <span className="text-xl leading-none">🎮</span>
            </div>
            <div className="min-w-0">
              <h3 className="text-base sm:text-lg font-bold text-white leading-tight truncate">{t('billing.sessionPaymentModal.title')}</h3>
              <p className="text-xs sm:text-sm text-indigo-200 truncate mt-0.5">{t('billing.sessionPaymentModal.subtitle')}</p>
            </div>
          </div>
          <button onClick={onClose}
            className="w-8 h-8 bg-white/15 hover:bg-white/25 rounded-lg flex items-center justify-center text-white/80 hover:text-white transition-all border border-white/20 flex-shrink-0">
            <X className="h-4 w-4" />
          </button>
        </div>
        {/* ══ إجمالي متبقي الجلسات ══ */}
        {(() => {
          const totRem = (selectedBill.sessions || []).reduce((s: number, session: any) => {
            const sid = session._id || session.id;
            const sp = selectedBill.sessionPayments?.find((p: any) =>
              String(p.sessionId?._id || p.sessionId?.id || p.sessionId) === String(sid)
            );
            const totalCost = sp?.sessionCost || getSessionCost(session);
            const recordedPaid = Array.isArray((sp as any)?.payments)
              ? (sp as any).payments.reduce((sum: number, payment: any) => sum + (Number(payment?.amount) || 0), 0)
              : 0;
            const paidAmt = Math.min(totalCost, Math.max(Number(sp?.paidAmount) || 0, recordedPaid));
            return s + Math.max(0, totalCost - paidAmt);
          }, 0);
          if (totRem <= 0) return null;
          return (
            <div className="flex-shrink-0 px-3 sm:px-4 py-2 bg-rose-50 dark:bg-rose-900/20 border-b border-rose-100 dark:border-rose-800/60 flex items-center justify-center gap-2">
              <span className="text-xs font-bold text-rose-500 dark:text-rose-400">{t('billing.sessionPaymentModal.remaining')}</span>
              <span className="text-base sm:text-lg font-black text-rose-600 dark:text-rose-300">{formatCurrency(totRem)}</span>
            </div>
          );
        })()}
        <div className="flex-1 overflow-y-auto p-3 sm:p-4 space-y-3 min-h-0">
          {selectedBill.sessions?.map((session: any) => {
            const sid = session._id || session.id;
            const sp = selectedBill.sessionPayments?.find((p: any) =>
              String(p.sessionId?._id || p.sessionId?.id || p.sessionId) === String(sid)
            );
            const isActive = session.status === 'active';
            const totalCost = sp?.sessionCost || getSessionCost(session);
            const recordedPaid = Array.isArray((sp as any)?.payments)
              ? (sp as any).payments.reduce((sum: number, payment: any) => sum + (Number(payment?.amount) || 0), 0)
              : 0;
            const paidAmt = Math.min(totalCost, Math.max(Number(sp?.paidAmount) || 0, recordedPaid));
            const remainingAmt = Math.max(0, totalCost - paidAmt);
            const isFullyPaid = !isActive && remainingAmt <= 0;
            const pct = totalCost > 0 ? Math.min(100, Math.round((paidAmt / totalCost) * 100)) : (isFullyPaid ? 100 : 0);
            const sessPref = prefOf(String(sid));
            return (
              <div key={sid} className={`rounded-2xl border-2 overflow-hidden transition-all ${isFullyPaid ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50/60 dark:bg-emerald-900/10' : isActive ? 'border-blue-200 dark:border-blue-800 bg-blue-50/60 dark:bg-blue-900/10' : 'border-orange-200 dark:border-orange-800 bg-orange-50/60 dark:bg-orange-900/10'}`}>
                <div className="p-3 sm:p-4">
                  <div className="flex items-start justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className={`w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 shadow-sm ${isFullyPaid ? 'bg-gradient-to-br from-emerald-500 to-green-500' : isActive ? 'bg-gradient-to-br from-blue-500 to-cyan-500 animate-pulse' : 'bg-gradient-to-br from-orange-500 to-red-500'}`}>
                        <span className="text-xl leading-none">{session.deviceType === 'playstation' ? '🎮' : '💻'}</span>
                      </div>
                      <div className="min-w-0">
                        <h4 className="font-extrabold text-sm sm:text-base text-gray-900 dark:text-gray-100 truncate">{session.deviceName}</h4>
                        <p className="text-[11px] sm:text-xs text-gray-500 dark:text-gray-400 font-bold">{session.deviceType === 'playstation' ? t('billing.gamingDevices.playstation') : t('billing.gamingDevices.computer')}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 flex-shrink-0 flex-wrap justify-end">
                      {isFullyPaid && <span className="px-2.5 py-1 bg-emerald-500 text-white text-[11px] sm:text-xs font-bold rounded-full shadow-sm">✓ {t('billing.sessionPaymentModal.fullyPaid')}</span>}
                      {isActive && <span className="px-2.5 py-1 bg-blue-500 text-white text-[11px] sm:text-xs font-bold rounded-full shadow-sm animate-pulse">⚡ {t('billing.sessionPaymentModal.activeSession')}</span>}
                      {session.status === 'completed' && !isFullyPaid && onEditTime && canEditSessionTime(user) && (
                        <button onClick={() => onEditTime(session)} className="px-2.5 py-1 bg-violet-500 hover:bg-violet-600 text-white text-[11px] sm:text-xs font-bold rounded-full shadow-sm flex items-center gap-1 transition-colors">
                          <Calendar className="h-3 w-3" /><span className="hidden sm:inline">{t('billing.editTime')}</span>
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-2 mt-2.5">
                    <div className="text-center px-1 py-2 bg-white dark:bg-gray-800 rounded-xl border border-gray-100 dark:border-gray-700"><p className="text-[10px] font-bold text-gray-400 dark:text-gray-500 mb-0.5 truncate">{t('billing.sessionPaymentModal.totalCost')}</p><p className="font-black text-sm sm:text-base text-gray-900 dark:text-gray-100 truncate">{formatCurrency(totalCost)}</p></div>
                    <div className="text-center px-1 py-2 bg-white dark:bg-gray-800 rounded-xl border border-gray-100 dark:border-gray-700"><p className="text-[10px] font-bold text-gray-400 dark:text-gray-500 mb-0.5 truncate">{t('billing.sessionPaymentModal.paid')}</p><p className="font-black text-sm sm:text-base text-emerald-600 dark:text-emerald-400 truncate">{formatCurrency(paidAmt)}</p></div>
                    <div className="text-center px-1 py-2 bg-white dark:bg-gray-800 rounded-xl border border-gray-100 dark:border-gray-700"><p className="text-[10px] font-bold text-gray-400 dark:text-gray-500 mb-0.5 truncate">{t('billing.sessionPaymentModal.remaining')}</p><p className="font-black text-sm sm:text-base text-rose-600 dark:text-rose-400 truncate">{formatCurrency(remainingAmt)}</p></div>
                  </div>
                  <div className="mt-2 h-1.5 rounded-full bg-gray-200 dark:bg-gray-700 overflow-hidden">
                    <div className={`h-full rounded-full transition-all ${isFullyPaid ? 'bg-gradient-to-r from-emerald-500 to-green-400' : 'bg-gradient-to-r from-blue-500 to-cyan-400'}`} style={{ width: `${pct}%` }} />
                  </div>
                  {!isFullyPaid && (
                    <div className="mt-2.5 space-y-2 bg-white/70 dark:bg-gray-800/70 rounded-xl p-2.5 border border-gray-100 dark:border-gray-700">
                      <div className="grid grid-cols-4 gap-1.5">
                        {PAYMENT_METHODS.map(m => (
                          <button key={m} type="button" onClick={() => { onPrefChange(String(sid), { method: m }); onSelect(session); }}
                            className={`py-1.5 rounded-lg border-2 text-center text-xs sm:text-sm font-bold transition-all ${
                              sessPref.method === m ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 shadow-sm' : 'border-gray-200 dark:border-gray-600 text-gray-600 dark:text-gray-400 hover:border-blue-300'
                            }`}>
                            {paymentMethodIcon(m)} {paymentMethodLabel(m, t)}
                          </button>
                        ))}
                      </div>
                      <DrawerSelect value={sessPref.drawer} onChange={(d) => onPrefChange(String(sid), { drawer: d })} className="w-full" showLabels={true} />
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input type="text" inputMode="numeric" placeholder={t('billing.sessionPaymentModal.amountPlaceholder')}
                          value={selectedId === String(sid) ? amount : ''}
                          onChange={e => { const v = e.target.value; if (v === '' || /^\d+$/.test(v)) onAmountChange(v, session); }}
                          className="flex-1 border border-gray-300 dark:border-gray-600 rounded-xl px-3 py-2 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 text-sm sm:text-base font-bold outline-none focus:ring-2 focus:ring-blue-500" />
                        <button onClick={() => onPay(session)}
                          disabled={!canPay || !amount || parseInt(amount) <= 0 || selectedId !== String(sid)}
                          className="px-4 sm:px-6 py-2 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 disabled:from-gray-300 disabled:to-gray-300 disabled:cursor-not-allowed text-white font-bold rounded-xl transition-all text-sm sm:text-base whitespace-nowrap shadow-sm">
                          {t('billing.sessionPaymentModal.payButton')}
                        </button>
                      </div>
                    </div>
                  )}
                  {sp?.payments && sp.payments.length > 0 && (
                    <div className="mt-2.5 pt-2.5 border-t border-gray-200 dark:border-gray-700">
                      <p className="text-[11px] font-bold text-gray-500 dark:text-gray-400 mb-1.5">{t('billing.sessionPaymentModal.previousPayments')}:</p>
                      <div className="space-y-1">
                        {sp.payments.map((payment: any, idx: number) => (
                          <div key={idx} className="flex justify-between items-center text-sm bg-white dark:bg-gray-800 border border-gray-100 dark:border-gray-700 p-2 rounded-xl gap-2">
                            <span className="text-gray-700 dark:text-gray-200 font-bold truncate flex-1 text-xs sm:text-sm">{formatCurrency(payment.amount)} <span className="text-gray-400 font-semibold">· {paymentMethodLabel(payment.method || 'cash', t)}</span></span>
                            {onEditPayment && canEditPartialPayment(user) && (
                              <button onClick={() => onEditPayment(session, payment, idx)} className="text-blue-600 hover:text-blue-800 dark:text-blue-400 font-bold whitespace-nowrap text-xs sm:text-sm px-1">{t('common.edit')}</button>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        <div className="flex-shrink-0 px-3 sm:px-4 py-2.5 bg-gray-50 dark:bg-gray-800/60 border-t border-gray-200 dark:border-gray-700 flex justify-end">
          <button onClick={onClose}
            className="px-5 sm:px-8 py-2 bg-gray-600 hover:bg-gray-700 text-white font-bold rounded-xl transition-colors text-sm sm:text-base shadow-sm">
            {t('common.close')}
          </button>
        </div>
      </div>
    </div>
    </ModalPortal>
  );
};

export default SessionPayModal;
