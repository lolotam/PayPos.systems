// تغطية تاريخ الشهر على المقاس الحقيقي (2026-11-29) مع حساب دقيق للدقائق.
// القياس: 2144 تشغيل لـ mobile.yml (منها 1659 من نوع pull_request و9 محاولات تانية)،
// 1709 تشغيل جوه الشهر الحالي، 22 صفحة تشغيلات. القراءة كلها = 22 + 1709 = 1731 طلب.
// التشغيل: node --test apps/business/scripts/macos-guard-history.test.mjs
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { countMacosMinutes, finishedJobMinutes } from './macos-guard-accounting.mjs';
import { createGithubIo } from './macos-guard-github.mjs';
import { creationBoundMs, MAX_HISTORY_REQUESTS } from './macos-guard-history.mjs';

const NOW = Date.parse('2026-11-29T07:00:00.000Z');
const CYCLE_START = Date.UTC(2026, 10, 1);
const TOTAL_RUNS = 2144;
const CYCLE_RUNS = 1709;
const RUN_PAGES = 22;
const RERUNS = 9;
const TIMEOUT = 45;
// المسافة بين تشغيلين متتاليين: بالظبط تجعل 1709 تشغيل جوه الشهر الحالي والباقي قبله.
const SPACING = Math.ceil((NOW - CYCLE_START) / CYCLE_RUNS);

/** تشغيلات اصطناعية بنفس شكل المستودع المقاس: الأحدث أول، والباقي قديم بس جوه النافذة. */
function syntheticRuns() {
  return Array.from({ length: TOTAL_RUNS }, (_, index) => {
    const createdAt = new Date(NOW - index * SPACING).toISOString();
    return {
      id: 1000 + index,
      run_attempt: index < RERUNS ? 2 : 1,
      status: 'completed',
      event: index % 4 === 0 ? 'push' : 'pull_request',
      created_at: createdAt,
      updated_at: createdAt,
    };
  });
}

/**
 * شغلانات تشغيل واحد: شغلانة macOS لدقيقتين، وعند إعادة التشغيل محاولة تانية بتوقيتات
 * مخلوطة زي ما GitHub بيرجّعها (تاريخ بداية المحاولة الجديدة مع تاريخ نهاية المحاولة
 * القديمة) وخلاصتها «متخطّاة».
 */
function syntheticJobs(run) {
  const created = Date.parse(run.created_at);
  const base = {
    id: run.id * 10,
    run_attempt: run.run_attempt,
    labels: ['macos-latest'],
    conclusion: 'success',
    created_at: run.created_at,
    started_at: run.created_at,
    completed_at: new Date(created + 2 * 60_000).toISOString(),
  };
  if (run.run_attempt === 1) return [base];
  return [
    base,
    {
      id: run.id * 10 + 1,
      run_attempt: run.run_attempt,
      labels: ['macos-latest'],
      conclusion: 'skipped',
      created_at: run.created_at,
      started_at: run.created_at,
      completed_at: new Date(created - 60_000).toISOString(),
    },
  ];
}

/** خادم وهمية بتطابق شكل الـ API الحقيقي: صفحة تشغيلات لكل صفحة، وصفحة شغلانات لكل تشغيل. */
function fakeGithub({ runs = syntheticRuns() } = {}) {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    if (url.includes('/actions/workflows/mobile.yml/runs')) {
      const page = Number(/[?&]page=(\d+)/.exec(url)[1]);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          workflow_runs: runs.slice((page - 1) * 100, page * 100),
          total_count: runs.length,
        }),
      };
    }
    if (url.includes('/actions/runs/')) {
      const id = Number(/\/runs\/(\d+)\/jobs/.exec(url)[1]);
      return {
        ok: true,
        status: 200,
        json: async () => {
          const jobs = syntheticJobs(runs.find((run) => run.id === id));
          return { jobs, total_count: jobs.length };
        },
      };
    }
    if (url.includes('/git/ref/')) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ sha: 'sha-1', tree: { sha: 'tree-1' } }) };
  };
  return { impl, calls };
}

const countContext = {
  slots: [],
  timeoutMinutes: TIMEOUT,
  leaseMinutes: 120,
  now: NOW,
  owners: new Set(),
};

describe('the monthly history at the measured volume (2026-11-29)', () => {
  it('reads the whole window and accounts for every request exactly', async () => {
    const { impl, calls } = fakeGithub();
    const io = createGithubIo({ token: 't', repository: 'o/r', headSha: 'head-1', fetch: impl });
    const jobs = await io.listMacosJobs({ now: NOW });
    // 22 صفحة تشغيلات + صفحة شغلانات لكل تشغيل جوه الشهر (1709).
    assert.equal(io.getHistoryRequestCount(), RUN_PAGES + CYCLE_RUNS);
    assert.equal(calls.length, RUN_PAGES + CYCLE_RUNS);
    assert.equal(jobs.length, CYCLE_RUNS + RERUNS);
    assert.ok(io.getHistoryRequestCount() < MAX_HISTORY_REQUESTS);
  });

  it('counts the macOS minutes of the pull_request runs as well', async () => {
    const { impl } = fakeGithub();
    const io = createGithubIo({ token: 't', repository: 'o/r', headSha: 'head-1', fetch: impl });
    const jobs = await io.listMacosJobs({ now: NOW });
    // تشغيلات الـ pull_request هي 77% من الشهر (1659 من 2144) في القياس الحقيقي.
    const pullRequestJobs = jobs.filter(
      (job) => (Number(job.runId) - 1000) % 4 !== 0 && job.runAttempt === '1',
    );
    assert.ok(pullRequestJobs.length > 1000);
    assert.equal(countMacosMinutes(pullRequestJobs, countContext), pullRequestJobs.length * 2);
  });

  it('reads a re-run without refusing and keeps the attempt of each job (#1395)', async () => {
    // إعادة التشغيل الحقيقية (run 46086942066، 28 نوفمبر 2026) كانت بترمي
    // `job completedAt precedes startedAt` فالقراءة كلها كانت بتفشل.
    const { impl } = fakeGithub();
    const io = createGithubIo({ token: 't', repository: 'o/r', headSha: 'head-1', fetch: impl });
    const jobs = await io.listMacosJobs({ now: NOW });
    const rerunJobs = jobs.filter((job) => job.runAttempt === '2');
    assert.equal(rerunJobs.length, RERUNS * 2);
    // المحاولة التانية بتاعت الشغلانة المختلطة متخطّاة: ما اختش runner.
    const skipped = rerunJobs.filter((job) => job.conclusion === 'skipped');
    assert.equal(skipped.length, RERUNS);
    assert.equal(countMacosMinutes(rerunJobs, countContext), RERUNS * 2);
  });

  it('refuses a history above the request cap instead of truncating it', async () => {
    const { impl } = fakeGithub();
    const io = createGithubIo({
      token: 't',
      repository: 'o/r',
      headSha: 'head-1',
      fetch: impl,
      maxHistoryRequests: 500,
    });
    await assert.rejects(() => io.listMacosJobs({ now: NOW }), /too large to read/);
    assert.equal(io.getHistoryRequestCount(), 500);
  });

  it('refuses a history that does not fit in the time budget', async () => {
    let clock = NOW;
    const { impl } = fakeGithub();
    const slowImpl = async (url) => {
      clock += 10;
      return impl(url);
    };
    const io = createGithubIo({
      token: 't',
      repository: 'o/r',
      headSha: 'head-1',
      fetch: slowImpl,
      historyDeadlineMs: 1000,
      now: () => clock,
    });
    await assert.rejects(() => io.listMacosJobs({ now: NOW }), /did not fit in the time budget/);
    // القراءة وقفت مع خلاص الوقت، مش بعد ما تخلص.
    assert.ok(clock - NOW >= 1000);
  });
});

describe('the accounting of one job', () => {
  const job = (overrides) => ({
    runId: '1',
    runAttempt: '1',
    jobId: 'job-1',
    labels: ['macos-latest'],
    conclusion: 'success',
    createdAt: NOW - 10 * 60_000,
    startedAt: NOW - 10 * 60_000,
    completedAt: NOW,
    ...overrides,
  });

  const count = (jobs, overrides = {}) =>
    countMacosMinutes(jobs, { ...countContext, ...overrides });

  it('counts a skipped macOS job as nothing', () => {
    assert.equal(count([job({ conclusion: 'skipped' })]), 0);
  });

  it('counts the same job once even when it appears twice in the read', () => {
    assert.equal(count([job(), job()]), 10);
  });

  it('keeps the attempt of the job itself, not the attempt of the run', () => {
    // شغلانة مستنية في المحاولة 2 من تشغيلنا: مش من محاولتنا، فبتتحسب على المهلة.
    const queued = job({
      conclusion: null,
      completedAt: null,
      runAttempt: '2',
      name: 'ios staging',
    });
    assert.equal(count([queued], { owners: new Set(['1/1/ios/staging']) }), TIMEOUT);
    assert.equal(count([queued], { owners: new Set(['1/2/ios/staging']) }), 0);
  });

  it('charges the timeout when the completion time precedes the start', () => {
    const mixed = job({ startedAt: NOW, completedAt: NOW - 60_000 });
    assert.equal(count([mixed]), TIMEOUT);
    assert.equal(finishedJobMinutes(mixed, CYCLE_START, TIMEOUT), TIMEOUT);
  });

  it('checks mixed re-run stamps before the completion-before-cycle shortcut', () => {
    // محاولة جديدة بدأت جوه الدورة وطابع النهاية متبقّي من محاولة قبل الدورة: الشغلانة
    // ممكن تكون استهلكت المهلة كلها جوه الدورة، فالنهاية القديمة ما تعمّلش صفر.
    const rerun = job({
      startedAt: CYCLE_START + 60 * 60_000,
      completedAt: CYCLE_START - 5 * 60_000,
    });
    assert.equal(finishedJobMinutes(rerun, CYCLE_START, TIMEOUT), TIMEOUT);
  });

  it('charges only the in-cycle part of a mixed job that started before the cycle', () => {
    const rerun = job({
      startedAt: CYCLE_START - 30 * 60_000,
      completedAt: CYCLE_START - 40 * 60_000,
    });
    // آخر لحظة ممكنة = البداية + 45 دقيقة، منها 15 جوه الدورة.
    assert.equal(finishedJobMinutes(rerun, CYCLE_START, TIMEOUT), 15);
    const longBefore = job({
      startedAt: CYCLE_START - 3 * 60 * 60_000,
      completedAt: CYCLE_START - 4 * 60 * 60_000,
    });
    assert.equal(finishedJobMinutes(longBefore, CYCLE_START, TIMEOUT), 0);
  });

  it('keeps the minutes a job spent inside the month only', () => {
    const straddling = job({
      startedAt: CYCLE_START - 20 * 60_000,
      completedAt: CYCLE_START + 10 * 60_000,
    });
    assert.equal(finishedJobMinutes(straddling, CYCLE_START, TIMEOUT), 10);
  });
});

describe('the creation bound (#1410)', () => {
  it('reaches 30 days plus the 24-hour queue limit and the job timeout before the cycle', () => {
    const expected = CYCLE_START - 30 * 24 * 60 * 60_000 - (24 * 60 + 45) * 60_000;
    assert.equal(creationBoundMs(NOW), expected);
    assert.equal(creationBoundMs(NOW, 60), expected - 15 * 60_000);
  });
});
