// حساب الدقائق بتاع الحارس: السلوك المقفول عند الشك، ودورة الشهر، والمطابقة الغامضة (#617،
// #540، #1408، #1410).
// التشغيل: node --test apps/business/scripts/macos-guard-accounting.test.mjs
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { countMacosMinutes, finishedJobMinutes } from './macos-guard-accounting.mjs';
import { createGithubIo } from './macos-guard-github.mjs';
import { createGuard } from './macos-guard.mjs';

const NOW = Date.parse('2026-10-24T10:00:00.000Z');

function config(overrides = {}) {
  return {
    mode: 'enforce',
    runnerOs: 'Linux',
    owner: '100/1/ios/staging',
    owners: ['100/1/ios/staging'],
    slots: 2,
    timeoutMinutes: 45,
    leaseMinutes: 120,
    allowanceMinutes: 180,
    maxRequests: 60,
    now: () => NOW,
    ...overrides,
  };
}

describe('timestamp validation fail-closed behavior (#617)', () => {
  it('refuses admit when a slot leaseEnd is malformed instead of letting NaN pass', async () => {
    const io = {
      listMacosJobs: async () => [],
      readSlot: async (index) =>
        index === 1 ? { slot: 1, owner: '7/1/ios/staging', leaseEnd: 'bad-date', sha: 's1' } : null,
    };
    const result = await createGuard({ io, config: config() }).admit();
    assert.equal(result.admitted, false);
  });

  it('refuses accept when the matched leaseEnd is malformed', async () => {
    const io = {
      readSlot: async (index) =>
        index === 1
          ? { slot: 1, owner: '100/1/ios/staging', leaseEnd: 'not-a-date', sha: 's' }
          : null,
    };
    const result = await createGuard({ io, config: config() }).accept();
    assert.equal(result.accepted, false);
  });

  it('throws in github io on malformed run, job, or slot timestamps', async () => {
    const badSlotFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        object: { sha: 's1' },
        message: JSON.stringify({ owner: 'a', leaseEnd: 'bad' }),
      }),
    });
    const io = createGithubIo({ token: 't', repository: 'o/r', fetch: badSlotFetch });
    await assert.rejects(() => io.readSlot(1), /valid timestamp/);

    const recent = new Date().toISOString();
    const badRunIo = createGithubIo({
      token: 't',
      repository: 'o/r',
      fetch: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          workflow_runs: [{ id: 5, created_at: 'not-a-date', updated_at: recent }],
        }),
      }),
    });
    await assert.rejects(() => badRunIo.listMacosJobs(), /valid timestamp/);

    const badJobIo = createGithubIo({
      token: 't',
      repository: 'o/r',
      fetch: async (url) =>
        url.includes('/runs?')
          ? {
              ok: true,
              status: 200,
              json: async () => ({
                workflow_runs: [{ id: 5, created_at: recent, updated_at: recent }],
              }),
            }
          : {
              ok: true,
              status: 200,
              json: async () => ({
                jobs: [
                  {
                    id: 1,
                    labels: ['macos-latest'],
                    conclusion: 'success',
                    started_at: 'not-a-date',
                    completed_at: recent,
                  },
                ],
              }),
            },
    });
    await assert.rejects(() => badJobIo.listMacosJobs(), /valid timestamp/);
  });

  it('refuses admit when listMacosJobs returns non-finite timestamps', async () => {
    const io = {
      readSlot: async () => null,
      listMacosJobs: async () => [
        {
          runId: '9',
          runAttempt: '1',
          labels: ['macos-latest'],
          conclusion: 'success',
          createdAt: NOW,
          startedAt: Number.NaN,
          completedAt: NOW,
        },
      ],
    };
    const result = await createGuard({ io, config: config() }).admit();
    assert.equal(result.admitted, false);
    assert.match(result.reason ?? '', /non-finite timestamp/);
  });

  it('charges the job timeout when a concluded job has no completion time', async () => {
    const io = {
      readSlot: async () => null,
      listMacosJobs: async () => [
        {
          runId: '9',
          runAttempt: '1',
          jobId: 'job-1',
          labels: ['macos-latest'],
          conclusion: 'success',
          createdAt: NOW - 10 * 60_000,
          startedAt: NOW - 10 * 60_000,
          completedAt: null,
        },
      ],
    };
    // الدقائق الحقيقية مش معروفة، بس الشغلانة ما تقدرش تستهلك أكتر من مهلتها (45 دقيقة)،
    // فالمهلة هي الحد الأعلى المضمون: العدّ ما بيقلّش أبداً والقبول بيتقيّد بالميزانية.
    const result = await createGuard({
      io,
      config: config({ slots: 1, allowanceMinutes: 80 }),
    }).admit();
    assert.equal(result.count, 45);
    assert.equal(result.admitted, false);
  });

  it('charges the timeout when a concluded job has no start time (#1395)', async () => {
    // بداية مجهولة معناها «ما نعرفش إن الشغلانة ما اشتغلتش» — فالمهلة هي الحد الأعلى
    // المضمون، مش صفر. الشغلانة المتخطّاة (skipped) هي الاستثناء الوحيد.
    const io = {
      readSlot: async () => null,
      listMacosJobs: async () => [
        {
          runId: '9',
          runAttempt: '1',
          jobId: 'job-1',
          labels: ['macos-latest'],
          conclusion: 'success',
          createdAt: NOW - 10 * 60_000,
          startedAt: null,
          completedAt: NOW,
        },
      ],
    };
    const result = await createGuard({
      io,
      config: config({ slots: 1, allowanceMinutes: 80 }),
    }).admit();
    assert.equal(result.count, 45);
    assert.equal(result.admitted, false);
  });

  it('counts a finished job once when its slot is still reserved (#1395)', async () => {
    // شغلانة خلصت من 10 دقايق، بس خانتها لسه محجوزة (شغلانة التانية في نفس التشغيل لسه
    // شغالة). الشغلانة بتتقصّ مرة واحدة: بدقايقها الفعلية، مش مهلة الخانة كمان.
    const io = {
      readSlot: async (index) =>
        index === 1
          ? {
              slot: 1,
              owner: '7/1/ios/staging',
              leaseEnd: new Date(NOW + 120 * 60_000).toISOString(),
              sha: 'sha-1',
            }
          : null,
      listMacosJobs: async () => [
        {
          runId: '7',
          runAttempt: '1',
          jobId: 'job-1',
          name: 'ios staging',
          labels: ['macos-latest'],
          conclusion: 'success',
          createdAt: NOW - 30 * 60_000,
          startedAt: NOW - 30 * 60_000,
          completedAt: NOW - 20 * 60_000,
        },
      ],
    };
    const result = await createGuard({ io, config: config() }).admit();
    assert.equal(result.count, 10);
  });

  it('keeps the conservative timeout when the reserved job cannot be matched (#1395)', async () => {
    // المطابقة مش مؤكدة (الاسم مش هو `ios staging`)، فالمهلة بتفضل مع الدقائق الفعلية:
    // العدّ بيتحفّظ وما بيقلّش أبداً.
    const io = {
      readSlot: async (index) =>
        index === 1
          ? {
              slot: 1,
              owner: '7/1/ios/staging',
              leaseEnd: new Date(NOW + 120 * 60_000).toISOString(),
              sha: 'sha-1',
            }
          : null,
      listMacosJobs: async () => [
        {
          runId: '7',
          runAttempt: '1',
          jobId: 'job-1',
          name: 'ios production',
          labels: ['macos-latest'],
          conclusion: 'success',
          createdAt: NOW - 30 * 60_000,
          startedAt: NOW - 30 * 60_000,
          completedAt: NOW - 20 * 60_000,
        },
      ],
    };
    const result = await createGuard({ io, config: config() }).admit();
    assert.equal(result.count, 45 + 10);
  });

  it('charges a queued job that has no timestamp of its own', async () => {
    const io = {
      readSlot: async () => null,
      listMacosJobs: async () => [
        {
          runId: '9',
          runAttempt: '1',
          labels: ['macos-latest'],
          conclusion: null,
          createdAt: null,
          startedAt: null,
          completedAt: null,
        },
      ],
    };
    const result = await createGuard({
      io,
      config: config({ slots: 1, allowanceMinutes: 80 }),
    }).admit();
    assert.equal(result.count, 45);
    assert.equal(result.admitted, false);
  });
});

describe('the month rollover accounting (#540)', () => {
  const cycleStart = Date.UTC(2026, 9, 1);
  const TIMEOUT = 45;

  it('counts only the minutes a job spent inside the current month', () => {
    const job = { startedAt: cycleStart - 20 * 60_000, completedAt: cycleStart + 10 * 60_000 };
    assert.equal(finishedJobMinutes(job, cycleStart, TIMEOUT), 10);
  });

  it('counts a job that started and ended inside the month in full', () => {
    const job = { startedAt: cycleStart + 5 * 60_000, completedAt: cycleStart + 12 * 60_000 };
    assert.equal(finishedJobMinutes(job, cycleStart, TIMEOUT), 7);
  });

  it('counts a job that ended before the month started as nothing', () => {
    const job = { startedAt: cycleStart - 30 * 60_000, completedAt: cycleStart - 20 * 60_000 };
    assert.equal(finishedJobMinutes(job, cycleStart, TIMEOUT), 0);
  });

  it('charges the timeout when a job has no completion time', () => {
    const job = { startedAt: cycleStart + 5 * 60_000, completedAt: null };
    assert.equal(finishedJobMinutes(job, cycleStart, TIMEOUT), TIMEOUT);
  });

  it('charges the timeout when the completion time precedes the start (a re-run)', () => {
    const job = { startedAt: cycleStart + 30 * 60_000, completedAt: cycleStart + 5 * 60_000 };
    assert.equal(finishedJobMinutes(job, cycleStart, TIMEOUT), TIMEOUT);
  });
});

describe('a job that finished before the cycle (#1410)', () => {
  const cycleStart = Date.UTC(2026, 9, 1);
  const TIMEOUT = 45;

  it('charges nothing when the known completion precedes the cycle', () => {
    // إعادة تشغيل من الشهر اللي فات: تاريخ النهاية معروف وبيسبق بداية الدورة، فمفيش
    // دقيقة قابلة للفوترة في الدورة دي. تاريخ البداية جه من محاولة تانية ومختلط.
    const job = { startedAt: null, completedAt: cycleStart - 60_000 };
    assert.equal(finishedJobMinutes(job, cycleStart, TIMEOUT), 0);
  });

  it('charges the timeout when the completion is unknown or inside the cycle', () => {
    assert.equal(
      finishedJobMinutes({ startedAt: null, completedAt: null }, cycleStart, TIMEOUT),
      TIMEOUT,
    );
    assert.equal(
      finishedJobMinutes(
        { startedAt: null, completedAt: cycleStart + 60_000 },
        cycleStart,
        TIMEOUT,
      ),
      TIMEOUT,
    );
  });
});

describe('an unfinished job beyond the reservation lease (#1410)', () => {
  const TIMEOUT = 45;

  it('keeps charging a job with no terminal result', async () => {
    // انتهاء الإيجار سبب لاسترداد الخانة، مش دليل إن الشغلانة ما استهلكتش حاجة.
    const io = {
      readSlot: async () => null,
      listMacosJobs: async () => [
        {
          runId: '9',
          runAttempt: '1',
          jobId: 'job-1',
          labels: ['macos-latest'],
          conclusion: null,
          createdAt: NOW - 600 * 60_000,
          startedAt: NOW - 600 * 60_000,
          completedAt: null,
        },
      ],
    };
    const result = await createGuard({
      io,
      config: config({ slots: 1, allowanceMinutes: 80 }),
    }).admit();
    assert.equal(result.count, TIMEOUT);
    assert.equal(result.admitted, false);
  });

  it('keeps charging a queued job that never got a timestamp of its own', async () => {
    const io = {
      readSlot: async () => null,
      listMacosJobs: async () => [
        {
          runId: '9',
          runAttempt: '1',
          jobId: 'job-1',
          labels: ['macos-latest'],
          conclusion: null,
          createdAt: null,
          startedAt: null,
          completedAt: null,
        },
      ],
    };
    const result = await createGuard({
      io,
      config: config({ slots: 1, allowanceMinutes: 80 }),
    }).admit();
    assert.equal(result.count, TIMEOUT);
  });
});

describe('an ambiguous reservation (#1408)', () => {
  const TIMEOUT = 45;

  const job = (overrides) => ({
    runId: '7',
    runAttempt: '1',
    labels: ['macos-latest'],
    createdAt: NOW - 30 * 60_000,
    startedAt: NOW - 30 * 60_000,
    completedAt: NOW - 20 * 60_000,
    ...overrides,
  });

  const count = (jobs, slots = [], owners = new Set()) =>
    countMacosMinutes(jobs, { slots, timeoutMinutes: TIMEOUT, now: NOW, owners });

  it('keeps the reservation timeout when a finished and a running job share the owner', () => {
    // شغلانة خلصت وشغلانة لسه شغالة بنفس التوقيع: المطابقة مش مؤكدة، فالحجز بيفضل على
    // المهلة والشغلانتين بتتحسب. العدّ ما بيقلّش أبداً.
    const slots = [
      { slot: 1, owner: '7/1/ios/staging', leaseEnd: new Date(NOW + 60 * 60_000).toISOString() },
    ];
    const jobs = [
      job({ jobId: 'a', name: 'ios staging', conclusion: 'success' }),
      job({ jobId: 'b', name: 'ios staging', conclusion: null, completedAt: null }),
    ];
    assert.equal(count(jobs, slots), TIMEOUT + 10 + TIMEOUT);
  });

  it('counts a single candidate of the owner once', () => {
    const slots = [
      { slot: 1, owner: '7/1/ios/staging', leaseEnd: new Date(NOW + 60 * 60_000).toISOString() },
    ];
    const jobs = [job({ jobId: 'a', name: 'ios staging', conclusion: 'success' })];
    assert.equal(count(jobs, slots), 10);
  });

  it('never lets a released slot be counted as a reservation', () => {
    const slots = [
      {
        slot: 1,
        owner: null,
        leaseEnd: null,
        released: true,
        sha: 'sha-tomb',
      },
    ];
    assert.equal(count([], slots), 0);
  });
});
