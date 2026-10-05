/**
 * التكلفة الفعلية للجلسة — للمنتهية من الحقول المخزنة، وللنشطة محسوبة حيًا
 * من الجهاز والوقت الفعلي (مطابق لمنطق السيرفر calculateCost).
 * مشترك بين الطاولات والفواتير — أي تعديل هنا ينعكس عليهما معًا.
 */
export const getLiveSessionCost = (session: any): number => {
  if (!session) return 0;
  if (session.status !== 'active') {
    return Number(session.finalCost) || Number(session.totalCost) || 0;
  }
  // للجلسات النشطة: احسب من الأجهزة والوقت الفعلي
  const device = session.deviceId;
  if (!device || typeof device !== 'object') {
    return Number(session.finalCost) || Number(session.totalCost) || 0;
  }
  const startMs = session.startTime ? new Date(session.startTime).getTime() : 0;
  if (!startMs) return 0;
  const now = Date.now();
  const getRate = (controllers: number) => {
    if (device.type === 'playstation' && device.playstationRates) {
      return device.playstationRates[String(controllers)] || 0;
    }
    return device.hourlyRate || 0;
  };
  let total = 0;
  if (!session.controllersHistory || session.controllersHistory.length === 0) {
    const durMin = Math.max(0, (now - startMs)) / 60000;
    const rate = getRate(session.controllers || 1);
    total = (durMin * rate) / 60;
    // مطابقة calculateCost (فرع no-history): ceil إذا كان الكسر من الساعات >= 0.5
    const hours = durMin / 60;
    const fracPart = hours - Math.floor(hours);
    return fracPart >= 0.5 ? Math.ceil(total) : Math.round(total);
  } else {
    for (const period of session.controllersHistory) {
      const pEnd = period.to ? new Date(period.to).getTime() : now;
      const pStart = period.from ? new Date(period.from).getTime() : 0;
      if (pStart && pEnd > pStart) {
        const durMin = (pEnd - pStart) / 60000;
        const rate = getRate(period.controllers || 1);
        total += (durMin * rate) / 60;
      }
    }
    // مطابقة calculateCost (فرع history): ceil/round على الساعات المكافئة بنفس المعدل
    const equivHours = total / (getRate(session.controllers || 1) || 1);
    const fracPart = equivHours - Math.floor(equivHours);
    return fracPart >= 0.5 ? Math.ceil(total) : Math.round(total);
  }
};

export default getLiveSessionCost;
