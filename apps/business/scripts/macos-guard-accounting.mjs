// حساب دقايق macOS (ADR-0055 قرار 6، قاعدة 3): الدقائق الفعلية للشغلانات اللي خلصت جوه
// دورة الشهر الحالية، + مهلة كل خانة محجوزة لسه سليمة لمالك تاني، + مهلة كل شغلانة macOS
// لسه شغالة مالها خانة سليمة وليست هي نفسها مالك الحجز الحالي.
//
// الربط بين شغلانة وحجز مطابقة مؤكدة بس: نفس التشغيل ونفس المحاولة (رقم المحاولة بتاع
// الشغلانة نفسها، ومجهول = مش مطابق) واسم الشغلانة، وواحدة لواحدة. والتطابق بيتحسب على
// كل الشغلانات مع بعض (اللي خلصت واللي لسه شغالة) مش على كل حالة لوحدها: شغلانة خلصت
// وشغلانة تانية لسه شغالة بنفس التوقيع = المطابقة مش مؤكدة، فالحجز بيفضل على المهلة
// والشغلانتين بتتحسب (#1408).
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
 * شغلانة طوابعها مخلوطة (إعادة تشغيل): `completed_at` قبل `started_at`. طابع البداية
 * بتاع المحاولة الجديدة، وطابع النهاية متبقّي من محاولة قديمة، فالنهاية الحقيقية مجهولة.
 * الشغلانة بتتقتل عند مهلتها، فآخر لحظة ممكنة هي `started_at + المهلة`. بنحسب الجزء من
 * الفترة دي اللي جوه الدورة، وده حدّ أعلى مضمون (العدّ ما بيقلّش أبداً). بدايتها قبل
 * الدورة بأكتر من المهلة معناها ما لمستش الدورة، فمفيش حاجة تتحسب.
 *
 * @param {number} startedAt بداية الشغلانة بمللي ثانية
 * @param {number} cycleStart بداية دورة الشهر الحالي بمللي ثانية
 * @param {number} timeoutMinutes مهلة الشغلانة
 * @returns {number} الدقائق جوه الدورة، مقرّبة لفوق، ولا تزيد على المهلة
 */
function mixedRerunMinutes(startedAt, cycleStart, timeoutMinutes) {
  const latestEnd = startedAt + timeoutMinutes * MINUTE_MS;
  if (latestEnd <= cycleStart) return 0;
  const from = Math.max(startedAt, cycleStart);
  return Math.min(timeoutMinutes, Math.ceil((latestEnd - from) / MINUTE_MS));
}

/**
 * الدقائق الفعلية لشغلانة خلصت، جوه دورة الشهر الحالي بس.
 *
 * الطوابع المخلوطة (إعادة تشغيل) بتتفحص الأول: المحاولة الجديدة بتاخد بداية جديدة مع
 * نهاية قديمة، فنهاية قبل الدورة هنا مش دليل إن الشغلانة ما لمستش الدورة، وإلا شغلانة
 * بدأت جوه الدورة كانت اتحسبت صفر (fail open). الدقائق بتتحسب من البداية + المهلة.
 *
 * بعد كده تاريخ النهاية بيحسم: شغلانة خلصت قبل بداية الدورة ما استهلكتش من
 * دقايق الدورة دي، حتى لو تاريخ بدايتها مجهول (إعادة تشغيل من الشهر اللي فات) (#1410).
 *
 * شغلانة مبدأت في الشهر اللي فات وخلصت في الشهر ده بنحسب بس الجزء اللي جوه الدورة
 * (الـ rollover ما بيضيّعش دقايق قابلة للفوترة). بداية مجهولة أو نهاية مجهولة: الشغلانة
 * ممكن تكون اشتغلت، فبنحسب المهلة كلها. الاستثناء الوحيد هو الشغلانة المتخطّاة، ودي
 * بتتوقف قبل الوصول هنا.
 *
 * @param {{ startedAt: number | null, completedAt: number | null }} job أوقات الشغلانة
 * @param {number} cycleStart بداية دورة الشهر الحالي بمللي ثانية
 * @param {number} timeoutMinutes مهلة الشغلانة: أقصى دقايق تقدر تستهلكها شغانة واحدة
 * @returns {number} الدقائق جوه الدورة، مقرّبة لفوق
 */
export function finishedJobMinutes(job, cycleStart, timeoutMinutes) {
  const hasStart = job.startedAt !== null && job.startedAt !== undefined;
  const hasEnd = job.completedAt !== null && job.completedAt !== undefined;
  if (hasEnd && !Number.isFinite(job.completedAt)) {
    throw new Error('the job has a non-finite timestamp');
  }
  if (hasStart && !Number.isFinite(job.startedAt)) {
    throw new Error('the job has a non-finite timestamp');
  }
  if (hasStart && hasEnd && job.completedAt < job.startedAt) {
    return mixedRerunMinutes(job.startedAt, cycleStart, timeoutMinutes);
  }
  // خلصت قبل بداية الدورة: ما استهلكتش من دقايق الدورة دي.
  if (hasEnd && job.completedAt <= cycleStart) return 0;
  // بداية أو نهاية مجهولة: ما نعرفش، فبنحسب المهلة كلها (fail closed).
  if (!hasStart || !hasEnd) return timeoutMinutes;
  const from = Math.max(job.startedAt, cycleStart);
  return Math.ceil((job.completedAt - from) / MINUTE_MS);
}

/**
 * هل الشغلانة دي هي اللي الخانة المحجوزة بتحجز ليها؟ مفتاح المالك هو
 * `runId/runAttempt/jobKey/flavour`، واسم الشغلانة عند GitHub هو `jobKey flavour`.
 * أي اختلاف (تشغيل مختلف، محاولة مختلفة، اسم مختلف) = مطابقة مش مؤكدة، ورقم محاولة
 * مجهول (null) عمره ما بيطابق: المحاولة مش بتتخمّن من التشغيل.
 *
 * @param {{ runId: string, runAttempt: string | null, name: string | null }} job الشغلانة
 * @param {string} owner مفتاح المالك بتاع الخانة
 * @returns {boolean}
 */
function matchesSlotOwner(job, owner) {
  const parts = owner.split('/');
  if (parts.length !== 4) return false;
  const [runId, runAttempt, jobKey, flavour] = parts;
  if (String(job.runId) !== runId) return false;
  if (job.runAttempt === null || job.runAttempt === undefined) return false;
  if (String(job.runAttempt) !== runAttempt) return false;
  if (typeof job.name !== 'string') return false;
  return job.name === `${jobKey} ${flavour}`;
}

/**
 * الشغلانة الوحيدة المطابقة للمالك ده. الربط واحد لواحد: لو أكتر من شغلانة
 * تطابقه (مش المفروض يحصل) مفيش مطابقة، والحجز بيفضل على المهلة (احتساب متحفّظ).
 *
 * @param {object[]} entries الشغلانات المرشحة
 * @param {string} owner مفتاح المالك
 * @returns {object | undefined} الشغلانة الوحيدة المطابقة، أو undefined
 */
function soleOwnerMatch(entries, owner) {
  const candidates = entries.filter((candidate) => matchesSlotOwner(candidate.job, owner));
  return candidates.length === 1 ? candidates[0] : undefined;
}

/**
 * الخانات المحجوزة لسه سليمة (الإيجار مش خلص): بس اللي بتتحسب على غيرنا.
 * الخانة المحرَّرة (tombstone) مش خانة محجوزة، فبترجع من غيرها.
 *
 * @param {object[]} slots الخانات المقروءة
 * @param {number} now الوقت الحالي
 * @returns {object[]} الخانات السليمة
 */
function liveReservations(slots, now) {
  const live = [];
  for (const slot of slots) {
    if (slot === null || slot === undefined) continue;
    if (slot.released === true) continue;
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
 * عدّ الدقائق المستخدمة قبل الحجز الجديد.
 *
 * الخانات المحجوزة لمالكي هما (نفس الحجز اللي بيتعمل دلوقتي) مش بتتحسب، لأنها هي
 * الشغلانة اللي الحجز بيحجز ليها — وهي اللي السقف بيتحسب عليها.
 *
 * الشغلانة اللي لسه شغالة أو مستنية بيتحسب عليها مهلة الشغلانة طول ما مفيش نتيجة
 * نهائية: انتهاء الإيجار سبب لاسترداد الخانة، مش دليل إن الشغلانة ما استهلكتش حاجة
 * (#1410). العدّ ما بيقلّش أبداً.
 *
 * @param {object[]} jobs شغلانات macOS المقروءة من تاريخ الشهر
 * @param {{ slots: object[], timeoutMinutes: number, now: number, owners: Set<string> }} context
 * @returns {number} الدقائق المستخدمة
 */
export function countMacosMinutes(jobs, { slots, timeoutMinutes, now, owners }) {
  const cycleStart = cycleStartMs(now);
  const liveSlots = liveReservations(slots, now);
  const { finished, running } = splitJobsByState(jobs);
  // المرشّحون كلهم مع بعض: التطابق بيتحسب على المجموعة كلها (#1408).
  const candidates = [...finished, ...running];
  const finishedJobs = new Set(finished);
  const chargedBySlot = new Set();
  const coveredBySlot = new Set();
  let total = 0;

  // الحجز الحالي: الشغلانة اللي هو بيحجز ليها مش بتتحسب تاني، هي اللي السقف
  // بيتحسب عليه (والخانة لسه ما اتعملتش).
  for (const owner of owners) {
    const entry = soleOwnerMatch(candidates, owner);
    if (entry !== undefined && !finishedJobs.has(entry)) coveredBySlot.add(entry);
  }

  // الخانات المحجوزة لمالكي تانيين: مهلة الشغلانة، إلا لو شغلانتها خلصت فعلاً —
  // ساعتها بدقايقها الفعلية بس، عشان الشغلانة ما تتتقصّش مرتين (ADR-0055: الشغلانة
  // خلصت أو محجوزة). ولو المطابقة مش مؤكدة (أكثر من شغلانة بنفس التوقيع) الحجز
  // بيفضل على المهلة والشغلانات كلها بتتحسب.
  for (const slot of liveSlots) {
    const owner = String(slot.owner);
    if (owners.has(owner)) continue;
    const entry = soleOwnerMatch(candidates, owner);
    if (entry === undefined) {
      total += timeoutMinutes;
      continue;
    }
    if (finishedJobs.has(entry)) {
      total += finishedJobMinutes(entry.job, cycleStart, timeoutMinutes);
      chargedBySlot.add(entry);
    } else {
      total += timeoutMinutes;
      coveredBySlot.add(entry);
    }
  }

  // الشغلانات اللي خلصت من غير خانة سليمة (خانتها اتحررت): بدقايقها الفعلية.
  for (const entry of finished) {
    if (chargedBySlot.has(entry)) continue;
    total += finishedJobMinutes(entry.job, cycleStart, timeoutMinutes);
  }

  // الشغلانات اللي لسه شغالة أو مستنية: مهلة الشغلانة، إلا لو هي نفسها (مطابقة مؤكدة)
  // مالك الحجز الحالي أو خانتها سليمة وبتتحسب بمهلتها.
  for (const entry of running) {
    if (coveredBySlot.has(entry)) continue;
    total += timeoutMinutes;
  }
  return total;
}
