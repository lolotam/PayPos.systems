// io الحقيقي بتاع الحارس: REST على api.github.com بـ GITHUB_TOKEN بتاع الـ workflow.
// كل نداء GitHub عملية لوحدها في function على مستوى الملف، وبتاخد نفس الـ context،
// عشان createGithubIo يفضل مجرد تجميع (ADR-0055 قرار 6). و`fetch` متحقن فيه عشان
// الاختبار يقوده من غير شبكة.

export const SLOT_REF_PREFIX = 'refs/mobile-guard/slot-';
export const SLOT_PATH_PREFIX = 'mobile-guard/slot-';
export const DEFAULT_MAX_REQUESTS = 60;

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const MAX_PAGES = 10;
const RE_RUN_WINDOW_DAYS = 30;

/** بداية دورة الفوترة الحالية بـ UTC (افتراضيًا أول يوم في الشهر). */
export function cycleStartMs(nowMs, billingDay = 1) {
  if (!Number.isFinite(nowMs)) throw new Error('the current clock timestamp is invalid');
  const day = Number.isInteger(billingDay) && billingDay >= 1 && billingDay <= 28 ? billingDay : 1;
  const date = new Date(nowMs);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  return date.getUTCDate() >= day ? Date.UTC(year, month, day) : Date.UTC(year, month - 1, day);
}

/** قراءة طابع زمني بصرامة: أي نص ناقص أو بايظ يرفض فورًا (fail closed, #617). */
export function parseTimestamp(raw, label) {
  if (typeof raw !== 'string' || raw.trim() === '') throw new Error(`${label} is missing`);
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) throw new Error(`${label} is not a valid timestamp`);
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
 */
async function listRecentRuns({ request, owner, repo }, { now = Date.now(), billingDay = 1 } = {}) {
  const cycleStart = cycleStartMs(now, billingDay);
  const bound = cycleStart - RE_RUN_WINDOW_DAYS * DAY_MS;
  const runs = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const response = await request(
      `/repos/${owner}/${repo}/actions/workflows/mobile.yml/runs?per_page=100&page=${page}`,
    );
    if (!response.ok) throw new Error(`the run history answered ${response.status}`);
    const data = await response.json();
    for (const run of data.workflow_runs) {
      const createdAt = parseTimestamp(run.created_at, 'run.created_at');
      const updatedAt =
        run.updated_at === undefined ? createdAt : parseTimestamp(run.updated_at, 'run.updated_at');
      if (updatedAt >= cycleStart) runs.push({ ...run, createdAt });
    }
    if (data.workflow_runs.length < 100) return runs;
    const last = data.workflow_runs[data.workflow_runs.length - 1];
    if (parseTimestamp(last.created_at, 'run.created_at') < bound) return runs;
  }
  throw new Error('the run history is too long to read');
}

async function listRunJobs({ request, owner, repo }, run) {
  const jobs = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    // filter=all: محاولات الـ run القديمة ساعاتها بتتحسب زي ما هي (Re-run all jobs).
    const response = await request(
      `/repos/${owner}/${repo}/actions/runs/${run.id}/jobs?filter=all&per_page=100&page=${page}`,
    );
    if (!response.ok) throw new Error(`the job history answered ${response.status}`);
    const data = await response.json();
    for (const job of data.jobs) {
      const createdAt =
        job.created_at === null || job.created_at === undefined
          ? (run.createdAt ?? null)
          : parseTimestamp(job.created_at, 'job.created_at');
      const startedAt =
        job.started_at === null || job.started_at === undefined
          ? null
          : parseTimestamp(job.started_at, 'job.started_at');
      const completedAt =
        job.completed_at === null || job.completed_at === undefined
          ? null
          : parseTimestamp(job.completed_at, 'job.completed_at');
      if (startedAt !== null && completedAt !== null && completedAt < startedAt) {
        throw new Error('job completedAt precedes startedAt');
      }
      jobs.push({
        runId: String(run.id),
        runAttempt: String(run.run_attempt ?? 1),
        labels: job.labels ?? [],
        conclusion: job.conclusion ?? null,
        createdAt,
        startedAt,
        completedAt,
      });
    }
    if (data.jobs.length < 100) break;
    if (page === MAX_PAGES) throw new Error(`the job history of the run ${run.id} is too long`);
  }
  return jobs;
}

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
 * io الحقيقي: كل نداء لـ GitHub بيعدي من هنا، بسقف واضح لعدد الطلبات في المحاولة الواحدة (#618).
 *
 * @param {{ token?: string, repository?: string, headSha?: string, maxRequests?: number, fetch?: typeof fetch }} parts
 * @returns {{ listMacosJobs: (options?: { now?: number, billingDay?: number }) => Promise<object[]>, readSlot: (index: number) => Promise<object | null>, createCommit: (payload: object, parentSha: string | null) => Promise<string>, createSlot: (index: number, sha: string) => Promise<void>, moveSlot: (index: number, sha: string) => Promise<void>, getRequestCount: () => number }}
 */
export function createGithubIo({
  token,
  repository,
  headSha,
  maxRequests = DEFAULT_MAX_REQUESTS,
  fetch: fetchImpl = globalThis.fetch,
}) {
  const [owner, repo] = String(repository ?? '').split('/');
  let requestCount = 0;

  const request = async (path, { method = 'GET', body } = {}) => {
    if (!owner || !repo) throw new Error('GITHUB_REPOSITORY is missing');
    if (requestCount >= maxRequests) {
      throw new Error(
        `the request budget for this admission is exhausted (${requestCount}/${maxRequests})`,
      );
    }
    requestCount += 1;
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

  const context = { request, owner, repo, headSha };

  return {
    listMacosJobs: (options) => listMacosJobs(context, options),
    readSlot: (index) => readSlot(context, index),
    createCommit: (payload, parentSha) => createCommit(context, payload, parentSha),
    createSlot: (index, sha) => createSlot(context, index, sha),
    moveSlot: (index, sha) => moveSlot(context, index, sha),
    getRequestCount: () => requestCount,
  };
}
