import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import ConfirmModal from '../components/ConfirmModal';
import { digitsOf } from '../utils/customerLookup';

export interface IncomingCaller {
  phone: string;
  name?: string;
  address?: string;
}

interface Props {
  call: { number: string } | null;
  caller: IncomingCaller | null;
  lookingUp: boolean;
  onCreate: () => void;
  onIgnore: () => void;
}

/** مطالبة إنشاء دليفري عند ورود مكالمة — المستخدم يكمل الباقي بنفسه. */
const IncomingCallModal: React.FC<Props> = ({ call, caller, lookingUp, onCreate, onIgnore }) => {
  const { t } = useTranslation();
  if (!call) return null;
  const phone = digitsOf(call.number) || call.number || '—';
  const who = caller?.name
    ? `${caller.name} (${phone})`
    : phone;
  const sub = lookingUp
    ? t('mobile.callDelivery.searching', 'جارٍ جلب بيانات المتصل...')
    : caller?.address
      ? `${t('mobile.callDelivery.knownCustomer', 'عميل مسجل')}: ${caller.address}`
      : t('mobile.callDelivery.unknownCustomer', 'رقم جديد — سيُنشأ كعميل جديد');
  return (
    <ConfirmModal
      isOpen={true}
      onClose={onIgnore}
      onConfirm={onCreate}
      title={t('mobile.callDelivery.title', 'مكالمة واردة 📞')}
      message={`${who}\n${sub}\n${t('mobile.callDelivery.ask', 'إنشاء طلب دليفري جديد بهذا الرقم؟')}`}
      confirmText={t('mobile.callDelivery.create', 'إنشاء دليفري')}
      cancelText={t('mobile.callDelivery.ignore', 'تجاهل')}
    />
  );
};

export default IncomingCallModal;

export function useIncomingCaller() {
  const [call, setCall] = useState<{ number: string } | null>(null);
  const [caller, setCaller] = useState<IncomingCaller | null>(null);
  const [lookingUp, setLookingUp] = useState(false);
  return { call, setCall, caller, setCaller, lookingUp, setLookingUp };
}
