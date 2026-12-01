import type postgres from 'postgres';

/** مهلة كل انتظار هنا: الانتظار غير المحدود يسيب جلسة معلّقة أو معاملة مفتوحة. */
export const WAIT_TIMEOUT_MS = 5_000;

/** مهلتا التصريف بعد الإيقاف أقصر، عشان مهلة الـ backfill + التصريف كله يخلص قبل testTimeout (20 ثانية). */
export const STOP_TIMEOUT_MS = 2_000;
export const SETTLE_AFTER_STOP_MS = 3_000;

/** وصف آخر backfill فضل شغّال بعد إيقافه في ملف الاختبار ده، لو حصل. */
let liveBackfill: string | undefined;

/** بيرمي لو backfill سابق في نفس الملف فضل حي: إعادة ضبط الـ fixture عليه هتتسابق معاه. */
export function assertNoLiveBackfill(): void {
  if (liveBackfill !== undefined) throw new Error(`fixture unsafe: ${liveBackfill}`);
}

export function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/**
 * ينتظر وعداً بمهلة صريحة: الانتظار غير المحدود يسيب الاختبار معلّقاً على قفل.
 * @param promise الوعد المرجوّ
 * @param what اسم ما ينتظره الاختبار، للرسالة
 * @param ms المهلة بالمللي ثانية
 * @returns نتيجة الوعد
 */
export async function within<T>(
  promise: Promise<T>,
  what: string,
  ms = WAIT_TIMEOUT_MS,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out: ${what}`)), ms);
    });
    return await Promise.race([promise, expired]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * يدي الـ backfill مهلة للتصريف، ولو عدّاها يوقفه بـ stop (بمهلة هو كمان) وينتظره تاني.
 * فشل stop نفسه ما بيوقفش التنظيف، لكن backfill لسه شغّال بعد المهلة التانية بيرمي: الاختبار اللي
 * بعده بيعيد ضبط نفس الـ fixture، والـ backfill الحي ممكن يمسك قفل أو يعدّل صفوفه.
 * @param settled وعد الـ backfill اللي ما بيرفضش (النتيجة متغلّفة)
 * @param stop بيوقف اتصال الـ backfill لما المهلة الأولى تعدّي
 */
export async function drainBackfill(
  settled: Promise<unknown>,
  stop: () => Promise<void>,
): Promise<void> {
  const drained = await within(settled, 'the backfill')
    .then(() => true)
    .catch(() => false);
  if (drained) return;
  console.warn('employee-number test backfill is still running after cleanup');
  await within(Promise.resolve().then(stop), 'the backfill stop', STOP_TIMEOUT_MS).catch(
    () => undefined,
  );
  await within(settled, 'the backfill to settle after stop', SETTLE_AFTER_STOP_MS).catch(
    (error: unknown) => {
      liveBackfill = 'an earlier backfill is still running after stop';
      throw error;
    },
  );
}

/**
 * ينهي كل اتصالات pospay_app على داتابيز الاختبار، لأن postgres.js ما بيلغيش الاستعلام لوحده.
 * بنستهدف الدور مش PID متسجّل قبل الـ backfill: الـ pool ممكن يشغّله على اتصال تاني أو بعد reconnect.
 * @param owner اتصال المالك اللي عنده صلاحية إنهاء اتصالات الأدوار التانية
 */
export async function terminateAppBackends(owner: postgres.Sql): Promise<void> {
  await owner`
    SELECT pg_terminate_backend(pid) FROM pg_stat_activity
    WHERE datname = current_database() AND usename = 'pospay_app' AND pid <> pg_backend_pid()`;
}
