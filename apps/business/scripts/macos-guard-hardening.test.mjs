// اختبارات تقوية الحارس وبناء الموبايل (#540، #565، #615، #616، #617، #618، #621).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createGithubIo, cycleStartMs } from './macos-guard-github.mjs';
import { configFromEnv, createGuard, findUnguardedMacosWorkflowLines } from './macos-guard.mjs';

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
    billingDay: 1,
    maxRequests: 60,
    now: () => NOW,
    ...overrides,
  };
}

describe('workflow macOS and reusable-workflow guard (#615)', () => {
  it('flags case-insensitive macos, dynamic runs-on expressions, matrix macos and job-level uses', () => {
    const sample = [
      'jobs:',
      '  matrix-job:',
      '    strategy:',
      '      matrix:',
      '        os: [ubuntu-latest, MacOS-15]',
      '    runs-on: ${{ matrix.os }}',
      '  reusable:',
      '    uses: org/repo/.github/workflows/ios.yml@main',
      '  safe-step:',
      '    runs-on: ubuntu-24.04',
      '    steps:',
      '      - uses: actions/checkout@v7',
    ].join('\n');

    const findings = findUnguardedMacosWorkflowLines('other.yml', sample);
    assert.equal(findings.length, 3);
    assert.deepEqual(
      findings.map((f) => f.lineNumber),
      [5, 6, 8],
    );
  });

  it('passes on the repository ci.yml without flagging step-level uses or comments', () => {
    const ciPath = fileURLToPath(new URL('../../../.github/workflows/ci.yml', import.meta.url));
    const findings = findUnguardedMacosWorkflowLines('ci.yml', readFileSync(ciPath, 'utf8'));
    assert.deepEqual(findings, []);
  });
});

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

  it('admits staging and production in one history read and cleans up on second refusal (#618)', async () => {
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

    held.clear();
    const denied = await createGuard({
      io,
      config: config({
        owners: ['100/1/ios/staging', '100/1/ios/production'],
        allowanceMinutes: 90,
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
    assert.equal(cycleStartMs(Date.parse('2026-10-10T00:00:00.000Z'), 15), Date.UTC(2026, 8, 15));
    assert.equal(
      configFromEnv({ MACOS_GUARD_FLAVOURS: 'staging,production', MACOS_GUARD_BILLING_DAY: '15' })
        .billingDay,
      15,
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

describe('synced native flavour checks (#565)', () => {
  it('guards both Android preBuild and iOS Xcode build phases against synced appId mismatches', () => {
    const gradle = readFileSync(
      fileURLToPath(new URL('../android/app/build.gradle', import.meta.url)),
      'utf8',
    );
    const pbxproj = readFileSync(
      fileURLToPath(new URL('../ios/App/App.xcodeproj/project.pbxproj', import.meta.url)),
      'utf8',
    );
    assert.match(gradle, /SyncedFlavour/);
    assert.match(gradle, /capacitor\.config\.json/);
    assert.match(pbxproj, /Check Synced Flavour/);
    assert.match(pbxproj, /PRODUCT_BUNDLE_IDENTIFIER/);
  });
});
