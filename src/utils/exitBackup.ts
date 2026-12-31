import { useEffect, useState, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../services/api';
import { API_BASE_URL } from '../utils/apiBase';

export interface BackupProgress {
  percent: number;
  phase: string;
  detail: string;
}

export interface BackupResult {
  ok: boolean;
  fileName?: string;
  message?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function phaseLabel(t: (k: string, fb: string) => string, phase: string): string {
  const map: Record<string, string> = {
    idle: t('exitBackup.ph starting', 'البدء...'),
    scan: t('exitBackup.ph.scan', 'فحص قاعدة البيانات...'),
    dump: t('exitBackup.ph.dump', 'نسخ البيانات...'),
    encode: t('exitBackup.ph.encode', 'تجهيز الملف...'),
    compress: t('exitBackup.ph.compress', 'ضغط النسخة...'),
    write: t('exitBackup.ph.write', 'حفظ الملف...'),
    verify: t('exitBackup.ph.verify', 'التحقق من السلامة...'),
    copy: t('exitBackup.ph.copy', 'نسخ احتياطي ثانوي...'),
    done: t('exitBackup.ph.done', 'اكتمل'),
    error: t('exitBackup.ph.error', 'خطأ'),
  };
  return map[phase] || phase;
}

/**
 * تشغيل نسخة احتياطية مع تقدم حي (%):
 * - مسجل دخول → POST /api/backup/create (ينتظر الاكتمال) + استطلاع /api/backup/progress.
 * - بلا توكن/401 → مسار loopback (نفس الجهاز، بلا توكن) بدء + استطلاع.
 * تُستخدم عند الإغلاق وتسجيل الخروج (ديسكتوب فقط).
 * - الضغط اليدوي (opts.skipIfFreshMinutes غائب/0): ينسخ دائمًا — احترامًا لنية المستخدم الصريحة.
 * - التلقائي (تذكر "دائمًا"): يمرر 15 دقيقة للتخطي الذكي (نسخة حديثة نظيفة).
 */
export async function runBackupWithProgress(
  onProgress: (p: BackupProgress) => void,
  timeoutMs = 180000,
  opts?: { skipIfFreshMinutes?: number }
): Promise<BackupResult> {
  const report = (percent: number, phase: string, detail = '') => {
    try {
      onProgress({ percent: Math.max(0, Math.min(100, Math.round(percent))), phase, detail });
    } catch {}
  };
  const loopBase = String(API_BASE_URL || '').replace(/\/api\/?$/, '');
  const skipMin = Math.max(0, Number(opts?.skipIfFreshMinutes) || 0);
  const token = (() => {
    try {
      return localStorage.getItem('token') || '';
    } catch {
      return '';
    }
  })();

  const pollProgress = async (url: string, headers?: any, deadline = Date.now() + timeoutMs) => {
    for (;;) {
      if (Date.now() > deadline) return null;
      try {
        const r = await fetch(url, { headers });
        const j: any = await r.json().catch(() => null);
        const p = j?.data || j;
        if (p && typeof p.percent === 'number') {
          report(Number(p.percent) || 0, String(p.phase || ''), String(p.detail || ''));
          if (p.done) {
            if (p.ok) return { ok: true as const, fileName: String(p.fileName || '') };
            return { ok: false as const, message: String(p.error || 'فشل النسخ الاحتياطي') };
          }
        }
      } catch {}
      await sleep(500);
    }
  };

  // 1) مسار الدخول: بدء + استطلاع متوازي (الفشل السريع يوقف الاستطلاع فورًا)
  if (token) {
    report(1, 'idle');
    const deadline = Date.now() + timeoutMs;
    const authedHeaders = { Authorization: `Bearer ${token}` };
    let createSettled: any = null;
    let createFailed = false;
    let createErr: any = null;
    const createP = (async () => {
      try {
        createSettled = await api.post('/backup/create', skipMin > 0 ? { skipIfFreshMinutes: skipMin } : {});
      } catch (e: any) {
        createFailed = true;
        createErr = e;
      }
    })();
    for (;;) {
      if (Date.now() > deadline) break;
      try {
        const r = await fetch(`${loopBase}/api/backup/progress`, { headers: authedHeaders });
        const j: any = await r.json().catch(() => null);
        const p = j?.data || j;
        if (p && typeof p.percent === 'number') {
          report(Number(p.percent) || 0, String(p.phase || ''), String(p.detail || ''));
          if (p.done) {
            await createP.catch(() => {});
            if (p.ok) return { ok: true, fileName: String(p.fileName || '') };
            return { ok: false, message: String(p.error || 'فشل النسخ الاحتياطي') };
          }
        }
      } catch {}
      if (createFailed || (createSettled && !createSettled.success)) break;
      if (createSettled && createSettled.success) {
        const fn = String(createSettled?.data?.fileName || createSettled?.fileName || '');
        report(100, 'done');
        return { ok: true, fileName: fn };
      }
      await sleep(500);
    }
    await createP.catch(() => {});
    if (createSettled && createSettled.success) {
      const fn = String(createSettled?.data?.fileName || createSettled?.fileName || '');
      report(100, 'done');
      return { ok: true, fileName: fn };
    }
    const status = (createErr as any)?.status ?? (createErr as any)?.response?.status;
    const msg = String(createSettled?.message || (createErr as any)?.message || '');
    const unauthorized = status === 401 || /401|unauthorized|غير مصرح/i.test(msg);
    if (!unauthorized) return { ok: false, message: msg || 'فشل إنشاء النسخة الاحتياطية' };
    // 401/انتهاء الجلسة → سقط لمسار loopback أدناه
  }

  // 2) مسار loopback (نفس الجهاز، بلا توكن): بدء ناري + استطلاع
  try {
    report(1, 'idle');
    const deadline = Date.now() + timeoutMs;
    const start = await fetch(`${loopBase}/api/backup/local/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(skipMin > 0 ? { skipIfFreshMinutes: skipMin } : {}),
    }).catch(() => null);
    const sj: any = start ? await start.json().catch(() => null) : null;
    if (start && start.status === 429) {
      return { ok: false, message: 'طلب متكرر — انتظر دقيقة قبل إعادة المحاولة' };
    }
    if (!sj?.success && !sj?.started) {
      // قد تكون نسخة جارية أصلًا (المجدول) — راقب التقدم على أي حال
    }
    const res = await pollProgress(`${loopBase}/api/backup/local/progress`, undefined, deadline);
    if (res) return res as BackupResult;
    return { ok: false, message: 'انتهت المهلة قبل اكتمال النسخ الاحتياطي' };
  } catch (e: any) {
    return { ok: false, message: String((e && e.message) || 'تعذر الاتصال بالسيرفر') };
  }
}

export { phaseLabel };
