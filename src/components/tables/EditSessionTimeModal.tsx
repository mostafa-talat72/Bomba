import React from 'react';
import { useTranslation } from 'react-i18next';
import { X, Calendar } from 'lucide-react';
import ModalPortal from '../ModalPortal';

interface EditSessionTimeModalProps {
  open: boolean;
  session: any | null;
  start: string;
  end: string;
  onStartChange: (v: string) => void;
  onEndChange: (v: string) => void;
  saving: boolean;
  onClose: () => void;
  onSave: () => void;
}

/**
 * مودال تعديل وقت الجلسة — مشترك حرفيًا بين الطاولات والفواتير.
 */
const EditSessionTimeModal: React.FC<EditSessionTimeModalProps> = ({
  open,
  session,
  start,
  end,
  onStartChange,
  onEndChange,
  saving,
  onClose,
  onSave,
}) => {
  const { t } = useTranslation();
  if (!open || !session) return null;
  return (
    <ModalPortal>
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[410] p-4">
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-md w-full p-6">
        <div className="flex items-center justify-between mb-6">
          <h3 className="text-3xl font-bold text-gray-900 dark:text-gray-100 flex items-center gap-2"><Calendar className="h-6 w-6 text-purple-600" />{t('billing.editSessionTime')}</h3>
          <button onClick={onClose} className="text-gray-500 hover:text-gray-700 dark:text-gray-400" disabled={saving}><X className="h-6 w-6" /></button>
        </div>
        <div className="space-y-4">
          <div className="bg-purple-50 dark:bg-purple-900/20 p-4 rounded-lg"><p className="text-lg font-medium text-gray-700 dark:text-gray-300">{session.deviceName}</p></div>
          <div>
            <label className="block text-lg font-medium text-gray-700 dark:text-gray-300 mb-2">{t('billing.startTime')}</label>
            <input type="datetime-local" value={start} onChange={e => onStartChange(e.target.value)} className="w-full px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-purple-500 dark:bg-gray-700 dark:text-gray-100" disabled={saving} />
          </div>
          <div>
            <label className="block text-lg font-medium text-gray-700 dark:text-gray-300 mb-2">{t('billing.endTime')}</label>
            <input type="datetime-local" value={end} onChange={e => onEndChange(e.target.value)} className="w-full px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-purple-500 dark:bg-gray-700 dark:text-gray-100" disabled={saving} />
          </div>
        </div>
        <div className="flex gap-3 mt-6">
          <button onClick={onClose} disabled={saving}
            className="flex-1 px-4 py-2 bg-gray-200 dark:bg-gray-600 rounded-lg hover:bg-gray-300 dark:hover:bg-gray-500 text-gray-900 dark:text-gray-100">{t('common.cancel')}</button>
          <button onClick={onSave} disabled={saving}
            className={`flex-1 px-4 py-2 rounded-lg flex items-center justify-center ${saving ? 'bg-purple-400 cursor-not-allowed' : 'bg-purple-600 hover:bg-purple-700'} text-white`}>
            {saving ? <><svg className="animate-spin h-5 w-5 mr-2" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>{t('common.saving')}</> : t('common.save')}
          </button>
        </div>
      </div>
    </div>
    </ModalPortal>
  );
};

export default EditSessionTimeModal;
