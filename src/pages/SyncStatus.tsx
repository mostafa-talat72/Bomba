import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { RefreshCw, Server, Database, Wifi, ListOrdered, Activity, Save, Clock, Crown, ShieldCheck } from 'lucide-react';
import api from '../services/api';
import { getLocaleFromLanguage } from '../utils/localeMapper';

const SyncStatus = () => {
  const { t, i18n } = useTranslation();
  const rtl = i18n.language === 'ar';
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [timeBusy, setTimeBusy] = useState(false);
  const [timeMsg, setTimeMsg] = useState<string | null>(null);
  const [lanRole, setLanRole] = useState<any>(null);
  const [roleBusy, setRoleBusy] = useState(false);
  const [systemHealth, setSystemHealth] = useState<any>(null);

  const handleTimeSync = async () => {
    setTimeBusy(true);
    setTimeMsg(null);
    try {
      const res: any = await api.syncLanTime();
      setTimeMsg(res?.message || (res?.success ? t('syncStatus.done') : t('syncStatus.failed')));
    } catch (e: any) {
      setTimeMsg(e?.message || t('syncStatus.failed'));
    } finally {
      setTimeBusy(false);
    }
  };

  const fetchOverview = useCallback(async () => {
    try {
      const res: any = await api.getSyncOverview();
      if (res?.success) {
        setData(res.data);
        setError(null);
      } else {
        setError(res?.message || t('syncStatus.failed'));
      }
    } catch (e: any) {
      setError(e?.message || t('syncStatus.failed'));
    } finally {
      setLoading(false);
    }
    try {
      const rr: any = await (api as any).getLanRole?.();
      if (rr?.success) setLanRole({ role: rr.role, eligible: rr.eligible, deviceClass: rr.deviceClass, primary: rr.primary, peers: rr.peers });
    } catch {}
    try {
      const sh: any = await (api as any).getSystemHealth?.();
      if (sh?.success) setSystemHealth(sh.data);
    } catch {}
  }, []);

  const handleRoleChange = async (patch: { eligible?: boolean; deviceClass?: 'fixed' | 'mobile' }) => {
    setRoleBusy(true);
    try {
      const res: any = await (api as any).setLanRole(patch);
      if (res?.success && res.role) setLanRole((prev: any) => ({ ...(prev || {}), ...res.role }));
      else setTimeMsg(res?.message || res?.error || t('syncStatus.failed'));
    } catch (e: any) {
      setTimeMsg(e?.message || t('syncStatus.failed'));
    } finally {
      setRoleBusy(false);
    }
  };

  useEffect(() => {
    fetchOverview();
    const id = setInterval(fetchOverview, 5000);
    return () => clearInterval(id);
  }, [fetchOverview]);

  const fmtDate = (d: any) => {
    if (!d) return '—';
    try { return new Date(d).toLocaleString(getLocaleFromLanguage(i18n.language)); } catch { return '—'; }
  };

  const Card = ({ icon, title, children, tone }: any) => (
    <div className="bg-white dark:bg-gray-800 rounded-2xl shadow border border-gray-200 dark:border-gray-700 p-5">
      <div className="flex items-center gap-2 mb-3">
        <span className={`p-2 rounded-xl ${tone}`}>{icon}</span>
        <h3 className="font-bold text-gray-900 dark:text-gray-100">{title}</h3>
      </div>
      <div className="space-y-2 text-sm">{children}</div>
    </div>
  );

  const Row = ({ k, v, ok, latin }: any) => (
    <div className="flex items-center justify-between gap-2">
      <span className="text-gray-500 dark:text-gray-400">{k}</span>
      <span data-digits={latin ? 'latin' : undefined} className={`font-semibold ${ok === true ? 'text-green-600' : ok === false ? 'text-red-600' : 'text-gray-800 dark:text-gray-100'}`}>
        {v}
      </span>
    </div>
  );

  const q = data?.queue || {};
  const w = data?.worker || {};
  const peers = data?.lan?.peers || [];
  const last = data?.lastBackup || {};
  const conns = data?.connections || {};

  return (
    <div className="p-4 md:p-6 min-h-screen bg-gray-50 dark:bg-gray-900" dir={rtl ? 'rtl' : 'ltr'}>
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between mb-4 sm:mb-6 gap-2">
        <h1 className="text-xl sm:text-2xl font-bold text-gray-900 dark:text-white">{t('nav.syncStatus')}</h1>
        <div className="flex items-center flex-wrap gap-2 w-full sm:w-auto">
          <button onClick={handleTimeSync} disabled={timeBusy} className="flex flex-1 sm:flex-none items-center justify-center gap-1.5 px-3 sm:px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-xl text-xs sm:text-sm font-bold">
            <Clock className="h-4 w-4 flex-shrink-0" />
            {timeBusy ? '...' : t('syncStatus.timeSync')}
          </button>
          <button
            onClick={async () => {
              setTimeBusy(true);
              try {
                const next = !(data?.lan?.timeSource === true);
                const res: any = await api.setLanTimeSource(next);
                setTimeMsg(res?.success ? (next ? t('syncStatus.timePinned') : t('syncStatus.timeUnpinned')) : t('syncStatus.failed'));
                fetchOverview();
              } finally {
                setTimeBusy(false);
              }
            }}
            disabled={timeBusy}
            className={`flex flex-1 sm:flex-none items-center justify-center gap-1.5 px-3 sm:px-4 py-2 disabled:opacity-50 text-white rounded-xl text-xs sm:text-sm font-bold ${data?.lan?.timeSource ? 'bg-amber-600 hover:bg-amber-700' : 'bg-gray-600 hover:bg-gray-700'}`}
          >
            📌 {data?.lan?.timeSource ? t('syncStatus.unpinTimeSource') : t('syncStatus.pinTimeSource')}
          </button>
          <button onClick={() => { setLoading(true); fetchOverview(); }} className="flex flex-1 sm:flex-none items-center justify-center gap-1.5 px-3 sm:px-4 py-2 bg-orange-600 hover:bg-orange-700 text-white rounded-xl text-xs sm:text-sm font-bold">
            <RefreshCw className={`h-4 w-4 flex-shrink-0 ${loading ? 'animate-spin' : ''}`} />
            {loading ? '...' : t('common.refresh')}
          </button>
        </div>
      </div>
      {timeMsg && (
        <div className="mb-4 p-3 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-xl text-blue-700 dark:text-blue-300 text-sm">
          {timeMsg}
        </div>
      )}

      {error && (
        <div className="mb-4 p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-xl text-red-700 dark:text-red-300 text-sm">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3 sm:gap-4">
        <Card icon={<Server className="h-5 w-5" />} title={t('nav.syncStatus') + ' — ' + (data?.device?.hostname || '')} tone="bg-blue-100 text-blue-600 dark:bg-blue-900/30">
          <Row k={t('syncStatus.deviceId')} v={(data?.device?.deviceId || '—').slice(0, 12)} latin />
          <Row k="IP" v={data?.lan?.localIP || '—'} latin />
          <Row k={t('syncStatus.time')} v={fmtDate(data?.device?.time)} />
        </Card>

        <Card icon={<Database className="h-5 w-5" />} title={t('syncStatus.dbTitle')} tone="bg-purple-100 text-purple-600 dark:bg-purple-900/30">
          <Row k="Atlas" v={conns?.atlas?.connected ?? conns?.atlas?.status ?? '—'} ok={conns?.atlas ? undefined : undefined} />
          <Row k={t('syncStatus.local')} v={conns?.local?.connected ?? conns?.local?.status ?? '—'} />
          <Row k={t('syncStatus.worker')} v={w?.isRunning === false ? '⛔' : w?.isPaused ? '⏸' : '▶'} />
          <Row k={t('syncStatus.success')} v={w?.successCount ?? w?.stats?.successCount ?? '—'} />
          <Row k={t('syncStatus.failedCount')} v={w?.failureCount ?? w?.stats?.failureCount ?? '—'} />
        </Card>

        <Card icon={<Wifi className="h-5 w-5" />} title={`LAN (${peers.length})`} tone="bg-green-100 text-green-600 dark:bg-green-900/30">
          {peers.length === 0 && <p className="text-gray-500 text-sm">{t('syncStatus.noPeers')}</p>}
          {peers.map((p: any) => {
            const off = typeof p.clockOffsetMs === 'number' ? p.clockOffsetMs : null;
            const offBad = off !== null && Math.abs(off) > 5000;
            const offWarn = off !== null && !offBad && Math.abs(off) > 1000;
            return (
              <div key={p.deviceId} className="bg-gray-50 dark:bg-gray-700/40 rounded-lg px-3 py-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-gray-800 dark:text-gray-100 text-sm">{p.name || t('syncStatus.device')}</span>
                  <span className="text-xs text-gray-500 font-mono" dir="ltr" data-digits="latin">{p.ip}:{p.port}</span>
                </div>
                <div className="flex items-center justify-between mt-1">
                  <span className="text-xs text-gray-500 dark:text-gray-400">{t('syncStatus.clockOffset')}</span>
                  <span className={`text-xs font-bold font-mono ${offBad ? 'text-red-600' : offWarn ? 'text-amber-600' : 'text-green-600'}`} dir="ltr" data-digits="latin">
                    {off === null ? '—' : Math.abs(off) < 1000 ? t('syncStatus.identical') : `${off > 0 ? '+' : ''}${(off / 1000).toFixed(1)}s`}
                  </span>
                </div>
                {offBad && (
                  <p className="text-[11px] text-red-600 mt-1">{t('syncStatus.clockMismatch')}</p>
                )}
              </div>
            );
          })}
        </Card>

        <Card icon={<Crown className="h-5 w-5" />} title={t('lanRole.title')} tone="bg-amber-100 text-amber-600 dark:bg-amber-900/30">
          <Row k={t('lanRole.role')} v={lanRole ? t(`lanRole.${lanRole.role}`) : '—'} ok={lanRole?.role === 'primary' ? undefined : lanRole?.role === 'standalone' ? false : undefined} />
          <Row k={t('lanRole.primary')} v={lanRole?.primary ? `${lanRole.primary.address || ''}:${lanRole.primary.port || ''}` : '—'} latin />
          <Row k={t('lanRole.class')} v={lanRole ? t(`lanRole.class_${lanRole.deviceClass}`) : '—'} />
          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="text-gray-500 dark:text-gray-400">{t('lanRole.eligible')}</span>
            <button
              disabled={roleBusy}
              onClick={() => handleRoleChange({ eligible: !(lanRole?.eligible !== false) })}
              className={`px-3 py-1 rounded-lg text-xs font-bold transition-all disabled:opacity-50 ${lanRole?.eligible !== false ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300' : 'bg-gray-200 text-gray-500 dark:bg-gray-700 dark:text-gray-400'}`}
            >
              {(lanRole?.eligible !== false) ? t('lanRole.eligibleOn') : t('lanRole.eligibleOff')}
            </button>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-gray-500 dark:text-gray-400">{t('lanRole.class')}</span>
            <div className="flex gap-1">
              {(['fixed', 'mobile'] as const).map(c => (
                <button
                  key={c}
                  disabled={roleBusy}
                  onClick={() => handleRoleChange({ deviceClass: c })}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all disabled:opacity-50 ${lanRole?.deviceClass === c ? 'bg-orange-500 text-white' : 'bg-gray-100 text-gray-500 dark:bg-gray-700 dark:text-gray-400'}`}
                >
                  {t(`lanRole.class_${c}`)}
                </button>
              ))}
            </div>
          </div>
          <p className="text-[11px] text-gray-400 dark:text-gray-500">{t('lanRole.rule')}</p>
        </Card>

        <Card icon={<ListOrdered className="h-5 w-5" />} title={t('syncStatus.queueTitle')} tone="bg-amber-100 text-amber-600 dark:bg-amber-900/30">
          <Row k={t('syncStatus.pending')} v={q.size ?? q.queueSize ?? 0} ok={(q.size ?? 0) === 0} />
          <Row k={t('syncStatus.lag')} v={q.syncLagSeconds ? `${q.syncLagSeconds}s` : '—'} ok={!q.isLagging} />
          <Row k={t('syncStatus.max')} v={q.maxSize ?? '—'} />
        </Card>

        <Card icon={<Save className="h-5 w-5" />} title={t('syncStatus.backupTitle')} tone="bg-teal-100 text-teal-600 dark:bg-teal-900/30">
          <Row k={t('syncStatus.last')} v={fmtDate(last?.at)} ok={last?.success} />
          <Row k={t('syncStatus.file')} v={last?.fileName || '—'} />
          <Row k={t('syncStatus.docs')} v={last?.documents ?? '—'} />
        </Card>

        <Card icon={<Activity className="h-5 w-5" />} title={t('syncStatus.healthTitle')} tone="bg-rose-100 text-rose-600 dark:bg-rose-900/30">
          <Row k={t('syncStatus.queueLagging')} v={q.isLagging ? '⚠️' : '✅'} ok={!q.isLagging} />
          <Row k={t('syncStatus.workerRunning')} v={w?.isRunning === false ? '⚠️' : '✅'} ok={w?.isRunning !== false} />
        </Card>

        <Card icon={<ShieldCheck className="h-5 w-5" />} title={t('syncStatus.systemHealthTitle', 'صحة النظام')} tone="bg-indigo-100 text-indigo-600 dark:bg-indigo-900/30">
          {!systemHealth ? (
            <p className="text-gray-500 text-sm">{t('syncStatus.checkingHealth', 'جارٍ فحص النظام…')}</p>
          ) : (
            <>
              {(systemHealth.indexes || []).map((ix: any) => (
                <Row
                  key={ix.label}
                  k={ix.label}
                  latin
                  v={ix.exists ? t('syncStatus.indexBuilt', 'مبني ✅') : t('syncStatus.indexMissing', 'غير مبني ⚠️')}
                  ok={ix.exists}
                />
              ))}
              <Row k={t('syncStatus.apiCallsHour', 'طلبات API (آخر ساعة)')} v={systemHealth.performance?.totalApiCalls ?? '—'} latin />
              <Row
                k={t('syncStatus.apiP95', 'زمن API p95')}
                v={systemHealth.performance?.apiP95Ms != null ? `${Math.round(systemHealth.performance.apiP95Ms)}ms` : '—'}
                latin
                ok={systemHealth.performance?.apiP95Ms == null || systemHealth.performance.apiP95Ms < 1000}
              />
              <Row
                k={t('syncStatus.lastBackupAge', 'عمر آخر نسخة')}
                v={systemHealth.backupHealth?.lastBackupAge != null ? `${Math.round(systemHealth.backupHealth.lastBackupAge)} ${t('syncStatus.hours', 'ساعة')}` : '—'}
                ok={!systemHealth.backupHealth?.stale}
              />
              {(systemHealth.slowRequests || []).slice(0, 3).map((s: any, i: number) => (
                <div key={i} className="flex items-center justify-between gap-2">
                  <span className="text-gray-500 dark:text-gray-400 truncate" title={s.endpoint}>{s.method ? `${s.method} ` : ''}{s.endpoint}</span>
                  <span className="font-semibold font-mono text-amber-600 whitespace-nowrap" dir="ltr" data-digits="latin">{s.durationMs}ms</span>
                </div>
              ))}
              {(systemHealth.slowRequests || []).length === 0 && (
                <p className="text-xs text-gray-400">{t('syncStatus.noSlowRequests', 'لا طلبات بطيئة مسجلة')}</p>
              )}
            </>
          )}
        </Card>
      </div>
    </div>
  );
};

export default SyncStatus;
