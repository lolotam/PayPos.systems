// اختبارات تقوية الحارس (#540، #616، #618، #621، #1410).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createGithubIo } from './macos-guard-github.mjs';
import { configFromEnv, createGuard } from './macos-guard.mjs';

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

/** الخانة في الـ mock: `{ slot, owner, leaseEnd, sha }` أو محرَّرة (`released`). */
function slotRecord(index, owner, sha) {
  return {
    slot: index,
    owner,
    leaseEnd: new Date(NOW + 120 * 60_000).toISOString(),
    sha,
  };
}

/** io وهمية بتقرأ الخانات وتسجّل حجزها، من غير شبكة. */
function heldIo({ jobs = [], held = new Map() } = {}) {
  const calls = [];
  return {
    calls,
    held,
    listMacosJobs: async () => {
      calls.push('jobs');
      return jobs;
    },
    readSlot: async (index) => {
      calls.push(`slot:${index}`);
      const current = held.get(index);
      if (current === undefined) return null;
      return {
        slot: index,
        owner: current.owner ?? null,
        leaseEnd: current.leaseEnd ?? null,
        sha: current.sha,
        released: current.released === true,
      };
    },
    createCommit: async (payload) => `sha-${calls.push(`commit:${payload.owner ?? 'rel'}`)}`,
    createSlot: async (index, sha) => {
      held.set(
        index,
        slotRecord(index, `100/1/ios/${index === 1 ? 'staging' : 'production'}`, sha),
      );
    },
    moveSlot: async (index) => held.set(index, { slot: index, released: true }),
  };
}

describe('released-slot retry and single-history budget (#621, #618, #540)', () => {
  it('retries createSlot once when a 422 conflict leaves currentSha undefined (#621)', async () => {
    let slotCalls = 0;
    let held = null;
    const io = {
      listMacosJobs: async () => [],
      readSlot: async (index) => (index === 1 ? held : null),
      createCommit: async () => 'sha-1',
      createSlot: async (index, sha) => {
        slotCalls += 1;
        if (slotCalls === 1) {
          const error = new Error('slot taken briefly');
          error.code = 'conflict';
          throw error;
        }
        held = slotRecord(index, '100/1/ios/staging', sha);
      },
      moveSlot: async () => undefined,
    };
    const result = await createGuard({ io, config: config() }).admit();
    assert.equal(result.admitted, true);
    assert.equal(result.slot, 1);
    assert.equal(slotCalls, 2);
  });

  it('admits staging and production in one history read (#618)', async () => {
    const io = heldIo();

    const ok = await createGuard({
      io,
      config: config({
        owners: ['100/1/ios/staging', '100/1/ios/production'],
        allowanceMinutes: 180,
      }),
    }).admitAll();
    assert.equal(ok.admitted, true);
    assert.equal(io.calls.filter((call) => call === 'jobs').length, 1);
    assert.deepEqual(
      ok.admissions.map((admission) => admission.slot),
      [1, 2],
    );
  });

  it('admits both flavours when they fit inside the allowance exactly (#618)', async () => {
    const io = heldIo();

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
    const io = heldIo({
      jobs: [
        {
          runId: '1',
          runAttempt: '1',
          labels: ['macos-latest'],
          conclusion: 'success',
          startedAt: NOW - 46 * 60_000,
          completedAt: NOW,
        },
      ],
    });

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
    const io = heldIo({
      held: new Map([
        [
          2,
          {
            slot: 2,
            owner: '7/1/ios/production',
            leaseEnd: new Date(NOW + 120 * 60_000).toISOString(),
            sha: 'sha-2',
          },
        ],
      ]),
    });

    const denied = await createGuard({
      io,
      config: config({
        owners: ['100/1/ios/staging', '100/1/ios/production'],
        allowanceMinutes: 180,
      }),
    }).admitAll();
    assert.equal(denied.admitted, false);
    assert.equal(io.held.get(1)?.released, true);
  });

  it('reads slots before jobs and keeps charging a queued job beyond the lease (#1410)', async () => {
    // الخانات قبل التاريخ: شغلانة خلصت وحرّرت خانتها ما تقعش بين القراءتين (#540). وLEASE
    // انتهاء مش دليل على إن الشغلانة ما استهلكتش حاجة، فبتفضل على مهلة الشغلانة (#1410).
    const order = [];
    let held = null;
    const io = {
      readSlot: async (index) => {
        order.push('slot');
        return index === 1 ? held : null;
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
      createSlot: async (index, sha) => {
        held = slotRecord(index, '100/1/ios/staging', sha);
      },
    };
    const result = await createGuard({ io, config: config() }).admit();
    assert.equal(order[0], 'slot');
    assert.equal(order.indexOf('jobs') > order.indexOf('slot'), true);
    assert.equal(result.admitted, true);
    assert.equal(result.count, 45);
  });

  it('reads the flavours and the billing cycle from the environment (#615)', () => {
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
