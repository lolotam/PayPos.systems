// اكتمال تاريخ الشهر المقسوم على صفحات: التشغيل اللي لسه ما خلصش بيفضل ظاهر، والتكرار بين
// الصفحات بيتشال، وتغيّر العدّ الكلي أو نقصه بيقفل القراءة (fail closed) — من غير شبكة.
// التشغيل: node --test apps/business/scripts/macos-guard-pagination.test.mjs
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createGithubIo } from './macos-guard-github.mjs';
import { creationBoundMs } from './macos-guard-history.mjs';

function fakeFetch(handler) {
  const calls = [];
  const impl = async (url) => {
    calls.push({ url });
    const response = handler({ url }) ?? { status: 404, body: {} };
    return {
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      json: async () => response.body ?? {},
    };
  };
  return { impl, calls };
}

function macosJobs(count, firstId = 0) {
  const started = new Date().toISOString();
  const completed = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  return Array.from({ length: count }, (_, index) => ({
    labels: ['macos-latest'],
    conclusion: 'success',
    started_at: started,
    completed_at: completed,
    // المعرّف الموجب فقط مقبول (الصفر مرفوض).
    id: 1 + firstId + index,
  }));
}

function runs(count, createdAt, firstId = 0) {
  return Array.from({ length: count }, (_, index) => ({
    // المعرّف الموجب فقط مقبول (الصفر مرفوض).
    id: 1 + firstId + index,
    run_attempt: 1,
    status: 'completed',
    created_at: createdAt,
    updated_at: createdAt,
  }));
}

describe('the completeness of the paged history', () => {
  const isRunList = (call) => call.url.includes('/actions/workflows/mobile.yml/runs');
  const io = (impl) =>
    createGithubIo({ token: 't', repository: 'o/r', headSha: 'head-1', fetch: impl });

  it('keeps an unfinished run whose last update is before the cycle start', async () => {
    // تشغيل لسه شغال من قبل نص الليل: تحديثه القديم ما يخرجوش من العدّ.
    const cycleStart = Date.UTC(2026, 10, 1);
    const old = new Date(cycleStart - 3 * 60 * 60_000).toISOString();
    const { impl, calls } = fakeFetch((call) => {
      if (!isRunList(call)) return { status: 200, body: { jobs: macosJobs(1) } };
      const list = [
        { id: 1, status: 'in_progress', created_at: old, updated_at: old },
        { id: 2, status: 'queued', created_at: old, updated_at: old },
        { id: 3, status: 'completed', created_at: old, updated_at: old },
      ];
      return { status: 200, body: { workflow_runs: list } };
    });
    const jobs = await io(impl).listMacosJobs({ now: cycleStart + 60 * 60_000 });
    const jobCalls = calls.filter((call) => call.url.includes('/jobs'));
    assert.equal(jobCalls.length, 2);
    assert.deepEqual(jobs.map((job) => job.runId).sort(), ['1', '2']);
  });

  it('reads a run once when a new run shifted it onto the next page', async () => {
    const createdAt = new Date().toISOString();
    const { impl, calls } = fakeFetch((call) => {
      if (!isRunList(call)) return { status: 200, body: { jobs: macosJobs(1) } };
      const page = call.url.includes('page=2') ? 2 : 1;
      // الصفحة 2 بتبدأ بتشغيل 100 اللي اتزحزح (مكرر)، وبعده 101 و102: كل الـ102 اتشافوا.
      const list = page === 1 ? runs(100, createdAt, 0) : runs(3, createdAt, 99);
      return { status: 200, body: { workflow_runs: list, total_count: 102 } };
    });
    await io(impl).listMacosJobs();
    assert.equal(calls.filter((call) => call.url.includes('/jobs')).length, 102);
  });

  it('refuses a short last page whose distinct runs fall short of the total', async () => {
    const createdAt = new Date().toISOString();
    const { impl } = fakeFetch((call) => {
      if (!isRunList(call)) return { status: 200, body: { jobs: macosJobs(1) } };
      const page = call.url.includes('page=2') ? 2 : 1;
      // الزحزحة كررت تشغيل 100 وفوّتت واحد: 101 معرّف مختلف من 102.
      const list = page === 1 ? runs(100, createdAt, 0) : runs(2, createdAt, 99);
      return { status: 200, body: { workflow_runs: list, total_count: 102 } };
    });
    await assert.rejects(
      () => io(impl).listMacosJobs(),
      /run history is incomplete \(101 distinct runs of 102\)/,
    );
  });

  it('refuses a single short page that reports more runs than it lists', async () => {
    const createdAt = new Date().toISOString();
    const { impl } = fakeFetch((call) =>
      isRunList(call)
        ? { status: 200, body: { workflow_runs: runs(3, createdAt), total_count: 5 } }
        : { status: 200, body: { jobs: [] } },
    );
    await assert.rejects(
      () => io(impl).listMacosJobs(),
      /run history is incomplete \(3 distinct runs of 5\)/,
    );
  });

  it('does not require the total at the intentional creation cutoff', async () => {
    const bound = creationBoundMs(Date.now());
    const { impl } = fakeFetch((call) => {
      if (!isRunList(call)) return { status: 200, body: { jobs: [] } };
      // الصفحة الكاملة بتعدّي حدّ الإنشاء، والعدّ الكلي أكبر بكتير (تشغيلات أقدم مش مطلوبة).
      const old = new Date(bound - 60 * 60_000).toISOString();
      return { status: 200, body: { workflow_runs: runs(100, old), total_count: 5000 } };
    });
    await io(impl).listMacosJobs();
  });

  it('refuses a run history that shrank while it was read', async () => {
    const createdAt = new Date().toISOString();
    const { impl } = fakeFetch((call) => {
      if (!isRunList(call)) return { status: 200, body: { jobs: [] } };
      const page = call.url.includes('page=2') ? 2 : 1;
      const list = page === 1 ? runs(100, createdAt, 0) : runs(5, createdAt, 100);
      return { status: 200, body: { workflow_runs: list, total_count: page === 1 ? 105 : 104 } };
    });
    await assert.rejects(() => io(impl).listMacosJobs(), /run history changed while it was read/);
  });

  it('refuses a full page that carries no total_count', async () => {
    const createdAt = new Date().toISOString();
    const { impl } = fakeFetch((call) =>
      isRunList(call)
        ? { status: 200, body: { workflow_runs: runs(100, createdAt) } }
        : { status: 200, body: { jobs: [] } },
    );
    await assert.rejects(() => io(impl).listMacosJobs(), /answered without a total_count/);
  });

  it('refuses a job history that does not add up to its total', async () => {
    const now = new Date().toISOString();
    const { impl } = fakeFetch((call) =>
      isRunList(call)
        ? { status: 200, body: { workflow_runs: runs(1, now, 5) } }
        : { status: 200, body: { jobs: macosJobs(2), total_count: 3 } },
    );
    await assert.rejects(() => io(impl).listMacosJobs(), /is incomplete \(2 of 3\)/);
  });

  it('refuses a job history whose total changed between pages', async () => {
    const now = new Date().toISOString();
    const { impl } = fakeFetch((call) => {
      if (isRunList(call)) return { status: 200, body: { workflow_runs: runs(1, now, 5) } };
      const page2 = call.url.includes('page=2');
      const jobs = page2 ? macosJobs(1, 100) : macosJobs(100);
      return { status: 200, body: { jobs, total_count: page2 ? 102 : 101 } };
    });
    await assert.rejects(
      () => io(impl).listMacosJobs(),
      /changed while it was read \(101 then 102\)/,
    );
  });

  it('reaches further back when the job timeout is longer', async () => {
    const bound = creationBoundMs(Date.now(), 120);
    const pageOne = new Date(bound + 60 * 60_000).toISOString();
    const pageTwo = new Date(bound - 60 * 60_000).toISOString();
    const { impl, calls } = fakeFetch((call) => {
      if (!isRunList(call)) return { status: 200, body: { jobs: [] } };
      const page = call.url.includes('page=2') ? 2 : 1;
      const list = page === 1 ? runs(100, pageOne) : runs(1, pageTwo, 100);
      return { status: 200, body: { workflow_runs: list, total_count: 101 } };
    });
    await io(impl).listMacosJobs({ timeoutMinutes: 120 });
    assert.equal(calls.filter(isRunList).length, 2);
  });
});

describe('the monthly history and the request budget (#618)', () => {
  function pagedRuns(call, count, createdAt) {
    const page = call.url.includes('page=2') ? 2 : call.url.includes('page=3') ? 3 : 1;
    const size =
      page === 1 ? Math.min(100, count) : page === 2 ? Math.min(100, count - 100) : count - 200;
    return {
      status: 200,
      body: { workflow_runs: runs(size, createdAt, (page - 1) * 100), total_count: count },
    };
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

describe('validating the run ids before they are de-duplicated (#1410)', () => {
  const isRunList = (call) => call.url.includes('/actions/workflows/mobile.yml/runs');
  const now = new Date().toISOString();

  async function readWith(runList) {
    const { impl } = fakeFetch((call) =>
      isRunList(call)
        ? {
            status: 200,
            body: {
              workflow_runs: runList,
              total_count: new Set(runList.map((run) => run.id)).size,
            },
          }
        : { status: 200, body: { jobs: macosJobs(1) } },
    );
    const io = createGithubIo({ token: 't', repository: 'o/r', headSha: 'head-1', fetch: impl });
    return io.listMacosJobs();
  }

  const base = { status: 'completed', created_at: now, updated_at: now };

  for (const [label, id] of [
    ['a missing id', undefined],
    ['a null id', null],
    ['a zero id', 0],
    ['a negative id', -3],
    ['a fractional id', 1.5],
    ['a string id', '7'],
    ['an unsafe integer id', 2 ** 53],
  ]) {
    it(`refuses the whole read for ${label}`, async () => {
      // تشغيلين بنفس المعرّف المكسور كانوا بيتدمجوا في واحد وتشغيل بيضيع من العدّ.
      await assert.rejects(
        readWith([
          { ...base, id: 5 },
          { ...base, id },
          { ...base, id },
        ]),
        /a workflow run has an invalid id/,
      );
    });
  }

  it('still reads valid distinct ids and de-duplicates a repeated valid id', async () => {
    const jobs = await readWith([
      { ...base, id: 5 },
      { ...base, id: 5 },
      { ...base, id: 6 },
    ]);
    assert.equal(jobs.filter((job) => job.runId === '5').length, 1);
    assert.equal(jobs.filter((job) => job.runId === '6').length, 1);
  });
});
