import { employeeNameMatchKey } from '@pospay/domain';
import { systemUuidV7 } from '@pospay/ids';
import { sql } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

import { seedTwoTenants, TENANT } from '../../test/tenancy-fixtures.ts';
import { createTestDatabase, type TestDatabase } from '../../test/test-database.ts';
import { createDatabase, type Database } from '../client.ts';
import { sanitizedStepError } from '../data-steps/index.ts';
import {
  assignEmployeeNumbers,
  EmployeeNumbersBatchAbandonedError,
  EmployeeNumbersExhaustedError,
  EmployeeNumbersRoleRefusedError,
} from '../data-steps/employee-numbers.ts';
import {
  displaceFirstBatch,
  employeeNumbers,
  type EmployeeNumbersHarness,
  type EmployeeSeed,
  insertEmployee,
  resetEmployeeNumberFixture,
  runAgainstBlockedWindow,
  runAgainstDisplacingWriter,
  runAgainstHeldLock,
  runBoundedRefusal,
  runLastTwoNumbersInRange,
  sequenceCounter,
  suspendEmployeeNumberContract,
} from './employee-numbers.harness.ts';

const { A, B } = TENANT;
type Tenant = typeof A | typeof B;
type Tx = Parameters<Parameters<Database['withTenant']>[1]>[0];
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

const insert = (tenant: Tenant, seed: EmployeeSeed) => insertEmployee(owner, tenant, seed);
const numbers = (tenant: Tenant) => employeeNumbers(owner, tenant);
const counter = (tenant: Tenant) => sequenceCounter(owner, tenant);

it('EN-01 numbers by hire date, then creation time, deleted included, and starts the counter after the last', async () => {
  await insert(A, { name: 'Reem', hire: '2026-10-01' });
  await insert(A, { name: 'Bea', hire: '2025-05-01', created: '2026-01-02T00:00:00Z' });
  await insert(A, { name: 'Heba', hire: '2025-03-01' });
  await insert(A, { name: 'Aya', hire: '2025-05-01', created: '2026-01-01T00:00:00Z' });
  await insert(A, { name: 'Dalal', hire: '2025-02-01', deleted: true });
  await insert(A, { name: 'Sara', hire: '2025-01-05' });
  const counts = await assignEmployeeNumbers(owner, app);
  expect(counts).toMatchObject({ companies: 2, read: 6, assigned: 6, exhausted: 0 });
  expect(await numbers(A)).toEqual({ Sara: 1, Dalal: 2, Heba: 3, Aya: 4, Bea: 5, Reem: 6 });
  expect(await counter(A)).toBe(7);
});

it('EN-02 numbers each company from 1 on its own (the Sara, Heba, Reem example)', async () => {
  await insert(A, { name: 'Other', hire: '2020-01-01' });
  await insert(B, { name: 'Reem', hire: '2026-10-01' });
  await insert(B, { name: 'Sara', hire: '2025-01-05' });
  await insert(B, { name: 'Heba', hire: '2025-03-01' });
  await assignEmployeeNumbers(owner, app);
  expect(await numbers(B)).toEqual({ Sara: 1, Heba: 2, Reem: 3 });
  expect(await counter(B)).toBe(4);
  expect(await numbers(A)).toEqual({ Other: 1 });
});

it('EN-02 is idempotent: a second run assigns nothing and changes no number', async () => {
  await insert(A, { name: 'Sara', hire: '2025-01-05' });
  await insert(A, { name: 'Heba', hire: '2025-03-01' });
  await assignEmployeeNumbers(owner, app);
  const before = await numbers(A);
  const again = await assignEmployeeNumbers(owner, app);
  expect(again).toMatchObject({ assigned: 0 });
  expect(await numbers(A)).toEqual(before);
  expect(await counter(A)).toBe(3);
});

it('numbers across several small batches in the same order, skipping a hand number and applying each batch in one statement', async () => {
  await insert(A, { name: 'E', hire: '2025-05-01' });
  await insert(A, { name: 'Hand', hire: '2025-01-01', number: 2 });
  await insert(A, { name: 'C', hire: '2025-03-01' });
  await insert(A, { name: 'A', hire: '2025-01-02' });
  await insert(A, { name: 'D', hire: '2025-04-01' });
  await insert(A, { name: 'B', hire: '2025-02-01' });
  const counts = await assignEmployeeNumbers(owner, app, 2);
  expect(counts).toMatchObject({ read: 5, assigned: 5, exhausted: 0 });
  expect(await numbers(A)).toEqual({ A: 1, Hand: 2, B: 3, C: 4, D: 5, E: 6 });
  expect(await counter(A)).toBe(7);
});

it('does not overwrite a number written after the batch was read, and keeps going while null rows remain', async () => {
  await insert(A, { name: 'Raced', hire: '2025-01-01' });
  await insert(A, { name: 'After', hire: '2025-02-01' });
  const counts = await runAgainstHeldLock(
    harness,
    async (tx) =>
      tx`UPDATE employees SET employee_number = 500 WHERE company_id = ${A.company} AND name_en = 'Raced'`,
    () => assignEmployeeNumbers(owner, app, 1),
  );
  expect(counts).toMatchObject({ read: 2, assigned: 1, exhausted: 0 });
  expect(await numbers(A)).toEqual({ Raced: 500, After: 1 });
  expect(await counter(A)).toBe(2);
});

it('a row numbered by another transaction does not move the counter, so the next row still gets the last number (#306, #310)', async () => {
  await owner`INSERT INTO employee_number_sequences(company_id,next_number) VALUES (${A.company},999999)`;
  await insert(A, { name: 'Raced', hire: '2025-01-01' });
  await insert(A, { name: 'After', hire: '2025-02-01' });
  const counts = await runAgainstHeldLock(
    harness,
    async (tx) =>
      tx`UPDATE employees SET employee_number = 500 WHERE company_id = ${A.company} AND name_en = 'Raced'`,
    () => assignEmployeeNumbers(owner, app),
  );
  expect(counts).toMatchObject({ read: 2, assigned: 1, exhausted: 0 });
  expect(await numbers(A)).toEqual({ Raced: 500, After: 999999 });
  expect(await counter(A)).toBe(1000000);
});

it('a hand number committed after the read is retried inside a savepoint, and only the written rows move the counter (#308, #309, #310)', async () => {
  await insert(A, { name: 'Hand', hire: '2025-01-01', number: 5 });
  await insert(A, { name: 'First', hire: '2025-02-01' });
  await insert(A, { name: 'Second', hire: '2025-03-01' });
  // دفعة بصف واحد: «First» بتتقري مرتين — مرة قبل التصادم ومرة بعده — والعدّاد يعدّها مرة واحدة.
  const counts = await runAgainstHeldLock(
    harness,
    async (tx) =>
      tx`UPDATE employees SET employee_number = 1 WHERE company_id = ${A.company} AND name_en = 'Hand'`,
    () => assignEmployeeNumbers(owner, app, 1),
  );
  expect(counts).toMatchObject({ read: 2, assigned: 2, exhausted: 0 });
  expect(await numbers(A)).toEqual({ Hand: 1, First: 2, Second: 3 });
  expect(await counter(A)).toBe(4);
});

it('a number freed between the occupancy read and the exhaustion decision is used instead of reported exhausted', async () => {
  await owner`INSERT INTO employee_number_sequences(company_id,next_number) VALUES (${A.company},999999)`;
  await insert(A, { name: 'Last', hire: '2025-01-01', number: 999999 });
  await insert(A, { name: 'Late', hire: '2025-02-01' });
  // القفل على «Late» بيوقف الـ backfill بالضبط بعد قراءة الإشغال وقبل قرار الامتلاء.
  const counts = await runAgainstHeldLock(
    harness,
    async (tx) =>
      tx`SELECT id FROM employees WHERE company_id = ${A.company} AND name_en = 'Late' FOR UPDATE`,
    () => assignEmployeeNumbers(owner, app),
    () =>
      owner`UPDATE employees SET employee_number = 500 WHERE company_id = ${A.company} AND name_en = 'Last'`,
  );
  expect(counts).toMatchObject({ read: 1, assigned: 1, exhausted: 0 });
  expect(await numbers(A)).toEqual({ Last: 500, Late: 999999 });
  expect(await counter(A)).toBe(1000000);
});

it('two candidates take the last two numbers in the range when the lower one is freed while the backfill waits on the candidate lock', async () => {
  // العدّاد عند 999998 فآخر رقمين في النطاق هما 999998 و999999، وال-plan الأول بيغطي مرشّح واحد بس.
  // الخطة الناقصة بتقفل المرشّحين، والرقم الأقل بيتحرّر في نفس اللحظة دي، فالمفروض الاتنين ياخدوا
  // الرقمين بالترتيب والعدّاد يوصل 1000000.
  const counts = await runLastTwoNumbersInRange(harness);
  expect(counts).toMatchObject({ read: 2, assigned: 2, exhausted: 0 });
  expect(await numbers(A)).toEqual({ Occupier: 500, First: 999998, Second: 999999 });
  expect(await counter(A)).toBe(1000000);
});

it('a still-NULL row that leaves the top-N stays tracked, comes back, and is counted once', async () => {
  await suspendEmployeeNumberContract(owner);
  await insert(A, { name: 'First', hire: '2025-01-01' });
  await insert(A, { name: 'Second', hire: '2025-02-01' });
  const counts = await runAgainstHeldLock(
    harness,
    async (tx) => {
      // القفل على الصفّين بيوقف الـ backfill عند التحديث؛ رقم «First» بيترقّم وصفّان بداخل الدفعة
      // بيتبخّروا، والتغييرات كلها بتتحسم مع بعض لما المعاملة المحتجَزة تخلص.
      await tx`SELECT id FROM employees WHERE company_id = ${A.company} AND name_en IN ('First','Second') FOR UPDATE`;
      await tx`UPDATE employees SET employee_number = 500 WHERE company_id = ${A.company} AND name_en = 'First'`;
      await tx`INSERT INTO employees(company_id,id,business_id,primary_branch_id,name_en,name_en_key,role_code,hire_date,created_at,deleted_at,employee_number) SELECT ${A.company}, gen_random_uuid(), ${A.business}, ${A.branch}, 'Early ' || g, 'early-' || g, 'staff', ('2024-12-0' || g)::date, '2026-01-01T00:00:00Z', null, null FROM generate_series(1, 2) AS g`;
    },
    () => assignEmployeeNumbers(owner, app, 2),
  );
  // «Second» اتقري في الدفعة الأولى، ولما دخّلنا صفّين قبله خرج من أول الدفعة وهو لسه بلا رقم، فلما رجع
  // اتقري تاني والعدّاد عدّه مرة واحدة بس. و«First» رقمته معاملة تانية، فالدليل على قاعدة البيانات أثبت
  // إنه اتحسم وطلع من المتتبَّع من غير ما يتقراش تاني.
  expect(counts).toMatchObject({ read: 4, assigned: 3, exhausted: 0 });
  expect(await numbers(A)).toEqual({ 'Early 1': 1, 'Early 2': 2, Second: 3, First: 500 });
  expect(await counter(A)).toBe(4);
});

it('takes the pruning evidence before the candidate read, so a row another transaction numbers is never counted twice', async () => {
  await suspendEmployeeNumberContract(owner);
  await insert(A, { name: 'First', hire: '2025-01-01' });
  await insert(A, { name: 'Second', hire: '2025-02-01' });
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
  //
  // ليه الترتيب ده بيسكر النافذة (اللقطة في READ COMMITTED بتاخد وقت الجملة نفسها):
  //   - الكتابة قبل البتر: البتر بيشوف «Second» برقم فيشيله من المتتبَّع، والقراءة الجاية بعد الكتابة
  //     فما بترجعش له → ما يتحسبش تاني.
  //   - الكتابة بين البتر والقراءة: البتر بيشوفه بلا رقم فيفضل متتبَّع، والقراءة بعد الكتابة ما
  //     بترجعش له → ما يتحسبش تاني.
  //   - الكتابة بعد القراءة: الاتنين شافوه بلا رقم فيفضل متتبَّع، والتحديث بيتخطّاه لأنه مش بلا رقم،
  //     والـ savepoint بيرجع والجولة بتتقري من جديد → ما يتحسبش تاني.
  //   - الترتيب القديم (القراءة قبل البتر) كان بيسمح بالكتابة في النافذة دي: القراءة كانت بتقول «بلا
  //     رقم» والبتر بعدي كان بيشوف «برقم» فيشيله من المتتبَّع، فالصف كان بيتحسب مرتين.
  expect(outcome.blockedStatement).toContain('jsonb_to_recordset');
  expect(outcome.blockedStatement).not.toContain('ORDER BY hire_date');
  // العدّاد دقيق: أربع صفوف مختلفة اتقرت (First وSecond وEarly 1 وEarly 2)، وكل واحد اتحسب مرة واحدة
  // رغم إن «Second» اترقّم من معاملة تانية جوه نافذة الجولة.
  expect(outcome.counts).toMatchObject({ read: 4, assigned: 2, exhausted: 0 });
  expect(await numbers(A)).toEqual({ 'Early 1': 1, 'Early 2': 2, First: 500, Second: 501 });
  expect(await counter(A)).toBe(3);
});

it('stops with a retryable refusal when the tracked rows fill the bound, before writing the affected batch', async () => {
  await suspendEmployeeNumberContract(owner);
  await insert(A, { name: 'First', hire: '2025-01-01' });
  await insert(A, { name: 'Second', hire: '2025-02-01' });
  // ثلاث جولات تزاحم: كل جولة بتسيب صف واحد بلا رقم خارج أول الدفعة، فالمتتبَّع بيوصل السقف (ضعف حجم
  // الدفعة = 4) والخطوة بتتوقف في الجولة التالتة قبل أي كتابة.
  const result = await runAgainstDisplacingWriter(
    harness,
    displaceFirstBatch,
    (gated) => assignEmployeeNumbers(owner, gated, 2),
    3,
  );
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error('the backfill was expected to be refused');
  expect(result.error).toBeInstanceOf(EmployeeNumbersBatchAbandonedError);
  expect((result.error as { code: string }).code).toBe('40001');
  // الدفعة المتأثرة ما اتكتبتش: السقف وقف الخطوة قبل أي كتابة فيها، والصفوف اللي اترقمت قبل كده ما
  // اتغيّرتش.
  expect(await numbers(A)).toEqual({
    First: 501,
    Second: null,
    'Displaced 1-1': 1,
    'Displaced 1-2': 2,
    'Displaced 1-3': 502,
    'Displaced 1-4': null,
    'Displaced 2-1': 3,
    'Displaced 2-2': 4,
    'Displaced 2-3': 503,
    'Displaced 2-4': null,
    'Displaced 3-1': null,
    'Displaced 3-2': null,
    'Displaced 3-3': null,
    'Displaced 3-4': null,
  });
  expect(await counter(A)).toBe(5);
});

it('a rerun after the bounded refusal fills every NULL row, keeps the written numbers and never lowers the counter', async () => {
  const refused = await runBoundedRefusal(harness);
  expect(refused.error).toBeInstanceOf(EmployeeNumbersBatchAbandonedError);
  expect(Object.values(refused.numbers).filter((value) => value === null).length).toBeGreaterThan(
    0,
  );
  await assignEmployeeNumbers(owner, app);
  const after = await numbers(A);
  const assigned = Object.values(after).filter((value) => value !== null);
  expect(assigned.length).toBe(Object.keys(after).length);
  expect(new Set(assigned).size).toBe(assigned.length);
  for (const [name, value] of Object.entries(refused.numbers))
    if (value !== null) expect(after[name]).toBe(value);
  expect(await counter(A)).toBeGreaterThan(refused.counter ?? 0);
});

it.each([0, -1, 1.5])('refuses a batchSize of %s without reading (#311)', async (batchSize) => {
  await insert(A, { name: 'Untouched', hire: '2025-01-01' });
  await expect(assignEmployeeNumbers(owner, app, batchSize)).rejects.toThrow(RangeError);
  expect(await numbers(A)).toEqual({ Untouched: null });
  expect(await counter(A)).toBeUndefined();
});

it('skips a hand-typed number without letting it move the counter', async () => {
  await insert(A, { name: 'Hand', hire: '2025-01-01', number: 1050 });
  await insert(A, { name: 'One', hire: '2025-02-01' });
  await insert(A, { name: 'Two', hire: '2025-03-01' });
  await insert(A, { name: 'Three', hire: '2025-04-01' });
  await assignEmployeeNumbers(owner, app);
  expect(await numbers(A)).toEqual({ Hand: 1050, One: 1, Two: 2, Three: 3 });
  expect(await counter(A)).toBe(4);
});

it('never moves the counter back and steps over used numbers at or above it', async () => {
  await owner`INSERT INTO employee_number_sequences(company_id,next_number) VALUES (${A.company},1000)`;
  await insert(A, { name: 'Taken', hire: '2025-01-01', number: 1001 });
  await insert(A, { name: 'First', hire: '2025-02-01' });
  await insert(A, { name: 'Second', hire: '2025-03-01' });
  await assignEmployeeNumbers(owner, app);
  expect(await numbers(A)).toEqual({ Taken: 1001, First: 1000, Second: 1002 });
  expect(await counter(A)).toBe(1003);
});

it('fails with a fixed message when the range is full, keeps the migration retryable and numbers nobody wrongly', async () => {
  await owner`INSERT INTO employee_number_sequences(company_id,next_number) VALUES (${A.company},999999)`;
  await insert(A, { name: 'Last', hire: '2025-01-01', number: 999999 });
  await insert(A, { name: 'Late', hire: '2025-02-01' });
  const failure = await assignEmployeeNumbers(owner, app).then(
    () => null,
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(EmployeeNumbersExhaustedError);
  expect((failure as Error).message).not.toMatch(/Late|Last/);
  expect((await numbers(A)).Late).toBeNull();
  // الضابط الحقيقي: النطاق فعلاً ممتلئ، فما ات consumingش ولا اتحرّكش العدّاد.
  expect((await numbers(A)).Last).toBe(999999);
  expect(await counter(A)).toBe(999999);
  await owner`UPDATE employees SET employee_number = 5 WHERE company_id = ${A.company} AND name_en = 'Last'`;
  await owner`UPDATE employee_number_sequences SET next_number = 1 WHERE company_id = ${A.company}`;
  await expect(assignEmployeeNumbers(owner, app)).resolves.toMatchObject({ exhausted: 0 });
  expect((await numbers(A)).Late).toBe(1);
});

it('refuses a migration role that is neither superuser nor BYPASSRLS, with a fixed message', async () => {
  const plain = postgres(testDb.appUrl, { max: 1, onnotice: () => undefined });
  try {
    await expect(assignEmployeeNumbers(plain, app)).rejects.toBeInstanceOf(
      EmployeeNumbersRoleRefusedError,
    );
  } finally {
    await plain.end();
  }
});

it('the unique index rejects a repeat inside one company, deleted employees included, and allows it across companies', async () => {
  await insert(A, { name: 'Alive', hire: '2025-01-01', number: 7 });
  await expect(insert(A, { name: 'Twin', hire: '2025-01-01', number: 7 })).rejects.toMatchObject({
    code: '23505',
  });
  await insert(A, { name: 'Gone', hire: '2025-01-01', number: 8, deleted: true });
  await expect(insert(A, { name: 'Reuse', hire: '2025-01-01', number: 8 })).rejects.toMatchObject({
    code: '23505',
  });
  await expect(insert(B, { name: 'Elsewhere', hire: '2025-01-01', number: 7 })).resolves.toBeTypeOf(
    'string',
  );
});

it.each([0, 1_000_000])('the employee_number check rejects %s', async (value) => {
  await expect(insert(A, { name: 'Bad', hire: '2025-01-01', number: value })).rejects.toMatchObject(
    {
      code: '23514',
    },
  );
});

it('the migration sanitiser keeps the fixed batch-abandoned refusal and still filters everything else', () => {
  const refusal = new EmployeeNumbersBatchAbandonedError();
  expect(sanitizedStepError('employee-numbers', refusal)).toBe(refusal);
  expect(refusal.message).not.toMatch(/josé|ساره|\d/);
  const filtered = sanitizedStepError('employee-numbers', new Error('boom josé'));
  expect(filtered.message).toBe('Migration data step employee-numbers failed (sqlstate=unknown)');
});

it('employee_number_sequences is FORCE RLS: cross-tenant read, insert, update and delete all fail', async () => {
  const [flags] =
    await owner`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'employee_number_sequences'`;
  expect(flags).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true });
  await owner`INSERT INTO employee_number_sequences(company_id,next_number) VALUES (${B.company},5)`;
  const asA = <T>(work: (tx: Tx) => Promise<T>) => app.withTenant(A.company, work);
  expect(
    await asA((tx) => tx.execute(sql`SELECT next_number FROM employee_number_sequences`)),
  ).toHaveLength(0);
  await expect(
    asA((tx) =>
      tx.execute(sql`INSERT INTO employee_number_sequences(company_id) VALUES (${B.company})`),
    ),
  ).rejects.toThrow();
  expect(
    await asA((tx) =>
      tx.execute(
        sql`UPDATE employee_number_sequences SET next_number = 9 WHERE company_id = ${B.company} RETURNING company_id`,
      ),
    ),
  ).toHaveLength(0);
  await expect(
    asA((tx) => tx.execute(sql`DELETE FROM employee_number_sequences`)),
  ).rejects.toThrow();
  await expect(
    asA((tx) =>
      tx.execute(
        sql`UPDATE employee_number_sequences SET company_id = ${A.company} WHERE company_id = ${B.company}`,
      ),
    ),
  ).rejects.toThrow();
  expect(await counter(B)).toBe(5);
});

it('8c-11 keeps employee_number NOT NULL and refuses a NULL insert', async () => {
  const [column] = await owner<{ attnotnull: boolean }[]>`
    SELECT a.attnotnull FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    WHERE c.relname = 'employees' AND a.attname = 'employee_number' AND NOT a.attisdropped`;
  const [check] = await owner<{ convalidated: boolean }[]>`
    SELECT convalidated FROM pg_constraint WHERE conname = 'employees_employee_number_present'`;
  expect(column?.attnotnull).toBe(true);
  expect(check?.convalidated).toBe(true);
  await expect(
    owner`INSERT INTO employees(company_id,id,business_id,primary_branch_id,name_en,name_en_key,role_code,hire_date,employee_number)
      VALUES (${A.company},${systemUuidV7().newId()},${A.business},${A.branch},'Null number',${employeeNameMatchKey('Null number')},'staff','2026-01-01',NULL)`,
  ).rejects.toMatchObject({ code: '23502' });
});

it('8c-11 numbers pre-migration NULL rows in hire order without moving a hand number or lowering the counter', async () => {
  await suspendEmployeeNumberContract(owner);
  await owner`INSERT INTO employee_number_sequences(company_id,next_number) VALUES (${A.company},40)`;
  await insert(A, { name: 'Hand', hire: '2020-01-01', number: 50 });
  await insert(A, { name: 'Second', hire: '2025-01-01', created: '2026-02-01T00:00:00Z' });
  await insert(A, {
    name: 'First',
    hire: '2025-01-01',
    created: '2026-01-01T00:00:00Z',
    deleted: true,
  });
  await insert(A, { name: 'Earlier', hire: '2024-06-01' });
  const counts = await assignEmployeeNumbers(owner, app);
  expect(counts).toMatchObject({ assigned: 3 });
  expect(await numbers(A)).toEqual({ Hand: 50, Earlier: 40, First: 41, Second: 42 });
  expect(await counter(A)).toBe(43);
});

it('the sequence checks reject a counter out of range and a half-set start', async () => {
  await expect(
    owner`INSERT INTO employee_number_sequences(company_id,next_number) VALUES (${A.company},0)`,
  ).rejects.toMatchObject({ code: '23514' });
  await expect(
    owner`INSERT INTO employee_number_sequences(company_id,next_number) VALUES (${A.company},1000001)`,
  ).rejects.toMatchObject({ code: '23514' });
  await expect(
    owner`INSERT INTO employee_number_sequences(company_id,start_number) VALUES (${A.company},1000)`,
  ).rejects.toMatchObject({ code: '23514' });
});
