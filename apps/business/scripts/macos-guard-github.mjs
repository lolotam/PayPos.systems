// io الحقيقي بتاع الحارس: REST على api.github.com بـ GITHUB_TOKEN بتاع الـ workflow.
// كل نداء GitHub عملية لوحدها في function على مستوى الملف، وبتاخد نفس الـ context،
// عشان createGithubIo يفضل مجرد تجميع (ADR-0055 قرار 6). و`fetch` متحقن فيه عشان
// الاختبار يقوده من غير شبكة.

export const SLOT_REF_PREFIX = 'refs/mobile-guard/slot-';
export const SLOT_PATH_PREFIX = 'mobile-guard/slot-';
export const DEFAULT_MAX_REQUESTS = 60;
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
// ميزانية وقت القراءة: شغلانة القبول نفسها عندها مهلة 10 دقايق، فبندي 6 دقايق
// للقراءة والباقي للحجز والكتابة. القراءة اللي ما بتخلصش في الوقت بتترفض (fail closed).
export const DEFAULT_HISTORY_DEADLINE_MS = 360_000;

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const RE_RUN_WINDOW_DAYS = 30;
// الطوابع الزمنية اللي GitHub بتبعتها بتاعة UTC بصيغة `YYYY-MM-DDTHH:MM:SS[.sss]Z` بس.
// `Date.parse` بيقبل كمان تاريخ من غير وقت، وبيحرّف تاريخ مش موجود (مثل 30 فبراير)
// للشهر اللي بعده، فالنص ده بيتقرأ بإيد إصرار: نفس الشكل، ونفس مكونات التقويم بعد التحويل.
const UTC_TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/;

/** بداية دورة الشهر الحالي بـ UTC (ADR-0055 قرار 6: أول يوم في الشهر الميلادي). */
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

async function bodyOf(response) {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

/**
 * التشغيلات الجديدة بتتنشأ من غير ما تتعدى 30 يوم من تاريخ إنشائها (قاعدة GitHub)، فبنقفل التصفح
 * عند (بداية الدورة − 30 يوم)، وبنرجّع بس التشغيلات اللي `updated_at` بتاعها جوه الدورة (#616).
 * تشغيل من غير `updated_at` مش بيتعرف تاريخ آخر تحديث ليه، فبنرفضه بدل ما نخمّن تاريخ الإنشاء
 * ونضيّع شغلاناته جوه الدورة (fail closed).
 */
async function listRecentRuns(context, { now = Date.now() } = {}) {
  const cycleStart = cycleStartMs(now);
  const bound = cycleStart - RE_RUN_WINDOW_DAYS * DAY_MS;
  const runs = [];
  for (let page = 1; page <= MAX_RUN_PAGES; page += 1) {
    const response = await context.request(
      `/repos/${context.owner}/${context.repo}/actions/workflows/mobile.yml/runs?per_page=100&page=${page}`,
      { budget: 'history' },
    );
    if (!response.ok) throw new Error(`the run history answered ${response.status}`);
    const data = await response.json();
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
 * @param {number} index ترتيب الشغلانة في الصفحة
 * @returns {object} سجل الشغلانة
 */
function jobRecord(run, job, index) {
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
    // `run_attempt` بتاع الشغلانة نفسها هو المرجع: `run_attempt` بتاع التشغيل بيقول
    // رقم آخر محاولة بس، والشغلانات الباقية بتاعت المحاولات القديمة بتترجع بخليط من
    // أوقاتها. من غير رقم المحاولة بتاع الشغلانة نفسها مش بنعرف الشغلانة دي تخص
    // أي محاولة، فبنتحسب مرتين أو بإيراد غلط.
    runAttempt: String(job.run_attempt ?? run.run_attempt ?? 1),
    jobId: String(job.id ?? `${run.id}-${index}`),
    labels: job.labels ?? [],
    conclusion: job.conclusion ?? null,
    createdAt,
    startedAt,
    completedAt,
  };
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
    const data = await response.json();
    data.jobs.forEach((job, index) => jobs.push(jobRecord(run, job, index)));
    if (data.jobs.length < 100) return jobs;
  }
  throw new Error(`the job history of the run ${run.id} is too long`);
}

/**
 * تاريخ الشهر: صفحة تشغيلات لكل صفحة، وصفحة واحدة من شغلانات لكل تشغيل.
 * كل قراءة من التاريخ بتاخد من ميزانية التاريخ هي (مش من ميزانية الحجز)، والميزانية
 * بتتحسب بالظبط: صفحة تشغيلات لكل صفحة تشغيلات، وصفحة شغلانات لكل تشغيل. أي زيادة
 * بتترفض (fail closed) بدل ما تترقص.
 */
async function listMacosJobs(context, options) {
  const runs = await listRecentRuns(context, options);
  const jobs = [];
  for (const run of runs) jobs.push(...(await listRunJobs(context, run)));
  return jobs;
}

/** حالة الخانة من الـ ref: الـ sha والـ owner والـ lease، وهل هي محرَّرة (tombstone) ولا لأ. */
async function readSlotState({ request, owner, repo }, index) {
  const response = await request(`/repos/${owner}/${repo}/git/ref/${SLOT_PATH_PREFIX}${index}`);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`the slot ${index} answered ${response.status}`);
  const data = await response.json();
  const sha = data.object.sha;
  const commit = await request(`/repos/${owner}/${repo}/git/commits/${sha}`);
  if (!commit.ok) throw new Error(`the admission answered ${commit.status}`);
  const payload = JSON.parse((await commit.json()).message);
  const released = payload.released === true;
  if (!released) {
    if (typeof payload.owner !== 'string' || payload.owner === '') {
      throw new Error(`the slot ${index} owner is invalid`);
    }
    parseTimestamp(payload.leaseEnd, `the slot ${index} leaseEnd`);
  }
  return { sha, owner: payload.owner, leaseEnd: payload.leaseEnd, released };
}

async function readSlot(context, index) {
  const state = await readSlotState(context, index);
  // خانة محرَّرة مش خانة محجوزة: بترجع null عشان ما تتحسبش وما تحبسش حد تاني.
  if (state === null || state.released) return null;
  return { slot: index, owner: state.owner, leaseEnd: state.leaseEnd, sha: state.sha };
}

async function createCommit({ request, owner, repo, headSha }, payload, parentSha) {
  if (!headSha) throw new Error('GITHUB_SHA is missing');
  const parent = parentSha ?? headSha;
  // GitHub بيرفض الشجرة الفاضية، والـ commit محتاج شجرة، فبناخد شجرة الـ parent، فمفيش ملف
  // بيتغيّر.
  const parentCommit = await request(`/repos/${owner}/${repo}/git/commits/${parent}`);
  if (!parentCommit.ok) throw new Error(`the parent commit answered ${parentCommit.status}`);
  const treeSha = (await parentCommit.json()).tree?.sha;
  if (!treeSha) throw new Error('the parent commit has no tree');
  const commit = await request(`/repos/${owner}/${repo}/git/commits`, {
    method: 'POST',
    body: { message: JSON.stringify(payload), tree: treeSha, parents: [parent] },
  });
  if (!commit.ok) throw new Error(`the admission commit answered ${commit.status}`);
  return (await commit.json()).sha;
}

async function createSlot({ request, owner, repo }, index, sha) {
  // إنشاء الـ ref هو اللي بياخد الذرّية: بيفشل لو الخانة موجودة. وPOST بيتستخدم بس
  // لما الـ ref مش موجود — الخانة اللي موجودة بتاخد الـ compare-and-swap بتاعها.
  const response = await request(`/repos/${owner}/${repo}/git/refs`, {
    method: 'POST',
    body: { ref: `${SLOT_REF_PREFIX}${index}`, sha },
  });
  if (response.status === 422) {
    const body = await bodyOf(response);
    const message = String(body.message ?? '');
    // الـ 422 الوحيد اللي معناه «الخانة موجودة» هو اللي GitHub بيقول فيه إن الـ reference
    // موجود فعلاً — أي 422 تاني خطأ عادي، مش تزاحم.
    if (/already exists/i.test(message)) {
      const state = await readSlotState({ request, owner, repo }, index);
      const error = new Error(`the slot ${index} is taken: ${message}`);
      error.code = 'conflict';
      error.currentSha = state?.sha;
      error.released = state?.released === true;
      throw error;
    }
    throw new Error(`the slot ${index} answered 422: ${message}`);
  }
  if (!response.ok) throw new Error(`the slot ${index} answered ${response.status}`);
}

async function moveSlot({ request, owner, repo }, index, sha) {
  // force: false: الـ commit الجديد ابن الـ commit القديم، فلو حد تاني نقل الـ ref في
  // نفس اللحظة التحديث بيرفض — وده هو الـ compare-and-swap بتاع الخانة.
  const response = await request(`/repos/${owner}/${repo}/git/refs/${SLOT_PATH_PREFIX}${index}`, {
    method: 'PATCH',
    body: { sha, force: false },
  });
  if (response.status === 422 || response.status === 409) {
    const error = new Error(`the slot ${index} moved to another commit`);
    error.code = 'conflict';
    throw error;
  }
  if (!response.ok) throw new Error(`the slot ${index} answered ${response.status}`);
}

/**
 * io الحقيقي: كل نداء لـ GitHub بيعدي من هنا، بميزانيتين منفصلتين: ميزانية الحجز
 * (القراءة والكتابة بتاعت الخانات) وميزانية تاريخ الشهر (كل قراءات التاريخ).
 * ميزانية الحجز سقفها صغير وثابت (60) لأن شغلانة الحجز بتعمل شوية طلبات بس؛
 * وميزانية التاريخ سقفها كبير بس ليها مهلة وقت، لأن حجمها بيكبر مع عدد تشغيلات الشهر.
 * أي تجاوز في الميزانية أو في الوقت بيرفض القراءة (fail closed) بدل ما يكمّل بنقص.
 *
 * @param {{ token?: string, repository?: string, headSha?: string, maxRequests?: number, maxHistoryRequests?: number, historyDeadlineMs?: number, now?: () => number, fetch?: typeof fetch }} parts
 * @returns {{ listMacosJobs: (options?: { now?: number }) => Promise<object[]>, readSlot: (index: number) => Promise<object | null>, createCommit: (payload: object, parentSha: string | null) => Promise<string>, createSlot: (index: number, sha: string) => Promise<void>, moveSlot: (index: number, sha: string) => Promise<void>, getRequestCount: () => number, getHistoryRequestCount: () => number }}
 */
export function createGithubIo({
  token,
  repository,
  headSha,
  maxRequests = DEFAULT_MAX_REQUESTS,
  maxHistoryRequests = MAX_HISTORY_REQUESTS,
  historyDeadlineMs = DEFAULT_HISTORY_DEADLINE_MS,
  now = Date.now,
  fetch: fetchImpl = globalThis.fetch,
}) {
  const [owner, repo] = String(repository ?? '').split('/');
  let requestCount = 0;
  let historyRequests = 0;
  const historyStartedAt = now();
  const historyDeadline = historyStartedAt + historyDeadlineMs;

  /**
   * chargeBudget: بيكسر الطلب لو تجاوز ميزانيته. ميزانية الحجز (60) لطلبات الخانات
   * والـ commits، وميزانية التاريخ للقراءات بس.
   */
  const chargeBudget = (budget) => {
    if (budget === 'history') {
      // مهلة الوقت بتوقف القراءة قبل ما شغلانة القبول تتقتل من غير رفض صريح:
      // القراءة الناقصة معناها عدّ ناقص، والعدّ الناقص معناه إن ممكن السقف يتعدّى.
      if (now() > historyDeadline) {
        throw new Error(
          `the monthly history did not fit in the time budget (${historyRequests} requests in ${now() - historyStartedAt} ms, the budget is ${historyDeadlineMs} ms)`,
        );
      }
      if (historyRequests >= maxHistoryRequests) {
        throw new Error(
          `the monthly history is too large to read (${historyRequests} requests, the cap is ${maxHistoryRequests})`,
        );
      }
      historyRequests += 1;
      return;
    }
    if (requestCount >= maxRequests) {
      throw new Error(
        `the request budget for this admission is exhausted (${requestCount}/${maxRequests})`,
      );
    }
    requestCount += 1;
  };

  const request = async (path, { method = 'GET', body, budget = 'admission' } = {}) => {
    if (!owner || !repo) throw new Error('GITHUB_REPOSITORY is missing');
    chargeBudget(budget);
    return fetchImpl(`https://api.github.com${path}`, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token ?? ''}`,
        'x-github-api-version': '2022-11-28',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  };

  const context = {
    request,
    owner,
    repo,
    headSha,
  };

  return {
    listMacosJobs: (options) => listMacosJobs(context, options),
    readSlot: (index) => readSlot(context, index),
    createCommit: (payload, parentSha) => createCommit(context, payload, parentSha),
    createSlot: (index, sha) => createSlot(context, index, sha),
    moveSlot: (index, sha) => moveSlot(context, index, sha),
    getRequestCount: () => requestCount + historyRequests,
    getHistoryRequestCount: () => historyRequests,
  };
}
