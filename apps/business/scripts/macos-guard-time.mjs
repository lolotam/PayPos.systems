// الطوابع الزمنية بتاع الحارس: كل تاريخ بييجي من GitHub بيتقرأ بإيد إصرار، وأي تاريخ
// مش مفهوم بيتقفل فورًا (fail closed) بدل ما يتخمين.

// الطوابع الزمنية اللي GitHub بتبعتها بتاعة UTC بصيغة `YYYY-MM-DDTHH:MM:SS[.sss]Z` بس.
// `Date.parse` بيقبل كمان تاريخ من غير وقت، وبيحرّف تاريخ مش موجود (مثل 30 فبراير)
// للشهر اللي بعده، فالنص ده بيتقرأ بإيد إصرار: نفس الشكل، ونفس مكونات التقويم بعد التحويل.
const UTC_TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/;

/**
 * بداية دورة الشهر الحالي بـ UTC (ADR-0055 قرار 6: أول يوم في الشهر الميلادي).
 *
 * @param {number} nowMs الوقت الحالي بمللي ثانية
 * @returns {number} بداية الدورة بمللي ثانية
 */
export function cycleStartMs(nowMs) {
  if (!Number.isFinite(nowMs)) throw new Error('the current clock timestamp is invalid');
  const date = new Date(nowMs);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
}

/**
 * قراءة طابع زمني بصرامة: أي نص ناقص أو بايظ أو مش UTC يرفض فورًا (fail closed, #617).
 *
 * @param {string} raw النص كما وصل من GitHub أو من كاتب العقد
 * @param {string} label اسم الحقل في رسالة الرفض
 * @returns {number} الطابع بالمللي ثانية
 */
export function parseTimestamp(raw, label) {
  if (typeof raw !== 'string' || raw.trim() === '') throw new Error(`${label} is missing`);
  const match = UTC_TIMESTAMP.exec(raw.trim());
  if (match === null) throw new Error(`${label} is not a valid timestamp`);
  const parts = match.slice(1, 7).map(Number);
  const milliseconds = match[7] === undefined ? 0 : Number(match[7].padEnd(3, '0'));
  const parsed = Date.UTC(
    parts[0],
    parts[1] - 1,
    parts[2],
    parts[3],
    parts[4],
    parts[5],
    milliseconds,
  );
  const roundTrip = new Date(parsed);
  const sameCalendar =
    roundTrip.getUTCFullYear() === parts[0] &&
    roundTrip.getUTCMonth() === parts[1] - 1 &&
    roundTrip.getUTCDate() === parts[2] &&
    roundTrip.getUTCHours() === parts[3] &&
    roundTrip.getUTCMinutes() === parts[4] &&
    roundTrip.getUTCSeconds() === parts[5];
  if (!sameCalendar) throw new Error(`${label} is not a valid timestamp`);
  return parsed;
}
