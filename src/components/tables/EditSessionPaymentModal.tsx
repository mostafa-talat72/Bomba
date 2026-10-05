import React from 'react';
import { useTranslation } from 'react-i18next';
import { X, DollarSign } from 'lucide-react';
import ModalPortal from '../ModalPortal';
import { DrawerSelect } from '../ui/DrawerSelect';
import { PAYMENT_METHODS, paymentMethodIcon, paymentMethodLabel, type PaymentMethod } from '../../utils/paymentMethod';
import type { CashDrawer } from '../../utils/paymentDrawer';

interface EditSessionPaymentModalProps {
  open: boolean;
  data: { session: any; payment: any; paymentIndex: number } | null;
  amount: string;
  method: PaymentMethod;
  drawer: CashDrawer;
  onAmountChange: (v: string) => void;
  onMethodChange: (m: PaymentMethod) => void;
  onDrawerChange: (d: CashDrawer) => void;
  saving: boolean;
  onClose: () => void;
  onSave: () => void;
  formatCurrency: (n: number) => string;
}

/**
 * مودال تعديل دفعة جلسة مسجلة — مشترك حرفيًا بين الطاولات والفواتير.
 */
const EditSessionPaymentModal: React.FC<EditSessionPaymentModalProps> = ({
  open,
  data: paymentToEdit,
  amount: editPaymentAmount,
  method: editPaymentMethod,
  drawer: editPaymentDrawer,
  onAmountChange: setEditPaymentAmount,
  onMethodChange: setEditPaymentMethod,
  onDrawerChange: setEditPaymentDrawer,
  saving: isEditingPayment,
  onClose,
  onSave: handleSaveEditedPayment,
  formatCurrency,
}) => {
  const { t, i18n } = useTranslation();
  if (!open || !paymentToEdit) return null;
  void i18n;
  return (
    <ModalPortal>
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[410] p-4">
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-md w-full p-6">
        <div className="flex items-center justify-between mb-6">
          <h3 className="text-3xl font-bold text-gray-900 dark:text-gray-100 flex items-center gap-2"><DollarSign className="h-6 w-6" />{t('billing.editPayment.title')}</h3>
          <button onClick={onClose} className="text-gray-500 hover:text-gray-700 dark:text-gray-400" disabled={isEditingPayment}><X className="h-6 w-6" /></button>
        </div>
        <div className="p-6 space-y-5 max-h-[calc(100vh-200px)] overflow-y-auto">
          <div className="bg-gradient-to-br from-blue-50 to-cyan-50 dark:from-blue-900/20 dark:to-cyan-900/20 p-4 rounded-xl border-2 border-blue-200 dark:border-blue-700">
            <p className="text-xl font-bold text-gray-900 dark:text-gray-100 mb-1">{paymentToEdit.session.deviceName}</p>
            <p className="text-base text-gray-600 dark:text-gray-400">{paymentToEdit.session.deviceType === 'playstation' ? t('billing.gamingDevices.playstation') : t('billing.gamingDevices.computer')}</p>
          </div>
          <div>
            <label className="block text-lg font-semibold text-gray-700 dark:text-gray-300 mb-2">{t('billing.editPayment.newAmount')}</label>
            <input type="number" value={editPaymentAmount} onChange={e => setEditPaymentAmount(e.target.value)} placeholder={t('billing.editPayment.amountPlaceholder')}
              className="w-full px-4 py-3 text-2xl font-semibold border-2 border-gray-300 dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-blue-500 dark:bg-gray-700 dark:text-gray-100" disabled={isEditingPayment} min="0" step="0.01" />
          </div>
          <div>
            <label className="block text-lg font-semibold text-gray-700 dark:text-gray-300 mb-3">{t('billing.editPayment.newMethod')}</label>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              {PAYMENT_METHODS.map(m => (
                <button key={m} onClick={() => setEditPaymentMethod(m)} disabled={isEditingPayment}
                  className={`p-4 border-2 rounded-xl text-center transition-all ${editPaymentMethod === m ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 shadow-lg scale-105' : 'border-gray-200 dark:border-gray-600 hover:border-gray-300'}`}>
                  <div className="text-5xl mb-2">{paymentMethodIcon(m)}</div>
                  <div className="text-base font-semibold">{paymentMethodLabel(m, t)}</div>
                </button>
              ))}
            </div>
            <DrawerSelect value={editPaymentDrawer} onChange={setEditPaymentDrawer} className="w-full" showLabels={true} />
          </div>
        </div>
        <div className="flex gap-3 p-6 bg-gray-50 dark:bg-gray-900/50 rounded-b-xl border-t border-gray-200 dark:border-gray-700">
          <button onClick={onClose} disabled={isEditingPayment}
            className="flex-1 px-4 py-2 bg-gray-200 dark:bg-gray-600 rounded-lg hover:bg-gray-300 dark:hover:bg-gray-500 text-gray-900 dark:text-gray-100">{t('common.cancel')}</button>
          <button onClick={handleSaveEditedPayment} disabled={isEditingPayment}
            className={`flex-1 px-4 py-2 rounded-lg flex items-center justify-center ${isEditingPayment ? 'bg-blue-400 cursor-not-allowed' : 'bg-blue-600 hover:bg-blue-700'} text-white`}>
            {isEditingPayment ? <><svg className="animate-spin h-5 w-5 mr-2" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>{t('common.saving')}</> : t('billing.editPayment.save')}
          </button>
        </div>
      </div>
    </div>
    </ModalPortal>
  );
};

export default EditSessionPaymentModal;
