import { useEffect, useState, useCallback, useRef } from 'react';
import { isDesktopApp } from '../utils/apiBase';
import { useApp } from '../context/AppContext';
import type { ExitModalProgress } from './ExitBackupModal';
import ExitConfirmModal, { ExitBlockers } from './ExitConfirmModal';
import { getOccupiedTablesCount, getOccupiedTablesNames, getUnpaidBillsLabelsByType } from '../utils/occupiedTablesHelper';
import { runBackupWithProgress } from '../utils/exitBackup';

const REM_KEY = 'mte.exitBackupChoice'; // ask | always | never
// يُرفع عند تأكيد الإغلاق حتى لا يعترض حارس beforeunload أمر الإغلاق (نفس دور bombaLogoutInProgress في تسجيل الخروج)
export const DESKTOP_QUITTING_FLAG = 'bombaDesktopQuitting';
const allowQuitBypass = () => { try { sessionStorage.setItem(DESKTOP_QUITTING_FLAG, 'true'); } catch {} };
const clearQuitBypass = () => { try { sessionStorage.removeItem(DESKTOP_QUITTING_FLAG); } catch {} };

/**
 * تدفق الخروج (برنامج الديسكتوب فقط) — يُركَّب على مستوى التطبيق ليعمل
 * مسجل دخول أو لا (شاشة الدخول أيضًا):
 * Main يرسل exit-prompt → نافذة الموقع (أو رد تلقائي حسب التذكر) →
 * الاختيار: نسخ (مع شريط نسبة) / خروج بلا نسخ / إلغاء.
 */
export default function DesktopExitFlow() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<ExitModalProgress>({ percent: 0, phase: 'idle', detail: '' });
  const [error, setError] = useState('');
  const [remember, setRemember] = useState(false);
  // موانع الإغلاق للنافذة الموحدة
  const [blockers, setBlockers] = useState<ExitBlockers>({
    occCount: 0, occNames: [], dCount: 0, dLabels: [], tCount: 0, tLabels: [],
  });
  const busyRef = useRef(false);
  const lastDoneAt = useRef(0);
  // إلغاء النسخ الجارية من زر × — تُتجاهل نتيجتها المتأخرة ولا تُرسل لـ Main
  const backupCancelRef = useRef(false);
  // مرجع حي للطاولات والفواتير حتى لا نعيد تسجيل مستمع IPC مع كل تحديث (تكرار المستمع = نوافذ مكررة)
  const { tables, bills } = useApp() as any;
  const tablesRef = useRef<any[]>(Array.isArray(tables) ? tables : []);
  tablesRef.current = Array.isArray(tables) ? tables : [];
  const billsRef = useRef<any[]>(Array.isArray(bills) ? bills : []);
  billsRef.current = Array.isArray(bills) ? bills : [];

  // (bd ثم startBackup أولًا: أي useCallback يعتمد عليهما يجب أن يأتي بعدهما — وإلا TDZ)
  const bd = (): any => {
    try {
      return (window as any)?.bombaDesktop || null;
    } catch {
      return null;
    }
  };

  const startBackup = useCallback(async (skipIfFreshMinutes = 0) => {
    if (busyRef.current) return { ok: false as const, message: 'نسخة جارية بالفعل' };
    busyRef.current = true;
    setBusy(true);
    setError('');
    setProgress({ percent: 0, phase: 'idle', detail: '' });
    try {
      const r = await runBackupWithProgress(
        (p) => setProgress({ percent: p.percent, phase: p.phase, detail: p.detail }),
        180000,
        skipIfFreshMinutes > 0 ? { skipIfFreshMinutes } : undefined
      );
      if (r.ok) {
        lastDoneAt.current = Date.now();
      } else {
        setError(r.message || 'فشل النسخ الاحتياطي');
      }
      return r;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, []);

  // المتابعة بعد تحذير الطاولات (أو مباشرة عند عدم وجود مشغول): اختيار النسخ حسب التذكر
  const proceedWithChoice = useCallback(() => {
    let c = 'ask';
    try {
      c = localStorage.getItem(REM_KEY) || 'ask';
    } catch {
      c = 'ask';
    }
    const bridge = bd();
    const reply = (action: string) => {
      try {
        bridge?.exitChoice({ action });
      } catch {}
    };
    setError('');
    setProgress({ percent: 0, phase: 'idle', detail: '' });
    if (c === 'never') {
      allowQuitBypass();
      reply('quit');
      return;
    }
    if (c === 'always') {
      allowQuitBypass();
      backupCancelRef.current = false;
      reply('backup');
      // تلقائي متذكر: تخطي ذكي (15 دقيقة نظيفة) — أما الضغط اليدوي فينسخ دائمًا
      void (async () => {
        const r = await startBackup(15);
        if (backupCancelRef.current) return;
        try {
          bridge?.exitBackupDone({ ok: !!r.ok, message: (r as any).message, fileName: (r as any).fileName });
        } catch {}
      })();
      return;
    }
    setRemember(false);
    setOpen(true);
  }, [startBackup]);

  useEffect(() => {
    if (!isDesktopApp) return;
    const bridge = bd();
    if (!bridge || typeof bridge.onExitPromptRequest !== 'function') return;
    let alive = true;
    const readOccupied = (): boolean => {
      try {
        return sessionStorage.getItem('bombaExitGuard') === 'true';
      } catch {
        return false;
      }
    };
    const replyDone = (ok: boolean, message?: string, fileName?: string) => {
      try {
        bridge.exitBackupDone({ ok, message, fileName });
      } catch {}
    };

    try {
      bridge.onExitPromptRequest(() => {
        if (!alive) return;
        // موانع الإغلاق: طاولات مشغولة أو دليفري/تيك أوي غير مدفوع
        const list = tablesRef.current || [];
        const bls = billsRef.current || [];
        const dLabels = getUnpaidBillsLabelsByType(bls, 'delivery');
        const tLabels = getUnpaidBillsLabelsByType(bls, 'takeaway');
        const b: ExitBlockers = {
          occCount: getOccupiedTablesCount(list),
          occNames: getOccupiedTablesNames(list),
          dCount: dLabels.length,
          dLabels,
          tCount: tLabels.length,
          tLabels,
        };
        setBlockers(b);
        const hasBlockers = b.occCount > 0 || b.dCount > 0 || b.tCount > 0;
        // بلا موانع: احترم التذكر (تخطي تلقائي) — مع الموانع: النافذة الموحدة دائمًا (أمان)
        if (!hasBlockers) {
          proceedWithChoice();
          return;
        }
        setError('');
        setProgress({ percent: 0, phase: 'idle', detail: '' });
        setRemember(false);
        setOpen(true);
      });
    } catch {}

    // شبكة أمان: Main قد يرسل exit-backup مباشرة (تدفق قديم) — ننفذ إن كنا خاملين
    try {
      if (typeof bridge.onExitBackupRequest === 'function') {
        bridge.onExitBackupRequest(() => {
          if (!alive) return;
          if (busyRef.current) return;
          if (Date.now() - lastDoneAt.current < 120000) {
            replyDone(true);
            return;
          }
          void (async () => {
            const r = await startBackup();
            replyDone(!!r.ok, (r as any).message, (r as any).fileName);
          })();
        });
      }
    } catch {}

    return () => {
      alive = false;
    };
  }, [startBackup, proceedWithChoice]);

  const persistRemember = (choice: string) => {
    try {
      if (remember) localStorage.setItem(REM_KEY, choice);
    } catch {}
  };

  const onBackup = () => {
    persistRemember('always');
    allowQuitBypass();
    backupCancelRef.current = false;
    try {
      bd()?.exitChoice({ action: 'backup' });
    } catch {}
    void (async () => {
      const r = await startBackup();
      if (backupCancelRef.current) return;
      try {
        bd()?.exitBackupDone({ ok: !!r.ok, message: (r as any).message, fileName: (r as any).fileName });
      } catch {}
      if ((r as any).ok) setOpen(false);
    });
  };

  const onSkip = () => {
    persistRemember('never');
    setOpen(false);
    allowQuitBypass();
    try {
      bd()?.exitChoice({ action: 'quit' });
    } catch {}
  };

  const onCancel = () => {
    // أثناء النسخ: إلغاء محلي — تُتجاهل النتيجة المتأخرة ويُبلغ Main بالإلغاء (بلا حوار)
    if (busyRef.current) {
      backupCancelRef.current = true;
      busyRef.current = false;
      setBusy(false);
      setError('');
      setProgress({ percent: 0, phase: 'idle', detail: '' });
      setOpen(false);
      clearQuitBypass();
      try {
        bd()?.exitBackupDone({ ok: false, cancelled: true, message: 'ألغى المستخدم النسخ الاحتياطي' });
      } catch {}
      return;
    }
    setOpen(false);
    clearQuitBypass();
    try {
      bd()?.exitChoice({ action: 'cancel' });
    } catch {}
  };

  return (
    <ExitConfirmModal
      open={open}
      mode="quit"
      busy={busy}
      progress={progress}
      error={error}
      blockers={blockers}
      remember={remember}
      setRemember={setRemember}
      showRemember
      onBackup={onBackup}
      onSkip={onSkip}
      onCancel={onCancel}
    />
  );
}
