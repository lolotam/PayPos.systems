// io الحقيقي بتاع الحارس: REST على api.github.com بـ GITHUB_TOKEN بتاع الـ workflow.
// كل نداء GitHub عملية لوحدها في function على مستوى الملف، وبتاخد نفس الـ context،
// عشان createGithubIo يفضل مجرد تجميع (ADR-0055 قرار 6). و`fetch` متحقن فيه عشان
// الاختبار يقوده من غير شبكة.

import { listMacosJobs, MAX_HISTORY_REQUESTS } from './macos-guard-history.mjs';
import { parseTimestamp } from './macos-guard-time.mjs';

export const SLOT_REF_PREFIX = 'refs/mobile-guard/slot-';
export const SLOT_PATH_PREFIX = 'mobile-guard/slot-';
export const DEFAULT_MAX_REQUESTS = 60;
// ميزانية وقت القراءة: شغلانة القبول نفسها عندها مهلة 10 دقايق، فبندي 6 دقايق
// للقراءة والباقي للحجز والكتابة. القراءة اللي ما بتخلصش في الوقت بتترفض (fail closed).
export const DEFAULT_HISTORY_DEADLINE_MS = 360_000;

async function bodyOf(response) {
  try {
    return await response.json();
  } catch {
    return {};
  }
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
  if (released) {
    // خانة محرَّرة: مش حجز، بس جيلها (الـ sha) بيفضل متاح عشان الحجز يقارن بيه.
    return { sha, owner: null, leaseEnd: null, released };
  }
  if (typeof payload.owner !== 'string' || payload.owner === '') {
    throw new Error(`the slot ${index} owner is invalid`);
  }
  parseTimestamp(payload.leaseEnd, `the slot ${index} leaseEnd`);
  return { sha, owner: payload.owner, leaseEnd: payload.leaseEnd, released };
}

async function readSlot(context, index) {
  const state = await readSlotState(context, index);
  // خانة محرَّرة مش خانة محجوزة: بترجع من غير owner عشان ما تتحسبش وما تحبسش حد تاني،
  // بس جيلها بيفضل موجود عشان الحجز يكتشف أي تغيير عليها بعد لقطة الاستهلاك (#1408).
  if (state === null) return null;
  return {
    slot: index,
    owner: state.owner,
    leaseEnd: state.leaseEnd,
    sha: state.sha,
    released: state.released,
  };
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
 * ميزانيتا الطلبات: ميزانية الحجز (60) لطلبات الخانات والـ commits، وميزانية التاريخ لقراءاته
 * بسقف عدد ومهلة وقت. مهلة الوقت بتوقف القراءة قبل ما شغلانة القبول تتقتل من غير رفض
 * صريح: القراءة الناقصة معناها عدّ ناقص، والعدّ الناقص معناه إن ممكن السقف يتعدّى.
 */
function createBudgets({ maxRequests, maxHistoryRequests, historyDeadlineMs, now }) {
  let requestCount = 0;
  let historyRequests = 0;
  const historyStartedAt = now();
  const historyDeadline = historyStartedAt + historyDeadlineMs;
  const historyTimeError = () =>
    new Error(
      `the monthly history did not fit in the time budget (${historyRequests} requests in ${now() - historyStartedAt} ms, the budget is ${historyDeadlineMs} ms)`,
    );
  const chargeHistory = () => {
    if (now() > historyDeadline) throw historyTimeError();
    if (historyRequests >= maxHistoryRequests) {
      throw new Error(
        `the monthly history is too large to read (${historyRequests} requests, the cap is ${maxHistoryRequests})`,
      );
    }
    historyRequests += 1;
  };
  const chargeAdmission = () => {
    if (requestCount >= maxRequests) {
      throw new Error(
        `the request budget for this admission is exhausted (${requestCount}/${maxRequests})`,
      );
    }
    requestCount += 1;
  };
  return {
    charge: (budget) => (budget === 'history' ? chargeHistory() : chargeAdmission()),
    historyTimeError,
    historyDeadline,
    assertHistoryTime: () => {
      if (now() > historyDeadline) throw historyTimeError();
    },
    totals: () => ({ requests: requestCount, history: historyRequests }),
  };
}

function requestOptions({ method, body, token }) {
  return {
    method,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token ?? ''}`,
      'x-github-api-version': '2022-11-28',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  };
}

/**
 * io الحقيقي: كل نداء لـ GitHub بيعدي من هنا، بميزانيتين منفصلتين: ميزانية الحجز
 * (القراءة والكتابة بتاعت الخانات) وميزانية تاريخ الشهر (كل قراءات التاريخ).
 * أي تجاوز في الميزانية أو في الوقت بيرفض القراءة (fail closed) بدل ما يكمّل بنقص.
 *
 * @param {{ token?: string, repository?: string, headSha?: string, maxRequests?: number, maxHistoryRequests?: number, historyDeadlineMs?: number, now?: () => number, fetch?: typeof fetch }} parts
 * @returns {{ listMacosJobs: (options?: { now?: number, timeoutMinutes?: number }) => Promise<object[]>, readSlot: (index: number) => Promise<object | null>, createCommit: (payload: object, parentSha: string | null) => Promise<string>, createSlot: (index: number, sha: string) => Promise<void>, moveSlot: (index: number, sha: string) => Promise<void>, getRequestCount: () => number, getHistoryRequestCount: () => number }}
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
  const budgets = createBudgets({ maxRequests, maxHistoryRequests, historyDeadlineMs, now });

  const request = async (path, { method = 'GET', body, budget = 'admission' } = {}) => {
    if (!owner || !repo) throw new Error('GITHUB_REPOSITORY is missing');
    budgets.charge(budget);
    const options = requestOptions({ method, body, token });
    if (budget !== 'history') return fetchImpl(`https://api.github.com${path}`, options);
    // مهلة القراءة بتقطع الطلب نفسه: طلب بطيء (أو جسم رد بطيء) كان بيستهلك الوقت
    // المتبقي للحجز والكتابة، والرد الأخير كان بيتبني جوه آخر ثانية.
    const remaining = budgets.historyDeadline - now();
    if (remaining <= 0) throw budgets.historyTimeError();
    try {
      return await fetchImpl(`https://api.github.com${path}`, {
        ...options,
        signal: AbortSignal.timeout(Math.max(1, Math.ceil(remaining))),
      });
    } catch (error) {
      if (now() >= budgets.historyDeadline) throw budgets.historyTimeError();
      throw error;
    }
  };

  /** قراءة جسم الرد: لو الوقت خلص أثناء القراءة، الرفض بيبقى رفض الميزانية الزمنية. */
  const readJson = async (response, budget) => {
    try {
      return await response.json();
    } catch (error) {
      if (budget === 'history' && now() >= budgets.historyDeadline)
        throw budgets.historyTimeError();
      throw error;
    }
  };

  const context = {
    request,
    readJson,
    assertHistoryTime: budgets.assertHistoryTime,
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
    getRequestCount: () => budgets.totals().requests + budgets.totals().history,
    getHistoryRequestCount: () => budgets.totals().history,
  };
}
