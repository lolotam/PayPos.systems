// اختبارات تقوية الحارس وبناء الموبايل (#540، #565، #615، #616، #617، #618، #621).
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createGithubIo, cycleStartMs } from './macos-guard-github.mjs';
import { configFromEnv, createGuard, findUnguardedMacosWorkflowLines } from './macos-guard.mjs';
import { validateBuiltFlavour } from './sync.mjs';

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

  it('flags multiline runs-on and flow-mapped reusable uses while keeping aligned step dashes safe', () => {
    const multilineSample = [
      'jobs:',
      '  block-runs:',
      '    runs-on: |-',
      '      ${{ matrix.os }}',
      '  quoted-runs:',
      '    runs-on: "',
      '      ${{ inputs.os }}"',
      '  reusable: { uses: org/repo/.github/workflows/ios.yml@main }',
    ].join('\n');
    const multilineFindings = findUnguardedMacosWorkflowLines('other.yml', multilineSample);
    assert.equal(multilineFindings.length, 3);
    assert.deepEqual(
      multilineFindings.map((f) => f.lineNumber),
      [4, 7, 8],
    );

    const alignedStepsSample = [
      'jobs:',
      '  safe:',
      '    runs-on: ubuntu-24.04',
      '    steps:',
      '    - uses: actions/checkout@v7',
      '    - run: echo ok',
      '  next:',
      '    uses: org/repo/.github/workflows/ios.yml@main',
    ].join('\n');
    const alignedFindings = findUnguardedMacosWorkflowLines('other.yml', alignedStepsSample);
    assert.equal(alignedFindings.length, 1);
    assert.equal(alignedFindings[0].lineNumber, 8);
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

describe('synced native flavour checks (#565)', () => {
  it('validates built dist-native assets per flavour via validateBuiltFlavour', () => {
    const root = mkdtempSync(join(tmpdir(), 'pospay-sync-check-'));
    try {
      const missing = validateBuiltFlavour('staging', join(root, 'missing'));
      assert.equal(missing.ok, false);
      assert.match(missing.message, /no dist-native build found/);

      writeFileSync(join(root, 'index.js'), 'const api = "https://api.staging.pospay.systems";');
      assert.deepEqual(validateBuiltFlavour('staging', root), { ok: true });
      const wrongProd = validateBuiltFlavour('production', root);
      assert.equal(wrongProd.ok, false);
      assert.match(wrongProd.message, /holds the staging build/);

      writeFileSync(join(root, 'index.js'), 'const api = "https://api.pospay.systems";');
      assert.deepEqual(validateBuiltFlavour('production', root), { ok: true });
      const wrongStage = validateBuiltFlavour('staging', root);
      assert.equal(wrongStage.ok, false);
      assert.match(wrongStage.message, /holds the production build/);

      writeFileSync(join(root, 'index.js'), 'console.log("neutral");');
      const noOrigin = validateBuiltFlavour('staging', root);
      assert.equal(noOrigin.ok, false);
      assert.match(noOrigin.message, /holds no staging API origin/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('guards both Android preBuild and iOS Xcode build phases against synced appId mismatches', () => {
    const capConfig = readFileSync(
      fileURLToPath(new URL('../capacitor.config.ts', import.meta.url)),
      'utf8',
    );
    const gradle = readFileSync(
      fileURLToPath(new URL('../android/app/build.gradle', import.meta.url)),
      'utf8',
    );
    const pbxproj = readFileSync(
      fileURLToPath(new URL('../ios/App/App.xcodeproj/project.pbxproj', import.meta.url)),
      'utf8',
    );
    assert.match(
      capConfig,
      /appId:\s*flavour === 'production' \? 'systems\.pospay\.business' : 'systems\.pospay\.business\.staging'/,
    );
    assert.match(gradle, /staging\s*\{[\s\S]*applicationId\s+'systems\.pospay\.business\.staging'/);
    assert.match(gradle, /production\s*\{[\s\S]*applicationId\s+'systems\.pospay\.business'/);
    assert.match(gradle, /SyncedFlavour/);
    assert.match(gradle, /capacitor\.config\.json/);
    assert.match(gradle, /variant\.preBuildProvider\.configure\s*\{\s*dependsOn\(checkTask\)\s*\}/);
    assert.match(pbxproj, /Check Synced Flavour/);
    assert.match(pbxproj, /\/usr\/bin\/plutil -extract appId raw/);
    assert.match(pbxproj, /SYNCED_APP_ID.*PRODUCT_BUNDLE_IDENTIFIER/);
    assert.match(pbxproj, /PRODUCT_BUNDLE_IDENTIFIER = systems\.pospay\.business\.staging;/);
  });
});
