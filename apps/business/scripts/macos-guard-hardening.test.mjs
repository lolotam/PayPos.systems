// اختبارات تقوية الحارس (#540، #616، #617، #618، #621).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { finishedJobMinutes } from './macos-guard-accounting.mjs';
import { createGithubIo } from './macos-guard-github.mjs';
import { cycleStartMs } from './macos-guard-time.mjs';
import { configFromEnv, createGuard } from './macos-guard.mjs';

const NOW = Date.parse('2026-10-24T10:00:00.000Z');

function config(overrides = {}) {
  return {
    mode: 'enforce',
    runnerOs: 'Linux',
    owner: '100/1/ios/staging',
    owners: ['100/1/ios/staging'],
    run: '100/1',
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

describe('released-slot retry and single-history budget (#621, #618, #540)', () => {
  it('retries createSlot once when a 422 conflict leaves currentSha undefined (#621)', async () => {
    let slotCalls = 0;
    const io = {
      listMacosJobs: async () => [],
      readSlot: async () => null,
      createCommit: async () => 'sha-1',
      createSlot: async () => {
        slotCalls += 1;
        if (slotCalls === 1) {
          const error = new Error('slot taken briefly');
          error.code = 'conflict';
          throw error;
        }
      },
      moveSlot: async () => undefined,
    };
    const result = await createGuard({ io, config: config() }).admit();
    assert.equal(result.admitted, true);
    assert.equal(result.slot, 1);
    assert.equal(slotCalls, 2);
  });

  it('admits staging and production in one history read (#618)', async () => {
    const calls = [];
    const held = new Map();
    const io = {
      listMacosJobs: async () => {
        calls.push('jobs');
        return [];
      },
      readSlot: async (index) => {
        calls.push(`slot:${index}`);
        const s = held.get(index);
        return s?.released ? null : (s ?? null);
      },
      createCommit: async (payload) => `sha-${calls.push(`commit:${payload.owner ?? 'rel'}`)}`,
      createSlot: async (index, sha) => {
        held.set(index, {
          slot: index,
          owner: index === 1 ? '100/1/ios/staging' : '100/1/ios/production',
          leaseEnd: new Date(NOW + 120 * 60_000).toISOString(),
          sha,
        });
      },
      moveSlot: async (index) => held.set(index, { slot: index, released: true }),
    };

    const ok = await createGuard({
      io,
      config: config({
        owners: ['100/1/ios/staging', '100/1/ios/production'],
        allowanceMinutes: 180,
      }),
    }).admitAll();
    assert.equal(ok.admitted, true);
    assert.equal(calls.filter((c) => c === 'jobs').length, 1);
    assert.deepEqual(
      ok.admissions.map((a) => a.slot),
      [1, 2],
    );
  });

  it('admits both flavours when they fit inside the allowance exactly (#618)', async () => {
    const held = new Map();
    const io = {
      listMacosJobs: async () => [],
      readSlot: async (index) => {
        const s = held.get(index);
        return s?.released ? null : (s ?? null);
      },
      createCommit: async () => 'sha-1',
      createSlot: async (index, sha) => {
        held.set(index, {
          slot: index,
          owner: index === 1 ? '100/1/ios/staging' : '100/1/ios/production',
          leaseEnd: new Date(NOW + 120 * 60_000).toISOString(),
          sha,
        });
      },
      moveSlot: async (index) => held.set(index, { slot: index, released: true }),
    };

    const result = await createGuard({
      io,
      config: config({
        owners: ['100/1/ios/staging', '100/1/ios/production'],
        allowanceMinutes: 90,
      }),
    }).admitAll();
    assert.equal(result.admitted, true);
    assert.equal(result.admissions[0].count, 0);
  });

  it('admits both flavours with 46 minutes already spent (#618)', async () => {
    const held = new Map();
    const io = {
      listMacosJobs: async () => [
        {
          runId: '1',
          runAttempt: '1',
          labels: ['macos-latest'],
          conclusion: 'success',
          startedAt: NOW - 46 * 60_000,
          completedAt: NOW,
        },
      ],
      readSlot: async (index) => {
        const s = held.get(index);
        return s?.released ? null : (s ?? null);
      },
      createCommit: async () => 'sha-1',
      createSlot: async (index, sha) => {
        held.set(index, {
          slot: index,
          owner: index === 1 ? '100/1/ios/staging' : '100/1/ios/production',
          leaseEnd: new Date(NOW + 120 * 60_000).toISOString(),
          sha,
        });
      },
      moveSlot: async (index) => held.set(index, { slot: index, released: true }),
    };

    const result = await createGuard({
      io,
      config: config({
        owners: ['100/1/ios/staging', '100/1/ios/production'],
        allowanceMinutes: 180,
      }),
    }).admitAll();
    assert.equal(result.admitted, true);
    assert.equal(result.admissions[1].count, 46);
  });

  it('rolls the first reservation back when the second flavour has no slot (#616)', async () => {
    const held = new Map([
      [
        2,
        {
          slot: 2,
          owner: '7/1/ios/production',
          leaseEnd: new Date(NOW + 120 * 60_000).toISOString(),
          sha: 'sha-2',
        },
      ],
    ]);
    const io = {
      listMacosJobs: async () => [],
      readSlot: async (index) => {
        const s = held.get(index);
        return s?.released ? null : (s ?? null);
      },
      createCommit: async () => 'sha-1',
      createSlot: async (index, sha) => {
        held.set(index, {
          slot: index,
          owner: index === 1 ? '100/1/ios/staging' : '100/1/ios/production',
          leaseEnd: new Date(NOW + 120 * 60_000).toISOString(),
          sha,
        });
      },
      moveSlot: async (index) => held.set(index, { slot: index, released: true }),
    };

    const denied = await createGuard({
      io,
      config: config({
        owners: ['100/1/ios/staging', '100/1/ios/production'],
        allowanceMinutes: 180,
      }),
    }).admitAll();
    assert.equal(denied.admitted, false);
    assert.equal(held.get(1)?.released, true);
  });

  it('reads slots before jobs, drops expired pre-start jobs, and respects billingCycle day (#540)', async () => {
    const order = [];
    const io = {
      readSlot: async () => {
        order.push('slot');
        return null;
      },
      listMacosJobs: async () => {
        order.push('jobs');
        return [
          {
            runId: '9',
            runAttempt: '1',
            labels: ['macos-latest'],
            conclusion: null,
            createdAt: NOW - 125 * 60_000,
            startedAt: null,
            completedAt: null,
          },
        ];
      },
      createCommit: async () => 'sha-1',
      createSlot: async () => undefined,
    };
    const result = await createGuard({ io, config: config() }).admit();
    assert.equal(order[0], 'slot');
    assert.equal(order[order.length - 1], 'jobs');
    assert.equal(result.count, 0);
    assert.equal(cycleStartMs(Date.parse('2026-10-10T00:00:00.000Z')), Date.UTC(2026, 9, 1));
    const parsedEnv = configFromEnv({
      MACOS_GUARD_FLAVOURS: 'staging,production',
      MACOS_GUARD_BILLING_DAY: '15',
    });
    assert.equal('billingDay' in parsedEnv, false);
    assert.equal(parsedEnv.owners.length, 2);
  });

  it('rejects malformed MACOS_GUARD_FLAVOURS with empty segments (#615)', () => {
    assert.throws(() => configFromEnv({ MACOS_GUARD_FLAVOURS: 'staging,' }), /empty flavour/);
    assert.throws(() => configFromEnv({ MACOS_GUARD_FLAVOURS: ',production' }), /empty flavour/);
    assert.throws(
      () => configFromEnv({ MACOS_GUARD_FLAVOURS: 'staging, ,production' }),
      /empty flavour/,
    );
  });

  it('enforces the per-admission request budget in createGithubIo (#618)', async () => {
    const io = createGithubIo({
      token: 't',
      repository: 'o/r',
      maxRequests: 1,
      fetch: async () => ({ ok: true, status: 404, json: async () => ({}) }),
    });
    await io.readSlot(1);
    assert.equal(io.getRequestCount(), 1);
    await assert.rejects(() => io.readSlot(2), /request budget/);
  });
});
