import postgres from 'postgres';

import { TENANT } from '../../test/tenancy-fixtures.ts';
import type { DataStepApp } from '../data-steps/coverage.ts';
import { type EmployeeNumbersCounts } from '../data-steps/employee-numbers.ts';
import {
  appBackendPid,
  closeWithTimeout,
  drainBackfill,
  EMPLOYEES_TABLE,
  gatedApp,
  insertEmployee,
  runAgainstHeldLock,
  settledBackfill,
  takeGate,
  terminateAppBackends,
  TransactionGate,
  waitForBlockedBackend,
  within,
  writerBackendPid,
  type EmployeeNumbersHarness,
  type EmployeeTenant,
  trackedAssignEmployeeNumbers as assignEmployeeNumbers,
} from './employee-numbers.harness.ts';

const { A, B } = TENANT;
const FOLLOWING = {
  company: '01920000-0000-7000-8000-0000000000c0',
  business: '01920000-0000-7000-8000-0000000000c1',
  branch: '01920000-0000-7000-8000-0000000000c2',
};

/** Creates the tenant ordered after B for the error-precedence test. */
export async function seedFollowingTenant(owner: postgres.Sql): Promise<EmployeeTenant> {
  await owner`INSERT INTO companies (id, name_en, owner_user_id, plan_id)
    SELECT ${FOLLOWING.company}, 'Company C', owner_user_id, plan_id FROM companies WHERE id = ${B.company}`;
  await owner`INSERT INTO businesses (id, company_id, vertical_type, name_en)
    VALUES (${FOLLOWING.business}, ${FOLLOWING.company}, 'salon', 'Business C')`;
  await owner`INSERT INTO branches (id, company_id, business_id, name_en)
    VALUES (${FOLLOWING.branch}, ${FOLLOWING.company}, ${FOLLOWING.business}, 'Branch C')`;
  await insertEmployee(owner, FOLLOWING, { name: 'After contention', hire: '2025-01-01' });
  return FOLLOWING;
}

/** Removes the additional fixture after the generic employee and counter reset. */
export async function dropFollowingTenant(owner: postgres.Sql): Promise<void> {
  await owner`DELETE FROM branches WHERE company_id = ${FOLLOWING.company}`;
  await owner`DELETE FROM businesses WHERE company_id = ${FOLLOWING.company}`;
  await owner`DELETE FROM companies WHERE id = ${FOLLOWING.company}`;
}

/** شغل جولة الفحص: تمهيد ملتزم قبل الفحص، وشغل محتجَز أثناءه. */
export interface CapRound {
  readonly prepare?: (connection: postgres.Sql) => Promise<unknown>;
  readonly hold?: (tx: postgres.TransactionSql) => Promise<unknown>;
}

/**
 * جولة الفحص: شغل ملتزم قبل ما الفحص يبدأ (الفحص بيشوفه في لقظته)، وقفل بيوقّف التطبيق على أول
 * جملة بتمسّ جدول الموظفين لحد ما الفحص يتقفل.
 *
 * @param locker اتصال الفحص المحتجَز
 * @param gate بوابة المعاملات
 * @param settled نتيجة الـ backfill (مش بترفض أبداً)
 * @param owner اتصال المالك
 * @param pid معرّف عملية التطبيق
 * @param cap شغل الجولة: تمهيد ملتزم قبل الفحص، وشغل محتجَز أثناءه
 */
export async function runCapRound(
  locker: postgres.Sql,
  gate: TransactionGate,
  settled: ReturnType<typeof settledBackfill>,
  owner: postgres.Sql,
  pid: number,
  cap: CapRound,
): Promise<void> {
  const open = await takeGate(gate, settled, 'the cap round');
  await cap.prepare?.(owner);
  await locker.begin(async (tx) => {
    await cap.hold?.(tx);
    open();
    await waitForBlockedBackend(owner, pid, await writerBackendPid(tx));
  });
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
      await waitForBlockedBackend(owner, pidRow, await writerBackendPid(tx));
    });
    const openSecond = await takeGate(gate, settled, 'the second batch');
    await locker.begin(async (tx) => {
      await tx.unsafe(`LOCK TABLE ${EMPLOYEES_TABLE} IN ACCESS EXCLUSIVE MODE`);
      openSecond();
      blockedStatement = await waitForBlockedBackend(owner, pidRow, await writerBackendPid(tx));
      await options.commit(tx);
    });
    gate.release();
    const result = await within(settled, 'the backfill');
    if (!result.ok) throw result.error;
    return { counts: result.counts, blockedStatement };
  } finally {
    gate.release();
    try {
      await drainBackfill(settled, () => terminateAppBackends(testDb.ownerUrl));
    } finally {
      await closeWithTimeout(locker, 'the locker');
    }
  }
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
