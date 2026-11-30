import { EMPLOYEE_NUMBER_MAX, nextEmployeeNumberCounter } from '@pospay/domain';
import { systemUuidV7 } from '@pospay/ids';
import { sql, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { createDatabase, type Database } from '../src/client.ts';
import {
  assignEmployeeNumberBatch,
  EmployeeNumberExhaustedError,
  lockEmployeeNumberCounter,
} from '../src/employee-number-allocator.ts';
import { PROVISIONAL_PLAN_ID } from '../src/seed.ts';
import type { Tx } from '../src/with-tenant.ts';
import { seedTwoTenants, USER } from '../test/tenancy-fixtures.ts';
import { createTestDatabase, type TestDatabase } from '../test/test-database.ts';

const dialect = new PgDialect();

/** Measured samples per implementation. The brief asks for at least 20; 25 keeps the p95 meaningful. */
const SAMPLES = 25;
/** Unmeasured warmup rounds per implementation, so no measured round is the cold one. */
const WARMUPS = 3;
/** Rows per seeding statement; a big fixture is written in chunks so no statement hits the lane timeout. */
const SEED_CHUNK_ROWS = 5000;

/** A run of occupied employee numbers, inclusive on both ends, optionally with a step. */
interface NumberRange {
  readonly from: number;
  readonly to: number;
  readonly step?: number;
  readonly deleted?: true;
}

/** The ids of the company a case runs in; one company per case, so no fixture row is ever deleted. */
interface CompanyIds {
  readonly company: string;
  readonly business: string;
  readonly branch: string;
}

/** One comparison case: the occupied shape, the counter it starts from and the requested batch. */
interface BenchCase extends CompanyIds {
  readonly name: string;
  readonly counter: number;
  readonly occupied: readonly NumberRange[];
  readonly batch: number;
  /** What both implementations must do with this case. */
  readonly outcome: 'allocated' | 'exhausted';
}

/** A case as it is written down: the name, the counter, the occupied shape, the batch, the outcome. */
type CaseSpec = readonly [
  name: string,
  counter: number,
  occupied: readonly NumberRange[],
  batch: number,
  outcome: 'allocated' | 'exhausted',
];

/** The ids of the company a case runs in, derived from the case index. */
function caseIds(index: number): CompanyIds {
  const suffix = index.toString(16).padStart(2, '0');
  return {
    company: `01920000-0000-7000-8000-00000000c0${suffix}`,
    business: `01920000-0000-7000-8000-00000000c1${suffix}`,
    branch: `01920000-0000-7000-8000-00000000c2${suffix}`,
  };
}

const DENSE_5K: readonly NumberRange[] = [{ from: 1, to: 5000 }];
const DENSE_20K: readonly NumberRange[] = [{ from: 1, to: 20_000 }];
const SPARSE_TAIL: readonly NumberRange[] = [
  { from: 1, to: 60 },
  { from: 600_000, to: 999_000, step: 1000 },
];

/** Builds a case and gives it the company ids of its position. */
function toCase([name, counter, occupied, batch, outcome]: CaseSpec, index: number): BenchCase {
  return { name, counter, occupied, batch, outcome, ...caseIds(index) };
}

// The fixtures are benchmark assumptions, not production telemetry: the shapes below are the ones
// the issue asks for (a dense occupied prefix, a sparse high tail and the top of the range).
const CASE_SPECS: readonly CaseSpec[] = [
  ['dense-prefix-small-batch', 1, DENSE_5K, 1, 'allocated'],
  ['dense-prefix-import-batch', 1, DENSE_5K, 500, 'allocated'],
  ['dense-prefix-large-batch', 1, DENSE_20K, 500, 'allocated'],
  ['sparse-high-tail-small-batch', 1, SPARSE_TAIL, 1, 'allocated'],
  ['sparse-high-tail-import-batch', 1, SPARSE_TAIL, 500, 'allocated'],
  ['range-top-exact', 999_998, [], 2, 'allocated'],
  [
    'range-top-exhausted',
    999_998,
    [
      { from: 999_997, to: 999_997 },
      { from: 999_999, to: 999_999, deleted: true },
    ],
    2,
    'exhausted',
  ],
  ['range-past-top', 1_000_000, [], 1, 'exhausted'],
];

const CASES: readonly BenchCase[] = CASE_SPECS.map(toCase);

let testDb: TestDatabase;
let owner: postgres.Sql;
let app: Database;

beforeAll(async () => {
  testDb = await createTestDatabase();
  await seedTwoTenants(testDb.ownerUrl);
  owner = postgres(testDb.ownerUrl, { max: 1, onnotice: () => undefined });
  app = createDatabase({ url: testDb.appUrl, ids: systemUuidV7(), maxConnections: 1 });
  for (const benchCase of CASES) await seedCase(benchCase);
  // The planner sees fresh statistics before the first measured round, so no case is measured
  // against a plan that the autovacuum of the freshly written fixture is still changing.
  await owner`ANALYZE employees`;
  await owner`ANALYZE employee_number_sequences`;
});

afterAll(async () => {
  await app?.close();
  await owner?.end();
  await testDb?.drop();
});

/** How many employee numbers a case occupies. */
function occupiedCount(benchCase: BenchCase): number {
  return benchCase.occupied.reduce((total, range) => {
    const step = range.step ?? 1;
    return total + Math.floor((range.to - range.from) / step) + 1;
  }, 0);
}

/** Writes the occupied rows of a case and its company; it never runs inside a timed window. */
async function seedCase(benchCase: BenchCase): Promise<void> {
  await owner`INSERT INTO companies (id, name_en, owner_user_id, plan_id)
    VALUES (${benchCase.company}, ${benchCase.name}, ${USER}, ${PROVISIONAL_PLAN_ID})`;
  await owner`INSERT INTO businesses (id, company_id, vertical_type, name_en)
    VALUES (${benchCase.business}, ${benchCase.company}, 'salon', ${benchCase.name})`;
  await owner`INSERT INTO branches (id, company_id, business_id, name_en)
    VALUES (${benchCase.branch}, ${benchCase.company}, ${benchCase.business}, ${benchCase.name})`;
  for (const range of benchCase.occupied) {
    const step = range.step ?? 1;
    const chunk = SEED_CHUNK_ROWS * step;
    for (let from = range.from; from <= range.to; from += chunk) {
      const to = Math.min(range.to, from + chunk - step);
      await owner`INSERT INTO employees (
        company_id, id, business_id, primary_branch_id, name_en, name_en_key, role_code, hire_date,
        employee_number, deleted_at)
      SELECT ${benchCase.company}, gen_random_uuid(), ${benchCase.business}, ${benchCase.branch},
        'Bench ' || n, 'bench-' || n, 'staff', '2020-01-01', n,
        CASE WHEN ${range.deleted === true} THEN '2026-01-01T00:00:00Z'::timestamptz END
      FROM generate_series(${from}::int, ${to}::int, ${step}::int) AS n`;
    }
  }
}

/** Puts the counter back to the start of the case; it runs outside the timed window. */
async function setCounter(companyId: string, next: number): Promise<void> {
  await owner`INSERT INTO employee_number_sequences (company_id, next_number)
    VALUES (${companyId}, ${next})
    ON CONFLICT (company_id) DO UPDATE SET next_number = ${next}, updated_at = now()`;
}

/** Reads the stored counter; it runs outside the timed window. */
async function readCounter(companyId: string): Promise<number | undefined> {
  const [row] = await owner<{ next_number: number }[]>`
    SELECT next_number FROM employee_number_sequences WHERE company_id = ${companyId}`;
  return row?.next_number;
}

/** The counter lock statement of the allocator; the lock-hold proxy starts when it is acknowledged. */
function isLockStatement(query: SQL): boolean {
  const text = dialect.sqlToQuery(query).sql;
  return text.includes('employee_number_sequences') && text.includes('FOR UPDATE');
}

/** What one measured run recorded. */
interface Measurement {
  /** Client elapsed time of the whole tenant transaction. */
  elapsedMs: number;
  /** Lock-hold proxy: the acknowledged counter lock until the acknowledged COMMIT or ROLLBACK. */
  lockHoldMs: number;
  /** Statements issued inside the tenant transaction, each one a round trip. */
  statements: number;
  /** Result rows the client received for those statements. */
  rows: number;
  /** What the run produced. */
  outcome: 'allocated' | 'exhausted';
  /** The allocated numbers, empty when the range was exhausted. */
  numbers: readonly number[];
  /** When the counter lock was acknowledged, in milliseconds. */
  lockAt: number | undefined;
}

/** Wraps the tenant transaction so every statement is counted and the lock moment is kept. */
function instrument(tx: Tx, trace: Measurement): Tx {
  return new Proxy(tx, {
    get(target, property) {
      if (property === 'execute') {
        const execute = target.execute.bind(target) as unknown as (
          query: SQL,
        ) => Promise<unknown[]>;
        return async (query: SQL) => {
          trace.statements += 1;
          const result = await execute(query);
          trace.rows += result.length;
          if (trace.lockAt === undefined && isLockStatement(query))
            trace.lockAt = performance.now();
          return result;
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as Tx;
}

/** The benchmark-only alternative: one set-based gap query instead of the paged reads. */
function gapStatement(companyId: string, counter: number, count: number): SQL {
  return sql`
    WITH occupied AS (
      SELECT e.employee_number AS n FROM employees e
      WHERE e.company_id = ${companyId} AND e.employee_number >= ${counter}
    ),
    runs AS (
      SELECT COALESCE(lag(n) OVER (ORDER BY n), ${counter} - 1) + 1 AS lo, n - 1 AS hi FROM occupied
    ),
    free_runs AS (
      SELECT lo, hi FROM runs WHERE hi >= lo
      UNION ALL
      SELECT COALESCE((SELECT max(n) FROM occupied), ${counter} - 1) + 1, ${EMPLOYEE_NUMBER_MAX}
      WHERE COALESCE((SELECT max(n) FROM occupied), ${counter} - 1) + 1 <= ${EMPLOYEE_NUMBER_MAX}
    ),
    sized AS (
      SELECT lo, hi, hi - lo + 1 AS len,
        sum(hi - lo + 1) OVER (ORDER BY lo ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
          - (hi - lo + 1) AS before FROM free_runs
    ),
    picked AS (
      SELECT lo, LEAST(len, ${count} - before) AS take FROM sized WHERE before < ${count}
    )
    SELECT g.n FROM picked
    CROSS JOIN LATERAL generate_series(lo::int, (lo + take - 1)::int) AS g(n) ORDER BY g.n`;
}

/**
 * The candidate allocator. Same role, same transaction, same counter lock and the same
 * next-counter rule as the shipped allocator; only the way the free numbers are found differs.
 */
async function allocateByGapQuery(
  tx: Tx,
  companyId: string,
  count: number,
): Promise<readonly number[]> {
  if (count === 0) return [];
  const counter = await lockEmployeeNumberCounter(tx, companyId);
  const rows = await tx.execute<{ n: number }>(gapStatement(companyId, counter, count));
  const numbers = rows.map((row) => Number(row.n));
  if (numbers.length < count) throw new EmployeeNumberExhaustedError();
  const last = numbers.at(-1);
  if (last === undefined) throw new Error('the gap query returned no number');
  const nextCounter = nextEmployeeNumberCounter(last);
  await tx.execute(sql`
    UPDATE employee_number_sequences
    SET next_number = GREATEST(next_number, ${nextCounter}), updated_at = now()
    WHERE company_id = ${companyId}`);
  return numbers;
}

/** Runs one implementation in the tenant transaction and measures it. */
async function measure(
  companyId: string,
  run: (tx: Tx) => Promise<readonly number[]>,
): Promise<Measurement> {
  const measured: Measurement = {
    elapsedMs: 0,
    lockHoldMs: 0,
    statements: 0,
    rows: 0,
    outcome: 'allocated',
    numbers: [],
    lockAt: undefined,
  };
  const started = performance.now();
  try {
    measured.numbers = await app.withTenant(companyId, (tx) => run(instrument(tx, measured)));
  } catch (error) {
    if (!(error instanceof EmployeeNumberExhaustedError)) throw error;
    measured.outcome = 'exhausted';
  }
  const settled = performance.now();
  measured.elapsedMs = settled - started;
  if (measured.lockAt === undefined) throw new Error('counter lock was not measured');
  measured.lockHoldMs = settled - measured.lockAt;
  return measured;
}

/** One measured run, after the case counter is put back; the reset is outside the timed window. */
async function sample(
  companyId: string,
  run: (tx: Tx) => Promise<readonly number[]>,
  counter: number,
): Promise<Measurement> {
  await setCounter(companyId, counter);
  return measure(companyId, run);
}

/** A quantile of a sample set, on the nearest-rank rule. */
function quantile(values: readonly number[], fraction: number): number {
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index] ?? 0;
}

/** The summary of one implementation over its samples. */
interface Summary {
  readonly statements: number;
  readonly rows: number;
  readonly medianMs: number;
  readonly p95Ms: number;
  readonly medianLockMs: number;
  readonly p95LockMs: number;
}

/** Rounds to three decimals so the log stays readable. */
function round(value: number): number {
  return Number(value.toFixed(3));
}

/** Summarises the samples of one implementation. */
function summarize(samples: readonly Measurement[]): Summary {
  const first = samples[0];
  return {
    statements: first?.statements ?? 0,
    rows: first?.rows ?? 0,
    medianMs: round(
      quantile(
        samples.map((entry) => entry.elapsedMs),
        0.5,
      ),
    ),
    p95Ms: round(
      quantile(
        samples.map((entry) => entry.elapsedMs),
        0.95,
      ),
    ),
    medianLockMs: round(
      quantile(
        samples.map((entry) => entry.lockHoldMs),
        0.5,
      ),
    ),
    p95LockMs: round(
      quantile(
        samples.map((entry) => entry.lockHoldMs),
        0.95,
      ),
    ),
  };
}

/** The candidate-to-old ratio of one metric. */
function ratio(oldValue: number, candidateValue: number): number {
  return oldValue === 0 ? 0 : round(candidateValue / oldValue);
}

/** The result of one case, as logged and written into the benchmark note. */
interface CaseResult {
  readonly name: string;
  readonly counter: number;
  readonly occupied: number;
  readonly batch: number;
  readonly outcome: string;
  readonly old: Summary;
  readonly candidate: Summary;
  readonly medianRatio: number;
  readonly p95Ratio: number;
}

/** The two implementations under comparison, bound to the case's company and batch. */
function runsFor(benchCase: BenchCase): {
  old: (tx: Tx) => Promise<readonly number[]>;
  candidate: (tx: Tx) => Promise<readonly number[]>;
} {
  return {
    old: (tx: Tx) => assignEmployeeNumberBatch(tx, benchCase.company, benchCase.batch),
    candidate: (tx: Tx) => allocateByGapQuery(tx, benchCase.company, benchCase.batch),
  };
}

/** Measures one case: warmups, then paired samples with the order alternating every round. */
async function runCase(benchCase: BenchCase): Promise<CaseResult> {
  const { old: oldRun, candidate: candidateRun } = runsFor(benchCase);
  for (let round = 0; round < WARMUPS; round++) {
    await sample(benchCase.company, oldRun, benchCase.counter);
    await sample(benchCase.company, candidateRun, benchCase.counter);
  }
  const oldSamples: Measurement[] = [];
  const candidateSamples: Measurement[] = [];
  for (let round = 0; round < SAMPLES; round++) {
    const oldFirst = round % 2 === 0;
    const first = await sample(
      benchCase.company,
      oldFirst ? oldRun : candidateRun,
      benchCase.counter,
    );
    const second = await sample(
      benchCase.company,
      oldFirst ? candidateRun : oldRun,
      benchCase.counter,
    );
    expect(first.outcome).toBe(second.outcome);
    expect(first.numbers).toEqual(second.numbers);
    if (oldFirst) {
      oldSamples.push(first);
      candidateSamples.push(second);
    } else {
      candidateSamples.push(first);
      oldSamples.push(second);
    }
  }
  const old = summarize(oldSamples);
  const candidate = summarize(candidateSamples);
  return {
    name: benchCase.name,
    counter: benchCase.counter,
    occupied: occupiedCount(benchCase),
    batch: benchCase.batch,
    outcome: oldSamples[0]?.outcome ?? 'allocated',
    old,
    candidate,
    medianRatio: ratio(old.medianMs, candidate.medianMs),
    p95Ratio: ratio(old.p95Ms, candidate.p95Ms),
  };
}

/** The environment the numbers were measured in. */
async function environment(): Promise<{ node: string; postgres: string }> {
  const [row] = await owner<{ version: string }[]>`SELECT version() AS version`;
  const postgres = row?.version.split(' ').slice(0, 2).join(' ') ?? 'unknown';
  return { node: process.version, postgres };
}

it('gives both implementations the same numbers, the same counter and the same exhaustion', async () => {
  for (const benchCase of CASES) {
    const { old: oldRun, candidate: candidateRun } = runsFor(benchCase);
    await setCounter(benchCase.company, benchCase.counter);
    const oldOutcome = await measure(benchCase.company, oldRun);
    const oldCounter = await readCounter(benchCase.company);
    await setCounter(benchCase.company, benchCase.counter);
    const candidateOutcome = await measure(benchCase.company, candidateRun);
    const candidateCounter = await readCounter(benchCase.company);
    expect(oldOutcome.outcome).toBe(benchCase.outcome);
    expect(candidateOutcome.outcome).toBe(oldOutcome.outcome);
    expect(candidateOutcome.numbers).toEqual(oldOutcome.numbers);
    expect(candidateCounter).toBe(oldCounter);
    if (oldOutcome.outcome === 'exhausted') {
      expect(oldCounter).toBe(benchCase.counter);
      expect(candidateCounter).toBe(benchCase.counter);
    }
  }
});

for (const benchCase of CASES) {
  it(`measures ${benchCase.name}`, async () => {
    const result = await runCase(benchCase);
    console.info(
      'EMPLOYEE_NUMBER_ALLOCATION_BENCH',
      JSON.stringify({ ...result, environment: await environment() }),
    );
    expect(result.outcome).toBe(benchCase.outcome);
  });
}
