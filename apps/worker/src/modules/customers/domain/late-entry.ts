import type { OpeningHoursValue } from './opening-hours.ts';
import { dayClose, dayEnd } from './request-day.ts';
import { localParts } from './zoned-time.ts';

const RECORDING_GRACE_MS = 30 * 60 * 1000;

/**
 * حدود التسجيل الموثوقة لزيارة: حد الطلب القائم وحد الزيارة المحفوظ على صفها.
 * كل حد مربوط بمصدره بالاسم، فلا يُخلط حد فرع بحد فرع آخر ولا يُشتق حد من لحظة التسجيل.
 */
export interface RecordingCutoffs {
  /** حد التسجيل التاريخي الموثوق للطلب القائم، ويبقى مقيداً بفرع الطلب. */
  readonly request?: Date | null | undefined;
  /** حد التسجيل المحفوظ على صف الزيارة، وهو حد فرع الزيارة هي وقت تثبيت يوم الطلب. */
  readonly session?: Date | null | undefined;
}

/**
 * يبني حد التسجيل التاريخي الموثوق لطلب قائم: الموعد النهائي المحفوظ للطلب إن وُجد، وإلا موعد
 * الاستحقاق المحفوظ مضافاً إليه مهلة التسجيل. الحد يأتي من جدولة الطلب المحفوظة لا من لحظة
 * التسجيل نفسها، فلا تمر أي زيارة لمجرد أنها سُجّلت متأخرة.
 *
 * @param sendDeadline الموعد النهائي المحفوظ للطلب أو null إن كان الفرع بلا ساعات
 * @param dueAt موعد استحقاق الطلب المحفوظ
 * @returns آخر لحظة تُقبل فيها تسجيلات الزيارة ضمن ذلك اليوم
 */
export function historicalRecordingCutoff(sendDeadline: Date | null, dueAt: Date): Date {
  return sendDeadline ?? new Date(dueAt.getTime() + RECORDING_GRACE_MS);
}

/**
 * يبني حد التسجيل الموثوق لفرع الزيارة نفسها في يوم طلبها: آخر إغلاق معروف لذلك اليوم في منطقة
 * الفرع، مضافاً إليه مهلة التسجيل. بلا إغلاق معروف لئلا يكون الفرع بلا ساعات في ذلك اليوم، فلا
 * يوجد حد موثوق، والنتيجة null. الحد لا يُشتق من لحظة التسجيل ولا من جدولة فرع آخر.
 *
 * @param day يوم الطلب بصيغة YYYY-MM-DD
 * @param timeZone المنطقة الفعّالة لفرع الزيارة
 * @param openingHours مواعيد فرع الزيارة أو null عند عدم ضبطها
 * @returns آخر لحظة تُقبل فيها تسجيلات الزيارة لذلك الفرع، أو null بلا إغلاق معروف
 */
export function trustedRecordedCutoff(
  day: string,
  timeZone: string,
  openingHours: OpeningHoursValue | null,
): Date | null {
  const close = dayClose(day, timeZone, openingHours);
  return close === null ? null : new Date(close.getTime() + RECORDING_GRACE_MS);
}

/**
 * يكتشف التسجيل الذي تجاوز نهاية يوم طلبه بأكثر من ثلاثين دقيقة؛ تمام الثلاثين مقبول.
 * حد التسجيل التاريخي يأتي من حد موثوق محفوظ في الطلب القائم، ولا يُشتق من لحظة التسجيل نفسها.
 * وحد الزيارة المحفوظ على صفها هو حد فرعها هي وقت تثبيت يوم الطلب، فهو المرجع النهائي وحده:
 * يُقاس على التسجيل مباشرةً، فلا تمدّه ساعات الفرع الحالية ولا حدود الطلبات الأخرى، لا حين
 * تطول ساعات الفرع ولا حين تُمسح. وغيابه لا يضيف أهلية فوق قاعدة الساعات الحالية وحد الطلب الخاص بفرع الزيارة.
 *
 * وحد الطلب التاريخي المغطّي للزيارة يسري في كل الأحوال، لا في ذيل فترة الليل وحده: فالطلب
 * المحفوظ يثبت أن الزيارة سُجِّلت قبل موعده النهائي، فلا يُرفض تسجيلها لمجرد أن ساعات الفرع
 * الحالية قصرت إغلاقها. وهو مقيَّد بفرع الزيارة، فلا يُقاس على فرع آخر، وهو لا يشدّ الحدّ أبداً:
 * فالساعات الحالية تبقى الحدّ الأقصر إن كان أقصر.
 *
 * @param recordedAt لحظة تسجيل الزيارة لا لحظة حدوثها
 * @param requestDay يوم الطلب المثبَّت أو المحسوب
 * @param timeZone المنطقة الفعّالة للفرع
 * @param openingHours مواعيد الفرع أو null عند عدم ضبطها
 * @param occurredAt لحظة حدوث الزيارة لاكتشاف الزيارات الليلية المثبَّتة عبر منتصف الليل
 * @param cutoffs حدود التسجيل الموثوقة أو undefined عند عدم توفر أي حد
 * @returns true عندما يجب استبعاد الزيارة من الجدولة والإسناد
 */
export function isLateEntry(
  recordedAt: Date,
  requestDay: string,
  timeZone: string,
  openingHours: OpeningHoursValue | null,
  occurredAt?: Date | undefined,
  cutoffs?: RecordingCutoffs | undefined,
): boolean {
  // حد الزيارة المحفوظ على صفها حد فرعها هي وقت تثبيت يوم الطلب، فيُقاس على التسجيل مباشرةً
  // ولا يمتد بمصدر آخر: تطويل ساعات الفرع أو مسحها لا يغيّر الحد المثبَّت.
  const sessionCutoff = cutoffs?.session ?? null;
  if (sessionCutoff !== null) return recordedAt.getTime() > sessionCutoff.getTime();
  const end = dayEnd(requestDay, timeZone, openingHours);
  let cutoffMs = end.getTime() + RECORDING_GRACE_MS;
  if (
    occurredAt !== undefined &&
    localParts(occurredAt, timeZone).date > requestDay &&
    end.getTime() < occurredAt.getTime()
  ) {
    cutoffMs = Math.max(cutoffMs, occurredAt.getTime() + RECORDING_GRACE_MS);
  }
  // حد الطلب التاريخي المغطّي للزيارة: يرفع الحدّ ولا يشدّه، فلا يُرفض تسجيلٌ قبل موعده
  // النهائي لمجرد أن ساعات الفرع الحالية قصرت إغلاقها، ولا يُقبل تسجيلٌ بعده.
  const requestCutoff = cutoffs?.request ?? null;
  if (requestCutoff !== null) cutoffMs = Math.max(cutoffMs, requestCutoff.getTime());
  return recordedAt.getTime() > cutoffMs;
}
