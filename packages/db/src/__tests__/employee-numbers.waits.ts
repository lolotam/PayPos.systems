import postgres from 'postgres';

/** مهلة كل انتظار هنا: الانتظار غير المحدود يسيب جلسة معلّقة أو معاملة مفتوحة. */
export const WAIT_TIMEOUT_MS = 5_000;

/** مهلتا التصريف بعد الإيقاف أقصر، عشان مهلة الـ backfill + التصريف كله يخلص قبل testTimeout (20 ثانية). */
export const STOP_TIMEOUT_MS = 2_000;
export const SETTLE_AFTER_STOP_MS = 3_000;

/** وعود الـ backfills اللي لسه شغّالة في الملف ده، عشان إعادة ضبط الـ fixture ما تتسابقش معاها. */
const liveBackfills = new Set<Promise<unknown>>();

/**
 * يسجّل وعد backfill حي لحد ما يستقر، من غير ما يغيّر نتيجته ولا يعمل رفض غير مراقَب.
 *
 * @param settled وعد الـ backfill اللي المفروض يتراقَب
 * @returns نفس الوعد
 */
export function trackBackfill<T>(settled: Promise<T>): Promise<T> {
  liveBackfills.add(settled);
  // then بمعالجين بدل finally: finally بيرجّع وعد بيترفض لو الـ backfill رفض، ومحدش بيراقبه.
  const forget = (): void => {
    liveBackfills.delete(settled);
  };
  void settled.then(forget, forget);
  return settled;
}

/**
 * ينتظر أي backfills سابقة تستقر قبل ما الـ fixture يتعاد ضبطه. لو عدّت المهلة، بيرمي خطأ
 * «fixture unsafe»، ولما الـ backfill يستقر متأخر الـ Set بتفضى والانتظار اللي بعده بينجح.
 * بينتظر لقطة من الـ backfills وقت النداء بس؛ ده كفاية لأن إعادة الضبط بتحصل قبل ما أي backfill جديد يبدأ.
 */
export async function awaitNoLiveBackfill(): Promise<void> {
  if (liveBackfills.size === 0) return;
  try {
    await within(
      Promise.allSettled([...liveBackfills]),
      'earlier backfills before fixture reset',
      SETTLE_AFTER_STOP_MS,
    );
  } catch {
    throw new Error('fixture unsafe: an earlier backfill is still running');
  }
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
  await within(settled, 'the backfill to settle after stop', SETTLE_AFTER_STOP_MS);
}

/**
 * ينهي كل اتصالات pospay_app على داتابيز الاختبار، لأن postgres.js ما بيلغيش الاستعلام لوحده.
 * بنستخدم اتصال one-shot منفصل عن pool المالك المشترك، عشان استعلام إنهاء معلّق ما ياخدش مكانه،
 * والاستعلام نفسه محدود بمهلة والاتصال بيتقفل فوراً بعدها، فما يفضلش اتصال سايب لو علّق.
 *
 * @param ownerUrl رابط اتصال المالك اللي عنده صلاحية إنهاء اتصالات الأدوار التانية
 */
export async function terminateAppBackends(ownerUrl: string): Promise<void> {
  const owner = postgres(ownerUrl, { max: 1, onnotice: () => undefined });
  try {
    // الاستعلام نفسه متتبَّع: لو المهلة عدّت وهو لسه ماشي، إعادة الضبط اللي بعده تستناه
    // لحد ما يخلص أو يتقطع بقفل الاتصال، فما يقتلش اتصالات الاختبار اللي بعده.
    const query = trackBackfill(
      owner`
        SELECT pg_terminate_backend(pid) FROM pg_stat_activity
        WHERE datname = current_database() AND usename = 'pospay_app' AND pid <> pg_backend_pid()`.then(
        () => undefined,
      ),
    );
    await within(query, 'terminating pospay_app backends', STOP_TIMEOUT_MS);
  } finally {
    await owner.end({ timeout: 0 });
  }
}

/**
 * بوابة تفتح معاملة واحدة في كل مرة: الـ backfill بيستنى التصريح، والـ harness بيفتح البوابة بعد ما
 * يتبني حالته، فالمزامنة مضمونة بالأقفال مش بانتظار زمني.
 */
export class TransactionGate {
  private readonly waiting: Array<() => void> = [];
  private readonly taken: Array<() => void> = [];
  private open: () => void = () => {};
  private signalled: Promise<void> = new Promise<void>((resolve) => {
    this.open = resolve;
  });
  private released = false;

  /** يسجّل طلب معاملة من الـ backfill ويفتح التصريح ليه. */
  request(): Promise<void> {
    if (this.released) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.waiting.push(resolve);
      this.open();
    });
  }

  /** ينتظر الطلب القادم من الـ backfill ويرجّع دالة تصديره. */
  async take(): Promise<() => void> {
    for (;;) {
      const open = this.waiting.shift();
      if (open !== undefined) {
        this.taken.push(open);
        return open;
      }
      this.signalled = new Promise<void>((resolve) => {
        this.open = resolve;
      });
      if (this.waiting.length > 0) continue;
      await this.signalled;
    }
  }

  /** يفتح البوابة للكل: التصاريح المأخوذة لازم ترجع حتى لو التجهيز فشل، والجولات الباقية ما تنتظرش. */
  release(): void {
    this.released = true;
    for (const resolve of [...this.taken.splice(0), ...this.waiting.splice(0)]) resolve();
  }
}

/** نتيجة backfill متغلّفة: مش بترفض، عشان الاختبار يقدر يقرر إمتى يرمي. */
type SettledBackfill = Promise<{ ok: true } | { ok: false; error: unknown }>;

/**
 * ياخد تصريح الجولة الجاية من البوابة بمهلة: لو الـ backfill خلص أو رفض قبل الجولة، ما فيش تصريح
 * هيجيلنا، فبنخرج بدل ما نستنى.
 *
 * @param gate بوابة المعاملات
 * @param settled نتيجة الـ backfill (مش بترفض أبداً)
 * @param what اسم الجولة، للرسالة
 * @returns دالة تصدير التصريح
 */
export async function takeGate(
  gate: TransactionGate,
  settled: SettledBackfill,
  what: string,
): Promise<() => void> {
  const stopped = settled.then((result) => {
    if (!result.ok) throw result.error;
  });
  const open = await within(Promise.race([gate.take(), stopped]), what);
  if (open === undefined) throw new Error(`the backfill stopped before ${what}`);
  return open;
}
