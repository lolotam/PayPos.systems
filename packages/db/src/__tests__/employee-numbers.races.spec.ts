import { systemUuidV7 } from '@pospay/ids';
import { sql } from 'drizzle-orm';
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
import type { TenantOptions, Tx } from '../with-tenant.ts';
import {
  closeWithTimeout,
  employeeNumbers,
  insertEmployee,
  resetEmployeeNumberFixture,
  runAgainstHeldLock,
  sequenceCounter,
  takeGate,
  type EmployeeNumbersHarness,
  waitForBlockedBackend,
  TransactionGate,
  within,
} from './employee-numbers.harness.ts';

const { A } = TENANT;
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
const counter = () => sequenceCounter(owner, A);

/**
 * إشارة بتفتح مرة واحدة وبتحرّر اللي مستنيها.
 *
 * @returns الوعد وفتح الإشارة
 */
function signal(): { readonly wait: Promise<void>; readonly open: () => void } {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait: promise, open };
}

/** معاملة كاتب بتنتظر التصريح: بتقفل صفها ووترقّمه، ولسه ما اتلزمتش. */
interface PendingWriter {
  /** يصرّح للمعاملة تلتزم. */
  readonly commit: () => void;
  /** يعدّ بنهاية المعاملة: تلزمها فعلياً، فالدفعة الجاية ما تشوفش القفل محجوز. */
  readonly settled: Promise<void>;
}

/**
 * يفتح معاملات الكاتب بتوع الجولة: كل واحدة بتقفل صف مرشّح وترقّمه، ولسه ما اتلزمتش.
 *
 * الأقفال متقولة قبل ما الـ backfill يبدأ جولته، فكل محاولة من محاولاته بتتقفل على مرشّح مقفول
 * ومش بترقمه لسه، فالمحاولة بتفشل من غير ما الـ backfill يكتب.
 *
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
    readonly seed?: (tx: postgres.TransactionSql, round: number) => Promise<unknown>;
  },
  round: number,
): Promise<readonly PendingWriter[]> {
  const writers: PendingWriter[] = [];
  const failures: unknown[] = [];
  for (let index = 0; index < options.perRound; index++) {
    const locked = signal();
    const release = signal();
    const name = options.candidate(round, index);
    const number = 500 + (round - 1) * options.perRound + index;
    const settled = pool.begin(async (tx) => {
      await tx`SELECT id FROM employees WHERE company_id = ${A.company} AND name_en = ${name} FOR UPDATE`;
      await tx`UPDATE employees SET employee_number = ${number}
        WHERE company_id = ${A.company} AND name_en = ${name} AND employee_number IS NULL`;
      // الزرع بيحصل مرة واحدة في الجولة: تكرار الاسم في نفس الشركة مرفوض.
      if (options.seed !== undefined && index === 0) await options.seed(tx, round);
      locked.open();
      await release.wait;
    });
    void settled.catch((error: unknown) => {
      failures.push(error);
      locked.open();
      release.open();
    });
    await locked.wait;
    writers.push({ commit: release.open, settled: settled.then(() => undefined) });
  }
  if (failures.length > 0) throw failures[0];
  return writers;
}

/**
 * يشغّل الـ backfill وكاتب منافس بيحجز قفل صف قبل كل محاولة وبيترقّمه أول ما الـ backfill يتقفل عليه.
 *
 * كل جولة: الكاتب بيحجز أقفال المرشّحين بتوع الجولة في معاملات منفصلة، وكل معاملة بتترقّم وتتلزم أول
 * ما الـ backfill يتقفل على صفها. فكل محاولة من الـ backfill بتتقفل على مرشّح اتحسم من معاملة تانية
 * وما بتكتبش رقم، والصفوف الباقية بتفضل متتبَّعة والشغل ما بيخلصش.
 *
 * @param testHarness داتابيز الاختبار والاتصالان
 * @param options الجولات ومرشّح كل جولة وشغل الكاتب
 * @returns نتيجة الـ backfill
 */
async function runAgainstResolvingWriter(
  testHarness: EmployeeNumbersHarness,
  options: {
    readonly rounds: number;
    readonly perRound: number;
    readonly candidate: (round: number, index: number) => string;
    readonly seed?: (tx: postgres.TransactionSql, round: number) => Promise<unknown>;
    readonly run: (gated: DataStepApp) => Promise<EmployeeNumbersCounts>;
  },
): Promise<{ ok: true; counts: EmployeeNumbersCounts } | { ok: false; error: unknown }> {
  const { app: application, owner: ownerConnection, testDb: database } = testHarness;
  const pool = postgres(database.ownerUrl, { max: options.perRound, onnotice: () => undefined });
  const gate = new TransactionGate();
  const gated: DataStepApp = {
    withTenant: async <T>(
      companyId: string,
      work: (tx: Tx) => Promise<T>,
      tenantOptions?: TenantOptions,
    ) => {
      await gate.request();
      return application.withTenant(companyId, work, tenantOptions);
    },
    close: async () => undefined,
  };
  const [pidRow] = await application.withTenant(A.company, (tx) =>
    tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid()::int AS pid`),
  );
  if (pidRow === undefined) throw new Error('could not read the application backend pid');
  const settled = options.run(gated).then(
    (counts) => ({ ok: true as const, counts }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  try {
    for (let round = 1; round <= options.rounds; round++) {
      const open = await takeGate(gate, settled, `the resolving round ${round}`);
      const writers = await openResolvingWriters(pool, options, round);
      open();
      for (const writer of writers) {
        await waitForBlockedBackend(ownerConnection, pidRow.pid);
        writer.commit();
        // تلزم معاملة الكاتب قبل القراءة الجاية: غير كده الـ backfill ممكن يقرا الصف ده وهو لسه
        // مقفول في معاملة تانية، وتلزم معاملة تانية قبلها فتبوظ الترتيب.
        await within(writer.settled, 'the writer commit');
      }
    }
    gate.release();
    return await within(settled, 'the backfill');
  } finally {
    gate.release();
    try {
      await within(settled, 'the backfill to settle');
    } finally {
      await closeWithTimeout(pool, 'the writers');
    }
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
  expect(await counter()).toBe(1000000);
});

it('the per-company cap refuses after three rescheduled batches that wrote no number, and the counter stays put', async () => {
  // تسعة موظفين بالترتيب: الكاتب المنافس بيرقّم تلاتة في كل جولة وبيزرع صفاً بلا رقم، فكل جولة من
  // الـ backfill بتتقفل على مرشّح اتحسم من غيرها وبتتراجع من غير ما تكتب. الحدّ على مستوى الشركة
  // بيوقف الخطوة برفض قابل لإعادة التشغيل بدل ما تاخد ميزانية جديدة كل جولة.
  for (let index = 1; index <= 9; index++) {
    await insert({ name: `W${index}`, hire: `2025-0${index}-01` });
  }
  const outcome = await runAgainstResolvingWriter(harness, {
    rounds: 3,
    perRound: 3,
    candidate: (round, index) => `W${(round - 1) * 3 + index + 1}`,
    seed: async (tx, round) => {
      await tx`INSERT INTO employees(company_id,id,business_id,primary_branch_id,name_en,name_en_key,role_code,hire_date,created_at,deleted_at,employee_number)
        VALUES (${A.company}, gen_random_uuid(), ${A.business}, ${A.branch}, ${`Replenished ${round}`}, ${`replenished-${round}`}, 'staff', '2026-01-01', '2026-01-01T00:00:00Z', null, null)`;
    },
    run: (gated) => assignEmployeeNumbers(owner, gated, 1),
  });
  expect(outcome.ok).toBe(false);
  if (outcome.ok) throw new Error('the backfill was expected to be refused');
  expect(outcome.error).toBeInstanceOf(EmployeeNumbersBatchAbandonedError);
  expect((outcome.error as { code: string }).code).toBe('40001');
  // الأرقام التسعة دي أرقام الكاتب، والصفوف المزروعة لسه بلا رقم: الـ backfill ما كتبش ولا رقم.
  const written = Object.values(await numbers()).filter((value) => value !== null);
  expect(written).toHaveLength(9);
  // دفعة ما كتبتش رقم ما بتقدّمش العدّاد.
  expect(await counter()).toBe(1);
});
