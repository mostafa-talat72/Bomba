// حفظ فلاتر الصفحات لكل مستخدم (localStorage) حتى لا يكرر نفس الاختيارات كل مرة.
// المفاتيح معزولة بالصفحة وبالمستخدم؛ أي بيانات تالفة تُتجاهل بأمان.
const PREFIX = 'mte:savedFilters:';

export function loadSavedFilters<T extends Record<string, unknown>>(page: string, userId: string | undefined, fallback: T): T {
  try {
    const raw = localStorage.getItem(`${PREFIX}${page}:${userId || 'anon'}`);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return fallback;
    return { ...fallback, ...(parsed as Partial<T>) };
  } catch {
    return fallback;
  }
}

export function saveSavedFilters(page: string, userId: string | undefined, value: Record<string, unknown>): void {
  try {
    localStorage.setItem(`${PREFIX}${page}:${userId || 'anon'}`, JSON.stringify(value));
  } catch { /* التخزين ممتلئ/غير متاح — الفلتر الحالي يظل يعمل في الذاكرة */ }
}
