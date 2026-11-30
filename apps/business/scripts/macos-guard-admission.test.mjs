// قبول الحارس على لقطة متسقة: أي حركة على مرجع خانة بعد لقطة الاستهلاك بتقفل الحجز
// (fail closed)، والدفعة كلها بتقاس على لقطة واحدة (#1408).
// التشغيل: node --test apps/business/scripts/macos-guard-admission.test.mjs
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createGuard } from './macos-guard.mjs';

const NOW = Date.parse('2026-10-24T10:00:00.000Z');
const OWNER = '100/1/ios/staging';

function config(overrides = {}) {
  return {
    mode: 'enforce',
    runnerOs: 'Linux',
    owner: OWNER,
    owners: [OWNER],
    slots: 2,
    timeoutMinutes: 45,
    leaseMinutes: 120,
    allowanceMinutes: 180,
    now: () => NOW,
    ...overrides,
  };
}

function lease(offsetMinutes) {
  return new Date(NOW + offsetMinutes * 60_000).toISOString();
}

function slot(index, owner, offsetMinutes = 60, sha = `sha-${index}`) {
  return { slot: index, owner, leaseEnd: lease(offsetMinutes), sha };
}

function finishedJob({ runId = '1', runAttempt = '1', minutes = 10, name = 'ios staging' }) {
  return {
    runId,
    runAttempt,
    jobId: `job-${runId}-${runAttempt}-${name}`,
    name,
    labels: ['macos-latest'],
    conclusion: 'success',
    startedAt: NOW - minutes * 60_000,
    completedAt: NOW,
  };
}

/**
 * io وهمية: المراجع الحقيقية (refs) بتتتبع جيلها، و`failures.moved` بيحاكي حركة
 * مرجع بعد اللقطة، و`failures.appeared` بيحاكي ظهور مرجع بعد اللقطة.
 */
function createIo({ jobs = [], slots = new Map(), failures = {}, duringHistory } = {}) {
  const calls = [];
  const commits = new Map();
  let counter = 0;
  const refuse = (message) => {
    const error = new Error(message);
    error.code = 'conflict';
    return error;
  };
  return {
    calls,
    slots,
    listMacosJobs: async () => {
      calls.push('listMacosJobs');
      duringHistory?.(slots);
      if (failures.all || failures.jobs) throw new Error('the job history is unreadable');
      return jobs;
    },
    readSlot: async (index) => {
      calls.push(`readSlot:${index}`);
      if (failures.all || failures.read) throw new Error('the slot is unreadable');
      const current = slots.get(index);
      if (current === undefined) return null;
      return {
        slot: index,
        owner: current.owner ?? null,
        leaseEnd: current.leaseEnd ?? null,
        sha: current.sha,
        released: current.released === true,
      };
    },
    createCommit: async (payload, parentSha) => {
      calls.push(`createCommit:${parentSha ?? 'head'}`);
      if (failures.all || failures.commit) throw new Error('the commit creation failed');
      counter += 1;
      const sha = `sha-new-${counter}`;
      commits.set(sha, { payload, parentSha });
      return sha;
    },
    createSlot: async (index, sha) => {
      calls.push(`createSlot:${index}`);
      if (failures.all || failures.create) throw new Error('the ref creation failed');
      if (slots.has(index)) {
        const current = slots.get(index);
        const error = refuse(`the slot ${index} is taken`);
        error.currentSha = current.sha;
        error.released = current.released === true;
        throw error;
      }
      if (failures.appeared) {
        // المرجع ظهر بعد اللقطة: حجز تاني حصل في النافذة دي.
        const error = refuse(`the slot ${index} is taken`);
        error.currentSha = 'sha-other';
        error.released = false;
        throw error;
      }
      slots.set(index, { slot: index, sha, ...commits.get(sha).payload });
    },
    moveSlot: async (index, sha) => {
      calls.push(`moveSlot:${index}`);
      if (failures.all || failures.move) throw new Error('the ref move failed');
      const current = slots.get(index);
      if (current === undefined) throw new Error(`the slot ${index} is gone`);
      const commit = commits.get(sha);
      if (failures.moved || commit.parentSha !== current.sha) {
        throw refuse(`the slot ${index} moved to another commit`);
      }
      slots.set(index, { slot: index, sha, ...commit.payload });
    },
  };
}

describe('a slot that changed since the usage snapshot (#1408)', () => {
  it('refuses to reclaim an expired slot whose ref moved', async () => {
    // المرجع اتحرك بعد اللقطة: يبقى إما حجز جديد أو شغلانة ما اتقاستش، فالاستهلاك اللي
    // اتقاس مش متأكد — فالحارس بيرفض بدل ما يسترد على أساس سقف قديم.
    const io = createIo({
      slots: new Map([[1, slot(1, '7/1/ios/staging', -5)]]),
      failures: { moved: true },
    });
    const result = await createGuard({ io, config: config() }).admit();
    assert.equal(result.admitted, false);
    assert.match(result.reason ?? '', /changed since the usage snapshot/);
    assert.ok(!io.calls.includes('createSlot:1'));
  });

  it('refuses to take a released slot whose ref moved', async () => {
    const io = createIo({
      slots: new Map([
        [1, { slot: 1, owner: null, leaseEnd: null, sha: 'sha-tomb', released: true }],
      ]),
      failures: { moved: true },
    });
    const result = await createGuard({ io, config: config() }).admit();
    assert.equal(result.admitted, false);
    assert.match(result.reason ?? '', /changed since the usage snapshot/);
  });

  it('refuses a free slot that another admission reserved after the snapshot', async () => {
    const io = createIo({ failures: { appeared: true } });
    const result = await createGuard({ io, config: config() }).admit();
    assert.equal(result.admitted, false);
    assert.match(result.reason ?? '', /reserved after the usage snapshot/);
  });

  it('takes a released slot whose ref did not move', async () => {
    const io = createIo({
      slots: new Map([
        [1, { slot: 1, owner: null, leaseEnd: null, sha: 'sha-tomb', released: true }],
      ]),
    });
    const result = await createGuard({ io, config: config() }).admit();
    assert.equal(result.admitted, true);
    assert.equal(result.slot, 1);
    assert.equal(io.slots.get(1).owner, OWNER);
  });
});

describe('two admissions at the same time (#1408)', () => {
  it('admits one of them and refuses the other when they share a snapshot', async () => {
    // الدخولين قرا الخانات قبل ما أي واحد فيهم يحجز، فواحد فيهم لقي المرجع موجود
    // والخلاص بيقفل: ما يعرفش شغلانة التاني اتقاست ولا لأ.
    const io = createIo({});
    const first = createGuard({ io, config: config() }).admit();
    const second = createGuard({
      io,
      config: config({ owner: '100/1/ios/production' }),
    }).admit();
    const [one, two] = await Promise.all([first, second]);
    const admitted = [one, two].filter((result) => result.admitted);
    const refused = [one, two].filter((result) => !result.admitted);
    assert.equal(admitted.length, 1);
    assert.equal(refused.length, 1);
    assert.match(refused[0].reason ?? '', /after the usage snapshot/);
  });

  it('keeps the count of the batch on one snapshot and charges each slot once', async () => {
    const io = createIo({ jobs: [finishedJob({ minutes: 46 })] });
    const result = await createGuard({
      io,
      config: config({
        owners: ['100/1/ios/staging', '100/1/ios/production'],
        allowanceMinutes: 180,
      }),
    }).admitAll();
    assert.equal(result.admitted, true);
    assert.deepEqual(
      result.admissions.map((admission) => admission.slot),
      [1, 2],
    );
    // 46 دقيقة مستخدمة + 90 (خانتين × 45) = 136 ≤ 180. الحجز الأول ما بيتحسبش تاني.
    assert.equal(result.admissions[1].count, 46);
  });

  it('refuses the batch and releases the first slot when the second one cannot be taken', async () => {
    const io = createIo({
      slots: new Map([[2, slot(2, '7/1/ios/production', 60)]]),
    });
    const result = await createGuard({
      io,
      config: config({ owners: ['100/1/ios/staging', '100/1/ios/production'] }),
    }).admitAll();
    assert.equal(result.admitted, false);
    assert.equal(io.slots.get(1)?.released, true);
  });
});

describe('the whole reservation generation after the claim (#1408)', () => {
  const FOREIGN = '7/1/ios/staging';
  const moved = (index, patch) => (slots) => {
    slots.set(index, { ...slots.get(index), ...patch });
  };

  it('refuses and frees the claim when an unrelated slot moved during the history read', async () => {
    const io = createIo({
      slots: new Map([[2, slot(2, FOREIGN, 60)]]),
      duringHistory: moved(2, { sha: 'sha-moved' }),
    });
    const result = await createGuard({ io, config: config() }).admit();
    assert.equal(result.admitted, false);
    assert.match(result.reason ?? '', /the slot 2 changed since the usage snapshot/);
    assert.equal(io.slots.get(1)?.released, true);
  });

  it('refuses when an unrelated slot was released during the history read', async () => {
    const io = createIo({
      slots: new Map([[2, slot(2, FOREIGN, 60)]]),
      duringHistory: moved(2, { sha: 'sha-tomb', released: true, owner: null, leaseEnd: null }),
    });
    const result = await createGuard({ io, config: config() }).admit();
    assert.equal(result.admitted, false);
    assert.match(result.reason ?? '', /the slot 2 changed since the usage snapshot/);
  });

  it('refuses when an unrelated slot appeared during the history read', async () => {
    const io = createIo({
      slots: new Map([[1, slot(1, FOREIGN, 60)]]),
      duringHistory: (slots) => slots.set(3, slot(3, '8/1/ios/production', 60, 'sha-new')),
    });
    const result = await createGuard({ io, config: config({ slots: 3 }) }).admit();
    assert.equal(result.admitted, false);
    assert.match(result.reason ?? '', /the slot 3 changed since the usage snapshot/);
    assert.equal(io.slots.get(2)?.released, true);
  });

  it('reuses the live slot of the same owner without taking a second one', async () => {
    const io = createIo({ slots: new Map([[2, slot(2, OWNER, 60)]]) });
    const result = await createGuard({ io, config: config() }).admit();
    assert.equal(result.admitted, true);
    assert.equal(result.slot, 2);
    assert.ok(!io.calls.some((call) => call.startsWith('createSlot')));
  });

  it('validates the generation of the other slots even for a same-owner reuse', async () => {
    const io = createIo({
      slots: new Map([
        [1, slot(1, OWNER, 60)],
        [2, slot(2, FOREIGN, 60)],
      ]),
      duringHistory: moved(2, { sha: 'sha-moved' }),
    });
    const result = await createGuard({ io, config: config() }).admit();
    assert.equal(result.admitted, false);
    assert.match(result.reason ?? '', /the slot 2 changed since the usage snapshot/);
    // الحجز المعاد استخدامه مش من إنشاء المحاولة دي، فالتراجع ما بيلمسوش (مش بيتحرر).
    assert.equal(io.slots.get(1)?.released, undefined);
    assert.equal(io.slots.get(1)?.owner, OWNER);
  });

  it('refuses the whole batch and frees both claims when a third slot moved', async () => {
    const owners = ['100/1/ios/staging', '100/1/ios/production'];
    const io = createIo({
      slots: new Map([[3, slot(3, FOREIGN, 60)]]),
      duringHistory: moved(3, { sha: 'sha-moved' }),
    });
    const result = await createGuard({ io, config: config({ slots: 3, owners }) }).admitAll();
    assert.equal(result.admitted, false);
    assert.match(result.admissions[0].reason ?? '', /the slot 3 changed since the usage snapshot/);
    assert.equal(io.slots.get(1)?.released, true);
    assert.equal(io.slots.get(2)?.released, true);
  });

  it('refuses when the slots cannot be re-read after the claim', async () => {
    let reads = 0;
    const io = createIo({});
    const original = io.readSlot;
    io.readSlot = async (index) => {
      reads += 1;
      if (reads > 2) throw new Error('the slot is unreadable');
      return original(index);
    };
    const result = await createGuard({ io, config: config() }).admit();
    assert.equal(result.admitted, false);
    assert.match(result.reason ?? '', /could not be re-read/);
  });
});

describe('the exact generation of the claims (#1408)', () => {
  const FOREIGN = '7/1/ios/staging';

  it('refuses a reused hold that moved after the snapshot and leaves it alone', async () => {
    const io = createIo({
      slots: new Map([[1, slot(1, OWNER, 60)]]),
      duringHistory: (slots) => slots.set(1, { ...slots.get(1), sha: 'sha-moved' }),
    });
    const result = await createGuard({ io, config: config() }).admit();
    assert.equal(result.admitted, false);
    assert.match(result.reason ?? '', /slot 1 of .* moved after it was claimed/);
    assert.equal(io.slots.get(1)?.sha, 'sha-moved');
    assert.ok(!io.calls.some((call) => call.startsWith('moveSlot')));
  });

  it('refuses reusing a hold with less lease left than the job timeout', async () => {
    // 30 دقيقة متبقية أقل من مهلة الشغلانة (45): مفيش مدّ للإيجار ولا خانة تانية.
    const io = createIo({ slots: new Map([[1, slot(1, OWNER, 30)]]) });
    const result = await createGuard({ io, config: config() }).admit();
    assert.equal(result.admitted, false);
    assert.match(result.reason ?? '', /too little lease left for the job timeout/);
    assert.ok(!io.calls.some((call) => /^(createSlot|moveSlot)/.test(call)));
    assert.equal(io.slots.get(1)?.owner, OWNER);
  });

  it('refuses a reuse whose lease ran short between the snapshot and the verification', async () => {
    // اللقطة عند NOW (متبقي 60)، والتحقق بعد 50 دقيقة (متبقي 10): الوقت لازم يتقرا من جديد.
    const times = [NOW, NOW + 50 * 60_000];
    let reads = 0;
    const io = createIo({ slots: new Map([[1, slot(1, OWNER, 60)]]) });
    const result = await createGuard({
      io,
      config: config({ now: () => times[Math.min(reads++, times.length - 1)] }),
    }).admit();
    assert.equal(result.admitted, false);
    assert.match(result.reason ?? '', /slot 1 has too little lease left/);
    assert.equal(io.slots.get(1)?.released, undefined);
  });

  it('refuses a freshly created hold whose lease ran short before the verification', async () => {
    // الحجز الجديد بيتكتب بإيجار 120 دقيقة؛ التحقق بعد 90 دقيقة (متبقي 30 < 45): بيترفض ويتحرر.
    const times = [NOW, NOW + 90 * 60_000];
    let reads = 0;
    const io = createIo({});
    const result = await createGuard({
      io,
      config: config({ now: () => times[Math.min(reads++, times.length - 1)] }),
    }).admit();
    assert.equal(result.admitted, false);
    assert.match(result.reason ?? '', /slot 1 has too little lease left/);
    assert.equal(io.slots.get(1)?.released, true);
  });

  it('admits a reuse with enough lease left and writes nothing', async () => {
    const io = createIo({ slots: new Map([[1, slot(1, OWNER, 60)]]) });
    const result = await createGuard({ io, config: config() }).admit();
    assert.equal(result.admitted, true);
    assert.equal(result.slot, 1);
    assert.ok(!io.calls.some((call) => /^(createCommit|createSlot|moveSlot)/.test(call)));
  });

  it('never releases a ref that was replaced after this attempt created it', async () => {
    const io = createIo({});
    const create = io.createSlot;
    io.createSlot = async (index, sha) => {
      await create(index, sha);
      // حد تاني بدّل المرجع بعد ما أنشأناه وقبل فحص الجيل.
      io.slots.set(index, { slot: index, owner: FOREIGN, leaseEnd: lease(60), sha: 'sha-foreign' });
    };
    const result = await createGuard({ io, config: config() }).admit();
    assert.equal(result.admitted, false);
    assert.match(result.reason ?? '', /is not held after the admission/);
    assert.equal(io.slots.get(1)?.owner, FOREIGN);
    assert.equal(io.slots.get(1)?.released, undefined);
    // الرجوع قرا المرجع، لقاه مش على الـ sha بتاعنا، فما بنى commit تحرير ولا حرّك حاجة.
    assert.equal(io.calls.filter((call) => call.startsWith('createCommit')).length, 1);
    assert.ok(!io.calls.some((call) => call.startsWith('moveSlot')));
  });

  it('releases only the created claim of a batch and keeps the reused hold', async () => {
    const owners = ['100/1/ios/staging', '100/1/ios/production'];
    const io = createIo({
      slots: new Map([[1, slot(1, owners[0], 60)]]),
      duringHistory: (slots) => slots.set(3, slot(3, FOREIGN, 60, 'sha-new')),
    });
    const result = await createGuard({ io, config: config({ slots: 3, owners }) }).admitAll();
    assert.equal(result.admitted, false);
    // 1 = حجز معاد استخدامه (بيفضل)، 2 = اتنشأ هنا (بيتحرر)، 3 اتحرك بعد اللقطة.
    assert.equal(io.slots.get(1)?.released, undefined);
    assert.equal(io.slots.get(1)?.owner, owners[0]);
    assert.equal(io.slots.get(2)?.released, true);
  });

  it('keeps a reused hold when a later claim of the same batch is refused', async () => {
    const owners = ['100/1/ios/staging', '100/1/ios/production'];
    const io = createIo({
      slots: new Map([
        [1, slot(1, owners[0], 60)],
        [2, slot(2, FOREIGN, 60)],
      ]),
    });
    const result = await createGuard({ io, config: config({ owners }) }).admitAll();
    assert.equal(result.admitted, false);
    assert.equal(io.slots.get(1)?.released, undefined);
    assert.equal(io.slots.get(1)?.owner, owners[0]);
  });
});
