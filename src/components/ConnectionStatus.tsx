import React, { useEffect, useState, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Wifi, WifiOff, AlertCircle, RefreshCw, Activity } from 'lucide-react';
import { HEALTH_CHECK_URL } from '../services/api';
import { getLocaleFromLanguage } from '../utils/localeMapper';

interface ConnectionStatusProps {
  onRetry?: () => void;
}

type ServerStatus = 'online' | 'offline' | 'checking';

/**
 * مؤشر حالة السيرفر: شارة دائمة (متصل/غير متصل) + نافذة إرشادية عند الانقطاع.
 * يتحقق من /health كل 15 ثانية؛ النافذة تظهر بعد محاولتين فاشلتين متتاليتين،
 * وعند عودة السيرفر يُعاد تحميل الصفحة مرة واحدة لاستعادة البيانات الطازجة.
 */
export const ConnectionStatus: React.FC<ConnectionStatusProps> = ({ onRetry }) => {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [serverStatus, setServerStatus] = useState<ServerStatus>('checking');
  const [failures, setFailures] = useState(0);
  const [lastChecked, setLastChecked] = useState<Date>(new Date());
  const checkingRef = useRef(false);
  const wasOfflineRef = useRef(false);

  const checkServerStatus = useCallback(async () => {
    if (checkingRef.current) return;
    checkingRef.current = true;
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 3000);
      const response = await fetch(`${HEALTH_CHECK_URL}/health`, {
        method: 'GET',
        signal: controller.signal,
        cache: 'no-cache',
      });
      clearTimeout(timeoutId);
      setLastChecked(new Date());
      if (response.ok) {
        const recovered = wasOfflineRef.current;
        wasOfflineRef.current = false;
        setFailures(0);
        setServerStatus('online');
        if (recovered) window.location.reload();
      } else {
        wasOfflineRef.current = true;
        setFailures((f) => f + 1);
        setServerStatus('offline');
      }
    } catch {
      wasOfflineRef.current = true;
      setFailures((f) => f + 1);
      setServerStatus('offline');
    } finally {
      checkingRef.current = false;
    }
  }, []);

  useEffect(() => {
    void checkServerStatus();
    const timer = setInterval(() => void checkServerStatus(), 15000);
    const handleOnline = () => void checkServerStatus();
    window.addEventListener('online', handleOnline);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', handleOnline);
    };
  }, [checkServerStatus]);

  const showModal = serverStatus === 'offline' && failures >= 2;

  return (
    <>
      {/* شارة الحالة الدائمة */}
      <div
        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-bold flex-shrink-0 ${
          serverStatus === 'online'
            ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300'
            : serverStatus === 'offline'
              ? 'bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300'
              : 'bg-gray-100 text-gray-500 dark:bg-gray-700 dark:text-gray-300'
        }`}
        title={`${t('connectionStatus.lastCheck', { time: lastChecked.toLocaleTimeString(getLocaleFromLanguage(i18n.language), { hour: '2-digit', minute: '2-digit', second: '2-digit' }) })}`}
      >
        {serverStatus === 'online' ? (
          <Wifi className="h-3.5 w-3.5" />
        ) : (
          <WifiOff className="h-3.5 w-3.5" />
        )}
        <span className="hidden sm:inline">
          {serverStatus === 'online'
            ? t('connectionStatus.serverOnline', 'السيرفر متصل')
            : serverStatus === 'offline'
              ? t('connectionStatus.serverOffline', 'غير متصل بالسيرفر')
              : t('connectionStatus.checking', 'جارٍ الفحص…')}
        </span>
      </div>

      {/* نافذة الانقطاع مع إرشاد واضح */}
      {showModal ? (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black bg-opacity-75 backdrop-blur-sm p-4">
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl max-w-md w-full p-8 text-center">
            <div className="w-20 h-20 bg-red-100 dark:bg-red-900 rounded-full flex items-center justify-center mx-auto mb-6 animate-pulse">
              <AlertCircle className="w-12 h-12 text-red-600 dark:text-red-400" />
            </div>
            <h2 className="text-2xl font-bold text-gray-900 dark:text-gray-100 mb-3">
              {t('connectionStatus.offlineTitle', 'السيرفر متوقف')}
            </h2>
            <p className="text-gray-600 dark:text-gray-300 mb-6 leading-relaxed">
              {t(
                'connectionStatus.offlineDesc',
                'لا يصل التطبيق إلى برنامج السيرفر. تأكد أن MTE Systems يعمل على الجهاز الرئيسي وأن هذا الجهاز متصل بنفس الشبكة المحلية، ثم اضغط إعادة المحاولة.'
              )}
            </p>
            <div className="bg-gray-50 dark:bg-gray-700 rounded-lg p-4 mb-6">
              <div className="flex items-center justify-center gap-2 text-sm text-gray-600 dark:text-gray-300">
                <RefreshCw className="w-4 h-4 animate-spin" />
                <span>{t('connectionStatus.waiting', 'جارٍ إعادة الاتصال تلقائيًا…')}</span>
              </div>
              <div className="mt-2 text-xs text-gray-500 dark:text-gray-400">
                {t('connectionStatus.lastCheck', { time: lastChecked.toLocaleTimeString(getLocaleFromLanguage(i18n.language), { hour: '2-digit', minute: '2-digit', second: '2-digit' }) })}
              </div>
            </div>
            <div className="flex gap-3">
              <button
                onClick={() => { void checkServerStatus(); onRetry?.(); }}
                className="flex-1 flex items-center justify-center gap-2 px-6 py-3 bg-orange-600 hover:bg-orange-700 text-white rounded-lg font-medium transition-colors"
              >
                <RefreshCw className="w-5 h-5" />
                {t('common.retry', 'إعادة المحاولة')}
              </button>
              <button
                onClick={() => window.location.reload()}
                className="flex-1 px-6 py-3 bg-gray-200 hover:bg-gray-300 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-800 dark:text-gray-200 rounded-lg font-medium transition-colors"
              >
                {t('common.reload', 'إعادة تحميل')}
              </button>
            </div>
            <button
              onClick={() => navigate('/sync-status')}
              className="mt-3 inline-flex items-center gap-1.5 text-sm font-bold text-blue-600 hover:text-blue-700 dark:text-blue-400"
            >
              <Activity className="h-4 w-4" />
              {t('connectionStatus.checkSync', 'فحص حالة المزامنة والأجهزة')}
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
};

export default ConnectionStatus;
