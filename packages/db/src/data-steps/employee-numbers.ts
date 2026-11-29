import { firstFreeEmployeeNumber } from '@pospay/domain';
import { sql } from 'drizzle-orm';
import type postgres from 'postgres';

import type { DataStepApp } from './coverage.ts';
import type { Tx } from '../with-tenant.ts';

/** حجم الدفعة الافتراضي: أقصى عدد صفوف في معاملة واحدة. */
const DEFAULT_BATCH_SIZE = 500;

/** عدد محاولات الدفعة قبل الاستسلام: تصادم المفتاح الفريد ممكن، والدفعة ما بتتعلّقش للأبد. */
const MAX_BATCH_ATTEMPTS = 3;

/**
 * سقف الصفوف اللي الخطوة بتتتبّعها في الشركة الواحدة، مضروباً في حجم الدفعة.
 *
 * السبب: صف اتقرا وما زال بلا رقم ممكن يطلع من أول الدفعة لو دفعة تانية دخلت قبله (إدخال موظف بتاريخ
 * تعييد أقدم)، فيفضل متتبَّع لحد ما يرجع لأول الدفعة. من غير سقف كان عدد الصفوف المتتبَّعة بيكبر مع كل
 * دفعة مزاحمة ومن غير حد. السقف بيخلي التزاحم المحدود يعدّي، وأي تزاحم مستمر بيوقّف الخطوة برفض قابل
 * لإعادة التشغيل قبل أي كتابة تانية، فمفيش ولا صف بيتحسب مرتين ولا صف بيتنسب.
 */
const TRACKED_ROWS_PER_BATCH = 2;

/**
 * رفض ثابت النص لدور ترحيل بلا تجاوز للعزل: لا يحمل رابطاً ولا باسورد ولا بيانات.
 * بدون التجاوز، قراءة الشركات تحت FORCE RLS ترجع صفر صفوف، والخطوة كانت هتعدّي من غير ما ترقّم أحداً.
 */
export class EmployeeNumbersRoleRefusedError extends Error {
  readonly code = '42501';
  constructor() {
    super(
      'Migration data step employee-numbers needs a superuser or BYPASSRLS migration role; it would read no companies under FORCE RLS',
    );
  }
}

/**
 * رفض ثابت النص حين لا يتسع النطاق لكل موظفي شركة: يُفشل الخطوة فتبقى الـ migration معلّقة بدل أن تُسجَّل ناجحة
 * وفيها موظفون بلا رقم، ولا يحمل أي اسم أو رقم.
 */
export class EmployeeNumbersExhaustedError extends Error {
  readonly code = '23514';
  constructor() {
    super(
      'Migration data step employee-numbers could not number every employee: the 1..999999 range is full',
    );
  }
}

/**
 * رفض ثابت النص حين تصادم الدفعة مع معاملة أخرى مرات متتالية: المحاولات محدودة، فالدفعة ما بتتعلّقش
 * للأبد، والخطوة تُفشل فتبقى قابلة لإعادة التشغيل. لا يحمل أي اسم أو رقم.
 */
export class EmployeeNumbersBatchAbandonedError extends Error {
  readonly code = '40001';
  constructor() {
    super(
      'Migration data step employee-numbers could not apply a batch after repeated concurrent updates',
    );
  }
}

/**
 * عدّادات خطوة الترقيم دون أي اسم أو رقم: الشركات والصفوف المقروءة والمرقّمة والتي لم يتسع لها النطاق.
 *
 * `read` هو عدد الصفوف المختلفة اللي اتقرت، و`assigned` هو اللي رقّمناها. فالعلاقة مغلقة: كل صف اتقرا
 * اترقم أو اتحسم من غيرنا، والصف اللي اتقرا وما زال بلا رقم بيفضل محسوب لحد ما يتحسم.
 */
export interface EmployeeNumbersCounts {
  readonly companies: number;
  readonly read: number;
  readonly assigned: number;
  readonly exhausted: number;
}

/** رقم مخطط لصف واحد: معرّف الموظف والرقم الوظيفي المقترح. */
interface Assignment {
  readonly id: string;
  readonly n: number;
}

/** صف غيّره التحديث فعلاً: معرّف الموظف والرقم الوظيفي الذي كُتب. */
type AssignedRow = {
  readonly id: string;
  readonly employee_number: number;
};

/** خطة الدفعة: الصفوف التي لها رقم مقترح، والصفوف التي لم يتسع لها النطاق. */
interface BatchPlan {
  readonly assignments: readonly Assignment[];
  readonly exhausted: number;
}

/** نتيجة دفعة: ما قُرئ وما رُقّم وما لم يتسع له النطاق، وهل اكتملت الشركة. */
interface BatchCounts {
  readonly read: number;
  readonly assigned: number;
  readonly exhausted: number;
  readonly done: boolean;
}

/** علامة خاصة ترجع بها المحاولة عند سباق على صف سبق ترقيمه، حتى يتراجع الـ savepoint ويعيد قراءة الدفعة. */
const SKIPPED_ROW_ROLLBACK = Symbol('employeeNumbersSkippedRow');

/** نتيجة محاولة واحدة: إسناد ناجح، أو صف سبق ترقيمه في الدفعة، أو تصادم مفتاح فريد يستوجب إعادة القراءة والتخطيط. */
type BatchAttempt =
  | { readonly kind: 'assigned'; readonly rows: readonly AssignedRow[] }
  | { readonly kind: 'skipped' }
  | { readonly kind: 'conflict'; readonly error: unknown }
  | { readonly kind: 'exhausted'; readonly exhausted: number };

/** نتيجة تخطيط الدفعة: أرقام مخططة، أو دليل أن النطاق امتلأ، أو أن الصف المرشّح اتحسم من غيرنا. */
type PlanResult =
  | { readonly kind: 'plan'; readonly assignments: readonly Assignment[] }
  | { readonly kind: 'exhausted'; readonly exhausted: number }
  | { readonly kind: 'resolved' };

/**
 * يرقّم الموظفين الذين بلا رقم وظيفي داخل كل شركة بالترتيب: تاريخ التعيين ثم وقت الإنشاء ثم المعرف، والمحذوفون
 * منطقياً داخلون (قرارا المالك EN-Q1 وEN-Q7). كل شركة تعمل داخل withTenant على pospay_app، ويقفل صف العدّاد
 * قبل أي إسناد. لا تُعاد كتابة رقم موجود، فالإعادة آمنة. العدّاد لا يتحرك للخلف ولا يتأثر برقم كُتب بالإيد.
 * العدّاد يتحرك من الصفوف التي غُيّرت فعلاً فقط، فصفّ رقمته معاملة أخرى لا يستهلك رقماً من العدّاد، ولا يقطع
 * النطاق قبل أوانه. تصادم المفتاح الفريد بعد قراءة الأرقام المستخدمة يُعاد داخل savepoint، فتُقرأ الأرقام من
 * جديد وتُخطّط الدفعة على الصفوف التي ما زالت بلا رقم. الخطوة مبنية على ADR-0038؛ مالك الترحيل يقرأ معرفات
 * الشركات فقط.
 *
 * تتبّع الصفوف المقروءة محدود بسقف: المتتبَّع هو الصف اللي قُرئ وما زال بلا رقم. الصف اللي رُقّم بيخرج
 * من المتتبَّع فوراً، والصف اللي اتحسم من معاملة تانية بيخرج لما الدليل على قاعدة البيانات يثبته. فالذاكرة
 * ما بتكبرش مع كل موظف في الشركة، والعدّاد بيفضل مضبوطاً: الصف اللي اتقري مرتين بيتحسب مرة واحدة. والسقف
 * ضعف حجم الدفعة، فتزاحم محدود يعدّي والدفعة اللي مالها مكان بتوقّف الخطوة برفض قابل لإعادة التشغيل قبل
 * أي كتابة تانية.
 *
 * @param owner اتصال الترحيل لاكتشاف معرفات الشركات فقط
 * @param app واجهة التطبيق المقيدة بعزل الشركات
 * @param batchSize أقصى عدد صفوف في معاملة واحدة
 * @returns أعداد الشركات والصفوف المقروءة والمرقّمة دون أسماء
 */
export async function assignEmployeeNumbers(
  owner: postgres.Sql,
  app: DataStepApp,
  batchSize = DEFAULT_BATCH_SIZE,
): Promise<EmployeeNumbersCounts> {
  if (!Number.isInteger(batchSize) || batchSize <= 0) {
    throw new RangeError('batchSize must be a positive integer');
  }
  const [role] = await owner<{ bypass: boolean }[]>`
    SELECT rolsuper OR rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user`;
  if (role?.bypass !== true) throw new EmployeeNumbersRoleRefusedError();
  const companies = await owner<{ id: string }[]>`SELECT id FROM companies ORDER BY id`;
  const counts = { companies: companies.length, read: 0, assigned: 0, exhausted: 0 };
  for (const { id: companyId } of companies) {
    const tracked = new Set<string>();
    const maxTracked = TRACKED_ROWS_PER_BATCH * batchSize;
    for (;;) {
      const batch = await app.withTenant(companyId, (tx) =>
        numberOneBatch(tx, companyId, batchSize, tracked, maxTracked),
      );
      counts.read += batch.read;
      counts.assigned += batch.assigned;
      counts.exhausted += batch.exhausted;
      if (batch.done || batch.exhausted > 0) break;
    }
  }
  if (counts.exhausted > 0) throw new EmployeeNumbersExhaustedError();
  return counts;
}

/**
 * يرقّم دفعة واحدة داخل معاملة الشركة: يقفل العدّاد، ويقرأ صفوف الموظفين بلا رقم، ويقرأ الأرقام المستخدمة من
 * العدّاد فما فوق، ثم يخطّط الدفعة ويطبّقها. تصادم المفتاح الفريد يعود إلى savepoint ويعيد قراءة الصفوف
 * والأرقام.
 *
 * ترتيب الأقفال (TD-4): صف العدّاد أولاً، ثم صف الموظف المرشّح. أي مسار آخر يأخذ العدّاد قبل صفوف الموظفين،
 * والعكس ممنوع.
 *
 * ترتيب الجمل (دقة العدّ): البتر قبل قراءة المرشّحين. المعاملة في READ COMMITTED، فكل جملة بتشوف لقطة
 * مستقلة: لو القراءة جت قبل البتر، جملة تانية تقدر ترقّم صفاً متتبَّعاً بين الجملتين، فيشيله البتر من
 * المتتبَّع ويبان «جديد» في الجولة دي فيُحسب مرتين. البتر قبل القراءة بيسكر النافذة: الصف اللي بيطلع من
 * المتتبَّع بقى نهائي (رقمه اتكتب أو الصف اتمسح)، والصف النهائي ما بيرجعش بلا رقم أبداً — الكتابة
 * المدعومة ما بتمسحش رقماً ولا بترجع صفاً محذوفاً — فما فيش صف بيتقرا مرتين.
 *
 * @param tx معاملة الشركة
 * @param companyId الشركة الجارية
 * @param batchSize أقصى عدد صفوف
 * @param tracked الصفوف التي قُرئت وما زالت بلا رقم
 * @param maxTracked سقف الصفوف المتتبَّعة
 * @returns ما قُرئ وما رُقّم وما لم يتسع له النطاق
 */
async function numberOneBatch(
  tx: Tx,
  companyId: string,
  batchSize: number,
  tracked: Set<string>,
  maxTracked: number,
): Promise<BatchCounts> {
  await ensureSequence(tx, companyId);
  const counter = await lockCounter(tx, companyId);
  if (counter === null) return { read: 0, assigned: 0, exhausted: 0, done: true };
  let read = 0;
  let attempt = 0;
  for (;;) {
    // الدليل على قاعدة البيانات بيثبت أي صف من الصفوف المتتبَّعة بقى له رقم أو اتمسح، واللي لسه بلا رقم
    // بيفضل متتبَّع عشان لو رجع لأول الدفعة ما يتقراش مرتين. البتر بييجي قبل قراءة المرشّحين مش بعدها:
    // كل صف بيطلع من المتتبَّع بقى نهائي (رقمه اتكتب أو الصف اتمسح)، والصف النهائي ما بيرجعش بلا رقم
    // أبداً، فمش ممكن يتقرا تاني بعد ما اتحسب. لو البتر كان بعد القراءة، كانت معاملة تانية تقدر ترقّم
    // صفاً بين الجملتين، فيطلع الصف من المتتبَّع ويبان «جديد» في الجولة دي فيتقرا مرتين.
    await pruneResolved(tx, companyId, tracked);
    const rows = await readNullBatch(tx, companyId, batchSize);
    if (rows.length === 0) return { read, assigned: 0, exhausted: 0, done: true };
    const fresh = rows.filter((row) => !tracked.has(row.id));
    if (tracked.size + fresh.length > maxTracked) {
      // المتتبَّع ملّ والصفوف الجديدة ما بتدخلش: العدّ الدقيق بقى مستحيل من غير ما نخسر صف ولا نعدّه مرتين،
      // فالخطوة بتتوقف قبل أي كتابة في الدفعة دي وتبقى قابلة لإعادة التشغيل.
      throw new EmployeeNumbersBatchAbandonedError();
    }
    for (const row of fresh) {
      tracked.add(row.id);
      read += 1;
    }
    const outcome = await attemptBatch(tx, companyId, rows, counter);
    if (outcome.kind === 'assigned') {
      for (const row of outcome.rows) tracked.delete(row.id);
      if (outcome.rows.length > 0) {
        await advanceCounter(tx, companyId, Math.max(counter, highestNumber(outcome.rows) + 1));
      }
      return { read, assigned: outcome.rows.length, exhausted: 0, done: false };
    }
    if (outcome.kind === 'exhausted') {
      return { read, assigned: 0, exhausted: outcome.exhausted, done: true };
    }
    // الدفعة ما اتطبقتش: الحد الأقصى للمحاولات بيقف الخطوة، والصف اللي اترقم أو اتمسح من معاملة تانية
    // بيخرج من المتتبَّع لما الدليل على قاعدة البيانات يثبته.
    attempt += 1;
    if (attempt >= MAX_BATCH_ATTEMPTS) {
      if (outcome.kind === 'conflict') throw outcome.error;
      throw new EmployeeNumbersBatchAbandonedError();
    }
  }
}

/**
 * يحاول الدفعة مرة واحدة: يخطّطها، ويمسك صف الموظف المرشّح لو بدى إن النطاق امتلأ، ثم يطبّقها.
 *
 * @param tx معاملة الشركة
 * @param companyId الشركة الجارية
 * @param rows صفوف بلا رقم
 * @param counter العدّاد المخزّن
 * @returns نتيجة المحاولة
 */
async function attemptBatch(
  tx: Tx,
  companyId: string,
  rows: readonly { id: string }[],
  counter: number,
): Promise<BatchAttempt> {
  const plan = await planBatch(tx, companyId, rows, counter);
  if (plan.kind === 'exhausted') return { kind: 'exhausted', exhausted: plan.exhausted };
  // المرشّح اترقم أو اتمسح قبل القفل: الدفعة لازم تتفرّغ وتُقرأ من جديد.
  if (plan.kind === 'resolved') return { kind: 'skipped' };
  return applyBatch(tx, companyId, plan.assignments);
}

/**
 * يخطّط أرقام الدفعة: أول رقم حر عند العدّاد أو بعده. ولو النطاق بدا ممتلئاً، بيقفل الصف المرشّح وبيعيد
 * قراءة الإشغال تحت القفل، لأن رقماً ممكن يكون اتحرّر بين القراءة والقرار.
 *
 * @param tx معاملة الشركة
 * @param companyId الشركة الجارية
 * @param rows صفوف بلا رقم
 * @param counter العدّاد المخزّن
 * @returns الخطة أو دليل الامتلاء أو أن الصف المرشّح اتحسم من غيرنا
 */
async function planBatch(
  tx: Tx,
  companyId: string,
  rows: readonly { id: string }[],
  counter: number,
): Promise<PlanResult> {
  const plan = planAssignments(rows, counter, await readUsed(tx, companyId, counter));
  if (plan.assignments.length > 0) return { kind: 'plan', assignments: plan.assignments };
  const candidate = rows[0];
  if (candidate === undefined) return { kind: 'exhausted', exhausted: 0 };
  if (!(await lockCandidate(tx, companyId, candidate.id))) return { kind: 'resolved' };
  const fresh = planAssignments(rows, counter, await readUsed(tx, companyId, counter));
  if (fresh.assignments.length === 0) return { kind: 'exhausted', exhausted: fresh.exhausted };
  return { kind: 'plan', assignments: fresh.assignments };
}

/**
 * يثبت داخل الشركة أي صف من الصفوف المتتبَّعة اتحسم: بقى له رقم أو الصف اتمسح. الصفوف اللي لسه بلا رقم
 * بتفضل متتبَّعة، لأنها ممكن ترجع لأول الدفعة فتتقري تاني، وحساب «read» ما بيتكررش.
 *
 * البتر لازم يسبق قراءة المرشّحين: الصف اللي بيخرج من المتتبَّع هنا بقى نهائي، والصف النهائي ما بيرجعش
 * بلا رقم، فمفيش صف بيترجع للقراءة دي ويتحسب مرتين.
 *
 * الاستعلام بمعامل واحد (JSON) مش بمعامل لكل صف، عشان عدد الصفوف المتتبَّعة مضمون بسقفه.
 *
 * @param tx معاملة الشركة
 * @param companyId الشركة الجارية
 * @param tracked الصفوف المتتبَّعة
 */
async function pruneResolved(tx: Tx, companyId: string, tracked: Set<string>): Promise<void> {
  if (tracked.size === 0) return;
  const ids = [...tracked];
  const payload = JSON.stringify(ids.map((id) => ({ id })));
  const pending = await tx.execute<{ id: string }>(sql`
    SELECT e.id FROM employees e
    JOIN jsonb_to_recordset(${payload}::jsonb) AS v(id uuid) ON e.id = v.id
    WHERE e.company_id = ${companyId} AND e.employee_number IS NULL`);
  const stillPending = new Set(pending.map((row) => row.id));
  for (const id of ids) {
    if (!stillPending.has(id)) tracked.delete(id);
  }
}

/**
 * يقفل صف عدّاد الشركة ويقرأ قيمته، فكل كتابة رقم في الشركة تمر على نفس القفل.
 *
 * @param tx معاملة الشركة
 * @param companyId الشركة الجارية
 * @returns العدّاد المخزّن، أو null إذا مفيش صف
 */
async function lockCounter(tx: Tx, companyId: string): Promise<number | null> {
  const [sequence] = await tx.execute<{ next_number: number }>(
    sql`SELECT next_number FROM employee_number_sequences WHERE company_id = ${companyId} FOR UPDATE`,
  );
  return sequence?.next_number ?? null;
}

/**
 * يقفل صف الموظف المرشّح لو كان ما زال بلا رقم، فيثبت أن الامتلاء محسوب على صف حقيقي. القفل يمنع أي
 * كتابة تانية عليه حتى نهاية المعاملة.
 *
 * @param tx معاملة الشركة
 * @param companyId الشركة الجارية
 * @param employeeId معرّف الصف المرشّح
 * @returns true إذا كان الصف ما زال بلا رقم
 */
async function lockCandidate(tx: Tx, companyId: string, employeeId: string): Promise<boolean> {
  const locked = await tx.execute<{ id: string }>(sql`
    SELECT id FROM employees
    WHERE company_id = ${companyId} AND id = ${employeeId} AND employee_number IS NULL
    FOR NO KEY UPDATE`);
  return locked.length > 0;
}

/**
 * ينشئ صف عدّاد الشركة إن لم يكن موجوداً، قبل أول قفل عليه.
 *
 * @param tx معاملة الشركة
 * @param companyId الشركة الجارية
 */
async function ensureSequence(tx: Tx, companyId: string): Promise<void> {
  await tx.execute(
    sql`INSERT INTO employee_number_sequences(company_id) VALUES (${companyId}) ON CONFLICT DO NOTHING`,
  );
}

/**
 * يقرأ صفوف الموظفين الذين بلا رقم وظيفي، بترتيب الترقيم: تاريخ التعيين ثم وقت الإنشاء ثم المعرف.
 *
 * @param tx معاملة الشركة
 * @param companyId الشركة الجارية
 * @param batchSize أقصى عدد صفوف
 * @returns معرّفات الموظفين بلا رقم
 */
async function readNullBatch(
  tx: Tx,
  companyId: string,
  batchSize: number,
): Promise<{ id: string }[]> {
  return tx.execute<{ id: string }>(sql`
    SELECT id FROM employees
    WHERE company_id = ${companyId} AND employee_number IS NULL
    ORDER BY hire_date, created_at, id LIMIT ${batchSize}`);
}

/**
 * يقرأ الأرقام المستخدمة داخل الشركة من العدّاد فما فوق، في كل محاولة: معاملة أخرى قد تكون كتبت رقماً بعد
 * القراءة السابقة، فالقراءة القديمة كانت ستخصم رقماً محجوزاً. وتُقرأ مرة ثانية تحت قفل الصف المرشّح قبل
 * إعلان الامتلاء، فقد تحرّر رقم بين القراءتين.
 *
 * @param tx معاملة الشركة
 * @param companyId الشركة الجارية
 * @param counter العدّاد المخزّن
 * @returns الأرقام المستخدمة
 */
async function readUsed(tx: Tx, companyId: string, counter: number): Promise<Set<number>> {
  const rows = await tx.execute<{ employee_number: number }>(sql`
    SELECT employee_number FROM employees
    WHERE company_id = ${companyId} AND employee_number >= ${counter}`);
  return new Set(rows.map((row) => row.employee_number));
}

/**
 * يخطّط أرقام الدفعة: أول رقم حر عند العدّاد أو بعده، والصفوف التي لم يتسع لها النطاق.
 *
 * @param rows صفوف بلا رقم
 * @param counter العدّاد المخزّن
 * @param used الأرقام المستخدمة من العدّاد فما فوق
 * @returns الخطة وعدد الصفوف التي لم يتسع لها النطاق
 */
function planAssignments(
  rows: readonly { id: string }[],
  counter: number,
  used: ReadonlySet<number>,
): BatchPlan {
  const assignments: Assignment[] = [];
  const taken = new Set(used);
  let cursor = counter;
  for (const row of rows) {
    const number = firstFreeEmployeeNumber(cursor, taken);
    if (number === null) return { assignments, exhausted: rows.length - assignments.length };
    assignments.push({ id: row.id, n: number });
    taken.add(number);
    cursor = number + 1;
  }
  return { assignments, exhausted: 0 };
}

/**
 * يطبّق خطة الدفعة في جملة واحدة داخل savepoint: تصادم المفتاح الفريد لو حدا بعد قراءة الأرقام المستخدمة
 * يترك المعاملة في حالة 25P02، والرجوع إلى الـ savepoint يرجّعها صالحة لإعادة القراءة.
 *
 * @param tx معاملة الشركة
 * @param companyId الشركة الجارية
 * @param assignments الخطة
 * @returns الإسناد أو التصادم
 */
async function applyBatch(
  tx: Tx,
  companyId: string,
  assignments: readonly Assignment[],
): Promise<BatchAttempt> {
  if (assignments.length === 0) return { kind: 'assigned', rows: [] };
  try {
    const rows = await tx.transaction(async (nested) => {
      const updated = await nested.execute<AssignedRow>(sql`
        UPDATE employees e SET employee_number = v.n
        FROM jsonb_to_recordset(${JSON.stringify(assignments)}::jsonb) AS v(id uuid, n integer)
        WHERE e.company_id = ${companyId} AND e.id = v.id AND e.employee_number IS NULL
        RETURNING e.id, e.employee_number`);
      if (updated.length !== assignments.length) throw SKIPPED_ROW_ROLLBACK;
      return updated;
    });
    return { kind: 'assigned', rows };
  } catch (error) {
    if (error === SKIPPED_ROW_ROLLBACK) return { kind: 'skipped' };
    if (isUniqueViolation(error)) return { kind: 'conflict', error };
    throw error;
  }
}

/**
 * يقدّم العدّاد إلى الرقم الذي كُتب فعلاً زائد واحد، ولا يرجع به خلف قيمته المخزّنة.
 *
 * @param tx معاملة الشركة
 * @param companyId الشركة الجارية
 * @param next العدّاد التالي
 */
async function advanceCounter(tx: Tx, companyId: string, next: number): Promise<void> {
  await tx.execute(
    sql`UPDATE employee_number_sequences SET next_number = GREATEST(next_number, ${next}), updated_at = now() WHERE company_id = ${companyId}`,
  );
}

/**
 * أعلى رقم كتبه التحديث فعلاً، لا أعلى رقم خطّطت له الدفعة.
 *
 * @param rows الصفوف التي غُيّرت
 * @returns أعلى رقم مكتوب
 */
function highestNumber(rows: readonly AssignedRow[]): number {
  return rows.reduce((highest, row) => Math.max(highest, row.employee_number), 0);
}

/**
 * يقرأ خطأ Postgres عبر سلسلة الأخطاء، فيعرف خطأ المفتاح الفريد 23505 ولو كان متداخلاً.
 *
 * @param error الخطأ المرصود
 * @returns true عند خطأ المفتاح الفريد
 */
function isUniqueViolation(error: unknown): boolean {
  const seen = new Set<unknown>();
  for (
    let current = error;
    typeof current === 'object' && current !== null && !seen.has(current);
    current = (current as { cause?: unknown }).cause
  ) {
    seen.add(current);
    if (String((current as { code?: unknown }).code) === '23505') return true;
  }
  return false;
}
