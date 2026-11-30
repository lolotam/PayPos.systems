// تاريخ الشهر: التشغيلات اللي اتغيّرت جوه الدورة الحالية، وشغلاناتها. الدقائق بتتقصّ
// من الطوابع اللي GitHub بيرجّعها، فالتاريخ الناقص أو المكسور بيتقفل (fail closed).

import { cycleStartMs, parseTimestamp } from './macos-guard-time.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;
const RE_RUN_WINDOW_DAYS = 30;
// نافذة التنفيذ بعد آخر إعادة تشغيل مسموحة: انتظار الطابور زائد مدة الشغلانة نفسها.
// حدّ الـ 30 يوم بيحسم إمتى إعادة التشغيل تتطلب، مش إمتى شغلانتها تخلص — فتشغيل اتعمل
// قبل الحدّ ممكن يتعاد تشغيله جوه النافذة وبيخلص شغلانه بعد بداية الشهر، ودقيقاته
// بتدخل في العدّ. الحدّ الأقدم بيمدّد بقدار مهلة الحارس (120 دقيقة: انتظار الطابور
// زائد مهلة الشغلانة الـ45) عشان التشغيلات دي ماتضيعش (#1410).
export const RE_RUN_EXECUTION_WINDOW_MINUTES = 120;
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
 * إعادة التشغيل مسموحة لحد 30 يوم من إنشاء التشغيل، والشغلانة المعاد تشغيلها ممكن
 * تخلص بعد بداية الدورة، فحدّ الإنشاء لازم يوصل لحد نافذة التنفيذ كمان (#1410).
 *
 * @param {number} nowMs الوقت الحالي بمللي ثانية
 * @returns {number} أقدم تاريخ إنشاء مسموح بمللي ثانية
 */
export function creationBoundMs(nowMs) {
  const cycleStart = cycleStartMs(nowMs);
  return cycleStart - RE_RUN_WINDOW_DAYS * DAY_MS - RE_RUN_EXECUTION_WINDOW_MINUTES * 60 * 1000;
}

/**
 * التشغيلات الجديدة بتتنشأ من غير ما تتعدى 30 يوم من تاريخ إنشائها (قاعدة GitHub)، فبنقفل التصفح
 * عند (بداية الدورة − 30 يوم − نافذة التنفيذ)، وبنرجّع بس التشغيلات اللي `updated_at` بتاعها جوه الدورة (#616).
 * تشغيل من غير `updated_at` مش بيتعرف تاريخ آخر تحديث ليه، فبنرفضه بدل ما نخمّن تاريخ الإنشاء
 * ونضيّع شغلاناته جوه الدورة (fail closed).
 */
async function listRecentRuns(context, { now = Date.now() } = {}) {
  const cycleStart = cycleStartMs(now);
  const bound = creationBoundMs(now);
  const runs = [];
  for (let page = 1; page <= MAX_RUN_PAGES; page += 1) {
    const response = await context.request(
      `/repos/${context.owner}/${context.repo}/actions/workflows/mobile.yml/runs?per_page=100&page=${page}`,
      { budget: 'history' },
    );
    if (!response.ok) throw new Error(`the run history answered ${response.status}`);
    const data = await context.readJson(response, 'history');
    for (const run of data.workflow_runs) {
      const createdAt = parseTimestamp(run.created_at, 'run.created_at');
      const updatedAt = parseTimestamp(run.updated_at, 'run.updated_at');
      if (updatedAt >= cycleStart) runs.push({ ...run, createdAt, updatedAt });
    }
    if (data.workflow_runs.length < 100) return runs;
    const last = data.workflow_runs[data.workflow_runs.length - 1];
    if (parseTimestamp(last.created_at, 'run.created_at') < bound) return runs;
  }
  // السقف اتقابل قبل ما النافذة تخلص: القراءة ناقصة، فبتترفض بدل ما تتقرّص (fail closed).
  throw new Error(
    `the run history is too long to read (${MAX_RUN_PAGES} pages of 100 runs, the cap is ${MAX_RUN_PAGES})`,
  );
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
  if (job.id === null || job.id === undefined) {
    throw new Error(`a job of the run ${run.id} has no id`);
  }
  return String(job.id);
}

async function listRunJobs(context, run) {
  const jobs = [];
  for (let page = 1; page <= MAX_JOB_PAGES; page += 1) {
    // filter=all: محاولات الـ run القديمة ساعاتها بتتحسب زي ما هي (Re-run all jobs).
    const response = await context.request(
      `/repos/${context.owner}/${context.repo}/actions/runs/${run.id}/jobs?filter=all&per_page=100&page=${page}`,
      { budget: 'history' },
    );
    if (!response.ok) throw new Error(`the job history answered ${response.status}`);
    const data = await context.readJson(response, 'history');
    data.jobs.forEach((job) => jobs.push(jobRecord(run, job)));
    if (data.jobs.length < 100) return jobs;
  }
  throw new Error(`the job history of the run ${run.id} is too long`);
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
