/**
 * Occupied Tables Helper
 * الدوال المساعدة للتحقق من الطاولات المشغولة ومنع الخروج
 */

interface Table {
  _id?: string;
  id?: string;
  number?: number | string;
  name?: string;
  status?: 'empty' | 'occupied' | 'reserved' | 'dirty';
}

/**
 * التحقق من وجود طاولات مشغولة
 * @param tables - قائمة الطاولات
 * @returns عدد الطاولات المشغولة
 */
export const getOccupiedTablesCount = (tables: Table[] | null | undefined): number => {
  if (!tables || !Array.isArray(tables)) return 0;
  return tables.filter(t => t?.status === 'occupied').length;
};

/**
 * الحصول على أسماء الطاولات المشغولة
 * @param tables - قائمة الطاولات
 * @returns قائمة بأسماء/أرقام الطاولات المشغولة
 */
export const getOccupiedTablesNames = (tables: Table[] | null | undefined): string[] => {
  if (!tables || !Array.isArray(tables)) return [];
  return tables
    .filter(t => t?.status === 'occupied')
    .map(t => String(t?.name || t?.number || t?.id || 'Unknown'))
    .filter(Boolean);
};

/**
 * التحقق من إمكانية الخروج من التطبيق
 * @param tables - قائمة الطاولات
 * @returns true إذا كان يمكن الخروج بدون تحذير، false إذا كانت هناك طاولات مشغولة
 */
export const canSafelyLogout = (tables: Table[] | null | undefined): boolean => {
  return getOccupiedTablesCount(tables) === 0;
};

/**
 * رسالة التحذير عند وجود طاولات مشغولة
 * @param occupiedCount - عدد الطاولات المشغولة
 * @param occupiedNames - أسماء الطاولات المشغولة
 * @returns رسالة التحذير
 */
export const getOccupiedTablesWarningMessage = (
  occupiedCount: number,
  occupiedNames: string[],
  language: 'ar' | 'en' = 'ar'
): string => {
  if (occupiedCount === 0) return '';

  const namesText = occupiedNames.join('، ');

  if (language === 'ar') {
    return `⚠️ هناك ${occupiedCount} طاولة مشغولة (${namesText}). هل تريد فعلاً تسجيل الخروج/إغلاق التطبيق؟`;
  } else {
    return `⚠️ There are ${occupiedCount} occupied table(s) (${namesText}). Are you sure you want to logout/close the application?`;
  }
};

/**
 * حالات الفواتير غير المدفوعة بالكامل (موحدة مع باقي التطبيق)
 */
export const UNPAID_BILL_STATUSES = ['draft', 'partial', 'overdue'];

interface BillLike {
  status?: string;
  fulfillmentType?: string;
  billNumber?: string;
  customerName?: string;
  tableNumber?: string | number;
}

/**
 * الفواتير غير المدفوعة لنوع معين (delivery | takeaway)
 * @returns تسميات للعرض (رقم الفاتورة أو اسم العميل)
 */
export const getUnpaidBillsLabelsByType = (
  bills: BillLike[] | null | undefined,
  type: 'delivery' | 'takeaway'
): string[] => {
  if (!bills || !Array.isArray(bills)) return [];
  return bills
    .filter(
      (b) =>
        b &&
        UNPAID_BILL_STATUSES.includes(String(b.status || '').toLowerCase()) &&
        String(b.fulfillmentType || '').toLowerCase() === type
    )
    .map((b) => String(b.billNumber || b.customerName || ''))
    .filter(Boolean);
};

export const getUnpaidDeliveryCount = (bills: BillLike[] | null | undefined): number =>
  getUnpaidBillsLabelsByType(bills, 'delivery').length;

export const getUnpaidTakeawayCount = (bills: BillLike[] | null | undefined): number =>
  getUnpaidBillsLabelsByType(bills, 'takeaway').length;

/**
 * هل يوجد أي مانع للخروج/الإغلاق؟ طاولات مشغولة أو دليفري/تيك أوي غير مدفوع
 */
export const hasExitBlockers = (
  tables: Table[] | null | undefined,
  bills: BillLike[] | null | undefined
): boolean =>
  getOccupiedTablesCount(tables) > 0 ||
  getUnpaidDeliveryCount(bills) > 0 ||
  getUnpaidTakeawayCount(bills) > 0;

/**
 * رسالة التأكيد عند الموافقة على الخروج رغم وجود طاولات مشغولة
 * @param language - اللغة
 * @returns رسالة التأكيد
 */
export const getConfirmLogoutMessage = (language: 'ar' | 'en' = 'ar'): string => {
  if (language === 'ar') {
    return 'هل أنت متأكد من رغبتك في تسجيل الخروج؟ ستُفقد جميع الجلسات المشغولة على هذه الطاولات.';
  } else {
    return 'Are you sure you want to logout? All active sessions on these tables will be lost.';
  }
};
