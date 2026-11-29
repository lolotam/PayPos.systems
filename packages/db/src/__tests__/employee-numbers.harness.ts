import { employeeNameMatchKey } from '@pospay/domain';
import { systemUuidV7 } from '@pospay/ids';
import { sql } from 'drizzle-orm';
import postgres from 'postgres';

import { TENANT } from '../../test/tenancy-fixtures.ts';
import type { TestDatabase } from '../../test/test-database.ts';
import type { Database } from '../client.ts';
import type { DataStepApp } from '../data-steps/coverage.ts';
import {
  assignEmployeeNumbers,
  type EmployeeNumbersCounts,
} from '../data-steps/employee-numbers.ts';
import type { TenantOptions, Tx } from '../with-tenant.ts';

const { A } = TENANT;

/** مهلة كل انتظار هنا: الانتظار غير المحدود يسيب جلسة معلّقة أو معاملة مفتوحة. */
const WAIT_TIMEOUT_MS = 5_000;

/** الجدول اللي بتقراه خطوة الترقيم وبتتقفل عليه في نافذة القراءة. */
const EMPLOYEES_TABLE = 'employees';

/** صف موظف في fixture الاختبار: الاسم وتاريخ التعيين وخيارات الرقم. */
export interface EmployeeSeed {
  readonly name: string;
  readonly hire: string;
  readonly created?: string;
  readonly deleted?: boolean;
  readonly number?: number;
}

/** شركة من fixture الاختبار: A أو B. */
export type EmployeeTenant = (typeof TENANT)[keyof typeof TENANT];

/**
 * يضيف موظف بلا رقم وظيفي: شركة العقد بتتخفّى مؤقتاً عشان الصف يدخل، والصفوف الباقية ما بتتأثرش.
 *
 * @param owner اتصال المالك
 * @param tenant الشركة
 * @param seed بيانات الصف
 * @returns معرّف الصف
 */
export async function insertEmployee(
  owner: postgres.Sql,
  tenant: EmployeeTenant,
  seed: EmployeeSeed,
): Promise<string> {
  const id = systemUuidV7().newId();
  if (seed.number === undefined) await suspendEmployeeNumberContract(owner);
  await owner`INSERT INTO employees(company_id,id,business_id,primary_branch_id,name_en,name_en_key,role_code,hire_date,created_at,deleted_at,employee_number)
    VALUES (${tenant.company},${id},${tenant.business},${tenant.branch},${seed.name},${employeeNameMatchKey(seed.name)},'staff',${seed.hire},${seed.created ?? '2026-01-01T00:00:00Z'},${seed.deleted === true ? '2026-09-01T00:00:00Z' : null},${seed.number ?? null})`;
  return id;
}

/**
 * يقرأ أرقام الموظفين في الشركة بالاسم.
 *
 * @param owner اتصال المالك
 * @param tenant الشركة
 * @returns الرقم الوظيفي لكل موظف
 */
export async function employeeNumbers(
  owner: postgres.Sql,
  tenant: EmployeeTenant,
): Promise<Record<string, number | null>> {
  const rows = await owner<{ name_en: string; employee_number: number | null }[]>`
    SELECT name_en, employee_number FROM employees WHERE company_id = ${tenant.company}`;
  return Object.fromEntries(rows.map((row) => [row.name_en, row.employee_number]));
}

/**
 * يقرأ عدّاد الأرقام في الشركة.
 *
 * @param owner اتصال المالك
 * @param tenant الشركة
 * @returns العدّاد المخزّن، أو undefined إذا مفيش صف
 */
export async function sequenceCounter(
  owner: postgres.Sql,
  tenant: EmployeeTenant,
): Promise<number | undefined> {
  const [row] = await owner<{ next_number: number }[]>`
    SELECT next_number FROM employee_number_sequences WHERE company_id = ${tenant.company}`;
  return row?.next_number;
}

/** يشيل شرط «الرقم موجود» وعقد NOT NULL مؤقتاً، عشان صف بلا رقم يدخل. */
export async function suspendEmployeeNumberContract(owner: postgres.Sql): Promise<void> {
  await owner`ALTER TABLE employees DROP CONSTRAINT IF EXISTS employees_employee_number_present`;
  await owner`ALTER TABLE employees ALTER COLUMN employee_number DROP NOT NULL`;
}

/** يرجّع شرط «الرقم موجود» وعقد NOT NULL بعد الاختبار. */
async function restoreEmployeeNumberContract(owner: postgres.Sql): Promise<void> {
  await owner`ALTER TABLE employees DROP CONSTRAINT IF EXISTS employees_employee_number_present`;
  await owner`ALTER TABLE employees ADD CONSTRAINT employees_employee_number_present CHECK (employee_number IS NOT NULL) NOT VALID`;
  await owner`ALTER TABLE employees VALIDATE CONSTRAINT employees_employee_number_present`;
  await owner`ALTER TABLE employees ALTER COLUMN employee_number SET NOT NULL`;
}

/**
 * يصفّر بيانات الـ fixture بتاع خطوة الترقيم بين الاختبارات: العدّاد وحالات الحضور وصفوف الموظفين، ويرجّع
 * شرط «الرقم موجود» اللي الاختبار بيشيله عشان يضيف صف بلا رقم.
 *
 * @param owner اتصال المالك
 */
export async function resetEmployeeNumberFixture(owner: postgres.Sql): Promise<void> {
  await owner`DELETE FROM employee_number_sequences`;
  await owner`DELETE FROM attendance_states`;
  await owner`DELETE FROM employees`;
  await restoreEmployeeNumberContract(owner);
}

/** كل ما الـ harness محتاجه من ملف الاختبار: داتابيز الاختبار والاتصالان. */
export interface EmployeeNumbersHarness {
  readonly testDb: TestDatabase;
  readonly owner: postgres.Sql;
  readonly app: Database;
}

/**
 * ينتظر وعداً بمهلة صريحة: الانتظار غير المحدود يسيب الاختبار معلّقاً على قفل.
 *
 * @param promise الوعد المرجوّ
 * @param what اسم ما ينتظره الاختبار، للرسالة
 * @returns نتيجة الوعد
 */
export async function within<T>(promise: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out: ${what}`)), WAIT_TIMEOUT_MS);
    });
    return await Promise.race([promise, expired]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * يقفل اتصال PostgreSQL بمهلة: `end()` بيستنى الجلسات تخلص، وبلا مهلة ممكن الاختبار يعلق. الإغلاق
 * العنيف بعد ثانية بيمنع جلسة معلّقة من فضل شغالة، والفشل في القفل ما بيكتمش الخطأ الأصلي.
 *
 * @param sql الاتصال المراد قفله
 * @param what اسم ما بيقفل، للرسالة
 */
export async function closeWithTimeout(sql: postgres.Sql, what: string): Promise<void> {
  try {
    await within(sql.end({ timeout: 1 }), what);
  } catch {
    // القفل فشل: الخطأ الأصلي (لو في) هو المهم، وجلسة معلّقة ما بتلغيش نتيجة الاختبار لوحدها.
  }
}

/**
 * ينتظر ثبات الـ backend بتاع التطبيق على قفل: الدليل خاص بالـ backend نفسه مش عدد كل الـ backends
 * المعلّقة في الـ cluster، فمفيش backend تاني يقدر يخدع الاختبار. ويرجّع نصّ الجملة اللي بتستنى القفل،
 * فالمتابع بيعرف الجملة اللي اتقفلت غير لما يشوفها.
 *
 * @param owner اتصال المالك، للقراءة من pg_stat_activity
 * @param pid معرّف العملية في Postgres
 * @returns نصّ الجملة المعلّقة
 */
export async function waitForBlockedBackend(owner: postgres.Sql, pid: number): Promise<string> {
  for (let waits = 0; waits < 200; waits++) {
    const [blocked] = await owner<{ n: number; query: string }[]>`
      SELECT count(*)::int AS n, coalesce(max(query), '') AS query
      FROM pg_stat_activity
      WHERE datname = current_database() AND pid = ${pid} AND wait_event_type = 'Lock'`;
    if ((blocked?.n ?? 0) > 0) return blocked?.query ?? '';
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const waiting = await owner<{ pid: number; state: string; query: string }[]>`
    SELECT pid, state, left(query, 80) AS query FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
  throw new Error(`the backfill never blocked on a lock: ${JSON.stringify(waiting)}`);
}

/**
 * بوابة تفتح معاملة واحدة في كل مرة: الـ backfill بيستنى التصريح، والـ harness بيفتح البوابة بعد ما
 * يتبني حالته، فالمزامنة مضمونة بالأقفال مش بانتظار زمني.
 */
export class TransactionGate {
  private readonly waiting: Array<() => void> = [];
  private open: () => void = () => {};
  private signalled: Promise<void> = new Promise<void>((resolve) => {
    this.open = resolve;
  });
  private released = false;

  /** يسجّل طلب معاملة من الـ backfill ويفتح التصريح ليه. */
  request(): Promise<void> {
    if (this.released) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.waiting.push(resolve);
      this.open();
    });
  }

  /** ينتظر الطلب القادم من الـ backfill ويرجّع دالة تصديره. */
  async take(): Promise<() => void> {
    for (;;) {
      const open = this.waiting.shift();
      if (open !== undefined) return open;
      this.signalled = new Promise<void>((resolve) => {
        this.open = resolve;
      });
      if (this.waiting.length > 0) continue;
      await this.signalled;
    }
  }

  /** يفتح البوابة للكل: المعاملات اللي بعد الجولات الأخيرة ما بتنتظرش تصريح. */
  release(): void {
    this.released = true;
    for (const resolve of this.waiting.splice(0)) resolve();
  }
}

/**
 * ياخد تصريح الجولة الجاية من البوابة بمهلة: لو الـ backfill خلص أو رفض قبل الجولة، ما فيش تصريح
 * هيجيلنا، فبنخرج بدل ما نستنى.
 *
 * @param gate بوابة المعاملات
 * @param settled نتيجة الـ backfill (مش بترفض أبداً)
 * @param what اسم الجولة، للرسالة
 * @returns دالة تصدير التصريح
 */
export async function takeGate(
  gate: TransactionGate,
  settled: Promise<unknown>,
  what: string,
): Promise<() => void> {
  const open = await within(Promise.race([gate.take(), settled.then(() => undefined)]), what);
  if (open === undefined) throw new Error(`the backfill stopped before ${what}`);
  return open;
}

/**
 * يشغّل الـ backfill أمام قفل محتجَز: المعاملة المحتجَزة بتمسك القفل الأول، والبوابة بتتفتح في كل
 * الأحوال والاتنين بيقفلوا قبل نهاية الاختبار، والوعد المرفوض ليه مراقب من أول لحظة.
 *
 * تحرير المعاملة المحتجَزة (وبالتالي الأقفال اللي فيها) مسؤولية الـ harness نفسه: بيحصل بعد ما
 * الـ backfill يتقفل، وكلا المعاملتين بتتسد قبل ما الـ helper يرجع.
 *
 * @param harness داتابيز الاختبار والاتصالان
 * @param hold الشغل جوه المعاملة المحتجَزة
 * @param run الـ backfill المراد تشغيله
 * @param between شغل بين ثبات القفل وفتح البوابة
 * @returns عدّادات الـ backfill
 */
export async function runAgainstHeldLock(
  harness: EmployeeNumbersHarness,
  hold: (tx: postgres.TransactionSql) => Promise<unknown>,
  run: () => Promise<EmployeeNumbersCounts>,
  between?: () => unknown,
): Promise<EmployeeNumbersCounts> {
  const { app, owner, testDb } = harness;
  const locker = postgres(testDb.ownerUrl, { max: 1, onnotice: () => undefined });
  let open!: () => void;
  let held!: () => void;
  const mayFinish = new Promise<void>((resolve) => (open = resolve));
  const hasLock = new Promise<void>((resolve) => (held = resolve));
  const heldTx = locker.begin(async (tx) => {
    await hold(tx).finally(held);
    await mayFinish;
  });
  // المراقب بيتركّب من أول لحظة: وعد مرفوض من غير مراقب بيدي استثناءً غير مراقَب وقت الطلب، وده
  // بيكسر الاختبار كله بدل ما يبقى سبب واضح.
  const heldOutcome = heldTx.then(
    () => ({ ok: true as const }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  const release = async () => {
    open();
    const outcome = await within(heldOutcome, 'held tx');
    if (!outcome.ok) throw outcome.error;
  };
  try {
    await within(hasLock, 'the held lock');
    const [pidRow] = await app.withTenant(A.company, (tx) =>
      tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid()::int AS pid`),
    );
    if (pidRow === undefined) throw new Error('could not read the application backend pid');
    const settled = run().then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    try {
      await waitForBlockedBackend(owner, pidRow.pid);
      if (between !== undefined) await between();
      await release();
      const result = await within(settled, 'the backfill');
      if (!result.ok) throw result.error;
      return result.value;
    } finally {
      try {
        await release();
      } finally {
        await within(settled, 'the backfill to settle');
      }
    }
  } finally {
    try {
      await release();
    } finally {
      await closeWithTimeout(locker, 'the locker');
    }
  }
}

/**
 * يشغّل الـ backfill أمام كاتب منافس بيزاحم أول الدفعة كل جولة: الكاتب بيمسك قفل أول الدفعة قبل ما
 * الدفعة تبدأ، فالدفعة تتعلّق على القفل، وبعدها الكاتب يكتب ويفضّي معاملته. الترتيب مضمون بالأقفال،
 * فمفيش انتظار زمني ولا مصادفة في النتيجة.
 *
 * @param harness داتابيز الاختبار والاتصالان
 * @param displace شغل الكاتب داخل معاملته المحتجَزة
 * @param run الـ backfill المراد تشغيله
 * @param rounds عدد جولات التزاحم
 * @returns نتيجة الـ backfill أو الخطأ اللي رفض بيه
 */
export async function runAgainstDisplacingWriter(
  harness: EmployeeNumbersHarness,
  displace: (tx: postgres.TransactionSql, round: number) => Promise<unknown>,
  run: (gated: DataStepApp) => Promise<EmployeeNumbersCounts>,
  rounds: number,
): Promise<{ ok: true; counts: EmployeeNumbersCounts } | { ok: false; error: unknown }> {
  const { app, owner, testDb } = harness;
  const locker = postgres(testDb.ownerUrl, { max: 1, onnotice: () => undefined });
  const gate = new TransactionGate();
  const gated: DataStepApp = {
    withTenant: async <T>(
      companyId: string,
      work: (tx: Tx) => Promise<T>,
      options?: TenantOptions,
    ) => {
      await gate.request();
      return app.withTenant(companyId, work, options);
    },
    close: async () => undefined,
  };
  const [pidRow] = await app.withTenant(A.company, (tx) =>
    tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid()::int AS pid`),
  );
  if (pidRow === undefined) throw new Error('could not read the application backend pid');
  const settled = run(gated).then(
    (counts) => ({ ok: true as const, counts }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  try {
    for (let round = 1; round <= rounds; round++) {
      // لو الـ backfill خلص أو رفض قبل الجولة، ما فيه تصريح هيجيلنا تاني، فبنخرج من اللوب بدل ما نستنى.
      const open = await takeGate(gate, settled, `the displacing round ${round}`);
      await locker.begin(async (tx) => {
        await displace(tx, round);
        open();
        await waitForBlockedBackend(owner, pidRow.pid);
      });
    }
    gate.release();
    return await within(settled, 'the backfill');
  } finally {
    gate.release();
    try {
      await within(settled, 'the backfill to settle');
    } finally {
      await closeWithTimeout(locker, 'the locker');
    }
  }
}

/**
 * نتيجة تشغيل الـ backfill أمام نافذة القراءة: عدّاداته ونصّ الجملة اللي اتقفل عليها.
 */
export interface BlockedWindowOutcome {
  /** عدّادات الـ backfill بعد ما خلص. */
  readonly counts: EmployeeNumbersCounts;
  /** نصّ الجملة اللي اتقفل عليها الـ backfill: هي الدليل على ترتيب الجمل داخل الجولة. */
  readonly blockedStatement: string;
}

/**
 * خيارات تشغيل الـ backfill أمام نافذة القراءة.
 */
export interface BlockedWindowOptions {
  /**
   * جولة البداية: شغل جوه معاملة الكاتب المحتجَزة قبل ما الـ backfill يشتغل — القفل على الصفوف
   * وتغييرها، فتبقى حالة معلومة معروفة للاختبار.
   */
  readonly seed: (tx: postgres.TransactionSql) => Promise<unknown>;
  /**
   * جولة النافذة: شغل جوه نفس المعاملة بعد ما الـ backfill اتقفل — هو اللي بيقع في نافذة القراءة.
   */
  readonly commit: (tx: postgres.TransactionSql) => Promise<unknown>;
  /** الـ backfill المراد تشغيله. */
  readonly run: (gated: DataStepApp) => Promise<EmployeeNumbersCounts>;
}

/**
 * يشغّل الـ backfill أمام نافذة القراءة بالترتيب ده:
 *
 * 1. جولة البداية: الكاتب بيمسك أقفال الصفوف ويغيّرها، والـ backfill بيبدأ وبيتقفل عليها. لما الكاتب
 *    يفضّي معاملته، الـ backfill بيكمّل جولته ويسيب ورا صف اتقرا وما زال بلا رقم ومتتبَّع.
 * 2. جولة النافذة: الكاتب بيمسك قفل ACCESS EXCLUSIVE على جدول الموظفين، والـ backfill بيبدأ تاني فيتقفل
 *    على **أول** جملة بتمسّ الجدول. الجملة المعلّقة دي هي الدليل على ترتيب الجمل: لو البتر (جملة
 *    الدليل) هو اللي اتقفل، يبقى الدليل اتقرأ قبل قراءة المرشّحين، فمفيش صف يقدر يتقرا مرتين.
 * 3. الكاتب بيكتب التغيير اللي بيقع في النافذة ويفضّي معاملته (فالقفل بيتسيب)، والـ backfill بيكمّل.
 *
 * @param harness داتابيز الاختبار والاتصالان
 * @param options خيارات الجولات
 * @returns عدّادات الـ backfill ونصّ الجملة اللي اتقفل عليها
 */
export async function runAgainstBlockedWindow(
  harness: EmployeeNumbersHarness,
  options: BlockedWindowOptions,
): Promise<BlockedWindowOutcome> {
  const { app, owner, testDb } = harness;
  const locker = postgres(testDb.ownerUrl, { max: 1, onnotice: () => undefined });
  const gate = new TransactionGate();
  const gated: DataStepApp = {
    withTenant: async <T>(
      companyId: string,
      work: (tx: Tx) => Promise<T>,
      tenantOptions?: TenantOptions,
    ) => {
      await gate.request();
      return app.withTenant(companyId, work, tenantOptions);
    },
    close: async () => undefined,
  };
  const [pidRow] = await app.withTenant(A.company, (tx) =>
    tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid()::int AS pid`),
  );
  if (pidRow === undefined) throw new Error('could not read the application backend pid');
  const settled = options.run(gated).then(
    (counts) => ({ ok: true as const, counts }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  let blockedStatement = '';
  try {
    const openFirst = await takeGate(gate, settled, 'the first batch');
    await locker.begin(async (tx) => {
      await options.seed(tx);
      openFirst();
      await waitForBlockedBackend(owner, pidRow.pid);
    });
    const openSecond = await takeGate(gate, settled, 'the second batch');
    await locker.begin(async (tx) => {
      await tx.unsafe(`LOCK TABLE ${EMPLOYEES_TABLE} IN ACCESS EXCLUSIVE MODE`);
      openSecond();
      blockedStatement = await waitForBlockedBackend(owner, pidRow.pid);
      await options.commit(tx);
    });
    gate.release();
    const result = await within(settled, 'the backfill');
    if (!result.ok) throw result.error;
    return { counts: result.counts, blockedStatement };
  } finally {
    gate.release();
    try {
      await within(settled, 'the backfill to settle');
    } finally {
      await closeWithTimeout(locker, 'the locker');
    }
  }
}

/**
 * جولة تزاحم واحدة: الكاتب يمسك قفل أول الدفعة، وبيقفل صفها الأول برقم من معاملة تانية، وبيضيف أربعة
 * موظفين بتاريخ تعيين أقدم من كل اللي قبلهم. فالدفعة اللي بعدهم تطلع من أول الدفعة وهي لسه بلا رقم، والصف
 * المزاح بيفضل متتبَّع لحد ما يرجع.
 *
 * @param tx معاملة الكاتب المحتجَزة
 * @param round رقم الجولة
 */
export async function displaceFirstBatch(
  tx: postgres.TransactionSql,
  round: number,
): Promise<void> {
  const rows = await tx<{ id: string }[]>`
    SELECT id FROM employees
    WHERE company_id = ${A.company} AND employee_number IS NULL
    ORDER BY hire_date, created_at, id
    LIMIT 2 FOR UPDATE`;
  const first = rows[0];
  if (first === undefined) throw new Error('the company has no row to displace');
  await tx`UPDATE employees SET employee_number = ${500 + round} WHERE id = ${first.id}`;
  const month = 4 - round;
  await tx`
    INSERT INTO employees(company_id,id,business_id,primary_branch_id,name_en,name_en_key,role_code,hire_date,created_at,deleted_at,employee_number)
    SELECT ${A.company}, gen_random_uuid(), ${A.business}, ${A.branch},
           'Displaced ' || ${round} || '-' || g, 'displaced-' || ${round} || '-' || g, 'staff',
           ('2024-0' || ${month} || '-0' || g)::date, '2026-01-01T00:00:00Z', null, null
    FROM generate_series(1, 4) AS g`;
}

/**
 * سيناريو آخر رقمين في النطاق: مرشّحان بلا رقم، والعدّاد عند 999998، فآخر رقمين في النطاق هما 999998
 * و999999. الرقم الأقل (999998) مشغول في الأول، ومتحرّر في اللحظة اللي الـ backfill بيقفل فيها صف
 * المرشّح، فالمفروض الاتنين ياخدوا الرقمين بالترتيب والعدّاد يوصل 1000000.
 *
 * @param harness داتابيز الاختبار والاتصالان
 * @returns عدّادات الـ backfill
 */
export async function runLastTwoNumbersInRange(
  harness: EmployeeNumbersHarness,
): Promise<EmployeeNumbersCounts> {
  const { app, owner } = harness;
  await owner`INSERT INTO employee_number_sequences(company_id,next_number) VALUES (${A.company},999998)`;
  await insertEmployee(owner, A, { name: 'Occupier', hire: '2024-01-01', number: 999998 });
  await insertEmployee(owner, A, { name: 'First', hire: '2025-01-01' });
  await insertEmployee(owner, A, { name: 'Second', hire: '2025-02-01' });
  return await runAgainstHeldLock(
    harness,
    async (tx) =>
      tx`SELECT id FROM employees WHERE company_id = ${A.company} AND name_en = 'Second' FOR UPDATE`,
    () => assignEmployeeNumbers(owner, app),
    () =>
      owner`UPDATE employees SET employee_number = 500 WHERE company_id = ${A.company} AND name_en = 'Occupier'`,
  );
}

/** نتيجة سيناريو الرفض المحدود: أرقام الشركة والعدّاد وقت الرفض، والخطأ اللي رفض بيه الـ backfill. */
export interface BoundedRefusalOutcome {
  /** أرقام الشركة وقت الرفض. */
  readonly numbers: Record<string, number | null>;
  /** عدّاد الشركة وقت الرفض. */
  readonly counter: number | undefined;
  /** الخطأ اللي رفض بيه الـ backfill. */
  readonly error: unknown;
}

/**
 * سيناريو الرفض المحدود: كاتب منافس يزاحم كل جولة، فالمتتبَّع بيوصل السقف والخطوة بتتوقف برفض قابل
 * لإعادة التشغيل — بعد كتابة جزئية فعلاً.
 *
 * @param harness داتابيز الاختبار والاتصالان
 * @returns نتيجة المحاولة المرفوضة وحالة الشركة وقتها
 */
export async function runBoundedRefusal(
  harness: EmployeeNumbersHarness,
): Promise<BoundedRefusalOutcome> {
  const { owner } = harness;
  await insertEmployee(owner, A, { name: 'First', hire: '2025-01-01' });
  await insertEmployee(owner, A, { name: 'Second', hire: '2025-02-01' });
  const result = await runAgainstDisplacingWriter(
    harness,
    displaceFirstBatch,
    (gated) => assignEmployeeNumbers(owner, gated, 2),
    3,
  );
  return {
    numbers: await employeeNumbers(owner, A),
    counter: await sequenceCounter(owner, A),
    error: result.ok ? undefined : result.error,
  };
}
