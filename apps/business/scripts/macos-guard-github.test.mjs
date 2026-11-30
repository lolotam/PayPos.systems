// قراءة تاريخ شغلانات macOS من GitHub: الشكل والمسار والـ pagination، وسقف الطلبات ومهلة
// الوقت — من غير شبكة، الـ fetch متحقن فيه.
// التشغيل: node --test apps/business/scripts/macos-guard-github.test.mjs
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createGithubIo } from './macos-guard-github.mjs';
import { creationBoundMs, MAX_RUN_PAGES } from './macos-guard-history.mjs';

const API = 'https://api.github.com';
const DAY_MS = 24 * 60 * 60 * 1000;

function fakeFetch(handler) {
  const calls = [];
  const impl = async (url, options = {}) => {
    const call = {
      url,
      method: options.method ?? 'GET',
      body: options.body === undefined ? undefined : JSON.parse(options.body),
    };
    calls.push(call);
    const response = handler(call, calls.length) ?? { status: 404, body: {} };
    return {
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      json: async () => response.body ?? {},
    };
  };
  return { impl, calls };
}

function macosJobs(count) {
  const started = new Date().toISOString();
  const completed = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  return Array.from({ length: count }, (_, index) => ({
    labels: ['macos-latest'],
    conclusion: 'success',
    started_at: started,
    completed_at: completed,
    id: index,
  }));
}

function runs(count, createdAt, firstId = 0, updatedAt = createdAt) {
  return Array.from({ length: count }, (_, index) => ({
    id: firstId + index,
    run_attempt: 1,
    created_at: createdAt,
    updated_at: updatedAt,
  }));
}

// نفس حدّ الـ io: أول الشهر ناقص 30 يوم (قاعدة إعادة تشغيل الـ run) زائد نافذة التنفيذ.
function creationBound() {
  return creationBoundMs(Date.now());
}

describe('reading the macOS jobs', () => {
  it('reads the jobs of this workflow only, with filter=all and pagination', async () => {
    const { impl, calls } = fakeFetch((call) => {
      if (call.url.includes('/actions/workflows/mobile.yml/runs')) {
        return {
          status: 200,
          body: {
            workflow_runs: [
              { id: 5, created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
            ],
          },
        };
      }
      if (call.url.includes('page=2')) return { status: 200, body: { jobs: macosJobs(1) } };
      return { status: 200, body: { jobs: macosJobs(100) } };
    });
    const io = createGithubIo({ token: 't', repository: 'o/r', headSha: 'head-1', fetch: impl });
    const jobs = await io.listMacosJobs();
    assert.equal(
      calls[0].url,
      `${API}/repos/o/r/actions/workflows/mobile.yml/runs?per_page=100&page=1`,
    );
    assert.ok(calls[1].url.includes('/actions/runs/5/jobs?filter=all&per_page=100&page=1'));
    assert.ok(calls[2].url.includes('/actions/runs/5/jobs?filter=all&per_page=100&page=2'));
    assert.equal(jobs.length, 101);
  });

  it('keeps the attempt of a job unknown instead of taking the run attempt (#1395)', async () => {
    const now = new Date().toISOString();
    const { impl } = fakeFetch((call) => {
      if (call.url.includes('/actions/workflows/mobile.yml/runs')) {
        return {
          status: 200,
          body: { workflow_runs: [{ id: 5, run_attempt: 3, created_at: now, updated_at: now }] },
        };
      }
      const jobs = [
        { ...macosJobs(1)[0], id: 1, run_attempt: 2, name: 'ios staging' },
        { ...macosJobs(1)[0], id: 2, name: 'ios production' },
      ];
      return { status: 200, body: { jobs } };
    });
    const io = createGithubIo({ token: 't', repository: 'o/r', headSha: 'head-1', fetch: impl });
    const jobs = await io.listMacosJobs();
    assert.deepEqual(
      jobs.map((job) => job.runAttempt),
      ['2', null],
    );
  });

  it('stops on the first page that reaches the creation bound', async () => {
    const bound = creationBound();
    const { impl, calls } = fakeFetch((call) => {
      if (call.url.includes('/actions/workflows/mobile.yml/runs')) {
        return {
          status: 200,
          body: { workflow_runs: runs(100, new Date(bound - DAY_MS).toISOString()) },
        };
      }
      return { status: 200, body: { jobs: [] } };
    });
    const io = createGithubIo({ token: 't', repository: 'o/r', headSha: 'head-1', fetch: impl });
    assert.deepEqual(await io.listMacosJobs(), []);
    const runCalls = calls.filter((call) =>
      call.url.includes('/actions/workflows/mobile.yml/runs'),
    );
    assert.equal(runCalls.length, 1);
  });

  it('keeps reading a run that was created just before the old bound (#1410)', async () => {
    // التشغيل اللي اتعمل قبل حدّ الـ30 يوم بقدر يتعاد تشغيله جوه نافذة إعادة التشغيل،
    // وشغلانته ممكن تخلص بعد بداية الشهر — فحدّ الإنشاء لازم يوصل لنافذة التنفيذ (#1410).
    const bound = creationBound();
    const oldBound = bound + 2 * 60 * 60 * 1000;
    const { impl, calls } = fakeFetch((call) => {
      if (call.url.includes('/actions/workflows/mobile.yml/runs')) {
        const page = call.url.includes('page=2') ? 2 : 1;
        if (page === 1) {
          return {
            status: 200,
            body: {
              workflow_runs: runs(
                100,
                new Date(oldBound - 60 * 60 * 1000).toISOString(),
                0,
                new Date(oldBound - 60 * 60 * 1000).toISOString(),
              ),
            },
          };
        }
        const created = new Date(oldBound - 3 * 60 * 60 * 1000).toISOString();
        return {
          status: 200,
          body: {
            workflow_runs: [
              {
                id: 999,
                run_attempt: 1,
                created_at: created,
                updated_at: new Date().toISOString(),
              },
            ],
          },
        };
      }
      return { status: 200, body: { jobs: macosJobs(1) } };
    });
    const io = createGithubIo({ token: 't', repository: 'o/r', headSha: 'head-1', fetch: impl });
    const jobs = await io.listMacosJobs();
    const runCalls = calls.filter((call) =>
      call.url.includes('/actions/workflows/mobile.yml/runs'),
    );
    // الصفحة الأولى عند الحدّ القديم بالظبط، فالتشغيلات الأقدم منها لسه ممكن تشغّل شغلانة
    // جوه الدورة، فالقراءة بتكمّل للصفحة التانية وتشغّلانتها بتتقري.
    assert.equal(runCalls.length, 2);
    assert.ok(jobs.some((job) => job.runId === '999'));
  });

  it('counts an old run whose updated_at is in this month and skips stale old runs', async () => {
    const bound = creationBound();
    const thisMonth = new Date().toISOString();
    const { impl, calls } = fakeFetch((call) => {
      if (call.url.includes('/actions/workflows/mobile.yml/runs')) {
        const page = call.url.includes('page=2') ? 2 : 1;
        const created = page === 1 ? bound + DAY_MS : bound - DAY_MS;
        const list =
          page === 1
            ? runs(100, new Date(created).toISOString(), 0, new Date(created).toISOString())
            : [
                ...runs(99, new Date(created).toISOString(), 100, new Date(created).toISOString()),
                ...runs(1, new Date(created).toISOString(), 199, thisMonth),
              ];
        return { status: 200, body: { workflow_runs: list } };
      }
      return { status: 200, body: { jobs: macosJobs(1) } };
    });
    const io = createGithubIo({ token: 't', repository: 'o/r', headSha: 'head-1', fetch: impl });
    const jobs = await io.listMacosJobs();
    const runCalls = calls.filter((call) =>
      call.url.includes('/actions/workflows/mobile.yml/runs'),
    );
    const jobCalls = calls.filter((call) => call.url.includes('/jobs'));
    assert.equal(runCalls.length, 2);
    assert.equal(jobCalls.length, 1);
    assert.ok(jobs.some((job) => job.runId === '199'));
  });

  it('refuses when the page cap is reached and the window never ends', async () => {
    const bound = creationBound();
    const { impl, calls } = fakeFetch((call) => {
      if (call.url.includes('/actions/workflows/mobile.yml/runs')) {
        return {
          status: 200,
          body: { workflow_runs: runs(100, new Date(bound + DAY_MS).toISOString()) },
        };
      }
      return { status: 200, body: { jobs: [] } };
    });
    const io = createGithubIo({ token: 't', repository: 'o/r', headSha: 'head-1', fetch: impl });
    await assert.rejects(() => io.listMacosJobs(), /too long to read/);
    assert.equal(calls.length, MAX_RUN_PAGES);
  });

  it('refuses a run without updated_at instead of guessing how old it is', async () => {
    const { impl } = fakeFetch((call) => {
      if (call.url.includes('/actions/workflows/mobile.yml/runs')) {
        return {
          status: 200,
          body: { workflow_runs: [{ id: 5, created_at: new Date().toISOString() }] },
        };
      }
      return { status: 200, body: { jobs: [] } };
    });
    const io = createGithubIo({ token: 't', repository: 'o/r', headSha: 'head-1', fetch: impl });
    await assert.rejects(() => io.listMacosJobs(), /run.updated_at is missing/);
  });

  it('leaves a queued job without its own timestamp without an age', async () => {
    const { impl } = fakeFetch((call) => {
      if (call.url.includes('/actions/workflows/mobile.yml/runs')) {
        return {
          status: 200,
          body: {
            workflow_runs: [
              {
                id: 5,
                created_at: new Date(Date.now() - 200 * 60 * 1000).toISOString(),
                updated_at: new Date().toISOString(),
              },
            ],
          },
        };
      }
      return {
        status: 200,
        body: {
          jobs: [
            {
              id: 1,
              labels: ['macos-latest'],
              conclusion: null,
              created_at: null,
              started_at: null,
              completed_at: null,
            },
          ],
        },
      };
    });
    const io = createGithubIo({ token: 't', repository: 'o/r', headSha: 'head-1', fetch: impl });
    const jobs = await io.listMacosJobs();
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].createdAt, null);
  });

  it('refuses a job without an id instead of guessing its identity (#1395)', async () => {
    // المعرّف البديل (ترتيب الشغلانة في الصفحة) كان بيرجع لنفس القيمة في صفحتين
    // مختلفتين، فشغلانتين مختلفتين كانوا بياخدوا نفس المفتاح والتانية بتضيع من العدّ.
    const { impl } = fakeFetch((call) => {
      if (call.url.includes('/actions/workflows/mobile.yml/runs')) {
        return {
          status: 200,
          body: {
            workflow_runs: [
              { id: 5, created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
            ],
          },
        };
      }
      return {
        status: 200,
        body: {
          jobs: [{ labels: ['macos-latest'], conclusion: 'success', started_at: null }],
        },
      };
    });
    const io = createGithubIo({ token: 't', repository: 'o/r', headSha: 'head-1', fetch: impl });
    await assert.rejects(() => io.listMacosJobs(), /has no id/);
  });
});

describe('the wall-clock bound of the history read (#1395)', () => {
  const NOW = Date.parse('2026-11-29T07:00:00.000Z');

  function runList() {
    const body = {
      workflow_runs: [
        { id: 5, created_at: new Date(NOW).toISOString(), updated_at: new Date(NOW).toISOString() },
      ],
    };
    return { ok: true, status: 200, json: async () => body };
  }

  it('refuses when the body of the last answer arrives after the budget', async () => {
    let clock = NOW;
    const io = createGithubIo({
      token: 't',
      repository: 'o/r',
      fetch: async (url) => {
        clock += 100;
        if (url.includes('/actions/workflows/mobile.yml/runs')) return runList();
        return {
          ok: true,
          status: 200,
          json: async () => {
            clock += 100;
            return { jobs: [] };
          },
        };
      },
      historyDeadlineMs: 150,
      now: () => clock,
    });
    await assert.rejects(() => io.listMacosJobs({ now: NOW }), /did not fit in the time budget/);
  });

  it('refuses when the body of an answer cannot be read after the budget', async () => {
    let clock = NOW;
    const io = createGithubIo({
      token: 't',
      repository: 'o/r',
      fetch: async (url) => {
        clock += 100;
        if (url.includes('/actions/workflows/mobile.yml/runs')) return runList();
        return {
          ok: true,
          status: 200,
          json: async () => {
            clock += 100;
            throw new Error('the body stream was aborted');
          },
        };
      },
      historyDeadlineMs: 150,
      now: () => clock,
    });
    await assert.rejects(() => io.listMacosJobs({ now: NOW }), /did not fit in the time budget/);
  });
});

describe('the monthly history and the request budget (#618)', () => {
  function pagedRuns(call, count, createdAt) {
    const page = call.url.includes('page=2') ? 2 : call.url.includes('page=3') ? 3 : 1;
    const size =
      page === 1 ? Math.min(100, count) : page === 2 ? Math.min(100, count - 100) : count - 200;
    return { status: 200, body: { workflow_runs: runs(size, createdAt, (page - 1) * 100) } };
  }

  it('reads the complete monthly history of many runs without exhausting the budget', async () => {
    const createdAt = new Date().toISOString();
    const { impl, calls } = fakeFetch((call) => {
      if (call.url.includes('/actions/workflows/mobile.yml/runs'))
        return pagedRuns(call, 120, createdAt);
      return { status: 200, body: { jobs: [] } };
    });
    const io = createGithubIo({ token: 't', repository: 'o/r', headSha: 'head-1', fetch: impl });
    assert.deepEqual(await io.listMacosJobs(), []);
    const jobCalls = calls.filter((call) => call.url.includes('/jobs'));
    assert.equal(jobCalls.length, 120);
    assert.ok(io.getRequestCount() > 60);
  });

  it('refuses a monthly history too large to read instead of truncating it', async () => {
    const createdAt = new Date().toISOString();
    const { impl } = fakeFetch((call) => {
      if (call.url.includes('/actions/workflows/mobile.yml/runs'))
        return pagedRuns(call, 201, createdAt);
      return { status: 200, body: { jobs: [] } };
    });
    const io = createGithubIo({
      token: 't',
      repository: 'o/r',
      headSha: 'head-1',
      fetch: impl,
      maxHistoryRequests: 100,
    });
    await assert.rejects(() => io.listMacosJobs(), /too large to read/);
  });
});
