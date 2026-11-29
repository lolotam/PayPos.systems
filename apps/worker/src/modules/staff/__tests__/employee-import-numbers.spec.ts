import {
  assignEmployeeNumber,
  assignEmployeeNumberBatch,
  EmployeeNumberExhaustedError,
  type TenantWrappers,
  type Tx,
} from '@pospay/db';
import { sql, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { TENANT } from '../../../../../../packages/db/test/tenancy-fixtures.ts';
import { employeeImportFixture, type EmployeeImportFixture } from './employee-import.fixture.ts';
import { employeeImportTransactions } from '../persistence/employee-import.transactions.ts';
import { CommitEmployeeImport } from '../use-cases/commit-employee-import/commit-employee-import.ts';

let f: EmployeeImportFixture;
beforeAll(async () => {
  f = await employeeImportFixture();
});
afterAll(async () => {
  await f?.close();
});

/** الشركة التانية: فاضية، فمفيش أرقام مشغولة تكسر الجولة الحرة الطويلة. */
const EMPTY = TENANT.B;

/** عدد الأرقام في الجولة الحرة الطويلة: أكبر من حد النشر (push) في V8 (نحو 125 ألف معامل). */
const BEYOND_SPREAD_CAP = 200_000;

/** العدّاد بتاع الجولة الحرة الطويلة: فوق الأرقام المشغولة اللي بتزرعها حالة تانية. */
const FREE_RUN_START = 1000;

async function setCounterOf(companyId: string, next: number) {
  await f.owner`INSERT INTO employee_number_sequences (company_id, next_number)
    VALUES (${companyId}, ${next})
    ON CONFLICT (company_id) DO UPDATE SET next_number = ${next}, updated_at = now()`;
}

async function readCounterOf(companyId: string) {
  const [row] = await f.owner<{ next_number: number }[]>`
    SELECT next_number FROM employee_number_sequences WHERE company_id=${companyId}`;
  return Number(row?.next_number);
}

async function setCounter(next: number) {
  await f.owner`INSERT INTO employee_number_sequences (company_id, next_number)
    VALUES (${f.company}, ${next})
    ON CONFLICT (company_id) DO UPDATE SET next_number = ${next}, updated_at = now()`;
}

async function readCounter() {
  const [row] = await f.owner<{ next_number: number }[]>`
    SELECT next_number FROM employee_number_sequences WHERE company_id=${f.company}`;
  return Number(row?.next_number);
}

async function numbersNamed(name: string) {
  const rows = await f.owner<{ employee_number: number }[]>`
    SELECT employee_number FROM employees WHERE company_id=${f.company} AND name_en=${name}
    ORDER BY employee_number`;
  return rows.map((row) => Number(row.employee_number));
}

/** تتبع جمل SQL المنفّذة في معاملة الاستيراد. */
interface SqlTrace {
  /** نص كل جملة، بالترتيب. */
  readonly queries: readonly string[];
  /** عدد صفوف الأرقام المشغولة اللي اتقرت فعلاً. */
  readonly occupiedRows: number;
}

/** جملة قراءة الأرقام المشغولة: هي اللي بتقرأ الذيل، فعدد صفوفها هو الضمان الحقيقي. */
function isOccupiedRead(query: string): boolean {
  return query.includes('SELECT employee_number FROM employees');
}

/**
 * ينفّذ استيراداً ويسجّل جمل SQL وعدد صفوف الأرقام المشغولة اللي اتقرت: الضمان الحقيقي مش عدد الجمل،
 * لكنه عدد الصفوف اللي اتجابت عن سؤال «كم رقم مشغول؟».
 *
 * @param rowCount عدد صفوف الاستيراد
 * @param label اسم كل الصفوف المستوردة
 * @returns التتبع
 */
async function traceImport(rowCount: number, label: string): Promise<SqlTrace> {
  const dialect = new PgDialect();
  const queries: string[] = [];
  let occupiedRows = 0;
  const spiedDb: Pick<TenantWrappers, 'withTenant'> = {
    withTenant: (companyId, work, options) =>
      f.db.withTenant(
        companyId,
        (tx) => {
          const execute = tx.execute.bind(tx);
          const spiedTx = new Proxy(tx, {
            get(target, prop, receiver) {
              if (prop === 'execute') {
                return async (query: SQL) => {
                  const text = dialect.sqlToQuery(query).sql;
                  queries.push(text);
                  const result = await execute(query);
                  if (isOccupiedRead(text)) occupiedRows += result.length;
                  return result;
                };
              }
              return Reflect.get(target, prop, receiver);
            },
          }) as Tx;
          return work(spiedTx);
        },
        options,
      ),
  };
  const worker = new CommitEmployeeImport(employeeImportTransactions(spiedDb, f.ids), f.ids, {
    now: () => f.clock.value,
  });
  const id = await f.requested(label, { count: rowCount });
  await worker.execute(f.company, id);
  return { queries, occupiedRows };
}

it('EN-13 numbers three imported rows in file order, skips a hand-typed number, and advances the counter', async () => {
  await setCounter(10);
  await f.owner`INSERT INTO employees (
      company_id, id, business_id, primary_branch_id, name_en, name_en_key, role_code, hire_date,
      employee_number)
    VALUES (${f.company}, ${f.ids.newId()}, ${f.business}, ${f.branch},
      'Held 11', 'held-11', 'staff', '2020-01-01', 11)`;
  const id = await f.requested('ignored', { names: ['Zed', 'Amy', 'Moe'] });
  await f.worker.execute(f.company, id);
  expect(await numbersNamed('Zed')).toEqual([10]);
  expect(await numbersNamed('Amy')).toEqual([12]);
  expect(await numbersNamed('Moe')).toEqual([13]);
  expect(await readCounter()).toBe(14);
  const [audit] = await f.owner<{ after: { employee_number: number } }[]>`
    SELECT after FROM audit_log WHERE company_id=${f.company} AND action='imported' AND after->>'name_en'='Zed'`;
  expect(audit?.after.employee_number).toBe(10);
});

it('an import that exhausts the range rolls back and records IMPORT_COMMIT_FAILED', async () => {
  await setCounter(999_998);
  const before = await readCounter();
  const id = await f.requested('ignored', { names: ['Exhaust A', 'Exhaust B', 'Exhaust C'] });
  await f.worker.execute(f.company, id);
  const [status] =
    await f.owner`SELECT status, error_code, created_count FROM import_previews WHERE id=${id}`;
  expect(status).toMatchObject({
    status: 'failed',
    error_code: 'IMPORT_COMMIT_FAILED',
    created_count: 0,
  });
  expect(await numbersNamed('Exhaust A')).toEqual([]);
  expect(await numbersNamed('Exhaust B')).toEqual([]);
  expect(await numbersNamed('Exhaust C')).toEqual([]);
  expect(await readCounter()).toBe(before);
  expect(
    await f.owner`SELECT id FROM audit_log WHERE company_id=${f.company} AND after->>'name_en'='Exhaust A'`,
  ).toHaveLength(0);
  expect(
    await f.owner`SELECT id FROM outbox WHERE company_id=${f.company} AND payload->>'name_en'='Exhaust A'`,
  ).toHaveLength(0);
});

it('two imports serialise on the counter and do not repeat a number', async () => {
  await setCounter(8000);
  const first = await f.requested('Import one');
  const second = await f.requested('Import two');
  await Promise.all([f.worker.execute(f.company, first), f.worker.execute(f.company, second)]);
  const numbers = [...(await numbersNamed('Import one')), ...(await numbersNamed('Import two'))];
  expect(numbers.sort((left, right) => left - right)).toEqual([8000, 8001]);
  expect(await readCounter()).toBe(8002);
});

it('an import and a create-employee assignment serialise on the counter', async () => {
  await setCounter(7000);
  const id = await f.requested('Race import', { count: 3 });
  const created = f.db.withTenant(f.company, async (tx) => {
    const employeeNumber = await assignEmployeeNumber(tx, f.company);
    await tx.execute(sql`INSERT INTO employees (
        company_id, id, business_id, primary_branch_id, name_en, name_en_key, role_code, hire_date,
        employee_number)
      VALUES (${f.company}, ${f.ids.newId()}, ${f.business}, ${f.branch},
        'Race created', 'race-created', 'staff', '2026-01-01', ${employeeNumber})`);
    return employeeNumber;
  });
  await Promise.all([f.worker.execute(f.company, id), created]);
  const numbers = [...(await numbersNamed('Race import')), ...(await numbersNamed('Race created'))];
  expect(numbers.sort((left, right) => left - right)).toEqual([7000, 7001, 7002, 7003]);
  expect(await readCounter()).toBe(7004);
});

it('allocates a multi-row import with O(1) counter and used-number SQL statements', async () => {
  await setCounter(20_000);
  const small = await traceImport(2, 'SqlCount small');
  await setCounter(21_000);
  const batch = await traceImport(25, 'SqlCount 25');

  // الضمان: عدد الجمل مش تابع لعدد الموظفين، وعدد قراءات الأرقام المشغولة تابع لصفحات الأرقام
  // المشغولة نفسها، مش لحجم الشركة.
  expect(batch.queries).toHaveLength(small.queries.length);
  const counterQueries = batch.queries.filter((q) => q.includes('employee_number_sequences'));
  const occupiedReads = batch.queries.filter(isOccupiedRead);
  expect(counterQueries).toHaveLength(3);
  expect(occupiedReads).toHaveLength(1);
  expect(await numbersNamed('SqlCount 25')).toEqual(
    Array.from({ length: 25 }, (_, i) => 21_000 + i),
  );
  expect(await readCounter()).toBe(21_025);
});

it('reads one bounded page of occupied numbers instead of the whole far-higher tail', async () => {
  await setCounter(30_000);
  await f.owner`INSERT INTO employees (
      company_id, id, business_id, primary_branch_id, name_en, name_en_key, role_code, hire_date,
      employee_number)
    SELECT ${f.company}, gen_random_uuid(), ${f.business}, ${f.branch},
      'Tail ' || g, 'tail-' || g, 'staff', '2020-01-01', 500000 + g
    FROM generate_series(0, 1999) AS g`;
  const trace = await traceImport(2, 'Tail import');

  // الذيل 2000 رقم بعيد فوق العدّاد: الدفعة محتاجة رقمين، فالقراءة لازم تتوقف عند صفحة واحدة.
  expect(trace.queries.filter(isOccupiedRead)).toHaveLength(1);
  expect(trace.occupiedRows).toBeGreaterThan(0);
  expect(trace.occupiedRows).toBeLessThanOrEqual(256);
  expect(await numbersNamed('Tail import')).toEqual([30_000, 30_001]);
  expect(await readCounter()).toBe(30_002);
});

it('reads a dense multi-page tail once per page and allocates after it', async () => {
  await setCounter(600_000);
  await f.owner`INSERT INTO employees (
      company_id, id, business_id, primary_branch_id, name_en, name_en_key, role_code, hire_date,
      employee_number)
    SELECT ${f.company}, gen_random_uuid(), ${f.business}, ${f.branch},
      'Dense ' || g, 'dense-' || g, 'staff', '2020-01-01', 600000 + g
    FROM generate_series(0, 2999) AS g`;
  const trace = await traceImport(2, 'Dense import');

  // الذيل 3000 رقم متلاصق: 12 صفحة (11 كاملة وواحدة ناقصة). كل صفحة تُقرأ مرة واحدة، والصفوف
  // المقطوعة ما بتتقراش تاني، والأرقام المسنَدة بعد الذيل.
  expect(trace.queries.filter(isOccupiedRead)).toHaveLength(12);
  expect(trace.occupiedRows).toBe(3000);
  expect(await numbersNamed('Dense import')).toEqual([603_000, 603_001]);
  expect(await readCounter()).toBe(603_002);
});

it('succeeds at the exact 999999 boundary and rolls back when a gap pushes the batch past 999999', async () => {
  await setCounter(999_998);
  const exactId = await f.requested('Exact', { names: ['Exact A', 'Exact B'] });
  await f.worker.execute(f.company, exactId);
  expect(await numbersNamed('Exact A')).toEqual([999_998]);
  expect(await numbersNamed('Exact B')).toEqual([999_999]);
  expect(await readCounter()).toBe(1_000_000);

  await setCounter(999_997);
  const before = await readCounter();
  const failId = await f.requested('BoundaryFail', { names: ['Gap A', 'Gap B', 'Gap C'] });
  await f.worker.execute(f.company, failId);
  const [status] =
    await f.owner`SELECT status, error_code, created_count FROM import_previews WHERE id=${failId}`;
  expect(status).toMatchObject({
    status: 'failed',
    error_code: 'IMPORT_COMMIT_FAILED',
    created_count: 0,
  });
  expect(await numbersNamed('Gap A')).toEqual([]);
  expect(await readCounter()).toBe(before);
});

it('allocates a free run longer than the V8 spread cap in one batch', async () => {
  // العدّاد فوق الأرقام المشغولة اللي حالة تانية بتزرعها، فالجولة الحرة الطويلة نفس الأرقام
  // سواء الحالة دي اتنفذت قبل ولا بعد: النتيجة مش متعلقة بترتيب الحالات.
  await setCounterOf(EMPTY.company, FREE_RUN_START);
  const allocated = await f.db.withTenant(EMPTY.company, (tx) =>
    assignEmployeeNumberBatch(tx, EMPTY.company, BEYOND_SPREAD_CAP),
  );
  expect(allocated).toHaveLength(BEYOND_SPREAD_CAP);
  expect(allocated[0]).toBe(FREE_RUN_START);
  expect(allocated[BEYOND_SPREAD_CAP - 1]).toBe(FREE_RUN_START + BEYOND_SPREAD_CAP - 1);
  expect(await readCounterOf(EMPTY.company)).toBe(FREE_RUN_START + BEYOND_SPREAD_CAP);
});

it('allocates nothing and leaves the counter alone for a zero count', async () => {
  await setCounterOf(EMPTY.company, 5);
  const empty = await f.db.withTenant(EMPTY.company, (tx) =>
    assignEmployeeNumberBatch(tx, EMPTY.company, 0),
  );
  expect(empty).toEqual([]);
  expect(await readCounterOf(EMPTY.company)).toBe(5);
});

it.each([-1, 1.5])('refuses a count of %s without reading the counter', async (count) => {
  await setCounterOf(EMPTY.company, 5);
  await expect(
    f.db.withTenant(EMPTY.company, (tx) => assignEmployeeNumberBatch(tx, EMPTY.company, count)),
  ).rejects.toThrow(RangeError);
  expect(await readCounterOf(EMPTY.company)).toBe(5);
});

it('refuses a batch that runs past 999999 and leaves the counter where it was', async () => {
  await setCounterOf(EMPTY.company, 999_999);
  await expect(
    f.db.withTenant(EMPTY.company, (tx) => assignEmployeeNumberBatch(tx, EMPTY.company, 2)),
  ).rejects.toBeInstanceOf(EmployeeNumberExhaustedError);
  expect(await readCounterOf(EMPTY.company)).toBe(999_999);
});

it('reads past a full page of occupied numbers and allocates after them', async () => {
  await f.owner`INSERT INTO employees (
      company_id, id, business_id, primary_branch_id, name_en, name_en_key, role_code, hire_date,
      employee_number)
    SELECT ${EMPTY.company}, gen_random_uuid(), ${EMPTY.business}, ${EMPTY.branch},
      'Occupied ' || g, 'occupied-' || g, 'staff', '2020-01-01', g
    FROM generate_series(1, 256) AS g`;
  await setCounterOf(EMPTY.company, 1);
  const allocated = await f.db.withTenant(EMPTY.company, (tx) =>
    assignEmployeeNumberBatch(tx, EMPTY.company, 2),
  );
  expect(allocated).toEqual([257, 258]);
  expect(await readCounterOf(EMPTY.company)).toBe(259);
});
