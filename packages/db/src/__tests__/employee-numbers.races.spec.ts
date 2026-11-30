import { systemUuidV7 } from '@pospay/ids';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

import { seedTwoTenants, TENANT } from '../../test/tenancy-fixtures.ts';
import { createTestDatabase, type TestDatabase } from '../../test/test-database.ts';
import { createDatabase, type Database } from '../client.ts';
import type { DataStepApp } from '../data-steps/coverage.ts';
import {
  assignEmployeeNumbers,
  EmployeeNumbersBatchAbandonedError,
  EmployeeNumbersExhaustedError,
  type EmployeeNumbersCounts,
} from '../data-steps/employee-numbers.ts';
import {
  appBackendPid,
  closeWithTimeout,
  type CapRound,
  deferred,
  displaceFirstBatch,
  employeeNumbers,
  gatedApp,
  EMPLOYEES_TABLE,
  insertEmployee,
  resetEmployeeNumberFixture,
  runAgainstDisplacingWriter,
  runCapRound,
  runAgainstHeldLock,
  sequenceCounter,
  settledBackfill,
  suspendEmployeeNumberContract,
  takeGate,
  type EmployeeNumbersHarness,
  waitForBlockedBackend,
  type StatementWatcher,
  TransactionGate,
  within,
} from './employee-numbers.harness.ts';

const { A, B } = TENANT;

let testDb: TestDatabase, owner: postgres.Sql, app: Database, harness: EmployeeNumbersHarness;

beforeAll(async () => {
  testDb = await createTestDatabase();
  await seedTwoTenants(testDb.ownerUrl);
  owner = postgres(testDb.ownerUrl, { max: 1, onnotice: () => undefined });
  app = createDatabase({ url: testDb.appUrl, ids: systemUuidV7(), maxConnections: 1 });
  harness = { testDb, owner, app };
});
beforeEach(async () => {
  await resetEmployeeNumberFixture(owner);
});
afterAll(async () => {
  await app?.close();
  await owner?.end();
  await testDb?.drop();
});

const insert = (seed: Parameters<typeof insertEmployee>[2]) => insertEmployee(owner, A, seed);
const numbers = () => employeeNumbers(owner, A);

/** مرشّح الجولة: تلات صفوف بالترتيب من التسعة. */
const candidate = (round: number, index: number): string => `W${(round - 1) * 3 + index + 1}`;

/** يزرع صفاً بلا رقم بعد كل جولة، فالدفعة الجاية تلقى شغلاً والدفعة ما بتقفلش على شغل ميت. */
const seedReplenished = async (tx: postgres.TransactionSql, round: number): Promise<void> => {
  await tx`INSERT INTO employees(company_id,id,business_id,primary_branch_id,name_en,name_en_key,role_code,hire_date,created_at,deleted_at,employee_number)
    VALUES (${A.company}, gen_random_uuid(), ${A.business}, ${A.branch}, ${`Replenished ${round}`}, ${`replenished-${round}`}, 'staff', '2026-01-01', '2026-01-01T00:00:00Z', null, null)`;
};

/** قفل الجدول كله: بيوقّف الـ backfill على أول جملة بتمسّه. */
const holdTableLock = (tx: postgres.TransactionSql) =>
  tx`LOCK TABLE employees IN ACCESS EXCLUSIVE MODE`;

/** الشركة عند آخر رقمين في النطاق: 999998 مشغول و999999 حر، وتسعة مرشّحين وتلزومهم بالترتيب. */
const rangeSetup = async (): Promise<void> => {
  await owner`INSERT INTO employee_number_sequences(company_id,next_number) VALUES (${A.company},999998)`;
  await insert({ name: 'Holder', hire: '2024-01-01', number: 999998 });
  for (let index = 1; index <= 9; index++)
    await insert({ name: `W${index}`, hire: `2025-0${index}-01` });
};

/** تشغيل الـ backfill بدفعة صف واحد: ده اللي يخلي الجولة تزاحم تلاتة. */
const runAtOne = (gated: DataStepApp): Promise<EmployeeNumbersCounts> =>
  assignEmployeeNumbers(owner, gated, 1);

/** خيارات الجولات المشتركة: تلات جولات تزاحم، وكل جولة تلاتة مرشّحين. */
const threeRounds = { rounds: 3, perRound: () => 3, candidate, run: runAtOne };

/** معاملة كاتب بتنتظر التصريح: بتقفل صفها ووترقّمه، ولسه ما اتلزمتش. */
interface PendingWriter {
  /** يصرّح للمعاملة تلتزم. */
  readonly commit: () => void;
  /** وعد المعاملة بعد ما يتلزم: هو نفس الوعد اللي بيتلاحظ، فمفيش رفض غير مراقَب. */
  readonly settled: Promise<void>;
  /** معرّف عملية الكاتب: الدليل على إن التطبيق مستني THIS الكاتب بالذات. */
  readonly pid: number;
}

/**
 * يفتح معاملات الكاتب: كل واحدة بتقفل مرشّح، وترقّم الصف المسمّى (ممكن غير المرشّح)، ولسه ما اتلزمتش.
 * الأقفال متقولة قبل الـ backfill، فكل محاولة بتتقفل على مرشّح اتحسم من غيرها من غير ما تكتب.
 * @param pool اتصالات الكاتب
 * @param options خيارات التشغيل
 * @param round رقم الجولة
 * @returns معاملات الكاتب الجاهزة
 */
async function openResolvingWriters(
  pool: postgres.Sql,
  options: {
    readonly perRound: number;
    readonly candidate: (round: number, index: number) => string;
    readonly resolve?: (round: number, index: number) => string;
    readonly seed?: (tx: postgres.TransactionSql, round: number) => Promise<unknown>;
    readonly onFailure: () => void;
  },
  round: number,
): Promise<readonly PendingWriter[]> {
  const writers: PendingWriter[] = [];
  for (let index = 0; index < options.perRound; index++) {
    const locked = deferred<number>();
    const release = deferred<undefined>();
    const name = options.candidate(round, index);
    const numbered = options.resolve?.(round, index) ?? name;
    const number = 500 + round * 10 + index;
    const settled = pool.begin(async (tx) => {
      const [pidRow] = await tx`SELECT pg_backend_pid()::int AS pid`;
      await tx`SELECT id FROM employees WHERE company_id = ${A.company} AND name_en = ${name} FOR UPDATE`;
      await tx`UPDATE employees SET employee_number = ${number}
        WHERE company_id = ${A.company} AND name_en = ${numbered} AND employee_number IS NULL`;
      // الزرع بيحصل مرة واحدة في الجولة: تكرار الاسم في نفس الشركة مرفوض.
      if (options.seed !== undefined && index === 0) await options.seed(tx, round);
      locked.resolve(pidRow?.pid ?? 0);
      await release.promise;
    });
    // نراقب الرفض من أول لحظة، ويظل الوعد الأصلي هو المرجع لفشل الالتزام.
    void settled.catch(locked.reject);
    const writer = { commit: () => release.resolve(undefined), settled };
    try {
      writers.push({ ...writer, pid: await within(locked.promise, 'the writer lock') });
    } catch (error) {
      options.onFailure();
      await settleWriters([...writers, { ...writer, pid: 0 }]);
      throw error;
    }
  }
  return writers;
}

/** يحرّر الكتّاب حتى لو انتظار القفل فشل، من غير ما يغطّي سبب الفشل. */
async function settleWriters(writers: readonly PendingWriter[]): Promise<void> {
  for (const writer of writers) writer.commit();
  await within(
    Promise.allSettled(writers.map((writer) => writer.settled)),
    'the writers to settle',
  ).catch(() => undefined);
}

/**
 * يشغّل الـ backfill وكاتب منافس بيحجز قفل صف قبل كل محاولة وبيترقّمه أول ما الـ backfill يتقفل عليه.
 * كل جولة معاملات الكاتب بتترقّم وتتلزم بعد قفل الـ backfill، فالشغل يفضل متتبَّع والخطوة ما تكتبش.
 * @param testHarness داتابيز الاختبار والاتصالان
 * @param options الجولات ومرشّح كل جولة وشغل الكاتب
 * @returns نتيجة الـ backfill
 */
async function runAgainstResolvingWriter(
  testHarness: EmployeeNumbersHarness,
  options: {
    readonly rounds: number;
    readonly perRound: (round: number) => number;
    readonly candidate: (round: number, index: number) => string;
    readonly resolve?: (round: number, index: number) => string;
    readonly seed?: (tx: postgres.TransactionSql, round: number) => Promise<unknown>;
    readonly cap?: CapRound;
    readonly watcher?: StatementWatcher;
    readonly run: (gated: DataStepApp) => Promise<EmployeeNumbersCounts>;
  },
): Promise<{ ok: true; counts: EmployeeNumbersCounts } | { ok: false; error: unknown }> {
  const { app, owner, testDb } = testHarness;
  const rounds = Array.from({ length: options.rounds }, (_, index) => options.perRound(index + 1));
  const pool = postgres(testDb.ownerUrl, { max: Math.max(...rounds), onnotice: () => undefined });
  const locker = postgres(testDb.ownerUrl, { max: 1, onnotice: () => undefined });
  const gate = new TransactionGate();
  const gated = gatedApp(app, gate, options.watcher);
  const pid = await appBackendPid(app);
  const settled = settledBackfill(options.run, gated);
  try {
    for (let round = 1; round <= options.rounds; round++) {
      const open = await takeGate(gate, settled, `the resolving round ${round}`);
      const writers = await openResolvingWriters(
        pool,
        { ...options, perRound: options.perRound(round), onFailure: open },
        round,
      );
      open();
      try {
        for (const writer of writers) {
          // نقفل الجولة على الالتزام الفعلي للكاتب اللي الـ backfill واقف وراه.
          await waitForBlockedBackend(owner, pid, writer.pid);
          writer.commit();
          await within(writer.settled, 'the writer commit');
        }
      } finally {
        await settleWriters(writers);
      }
    }
    if (options.cap) await runCapRound(locker, gate, settled, owner, pid, options.cap);
    gate.release();
    return await within(settled, 'the backfill');
  } finally {
    gate.release();
    await within(settled, 'the backfill to settle').catch(() => undefined);
    await closeWithTimeout(pool, 'the writers');
    await closeWithTimeout(locker, 'the locker');
  }
}

/**
 * يشغّل الـ backfill أمام نافذة قراءة: جولة بتسيب صفاً متتبَّعاً بلا رقم، وبعدها قفل ACCESS EXCLUSIVE
 * بيوقّف الـ backfill على أول جملة بتمسّ الجدول، فالجملة المعلّقة دليل ترتيب البتر قبل قراءة المرشّحين.
 * @param harness داتابيز الاختبار والاتصالان
 * @param options خيارات الجولات
 * @returns عدّادات الـ backfill ونصّ الجملة اللي اتقفل عليها
 */
export async function runAgainstBlockedWindow(
  harness: EmployeeNumbersHarness,
  options: {
    /** شغل جوه معاملة الكاتب المحتجَزة قبل ما الـ backfill يشتغل. */
    readonly seed: (tx: postgres.TransactionSql) => Promise<unknown>;
    /** شغل جوه نفس المعاملة بعد ما الـ backfill اتقفل — هو اللي بيقع في نافذة القراءة. */
    readonly commit: (tx: postgres.TransactionSql) => Promise<unknown>;
    /** الـ backfill المراد تشغيله. */
    readonly run: (gated: DataStepApp) => Promise<EmployeeNumbersCounts>;
  },
): Promise<{
  /** عدّادات الـ backfill بعد ما خلص. */
  readonly counts: EmployeeNumbersCounts;
  /** نصّ الجملة اللي اتقفل عليها الـ backfill: الدليل على ترتيب الجمل داخل الجولة. */
  readonly blockedStatement: string;
}> {
  const { app, owner, testDb } = harness;
  const locker = postgres(testDb.ownerUrl, { max: 1, onnotice: () => undefined });
  const gate = new TransactionGate();
  const gated = gatedApp(app, gate);
  const pidRow = await appBackendPid(app);
  const settled = settledBackfill(options.run, gated);
  let blockedStatement = '';
  try {
    const openFirst = await takeGate(gate, settled, 'the first batch');
    await locker.begin(async (tx) => {
      await options.seed(tx);
      openFirst();
      await waitForBlockedBackend(owner, pidRow);
    });
    const openSecond = await takeGate(gate, settled, 'the second batch');
    await locker.begin(async (tx) => {
      await tx.unsafe(`LOCK TABLE ${EMPLOYEES_TABLE} IN ACCESS EXCLUSIVE MODE`);
      openSecond();
      blockedStatement = await waitForBlockedBackend(owner, pidRow);
      await options.commit(tx);
    });
    gate.release();
    const result = await within(settled, 'the backfill');
    if (!result.ok) throw result.error;
    return { counts: result.counts, blockedStatement };
  } finally {
    gate.release();
    await within(settled, 'the backfill to settle').catch(() => undefined);
    await closeWithTimeout(locker, 'the locker');
  }
}

it('a partial-plan lock that drops a candidate re-reads the ordered batch, so the older employee gets the last number', async () => {
  await owner`INSERT INTO employee_number_sequences(company_id,next_number) VALUES (${A.company},999999)`;
  await insert({ name: 'First', hire: '2025-01-01' });
  await insert({ name: 'Second', hire: '2025-02-01' });
  // الرقم الأخير في النطاق بس. معاملة قديمة بتقفل صف «First» وبترقمه وبتحط موظف أقدم بالتعيين أول
  // ما الـ backfill يوصل للقفل، فالقفل بيسقط «First» من الخطة الناقصة. لازم الخطوة تتراجع
  // وتقرأ المرشّحين بالترتيب تاني: الموظف الأقدم ياخد الرقم الأخير، و«Second» يفضل بلا رقم.
  const failure = await runAgainstHeldLock(
    harness,
    async (tx) => {
      await tx`SELECT id FROM employees WHERE company_id = ${A.company} AND name_en = 'First' FOR UPDATE`;
      await tx`UPDATE employees SET employee_number = 500 WHERE company_id = ${A.company} AND name_en = 'First'`;
      await tx`INSERT INTO employees(company_id,id,business_id,primary_branch_id,name_en,name_en_key,role_code,hire_date,created_at,deleted_at,employee_number)
        VALUES (${A.company}, gen_random_uuid(), ${A.business}, ${A.branch}, 'Older', 'older', 'staff', '2024-12-01', '2026-01-01T00:00:00Z', null, null)`;
    },
    () => assignEmployeeNumbers(owner, app),
  ).then(
    () => null,
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(EmployeeNumbersExhaustedError);
  // «Second» بلا رقم: النطاق خلص، فالخطوة بترفض بخطأ الامتلاء الدائم مش برفض قابل لإعادة التشغيل.
  expect(await numbers()).toEqual({ First: 500, Older: 999999, Second: null });
  expect(await sequenceCounter(owner, A)).toBe(1000000);
});

it('the per-company cap refuses after three rescheduled batches that wrote no number, and the counter stays put', async () => {
  // تسعة موظفين بالترتيب: الكاتب المنافس بيرقّم تلاتة في كل جولة وبيزرع صفاً بلا رقم، فكل جولة من
  // الـ backfill بتتقفل على مرشّح اتحسم من غيرها وبتتراجع من غير ما تكتب. الحدّ على مستوى الشركة
  // بيوقف الخطوة برفض قابل لإعادة التشغيل بدل ما تاخد ميزانية جديدة كل جولة.
  for (let index = 1; index <= 9; index++) {
    await insert({ name: `W${index}`, hire: `2025-0${index}-01` });
  }
  const outcome = await runAgainstResolvingWriter(harness, {
    ...threeRounds,
    seed: seedReplenished,
  });
  expect(outcome.ok).toBe(false);
  if (outcome.ok) throw new Error('the backfill was expected to be refused');
  expect(outcome.error).toBeInstanceOf(EmployeeNumbersBatchAbandonedError);
  expect((outcome.error as { code: string }).code).toBe('40001');
  // الأرقام التسعة دي أرقام الكاتب، والصفوف المزروعة لسه بلا رقم: الـ backfill ما كتبش ولا رقم.
  expect(Object.values(await numbers()).filter((value) => value !== null)).toHaveLength(9);
  // دفعة ما كتبتش رقم ما بتقدّمش العدّاد.
  expect(await sequenceCounter(owner, A)).toBe(1);
});

it('the final status check reads one snapshot: a row numbered during the check cannot report a false exhaustion', async () => {
  // الشركة عند آخر رقمين في النطاق: 999998 مشغول و999999 حر، وصف واحد بلا رقم («Last») في آخر
  // الترتيب، فكاتب تاني يقدر يرقّمه في نفس وقت الفحص.
  await rangeSetup();
  await insert({ name: 'Last', hire: '2026-01-01' });
  let transactions = 0;
  const outcome = await runAgainstResolvingWriter(harness, {
    ...threeRounds,
    cap: {
      hold: holdTableLock,
    },
    watcher: async (kind, previous, phase) => {
      // رقم «Last» بيتبعت في نفس وقت الفحص: بعد قراءة الصفوف بلا رقم وقبل قراءة الأرقام المشغولة.
      // الفحص هو رابع معاملة (تلات جولات تزاحم بعدها)، فالدفعة الباقية هي اللي بتتقرأ.
      if (phase === 'before' && kind === 'lock') transactions += 1;
      if (phase !== 'after' || kind !== 'read' || previous[0] !== 'lock') return;
      if (transactions !== 4) return;
      await owner`UPDATE employees SET employee_number = 999999
        WHERE company_id = ${A.company} AND name_en = 'Last' AND employee_number IS NULL`;
    },
  });
  // الرفض القابل لإعادة التشغيل (40001) مش خطأ الامتلاء الدائم (23514): الصف اترقم فعلاً في نفس
  // الوقت، فالفحص لازم يشوف شغلاً في لقظته ويقول «شغل»، لا «امتلأ».
  expect(outcome.ok).toBe(false);
  if (outcome.ok) throw new Error('the backfill was expected to be refused');
  expect(outcome.error).toBeInstanceOf(EmployeeNumbersBatchAbandonedError);
  expect((outcome.error as { code: string }).code).toBe('40001');
  expect((await numbers()).Last).toBe(999999);
  // إعادة التشغيل بتكمّل الشركة: مفيش رفض دائم بسبب لقطة قديمة.
  await assignEmployeeNumbers(owner, app);
  expect(Object.values(await numbers()).filter((value) => value === null)).toEqual([]);
});

it('a genuine exhaustion at the cap attempts the other companies before the error, like the batch path', async () => {
  await rangeSetup();
  await insertEmployee(owner, B, { name: 'Other', hire: '2025-01-01' });
  const outcome = await runAgainstResolvingWriter(harness, {
    ...threeRounds,
    seed: seedReplenished,
    cap: {
      prepare: async (connection) => {
        await connection`UPDATE employees SET employee_number = 999999
          WHERE company_id = ${A.company} AND name_en = 'Replenished 3' AND employee_number IS NULL`;
      },
      hold: holdTableLock,
    },
  });
  expect(outcome.ok).toBe(false);
  if (outcome.ok) throw new Error('the backfill was expected to fail');
  expect(outcome.error).toBeInstanceOf(EmployeeNumbersExhaustedError);
  expect((outcome.error as { code: string }).code).toBe('23514');
  // الشركة التانية اترقّمت قبل ما الخطأ يتعلن: نفس مسار الامتلاء في الدفعة نفسها.
  expect(await employeeNumbers(owner, B)).toEqual({ Other: 1 });
});

it('the cap check reports the company as done when the last pending row was numbered in the meantime', async () => {
  await rangeSetup();
  await insert({ name: 'Last', hire: '2026-01-01' });
  const outcome = await runAgainstResolvingWriter(harness, {
    ...threeRounds,
    cap: {
      prepare: async (connection) => {
        await connection`UPDATE employees SET employee_number = 999999
          WHERE company_id = ${A.company} AND name_en = 'Last' AND employee_number IS NULL`;
      },
      hold: holdTableLock,
    },
  });
  // مفيش صف بلا رقم في لقطة الفحص، فالشركة خلصت: مفيش رفض خالص.
  expect(outcome.ok).toBe(true);
  if (!outcome.ok) throw new Error('the backfill was expected to finish');
  expect(outcome.counts).toMatchObject({ assigned: 0, exhausted: 0 });
  expect((await numbers()).Last).toBe(999999);
});

const failSetup = (what: string) => () => Promise.reject(new Error(`${what} failed`));
const oneRound = { rounds: 1, perRound: () => 1, candidate: () => 'Only', run: runAtOne };
const setupFailures = [
  ['cap helper prepare', 'prepare'],
  ['cap helper table-lock hold', 'hold'],
  ['displace', 'displace'],
  ['window seed', 'seed'],
] as const;
type SetupKind = (typeof setupFailures)[number][1];

function runSetupFailure(h: EmployeeNumbersHarness, kind: SetupKind): Promise<unknown> {
  if (kind === 'displace') return runAgainstDisplacingWriter(h, failSetup(kind), runAtOne, 1);
  if (kind === 'seed')
    return runAgainstBlockedWindow(h, {
      seed: failSetup(kind),
      commit: async () => undefined,
      run: runAtOne,
    });
  const cap = kind === 'prepare' ? { prepare: failSetup(kind) } : { hold: failSetup(kind) };
  return runAgainstResolvingWriter(h, { ...oneRound, cap });
}

it.each(setupFailures)('releases on %s setup failure', async (_path, kind) => {
  await insert({ name: 'Only', hire: '2025-01-01' });
  await insertEmployee(owner, B, { name: 'After failure', hire: '2025-01-01' });
  await expect(runSetupFailure(harness, kind)).rejects.toMatchObject({ message: `${kind} failed` });
  // الشركة B لازم تكمّل الترقيم بعد رجوع التصريح، حتى لو كان الكاتب خلّص الشركة A قبل الفشل.
  expect(await employeeNumbers(owner, B)).toEqual({ 'After failure': 1 });
});

it('the per-company streak restarts after a committed allocation, so the cap is reached later', async () => {
  // ستّة عشر صفاً بالترتيب: الجولات التلاتة الأولى بتزاحم (فالتطبيق ما بيخصّصش)، والجولة التالتة
  // بتسيب الصف الأول للترقيم (الكاتب بيقفله بس وبيترقّم صف تاني)، فالتطبيق بيخصّص رقم.
  for (let index = 1; index <= 16; index++) {
    await insert({ name: `W${index}`, hire: `2025-01-${String(index).padStart(2, '0')}` });
  }
  await insert({ name: 'Filler', hire: '2026-01-01' });
  const outcome = await runAgainstResolvingWriter(harness, {
    rounds: 6,
    perRound: (round) => (round === 3 ? 1 : 3),
    // الجولة التالتة بتخلي صف واحد بس للتطبيق (وهي اللي بيخصّص)، فبعدها الأرقام بتتقدم صفين.
    candidate: (round, index) =>
      `W${(round <= 3 ? 3 * (round - 1) : 3 * (round - 1) - 2) + index + 1}`,
    resolve: (round, index) =>
      round === 3
        ? 'Filler'
        : `W${(round <= 3 ? 3 * (round - 1) : 3 * (round - 1) - 2) + index + 1}`,
    run: runAtOne,
  });
  // الدفعة اللي خصّصت رقماً (W7) صفّرت ميزانية إعادة الجدولة، فالحدّ اتبلّغ بعد تلات جولات تانية
  // والشركة خلصت — بدل ما السقف يوقفها في الجولة التالتة.
  expect(outcome.ok).toBe(true);
  if (!outcome.ok) throw new Error('the backfill was expected to finish');
  expect((await numbers()).W7).toBe(1);
});

it('the tracked-row cap is re-checked: a tracked row resolved in the meantime is dropped instead of refusing', async () => {
  await insert({ name: 'First', hire: '2025-01-01' });
  await insert({ name: 'Second', hire: '2025-02-01' });
  const outcome = await runAgainstDisplacingWriter(
    harness,
    displaceFirstBatch,
    (gated) => assignEmployeeNumbers(owner, gated, 2),
    3,
    // الصف المتتبَّع اللي مش من المرشّحين اتحسم من معاملة تانية بين قراءتَي اللقطة، فالفحص التاني
    // لازم يشيله من المتتبَّع بدل ما يرفض الخطوة.
    async (kind, previous, phase) => {
      if (phase !== 'before' || kind !== 'prune') return;
      if (previous[0] !== 'read' || previous[1] !== 'prune') return;
      await owner`UPDATE employees SET employee_number = 999
        WHERE company_id = ${A.company} AND name_en = 'Second' AND employee_number IS NULL`;
    },
  );
  expect(outcome.ok).toBe(true);
  if (!outcome.ok) throw new Error('the backfill was expected to finish');
  // كل صف اتقرا مرة واحدة بس: تلات جولات × أربع صفوف، وصفّان في الجولة الأخيرة.
  expect(outcome.counts).toMatchObject({ read: 14, assigned: 10, exhausted: 0 });
  expect(Object.values(await numbers()).filter((value) => value === null)).toEqual([]);
});

it('takes the pruning evidence before the candidate read, so a row another transaction numbers is never counted twice', async () => {
  await suspendEmployeeNumberContract(owner);
  await insert({ name: 'First', hire: '2025-01-01' });
  await insert({ name: 'Second', hire: '2025-02-01' });
  const outcome = await runAgainstBlockedWindow(harness, {
    // جولة البداية: «First» بيترقم من معاملة تانية والصفّين بيتقفلوا، فبتخلص الجولة الأولى بـ«Second»
    // متتبَّع وبلا رقم: اتقرا قبل، وما زال بلا رقم، ولسه في المتتبَّع.
    seed: async (tx) => {
      await tx`SELECT id FROM employees WHERE company_id = ${A.company} AND name_en IN ('First','Second') FOR UPDATE`;
      await tx`UPDATE employees SET employee_number = 500 WHERE company_id = ${A.company} AND name_en = 'First'`;
      await tx`INSERT INTO employees(company_id,id,business_id,primary_branch_id,name_en,name_en_key,role_code,hire_date,created_at,deleted_at,employee_number) SELECT ${A.company}, gen_random_uuid(), ${A.business}, ${A.branch}, 'Early ' || g, 'early-' || g, 'staff', ('2024-12-0' || g)::date, '2026-01-01T00:00:00Z', null, null FROM generate_series(1, 2) AS g`;
    },
    // جولة النافذة: «Second» بيترقم من معاملة تانية، والكتابة دي بتقع جوه نافذة الجولة.
    commit: async (tx) => {
      await tx`UPDATE employees SET employee_number = 501 WHERE company_id = ${A.company} AND name_en = 'Second'`;
    },
    run: (gated) => assignEmployeeNumbers(owner, gated, 2),
  });
  // الدليل على الترتيب: قفل الجدول بيوقّف الـ backfill على أول جملة بتمسّ جدول الموظفين، فالجملة
  // المعلّقة هي اللي بتحدّد الترتيب. لازم تكون جملة الدليل (البتر) مش جملة قراءة المرشّحين.
  expect(outcome.blockedStatement).toContain('jsonb_to_recordset');
  expect(outcome.blockedStatement).not.toContain('ORDER BY hire_date');
  // العدّاد دقيق: أربع صفوف مختلفة اتقرت (First وSecond وEarly 1 وEarly 2)، وكل واحد اتحسب مرة واحدة
  // رغم إن «Second» اترقّم من معاملة تانية جوه نافذة الجولة.
  expect(outcome.counts).toMatchObject({ read: 4, assigned: 2, exhausted: 0 });
  expect(await numbers()).toEqual({ 'Early 1': 1, 'Early 2': 2, First: 500, Second: 501 });
});
