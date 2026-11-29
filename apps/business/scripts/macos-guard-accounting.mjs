// حساب دقايق macOS (ADR-0055 قرار 6، قاعدة 3): الدقائق الفعلية للشغلانات اللي خلصت جوه
// دورة الشهر الحالية، + مهلة كل خانة محجوزة لسه سليمة لمالك تاني، + مهلة كل شغلانة macOS
// لسه شغالة مالها خانة ومش من تشغيلنا.
//
// الشغلانة الواحدة بتتقصّ مرة واحدة بس: لو خلصت وبات ليها خانة لسه سليمة (شغلانة تانية
// لسه شغالة في نفس التشغيل)، بدقايقها الفعلية هي اللي بتتحسب — مش المهلة كمان. ولو
// المطابقة مش مؤكدة، الفاحص بيحتفظ بالاحتساب المتحفّظ (fail closed).

import { cycleStartMs, parseTimestamp } from './macos-guard-time.mjs';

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
 * بداية مجهولة (مفيش `started_at`) نفس الكلام: الشغلانة ممكن تكون اشتغلت، فبنحسب
 * المهلة كلها. الاستثناء الوحيد هو الشغلانة اللي المعدل يقول إنها متخطّاة، ودي
 * بتتوقف قبل الوصول هنا.
 *
 * @param {{ startedAt: number | null, completedAt: number | null }} job أوقات الشغلانة
 * @param {number} cycleStart بداية دورة الشهر الحالي بمللي ثانية
 * @param {number} timeoutMinutes مهلة الشغلانة: أقصى دقايق تقدر تستهلكها شغانة واحدة
 * @returns {number} الدقائق جوه الدورة، مقرّبة لفوق
 */
export function finishedJobMinutes(job, cycleStart, timeoutMinutes) {
  // بداية مجهولة: ما نعرفش إن الشغلانة ما اشتغلتش، فبنحسب المهلة كلها (fail closed).
  if (job.startedAt === null) return timeoutMinutes;
  if (!Number.isFinite(job.startedAt)) throw new Error('the job has a non-finite timestamp');
  if (job.completedAt === null) return timeoutMinutes;
  if (!Number.isFinite(job.completedAt)) throw new Error('the job has a non-finite timestamp');
  if (job.completedAt < job.startedAt) return timeoutMinutes;
  const from = Math.max(job.startedAt, cycleStart);
  if (job.completedAt <= from) return 0;
  return Math.ceil((job.completedAt - from) / MINUTE_MS);
}

/**
 * هل الشغلانة دي هي اللي الخانة المحجوزة بتحجز ليها؟ مفتاح المالك هو
 * `runId/runAttempt/jobKey/flavour`، واسم الشغلانة عند GitHub هو `jobKey flavour`.
 * أي اختلاف (تشغيل مختلف، محاولة مختلفة، اسم مختلف) = مطابقة مش مؤكدة.
 *
 * @param {{ runId: string, runAttempt: string, name: string | null }} job الشغلانة
 * @param {string} owner مفتاح المالك بتاع الخانة
 * @returns {boolean}
 */
function matchesSlotOwner(job, owner) {
  const parts = owner.split('/');
  if (parts.length !== 4) return false;
  const [runId, runAttempt, jobKey, flavour] = parts;
  if (String(job.runId) !== runId) return false;
  if (String(job.runAttempt) !== runAttempt) return false;
  if (typeof job.name !== 'string') return false;
  return job.name === `${jobKey} ${flavour}`;
}

/**
 * الخانات المحجوزة لسه سليمة (الإيجار مش خلص): بس اللي بتتحسب على غيرنا.
 *
 * @param {object[]} slots الخانات المقروءة
 * @param {number} now الوقت الحالي
 * @returns {object[]} الخانات السليمة
 */
function liveReservations(slots, now) {
  const live = [];
  for (const slot of slots) {
    const leaseEnd = parseTimestamp(slot.leaseEnd, 'slot leaseEnd');
    if (leaseEnd > now) live.push(slot);
  }
  return live;
}

/**
 * تقسيم شغلانات macOS المقروءة: اللي خلصت واللي لسه شغالة أو مستنية. الشغلانة
 * الواحدة بتتقصّ مرة واحدة بس، حتى لو ظهرت أكتر من مرة في نفس القراءة، والشغلانة
 * المتخطّاة (ما اختش runner) بتتقفل من غير وقت.
 *
 * @param {object[]} jobs شغلانات macOS المقروءة من تاريخ الشهر
 * @returns {{ finished: object[], running: object[] }}
 */
function splitJobsByState(jobs) {
  const counted = new Set();
  const finished = [];
  const running = [];
  for (const [index, job] of jobs.entries()) {
    if (!isMacosJob(job)) continue;
    const key = `${job.runId}/${job.runAttempt}/${job.jobId ?? index}`;
    if (counted.has(key)) continue;
    counted.add(key);
    if (neverRan(job)) continue;
    const isFinished = job.conclusion !== null && job.conclusion !== undefined;
    (isFinished ? finished : running).push({ key, job });
  }
  return { finished, running };
}

/**
 * ربط كل خانة محجوزة بالشغلانة اللي خلصت ليها: نفس التشغيل ونفس المحاولة، واسم
 * الشغلانة هو الاسم اللي الخانة محجوزة بيه. أي خانة ماتعرفش تتربط بتفضل على المهلة
 * (الاحتساب المتحفّظ).
 *
 * @param {object[]} liveSlots الخانات المحجوزة السليمة
 * @param {object[]} finished الشغلانات اللي خلصت
 * @param {Set<string>} owners مالكي الحجز الحالي (مش بيتحسبوا)
 * @returns {Map<string, object>} الشغلانة المرتبطة بكل مالك
 */
function matchReservations(liveSlots, finished, owners) {
  const matched = new Map();
  for (const slot of liveSlots) {
    const owner = String(slot.owner);
    if (owners.has(owner)) continue;
    const entry = finished.find((candidate) => matchesSlotOwner(candidate.job, owner));
    if (entry !== undefined) matched.set(owner, entry.job);
  }
  return matched;
}

/**
 * عدّ الدقائق المستخدمة قبل الحجز الجديد.
 * الخانات المحجوزة لمالكي هما (نفس الحجز اللي بيتعمل دلوقتي) مش بتتحسب، لأنها هي
 * الشغلانة اللي الحجز بيحجز ليها — وهي اللي السقف بيتحسب عليها.
 *
 * @param {object[]} jobs شغلانات macOS المقروءة من تاريخ الشهر
 * @param {{ slots: object[], timeoutMinutes: number, leaseMinutes: number, now: number, owners: Set<string>, run: string }} context
 * @returns {number} الدقائق المستخدمة
 */
export function countMacosMinutes(jobs, { slots, timeoutMinutes, leaseMinutes, now, owners, run }) {
  const cycleStart = cycleStartMs(now);
  const liveSlots = liveReservations(slots, now);
  const heldRuns = new Set(
    liveSlots.map((slot) => String(slot.owner).split('/').slice(0, 2).join('/')),
  );
  const { finished, running } = splitJobsByState(jobs);
  const matched = matchReservations(liveSlots, finished, owners);
  const charged = new Set(matched.values());

  // الخانة المحجوزة: مهلة الشغلانة. إلا لو شغلانتها خلصت فعلاً — ساعتها بدقايقها
  // الفعلية بس، عشان الشغلانة ما تتتقصّش مرتين (ADR-0055: الشغلانة خلصت أو محجوزة).
  let total = 0;
  for (const slot of liveSlots) {
    const owner = String(slot.owner);
    if (owners.has(owner)) continue;
    const job = matched.get(owner);
    total +=
      job === undefined ? timeoutMinutes : finishedJobMinutes(job, cycleStart, timeoutMinutes);
  }

  // الشغلانات اللي خلصت من غير خانة سليمة (خانتها اتحررت): بدقايقها الفعلية.
  for (const entry of finished) {
    if (charged.has(entry.job)) continue;
    total += finishedJobMinutes(entry.job, cycleStart, timeoutMinutes);
  }

  // الشغلانات اللي لسه شغالة أو مستنية: مهلة الشغلانة، إلا لو دي تشغيلنا أو خانة سليمة ليها.
  for (const entry of running) {
    const job = entry.job;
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
