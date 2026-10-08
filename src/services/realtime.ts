import { io, Socket } from 'socket.io-client';
import { API_BASE_URL } from '../utils/apiBase';

// سوکت مشترك خفيف لميزة مكالمات الدليفري (هاتف ↔ رئيسي):
// اتصال واحد إضافي لكل عميل، المصادقة بالتوكن، والانضمام لغرفة المنشأة تلقائيًا من السيرفر.
let sock: Socket | null = null;

export function getSharedSocket(): Socket | null {
  try {
    if (sock) {
      // استئناف نفس النسخة دائمًا — المستمعون المسجلون عليها باقون.
      // (التدمير وإعادة الإنشاء كان يقتل المستمعين: يعمل بعد الفتح ثم يصمت للأبد)
      try {
        if (!sock.connected) sock.connect();
      } catch {}
      return sock;
    }
    const base = String(API_BASE_URL || '').replace(/\/api\/?$/, '');
    const token = localStorage.getItem('token') || '';
    if (!base || !token) return null;
    sock = io(base, {
      path: '/socket.io/',
      auth: { token },
      // polling أولًا: يعبر الجسر الأصلي بموثوقية؛ ثم ترقية لـ websocket إن أمكن
      transports: ['polling', 'websocket'],
      reconnection: true,
    });
    try {
      sock.on('connect', () => {
        try {
          localStorage.setItem('mte.sockErr', JSON.stringify({ ok: true, at: Date.now() }));
        } catch {}
      });
      sock.on('connect_error', (e: any) => {
        try {
          const msg = String((e && (e.message || e.description)) || e || 'unknown');
          localStorage.setItem('mte.sockErr', JSON.stringify({ ok: false, msg: msg.slice(0, 120), at: Date.now() }));
        } catch {}
      });
      sock.on('disconnect', (reason: any) => {
        try {
          localStorage.setItem(
            'mte.sockErr',
            JSON.stringify({ ok: false, msg: `انقطع: ${String(reason || '').slice(0, 60)}`, at: Date.now() })
          );
        } catch {}
      });
    } catch {}
    return sock;
  } catch {
    return null;
  }
}

export function dropSharedSocket(): void {
  try {
    if (sock) sock.disconnect();
  } catch {}
  sock = null;
}

// حالة الاتصال المشترك للعرض التشخيصي (متصل/غير متصل) — بلا إنشاء اتصال جديد
export function sharedSocketStatus(): 'connected' | 'disconnected' {
  try {
    return sock && sock.connected ? 'connected' : 'disconnected';
  } catch {
    return 'disconnected';
  }
}

// تسجيل آخر إرسال (نوعه + هل كان الاتصال حيًا + الوقت) — يظهر في سجل التشخيص
export function noteSockEmit(type: string): void {
  try {
    localStorage.setItem(
      'mte.lastSockEmit',
      JSON.stringify({ type, connected: sharedSocketStatus() === 'connected', at: Date.now() })
    );
  } catch {}
}

// تسجيل آخر حدث مستقبل (للرئيسي: يثبت وصول بث الهاتف من عدمه)
export function noteSockRx(type: string): void {
  try {
    localStorage.setItem('mte.lastSockRx', JSON.stringify({ type, at: Date.now() }));
  } catch {}
}
