// حساب دقايق macOS (ADR-0055 قرار 6، قاعدة 3): الدقائق الفعلية للشغلانات اللي خلصت جوه
// دورة الشهر الحالية، + مهلة كل خانة محجوزة لسه سليمة لمالك تاني، + مهلة كل شغلانة macOS
// لسه شغالة مالها خانة ومش من تشغيلنا. الشغلانة الواحدة بتتقصّ مرة واحدة بس.

import { cycleStartMs, parseTimestamp } from './macos-guard-github.mjs';

const MINUTE_MS = 60_000;

/** هل الشغلانة دي شغالة على macOS؟ */
function isMacosJob(job) {
  return job.labels.some((label) => label === 'macos' || label.startsWith('macos-'));
}

/**
 * هل الشغلانة ما اشتغلتش أصلاً؟ شغلانة متخطّاة (skipped) ما اختش runner ولا دقيقة،
 * فمفيش اللي تاخد منها حاجة.
 *
 * @param {{ conclusion: string | null }} job الشغلانة
 * @returns {boolean}
 */
function neverRan(job) {
  return job.conclusion === 'skipped';
}

/**
 * الدقائق الفعلية لشغلانة خلصت، جوه دورة الشهر الحالية بس.
 *
 * شغلانة مبدأت في الشهر اللي فات وخلصت في الشهر ده معرفتش تاريخ بدايتها، فبنحسب بس
 * الجزء اللي جوه الدورة (الـ rollover ما بيضيّعش دقايق قابلة للفوترة).
 *
 * الطوابع اللي GitHub بيرجّعها لعندة إعادة تشغيل بتتخلط بين المحاولات: المحاولة
 * الجديدة بتاخد تاريخ بداية المحاولة القديمة وتاريخ نهاية قديمة كمان، فبتلاقي
 * `completed_at` قبل `started_at`. الدقائق الحقيقية مش معروفة في الحالة دي، بس
 * الشغلانة ما تقدرش تستهلك أكتر من مهلة الشغلانة نفسها — GitHub بيقتلها عندها —
 * فبنحسب المهلة كلها. ده حدّ أعلى مضمون، مش تقدير: العدّ ما بيقلّش أبداً.
 *
 * @param {{ startedAt: number | null, completedAt: number | null }} job أوقات الشغلانة
 * @param {number} cycleStart بداية دورة الشهر الحالي بمللي ثانية
 * @param {number} timeoutMinutes مهلة الشغلانة: أقصى دقايق تقدر تستهلكها شغانة واحدة
 * @returns {number} الدقائق جوه الدورة، مقرّبة لفوق
 */
export function finishedJobMinutes(job, cycleStart, timeoutMinutes) {
  // شغلانة معروفة إنها مبدأتش: ما استهلكتش دقيقة macOS واحدة.
  if (job.startedAt === null) return 0;
  if (!Number.isFinite(job.startedAt)) throw new Error('the job has a non-finite timestamp');
  if (job.completedAt === null) return timeoutMinutes;
  if (!Number.isFinite(job.completedAt)) throw new Error('the job has a non-finite timestamp');
  if (job.completedAt < job.startedAt) return timeoutMinutes;
  const from = Math.max(job.startedAt, cycleStart);
  if (job.completedAt <= from) return 0;
  return Math.ceil((job.completedAt - from) / MINUTE_MS);
}

/**
 * عدّ دقايق macOS المستخدمة قبل الحجز الجديد.
 * الخانات المحجوزة لمالكي هما (نفس الحجز اللي بيتعمل دلوقتي) مش بتتحسب، لأنها هي
 * الشغلانة اللي الحجز بيحجز ليها — وهي اللي السقف بيتحسب عليها.
 *
 * @param {object[]} jobs شغلانات macOS المقروءة من تاريخ الشهر
 * @param {{ slots: object[], timeoutMinutes: number, leaseMinutes: number, now: number, owners: Set<string>, run: string }} context
 * @returns {number} الدقائق المستخدمة
 */
export function countMacosMinutes(jobs, { slots, timeoutMinutes, leaseMinutes, now, owners, run }) {
  const cycleStart = cycleStartMs(now);
  const heldRuns = new Set();
  let total = 0;
  for (const slot of slots) {
    const leaseEnd = parseTimestamp(slot.leaseEnd, 'slot leaseEnd');
    if (leaseEnd <= now) continue;
    heldRuns.add(String(slot.owner).split('/').slice(0, 2).join('/'));
    if (owners.has(slot.owner)) continue;
    total += timeoutMinutes;
  }
  const counted = new Set();
  for (const [index, job] of jobs.entries()) {
    if (!isMacosJob(job)) continue;
    // الشغلانة الواحدة بتتقصّ مرة واحدة بس، حتى لو ظهرت أكتر من مرة في نفس القراءة.
    const key = `${job.runId}/${job.runAttempt}/${job.jobId ?? index}`;
    if (counted.has(key)) continue;
    counted.add(key);
    // شغلانة متخطّاة ما اختش runner: صفر دقايق.
    if (neverRan(job)) continue;
    const finished = job.conclusion !== null && job.conclusion !== undefined;
    if (finished) {
      total += finishedJobMinutes(job, cycleStart, timeoutMinutes);
      continue;
    }
    const jobRun = `${job.runId}/${job.runAttempt}`;
    if (jobRun === run || heldRuns.has(jobRun)) continue;
    const refTime = job.startedAt ?? job.createdAt ?? null;
    if (refTime !== null) {
      if (!Number.isFinite(refTime)) throw new Error('the running job has a non-finite timestamp');
      // أي شغلانة اتلغت قبل البدء أو فضلت من غير ما تخلص بعد الإيجار بتقع تلقائيًا (#540).
      if (now - refTime >= leaseMinutes * MINUTE_MS) continue;
    }
    // شغلانة مستنية من غير تاريخ خاص بيها: مينفعش نقول إنها قديمة، فبتتحسب على مهلة
    // الشغلانة (fail closed).
    total += timeoutMinutes;
  }
  return total;
}
