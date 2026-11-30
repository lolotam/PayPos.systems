// تاريخ الشهر: التشغيلات اللي اتغيّرت جوه الدورة الحالية، وشغلاناتها. الدقائق بتتقصّ
// من الطوابع اللي GitHub بيرجّعها، فالتاريخ الناقص أو المكسور بيتقفل (fail closed).

import { cycleStartMs, parseTimestamp } from './macos-guard-time.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60_000;
const RE_RUN_WINDOW_DAYS = 30;
// أقصى انتظار في الطابور قبل ما GitHub يفشّل شغلانة (24 ساعة). ده حدّ من GitHub مش من
// الحارس: مهلة الإيجار (lease) بتاعت الحارس سبب لاسترداد الخانة بس، وما بتحدّدش إمتى
// شغلانة تخلص، فالنافذة ما بتتبنيش عليها.
export const MAX_QUEUE_WAIT_MINUTES = 24 * 60;
// مهلة الشغلانة الافتراضية لو الطالب ما حددش واحدة (نفس `timeout-minutes` بتاع شغلانة iOS).
export const DEFAULT_JOB_TIMEOUT_MINUTES = 45;
// السقف المطلق لقراءات تاريخ الشهر. القياس على المستودع (2026-11-29) لقي نافذة ADR (شهر
// الجري + 30 يوم قبله) = 2144 تشغيل = 22 صفحة تشغيلات + 2144 صفحة شغلانات، فالسقف ده
// بيعدّي القياس. الحد اللي بيوقف القراءة فعليًا هو الوقت (DEADLINE) مش عدد الطلبات.
export const MAX_HISTORY_REQUESTS = 2500;
// أقصى عدد صفحات تشغيلات مقروءة في القراءة الواحدة. كل صفحة 100 تشغيل، فـ60 صفحة =
// 6000 تشغيل = أكتر من 100 يوم بمعدل المستودع المقاس.
export const MAX_RUN_PAGES = 60;
// أقصى عدد صفحات شغلانات لكل تشغيل. تشغيل واحد عنده 1000 شغلانة-entry مش واقعي (أعلى
// مقاس متقاس: 24 شغلانة لتلات محاولات).
export const MAX_JOB_PAGES = 10;

/**
 * أقدم تاريخ إنشاء تشغيل لسه ممكن يشغّل شغلانة macOS جوه الدورة الحالية.
 *
 * إعادة التشغيل مسموحة لحد 30 يوم من إنشاء التشغيل. الشغلانة المعاد تشغيلها ممكن تستنى
 * في الطابور لحد 24 ساعة (حدّ GitHub) وبعدها تشتغل مهلتها كلها، فآخر لحظة ممكنة لنهايتها
 * هي إنشاء التشغيل + 30 يوم + 24 ساعة + مهلة الشغلانة. التشغيل اللي اتنشأ قبل الحدّ ده
 * ما يقدرش يكون له دقايق جوه الدورة، فالحدّ ما بيقلّلش العدّ أبداً (#1410).
 *
 * @param {number} nowMs الوقت الحالي بمللي ثانية
 * @param {number} [timeoutMinutes] مهلة الشغلانة بالدقايق
 * @returns {number} أقدم تاريخ إنشاء مسموح بمللي ثانية
 */
export function creationBoundMs(nowMs, timeoutMinutes = DEFAULT_JOB_TIMEOUT_MINUTES) {
  const cycleStart = cycleStartMs(nowMs);
  const executionMinutes = MAX_QUEUE_WAIT_MINUTES + timeoutMinutes;
  return cycleStart - RE_RUN_WINDOW_DAYS * DAY_MS - executionMinutes * MINUTE_MS;
}

/**
 * التأكد إن عدّ GitHub الكلي (total_count) ما اتغيّرش بشكل يخلّي الصفحات تفوّت عناصر.
 * قراءة على صفحات من غير عدّ كلي مش بتتثبت كاملة، فبتترفض (fail closed) لو أكتر من صفحة.
 *
 * @param {{ total: number | null }} state حالة القراءة
 * @param {object} data الرد
 * @param {{ label: string, multiPage: boolean, exact: boolean }} options نوع القراءة
 */
function trackTotal(state, data, { label, multiPage, exact }) {
  const total = data.total_count;
  if (typeof total !== 'number' || !Number.isFinite(total)) {
    if (multiPage) throw new Error(`the ${label} answered without a total_count`);
    return;
  }
  if (state.total !== null && (exact ? total !== state.total : total < state.total)) {
    throw new Error(`the ${label} changed while it was read (${state.total} then ${total})`);
  }
  state.total = total;
}

/**
 * معرّف التشغيل لازم يكون عدد صحيح موجب آمن قبل أي إزالة تكرار: معرّف ناقص أو عشري أو
 * نصي كان بيتدمج مع تشغيل تاني تحت نفس المفتاح (`undefined` مثلاً) فتشغيل بيضيع من العدّ.
 * معرّف مش مفهوم = تاريخ مش مفهوم، فبنرفض القراءة كلها (fail closed).
 *
 * @param {{ id?: unknown }} run التشغيل كما جابه GitHub
 */
function assertRunId(run) {
  if (!Number.isSafeInteger(run.id) || run.id <= 0) {
    throw new Error('a workflow run has an invalid id');
  }
}

/**
 * هل التشغيل ده لازم يتقرا؟ التشغيل المنتهي بيتقرا لو اتحدّث جوه الدورة. التشغيل اللي لسه
 * ما خلصش (شغلانات مستنية أو شغالة، أو حالته مش معروفة) بيتقرا دايماً: تحديثه ممكن يكون
 * قبل نص الليل وهو لسه بيستهلك دقايق جوه الدورة، فاستبعاده عدّ ناقص.
 */
function isRelevantRun(run, updatedAt, cycleStart) {
  return run.status !== 'completed' || updatedAt >= cycleStart;
}

/**
 * التشغيلات الجديدة بتتنشأ من غير ما تتعدى 30 يوم من تاريخ إنشائها (قاعدة GitHub)، فبنقفل التصفح
 * عند (بداية الدورة − 30 يوم − نافذة التنفيذ)، وبنرجّع التشغيلات اللي `updated_at` بتاعها جوه
 * الدورة أو اللي لسه ما خلصتش (#616). تشغيل من غير `updated_at` مش بيتعرف تاريخ آخر تحديث
 * ليه، فبنرفضه بدل ما نخمّن (fail closed). التكرار بين الصفحات (تشغيل جديد بيزحزح الصفحات)
 * بيتشال بالمعرّف، والنقص (تشغيل اتمسح أثناء القراءة) بيتكشف من تغيّر العدّ الكلي.
 */
async function listRecentRuns(context, { now = Date.now(), timeoutMinutes } = {}) {
  const cycleStart = cycleStartMs(now);
  const bound = creationBoundMs(now, timeoutMinutes);
  const runs = new Map();
  const seen = new Set();
  const state = { total: null };
  for (let page = 1; page <= MAX_RUN_PAGES; page += 1) {
    const response = await context.request(
      `/repos/${context.owner}/${context.repo}/actions/workflows/mobile.yml/runs?per_page=100&page=${page}`,
      { budget: 'history' },
    );
    if (!response.ok) throw new Error(`the run history answered ${response.status}`);
    const data = await context.readJson(response, 'history');
    const list = data.workflow_runs;
    trackTotal(state, data, {
      label: 'run history',
      multiPage: page > 1 || list.length >= 100,
      exact: false,
    });
    for (const run of list) {
      assertRunId(run);
      seen.add(run.id);
      const createdAt = parseTimestamp(run.created_at, 'run.created_at');
      const updatedAt = parseTimestamp(run.updated_at, 'run.updated_at');
      if (isRelevantRun(run, updatedAt, cycleStart) && !runs.has(run.id)) {
        runs.set(run.id, { ...run, createdAt, updatedAt });
      }
    }
    if (list.length < 100) {
      assertRunScanComplete(seen, state.total);
      return [...runs.values()];
    }
    // وقفة مقصودة عند حدّ الإنشاء: الباقي أقدم من أي دقيقة ممكن تتحسب، فمفيش فحص عدّ هنا.
    if (parseTimestamp(list[list.length - 1].created_at, 'run.created_at') < bound) {
      return [...runs.values()];
    }
  }
  // السقف اتقابل قبل ما النافذة تخلص: القراءة ناقصة، فبتترفض بدل ما تتقرّص (fail closed).
  throw new Error(
    `the run history is too long to read (${MAX_RUN_PAGES} pages of 100 runs, the cap is ${MAX_RUN_PAGES})`,
  );
}

/**
 * قراءة وصلت لآخر صفحة (قصيرة) لازم تكون شافت كل تشغيل بيعدّه GitHub: لو عدد المعرّفات
 * المختلفة اللي اتشافت مش بيساوي العدّ الكلي المُبلَّغ فالصفحات فوّتت تشغيل (أو كرّرت
 * واحد بعد ما الصفحات اتزحزحت)، فالتاريخ ناقص ومش مثبت — بنرفض بدل ما نعدّ ناقص.
 *
 * @param {Set<number>} seen معرّفات التشغيلات المختلفة اللي اتشافت
 * @param {number | null} total العدّ الكلي من GitHub، أو null لو ما اتبعتش (صفحة واحدة)
 */
function assertRunScanComplete(seen, total) {
  if (total !== null && seen.size !== total) {
    throw new Error(`the run history is incomplete (${seen.size} distinct runs of ${total})`);
  }
}

/**
 * سجل الشغلانة كما العدّ بيحتاجه: المحاولة بتاعت الشغلانة نفسها، ومعرّف يميزها عن
 * غيرها في نفس القراءة.
 *
 * @param {object} run التشغيل بتاع الشغلانة
 * @param {object} job الشغلانة كما جابها GitHub
 * @returns {object} سجل الشغلانة
 */
function jobRecord(run, job) {
  // الطابع الزمني بتاع الشغلانة نفسه بس: شغلانة معادة جدولة من غير `created_at` بتاخد
  // تاريخ التشغيل الأصلي، فبتبان قديمة وبتتشال من العدّ وهي لسه مستنية (fail closed).
  const createdAt =
    job.created_at === null || job.created_at === undefined
      ? null
      : parseTimestamp(job.created_at, 'job.created_at');
  const startedAt =
    job.started_at === null || job.started_at === undefined
      ? null
      : parseTimestamp(job.started_at, 'job.started_at');
  const completedAt =
    job.completed_at === null || job.completed_at === undefined
      ? null
      : parseTimestamp(job.completed_at, 'job.completed_at');
  return {
    runId: String(run.id),
    // `run_attempt` بتاع الشغلانة نفسها هو المرجع الوحيد: `run_attempt` بتاع التشغيل بيقول
    // رقم آخر محاولة بس، والشغلانات الباقية بتاعت المحاولات القديمة بتترجع بخليط من
    // أوقاتها. لو الشغلانة ما جاتش معاها رقم محاولة بيفضل null (مجهول) ومش بيتخمّن من
    // التشغيل، والمطابقة مع أي حجز بتتقفل عليه (fail closed، #1395).
    runAttempt:
      job.run_attempt === null || job.run_attempt === undefined ? null : String(job.run_attempt),
    jobId: jobIdOf(run, job),
    // اسم الشغلانة هو اللي بيربط الخانة المحجوزة بشغلانتها («ios staging»).
    name: typeof job.name === 'string' ? job.name : null,
    labels: job.labels ?? [],
    conclusion: job.conclusion ?? null,
    createdAt,
    startedAt,
    completedAt,
  };
}

/**
 * معرّف الشغلانة: لازم يكون معرّف GitHub نفسه. البديل (ترتيب الشغلانة في الصفحة) كان
 * بيرجع لنفس القيمة في صفحتين مختلفتين، فشغلانتين مختلفتين في نفس التشغيل كانوا
 * بياخدوا نفس المفتاح، والتانية كانت بتضيع من العدّ (#1395). معرّف ناقص = تاريخ
 * مش مفهوم، فبنرفض القراءة كلها (fail closed).
 *
 * @param {object} run التشغيل بتاع الشغلانة
 * @param {object} job الشغلانة كما جابها GitHub
 * @returns {string} معرّف الشغلانة
 */
function jobIdOf(run, job) {
  if (!Number.isSafeInteger(job.id) || job.id <= 0) {
    throw new Error(`a job of the run ${run.id} has an invalid id`);
  }
  return String(job.id);
}

async function listRunJobs(context, run) {
  const jobs = new Map();
  const state = { total: null };
  for (let page = 1; page <= MAX_JOB_PAGES; page += 1) {
    // filter=all: محاولات الـ run القديمة ساعاتها بتتحسب زي ما هي (Re-run all jobs).
    const response = await context.request(
      `/repos/${context.owner}/${context.repo}/actions/runs/${run.id}/jobs?filter=all&per_page=100&page=${page}`,
      { budget: 'history' },
    );
    if (!response.ok) throw new Error(`the job history answered ${response.status}`);
    const data = await context.readJson(response, 'history');
    trackTotal(state, data, {
      label: `job history of the run ${run.id}`,
      multiPage: page > 1 || data.jobs.length >= 100,
      exact: true,
    });
    for (const job of data.jobs) {
      const record = jobRecord(run, job);
      jobs.set(record.jobId, record);
    }
    if (data.jobs.length < 100) return completeJobs(run, jobs, state.total);
  }
  throw new Error(`the job history of the run ${run.id} is too long`);
}

/** الشغلانات المقروءة لازم تساوي العدّ الكلي بتاع GitHub لو اتبعت، وإلا القراءة ناقصة. */
function completeJobs(run, jobs, total) {
  if (total !== null && jobs.size !== total) {
    throw new Error(
      `the job history of the run ${run.id} is incomplete (${jobs.size} of ${total})`,
    );
  }
  return [...jobs.values()];
}

/**
 * تاريخ الشهر: صفحة تشغيلات لكل صفحة، وصفحة واحدة من شغلانات لكل تشغيل.
 * كل قراءة من التاريخ بتاخد من ميزانية التاريخ هي (مش من ميزانية الحجز)، والميزانية
 * بتتحسب بالظبط: صفحة تشغيلات لكل صفحة تشغيلات، وصفحة شغلانات لكل تشغيل. أي زيادة
 * بتترفض (fail closed) بدل ما تترقص. ومهلة الوقت بتتأكد قبل القراءة وبعدها، وبتقطع
 * الطلب البطيء نفسه.
 */
export async function listMacosJobs(context, options) {
  const runs = await listRecentRuns(context, options);
  const jobs = [];
  for (const run of runs) jobs.push(...(await listRunJobs(context, run)));
  // آخر صفحة لازم تكون داخل الميزانية: قراءة وصلت لآخرها بس بعد ما الوقت خلص مش
  // مقبولة، لأن العدّ الناقص معناه إن السقف ممكن يتعدّى.
  context.assertHistoryTime();
  return jobs;
}
