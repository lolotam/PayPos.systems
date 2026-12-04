import { clockMinutes, crossesMidnight, type OpeningHoursValue } from './opening-hours.ts';
import { addCivilDays, instantOf, isoWeekdayOf, localParts } from './zoned-time.ts';

const LEGACY_OVERNIGHT_DELAY_MS = 60 * 60 * 1000;
const LEGACY_OVERNIGHT_GRACE_MS = 30 * 60 * 1000;

/**
 * ينسب الزيارة ليوم تقييم واحد بتوقيت فرعها؛ ذيل فترة الليل قبل الإغلاق يتبع يوم بدايتها.
 *
 * @param occurredAt لحظة الزيارة
 * @param timeZone المنطقة الفعّالة للفرع
 * @param openingHours مواعيد الفرع أو null عند عدم ضبطها
 * @returns يوم الطلب بصيغة YYYY-MM-DD
 */
export function requestDayOf(
  occurredAt: Date,
  timeZone: string,
  openingHours: OpeningHoursValue | null,
): string {
  const local = localParts(occurredAt, timeZone);
  if (openingHours === null || openingHours.length === 0) return local.date;
  const previousDate = addCivilDays(local.date, -1);
  const previousDay = openingHours.find((day) => day.weekday === isoWeekdayOf(previousDate));
  const inOvernightTail = previousDay?.intervals.some(
    (interval) => crossesMidnight(interval) && local.minutes < clockMinutes(interval.closes),
  );
  return inOvernightTail === true ? previousDate : local.date;
}

/**
 * يحسب آخر إغلاق بين فترات يوم الطلب، وينقل إغلاق الفترة الليلية إلى اليوم المدني التالي.
 *
 * @param day يوم الطلب بصيغة YYYY-MM-DD
 * @param timeZone المنطقة الفعّالة للفرع
 * @param openingHours مواعيد الفرع أو null عند عدم ضبطها
 * @returns لحظة آخر إغلاق، أو null بلا مواعيد لهذا اليوم
 */
export function dayClose(
  day: string,
  timeZone: string,
  openingHours: OpeningHoursValue | null,
): Date | null {
  if (openingHours === null || openingHours.length === 0) return null;
  const openingDay = openingHours.find((entry) => entry.weekday === isoWeekdayOf(day));
  // يوم ناقص من المواعيد أو قائمة فاضية أو مواعيد غير مضبوطة: كلها معناها «مفيش إغلاق معروف» (إجابة المالك RT-Q15، PP-66).
  if (openingDay === undefined || openingDay.intervals.length === 0) return null;
  const lastClose = Math.max(
    ...openingDay.intervals.map(
      (interval) => clockMinutes(interval.closes) + (crossesMidnight(interval) ? 1440 : 0),
    ),
  );
  return instantOf(day, lastClose, timeZone);
}

/**
 * يحدد نهاية يوم الطلب لقبول التسجيل المتأخر: آخر إغلاق أو منتصف الليل بلا إغلاق معروف.
 *
 * @param day يوم الطلب بصيغة YYYY-MM-DD
 * @param timeZone المنطقة الفعّالة للفرع
 * @param openingHours مواعيد الفرع أو null عند عدم ضبطها
 * @returns لحظة نهاية اليوم المحلي
 */
export function dayEnd(
  day: string,
  timeZone: string,
  openingHours: OpeningHoursValue | null,
): Date {
  return dayClose(day, timeZone, openingHours) ?? instantOf(addCivilDays(day, 1), 0, timeZone);
}

/** رفض مؤقت عند اكتشاف تثبيت مسبق ليوم طلب مختلف للزيارة نفسه أثناء جدولة متزامنة. */
export class SessionRequestDayMismatchError extends Error {
  /**
   * يحفظ معرّف الزيارة واليوم المتوقع واليوم المثبَّت لإعادة الجدولة على اليوم الصحيح.
   *
   * @param sessionId معرف الزيارة
   * @param expectedDay يوم الطلب الذي بدأت المعاملة قفله
   * @param persistedDay يوم الطلب المثبَّت فعلياً للزيارة
   */
  constructor(
    readonly sessionId: string,
    readonly expectedDay: string,
    readonly persistedDay: string,
  ) {
    super('SESSION_REQUEST_DAY_MISMATCH');
    this.name = 'SessionRequestDayMismatchError';
  }
}

/** بيانات طلب اليوم المدني السابق اللازمة للتحقق من شمول زيارة ليلية قديمة قبل تعديل المواعيد. */
export interface PreviousDayOvernightRequest {
  readonly businessDate: string;
  readonly branchId: string;
  readonly dueAt: Date;
  readonly sendDeadline: Date | null;
  readonly claimedAt?: Date | null;
}

/**
 * يحدد الزيارة التي سبقت القطع ولم يثبُت لها يوم طلب بعد: هي غامضة، فلا يُشتق لها يوم من مواعيد
 * الفرع الحالية، ولا تُنسب إلى طلب تقييم ولا تُطلب ولا تُنسب إلى منفذيه.
 *
 * @param visit حالة يوم الطلب المحفوظ للزيارة وعلامة كوكورت ما قبل القطع
 * @param visit.requestDay يوم الطلب المحفوظ على الزيارة أو null قبل تثبيته
 * @param visit.preCutover true عندما تكون الزيارة من الكوكورت الذي سبق القطع
 * @returns true عندما تكون الزيارة من كوكورت ما قبل القطع وبلا يوم مثبَّت
 */
export function isUnresolvedPreCutoverVisit(visit: {
  readonly requestDay: string | null;
  readonly preCutover: boolean;
}): boolean {
  return visit.preCutover && visit.requestDay === null;
}

/**
 * يحدد إن كان صف الطلب يصلح دليلاً تاريخياً: الطلب الملغى يبقى متاحاً لإحياءه، لكنه لا
 * يثبت يوم زيارة ولا حدّ تسجيل، فلا يدخل في التغطية التاريخية ولا في حدود التسجيل.
 *
 * @param request صف الطلب المقفول تحت القفل
 * @param request.status حالة الطلب المقفول
 * @returns true عندما يكون الطلب دليلاً تاريخياً
 */
export function isHistoricalEvidenceRequest(request: { readonly status: string }): boolean {
  return request.status !== 'CANCELLED';
}

/**
 * حد التسجيل الموثوق المُثبَت للزيارة المحفِّزة: الاسترداد التاريخي يثبت انتماءها بطلب فرع
 * الزيارة نفسه تحت قفل الطلب، فموعده النهائي المحفوظ هو حدّها الموثوق حتى بلا بنود نشطة؛
 * وإلا فلا حد مُثبَت، فلا يُشتق حدٌ من ساعات الفرع الحالية ولا من لحظة تسجيل الزيارة.
 *
 * @param usedLegacyOvernight هل حُسم اليوم باسترداد تاريخي
 * @param request صف الطلب المقفول تحت القفل
 * @param request.branchId فرع الطلب المقفول
 * @param request.sendDeadline الموعد النهائي المحفوظ للطلب
 * @param branchId فرع الزيارة المحفِّزة
 * @returns الحد الموثوق أو undefined بلا حد مُثبَت
 */
export function verifiedRecoveryCutoff(
  usedLegacyOvernight: boolean,
  request: { readonly branchId: string; readonly sendDeadline: Date | null } | null,
  branchId: string,
): Date | undefined {
  if (!usedLegacyOvernight) return undefined;
  if (request === null || request.branchId !== branchId) return undefined;
  return request.sendDeadline ?? undefined;
}

/**
 * يتحقق مما إذا كانت زيارة غير موسومة بيوم طلب قد شملها طلب اليوم المدني السابق لفرعها نفسه فعلياً قبل إزالة الساعات الليلية.
 * لا يكفي الموعد المسقوف بالإغلاق وحده دليلاً على الشمول: الطلب المُطالب به يثبت الشمول بلقطة المؤدين
 * وقت المطالبات، والطلب غير المُطالب به لا يثبت شيئاً إلا إذا كان موعد الاستحقاق غير مسقوف بسقف الإغلاق
 * — فحينها لا بد أن تكون الزيارة قد سُجِّلت قبل لحظة جدولة الطلب، أي قبل موعد الاستحقاق بساعة — لا أن
 * تكون قد حدثت فقط قبلها؛ فالطلب لم يرَ ما سُجّل بعد حسابه. وما عدا ذلك تبقى الزيارة على يومها المحسوب.
 *
 * @param visit هوية فرع الزيارة ولحظتا حدوثها وتسجيلها
 * @param visit.branchId معرف فرع الزيارة
 * @param visit.occurredAt لحظة حدوث الزيارة
 * @param visit.recordedAt لحظة تسجيل الزيارة إن توفرت
 * @param request بيانات طلب التقييم لليوم المدني السابق
 * @param requestBranchTimeZone المنطقة الفعّالة لفرع ذلك الطلب
 * @returns true فقط عندما يثبت نفس الفرع والموعد والإغلاق الليلي شمول الزيارة في ذلك الطلب دون امتصاص زيارات جديدة أو فروع أخرى
 */
export function isCoveredByPreviousDayOvernightRequest(
  visit: {
    readonly branchId: string;
    readonly occurredAt: Date;
    readonly recordedAt?: Date | undefined;
  },
  request: PreviousDayOvernightRequest,
  requestBranchTimeZone: string,
): boolean {
  if (visit.branchId !== request.branchId) return false;
  if (request.sendDeadline === null) return false;
  const closeMs = request.sendDeadline.getTime() - LEGACY_OVERNIGHT_GRACE_MS;
  if (localParts(new Date(closeMs), requestBranchTimeZone).date <= request.businessDate)
    return false;
  const occurredMs = visit.occurredAt.getTime();
  if (occurredMs >= closeMs) return false;
  const minExpectedDueMs = Math.min(occurredMs + LEGACY_OVERNIGHT_DELAY_MS, closeMs);
  if (request.dueAt.getTime() < minExpectedDueMs) return false;
  if (request.claimedAt !== undefined && request.claimedAt !== null) {
    // الطلب مُطالب به: لقطة المؤدين وقت المطالبات هي التي تقرر الشمول، فزيارة سُجّلت بعدها لا تدخله.
    if (visit.recordedAt === undefined) return false;
    const recordedMs = visit.recordedAt.getTime();
    if (recordedMs > request.sendDeadline.getTime()) return false;
    return recordedMs <= request.claimedAt.getTime();
  }
  // الطلب غير مُطالب به: الموعد المسقوف بالإغلاق لا يثبت متى جُدول الطلب، فيشترط موعد استحقاق
  // غير مسقوف — فمعه تكون لحظة جدولة الطلب معروفة قبل موعد الاستحقاق بساعة — وأن تكون الزيارة قد
  // سُجِّلت قبل تلك اللحظة؛ فالطلب لم يرَ ما سُجّل بعد حسابه.
  if (visit.recordedAt === undefined) return false;
  const recordedMs = visit.recordedAt.getTime();
  if (recordedMs > request.sendDeadline.getTime()) return false;
  if (request.dueAt.getTime() >= closeMs) return false;
  return recordedMs <= request.dueAt.getTime() - LEGACY_OVERNIGHT_DELAY_MS;
}
