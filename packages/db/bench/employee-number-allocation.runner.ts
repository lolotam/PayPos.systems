import { EMPLOYEE_NUMBER_MAX, nextEmployeeNumberCounter } from '@pospay/domain';
import { sql, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import type { Database } from '../src/client.ts';
import {
  EmployeeNumberExhaustedError,
  lockEmployeeNumberCounter,
} from '../src/employee-number-allocator.ts';
import type { Tx } from '../src/with-tenant.ts';

const dialect = new PgDialect();

/** The counter lock statement of the allocator; the lock-hold proxy starts when it is acknowledged. */
function isLockStatement(query: SQL): boolean {
  const text = dialect.sqlToQuery(query).sql;
  return text.includes('employee_number_sequences') && text.includes('FOR UPDATE');
}

/** What one measured run recorded. */
export interface Measurement {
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
export async function allocateByGapQuery(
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
export async function measure(
  app: Database,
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
