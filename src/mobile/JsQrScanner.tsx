import { useEffect, useRef } from 'react';

// ماسح QR احتياطي خالص JS (بلا خدمات جوجل/MLKit):
// يعمل بالكاميرا مباشرة عبر getUserMedia داخل WebView — للهواتف التي
// يفشل فيها installGoogleBarcodeScannerModule (بلا Play Services أو بلا إنترنت).
export default function JsQrScanner({
  onResult,
  onClose,
}: {
  onResult: (text: string) => void;
  onClose: () => void;
}) {
  const divRef = useRef<HTMLDivElement>(null);
  const scannerRef = useRef<any>(null);
  const doneRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const mod: any = await import('html5-qrcode');
        if (cancelled || !divRef.current) return;
        const { Html5Qrcode } = mod;
        const id = 'js-qr-reader';
        const scanner = new Html5Qrcode(id, { verbose: false } as any);
        scannerRef.current = scanner;
        await scanner.start(
          { facingMode: 'environment' },
          { fps: 10, qrbox: (w: number, h: number) => ({ width: Math.floor(Math.min(w, h) * 0.7), height: Math.floor(Math.min(w, h) * 0.7) }) },
          (decoded: string) => {
            if (doneRef.current) return;
            doneRef.current = true;
            try {
              onResult(String(decoded || '').trim());
            } finally {
              try {
                scanner.stop().catch(() => {});
              } catch {}
            }
          },
          () => {}
        );
      } catch {
        if (!cancelled) onClose();
      }
    })();
    return () => {
      cancelled = true;
      try {
        scannerRef.current?.stop?.().catch(() => {});
      } catch {}
      try {
        scannerRef.current?.clear?.();
      } catch {}
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="fixed inset-0 z-[9999] bg-black flex flex-col" dir="rtl">
      <div className="flex items-center justify-between px-4 py-3 bg-black/80">
        <p className="text-white text-sm font-bold">وجّه الكاميرا للباركود</p>
        <button
          type="button"
          onClick={async () => {
            try {
              await scannerRef.current?.stop?.();
            } catch {}
            onClose();
          }}
          className="px-4 py-2 bg-white/15 text-white text-sm rounded-lg"
        >
          إلغاء
        </button>
      </div>
      <div className="flex-1 relative overflow-hidden">
        <div id="js-qr-reader" ref={divRef} className="absolute inset-0" />
      </div>
      <p className="text-white/70 text-xs text-center px-4 py-3 bg-black/80">
        يعمل بلا خدمات جوجل — امسح البطاقة الخضراء (بورت السيرفر)
      </p>
    </div>
  );
}
