import { firstFreeEmployeeNumber, hasEmployeeNumberRangeCapacity } from '@pospay/domain';
import { sql } from 'drizzle-orm';
import type postgres from 'postgres';

import type { DataStepApp } from './coverage.ts';
import type { Tx } from '../with-tenant.ts';

/** حجم الدفعة الافتراضي: أقصى عدد صفوف في معاملة واحدة. */
const DEFAULT_BATCH_SIZE = 500;

/**
 * عدد محاولات الدفعة قبل الاستسلام: تصادم المفتاح الفريد ممكن، والدفعة ما بتتعلّقش للأبد.
 *
 * نفس الرقم بيحدّ الجولات المتتالية المعادة جدولةً على مستوى الشركة: جولة ما كتبتش رقم واحد
 * بتاخد ميزانية الشركة، والجولة اللي كتبت رقماً وتلزمت بتصفّرها.
 */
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
 * `read` هو عدد الصفوف المختلفة اللي اتقرت، و`assigned` هو عدد الصفوف اللي رقّمناها. فالعلاقة مغلقة:
 * كل صف اتقرا اترقم أو اتحسم من غيرنا، والصف اللي اتقرا وما زال بلا رقم بيفضل محسوب لحد ما يتحسم.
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

/**
 * علامة خاصة ترجع بها المحاولة عند سقوط مرشّح: إمّا اتحسم بين القراءة والقفل، وإمّا سبقت معاملة
 * تانية ترقيمه بين التخطيط والتحديث. يتراجع الـ savepoint عند العلامة، فتتحرر أقفال صفوف الموظفين،
 * وتُعاد قراءة المرشّحين بالترتيب قبل أي إسناد.
 */
const CANDIDATE_RESOLVED = Symbol('employeeNumbersCandidateResolved');

/** نتيجة محاولة واحدة: إسناد ناجح، أو مرشّح سبق ترقيمه في الدفعة، أو تصادم مفتاح فريد يستوجب إعادة القراءة والتخطيط. */
type BatchAttempt =
  | { readonly kind: 'assigned'; readonly rows: readonly AssignedRow[] }
  | { readonly kind: 'skipped' }
  | { readonly kind: 'conflict'; readonly error: unknown }
  | { readonly kind: 'exhausted'; readonly exhausted: number };

/** نتيجة تخطيط الدفعة: أرقام مخططة، أو دليل أن النطاق امتلأ. */
type PlanResult =
  | { readonly kind: 'plan'; readonly assignments: readonly Assignment[] }
  | { readonly kind: 'exhausted'; readonly exhausted: number };

/** حالة الشركة قبل الرفض القابل لإعادة التشغيل: خلصت، ولا النطاق امتلأ، ولا لسه فيها شغل. */
type CompanyState =
  | { readonly kind: 'done' }
  | { readonly kind: 'exhausted'; readonly exhausted: number }
  | { readonly kind: 'work' };

/**
 * يرقّم الموظفين الذين بلا رقم وظيفي داخل كل شركة بالترتيب: تاريخ التعيين ثم وقت الإنشاء ثم المعرف، والمحذوفون
 * منطقياً داخلون (قرارا المالك EN-Q1 وEN-Q7). كل شركة تعمل داخل withTenant على pospay_app، ويقفل صف العدّاد
 * قبل أي إسناد. لا تُعاد كتابة رقم موجود، فالإعادة آمنة. العدّاد لا يتحرك للخلف ولا يتأثر برقم كُتب بالإيد.
 * العدّاد يتحرك من الصفوف التي غُيّرت فعلاً فقط، فصفّ رقمته معاملة أخرى لا يستهلك رقماً من العدّاد، ولا يقطع
 * النطاق قبل أوانه. تصادم المفتاح الفريد بعد قراءة الأرقام المستخدمة يُعاد داخل savepoint واحد
 * بيغطي التخطيط والأقفال والتحديث مع بعض، فتُقرأ الأرقام من جديد وتُخطّط الدفعة على الصفوف التي ما زالت
 * بلا رقم. الخطوة مبنية على ADR-0038؛ مالك الترحيل يقرأ معرفات الشركات فقط.
 *
 * تتبّع الصفوف المقروءة محدود بسقف: المتتبَّع هو الصف اللي قُرئ وما زال بلا رقم. الصف اللي رُقّم بيخرج
 * من المتتبَّع فوراً، والصف اللي اتحسم من معاملة تانية بيخرج لما الدليل على قاعدة البيانات يثبته. فالذاكرة
 * ما بتكبرش مع كل موظف في الشركة، والعدّاد بيفضل مضبوطاً: الصف اللي اتقري مرتين بيتحسب مرة واحدة. والسقف
 * ضعف حجم الدفعة، فتزاحم محدود يعدّي والدفعة اللي مالها مكان بتوقّف الخطوة برفض قابل لإعادة التشغيل قبل
 * أي كتابة تانية. وعند السقف بنعيد فحص الصفوف المتتبَّعة غير الموجودة في المرشّحين الحاليين، فصف اتحسم
 * من معاملة تانية بعد آخر بتر ما بيسببش رفضاً كاذباً.
 *
 * والدفعة اللي ما اتطبقتش لأن صفوفها سبق ترقيمها من معاملة تانية بتُعاد جدولتها على أساس التقدّم
 * الحقيقي: لو فضل في الشركة صفوف بلا رقم، تنتهي المعاملة وتتحرر الأقفال قبل الدفعة التالية. بعد
 * MAX_BATCH_ATTEMPTS دفعات متتالية بلا تخصيص، تفحص الخطوة حالة الشركة من لقطة واحدة. لو اكتملت تنتهي
 * بنجاح، ولو الشغل باقٍ ترجع رفضاً قابلاً لإعادة التشغيل. لو النطاق امتلأ، الخطوة بتسجّل الامتلاء
 * وبتكمّل باقي الشركات قبل إعلان خطأ الامتلاء. بعد التأكّد من الامتلاء، رفض التزاحم في شركة لاحقة
 * يسمح بالانتقال للشركة اللي بعدها. قبل تسجيل أي امتلاء، رفض التزاحم بيوقف التشغيل حسب ترتيب معرّفات
 * الشركات. أي خطأ تاني يُرمى فوراً كما هو.
 * أي دفعة خصّصت أرقاماً واتعمل لها commit بتصفّر العدّاد.
 *
 * ولو قفل المرشّحين سقط أي مرشّح (معاملة تانية رقّمته أو مسحته بين قراءتنا وقفلنا)، بتراجع المحاولة
 * للـ savepoint وبتقرأ المرشّحين كاملين بالترتيب تاني قبل أي إسناد، عشان الأقدم في التعيين ياخد
 * رقمه قبل الأحدث.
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
    // ميزانية إعادة الجدولة على مستوى الشركة مش على مستوى الجولة: جولة معادة جدولةً ما كتبتش رقم
    // واحد بتاخد ميزانية جديدة كل مرة، فكان ممكن السطر يدور على نفسه من غير ما يرجع أبداً. الحدّ
    // هو MAX_BATCH_ATTEMPTS نفسه، من غير رقم أو إعداد جديد.
    let rescheduledBatches = 0;
    try {
      for (;;) {
        const batch = await app.withTenant(companyId, (tx) =>
          numberOneBatch(tx, companyId, batchSize, tracked, maxTracked),
        );
        counts.read += batch.read;
        counts.assigned += batch.assigned;
        counts.exhausted += batch.exhausted;
        if (batch.done || batch.exhausted > 0) break;
        if (batch.assigned > 0) {
          // دفعة اتكتبت واتلزمت: ميزانية إعادة الجدولة بتبدأ من جديد.
          rescheduledBatches = 0;
          continue;
        }
        // دفعة معادة جدولةً وما كتبتش رقم: العدّاد بيزيد، والحدّ هو MAX_BATCH_ATTEMPTS.
        rescheduledBatches += 1;
        if (rescheduledBatches < MAX_BATCH_ATTEMPTS) continue;
        // الحدّ اتبلّغ: قبل الرفض لازم نعرف الشركة خلصت فعلاً ولا النطاق امتلأ، فالرفض القابل
        // لإعادة التشغيل ما ينفعش يختفي سبب حقيقي.
        const state = await app.withTenant(companyId, (tx) => inspectCompanyState(tx, companyId));
        if (state.kind === 'done') break;
        if (state.kind === 'exhausted') {
          // نفس مسار الامتلاء العادي: الشركة خلصت من حقها والنطاق امتلأ، والباقي شركات بتتعمل قبل
          // ما الخطأ يتعلن في الآخر. الرفض القابل لإعادة التشغيل مخصوص للشغل اللي فاضل.
          counts.exhausted += state.exhausted;
          break;
        }
        throw new EmployeeNumbersBatchAbandonedError();
      }
    } catch (error) {
      // خطأ تزاحم معروف بس: لو امتلاء شركة اتأكد بالفعل، نتجاوز الشركة دي ونكمّل الباقي، وبعدين
      // الامتلاء الدائم هو اللي يتعلن. أي خطأ تاني (قاعدة بيانات، مفتاح فريد، أو خطأ قاتل) يُرمى
      // كما هو من غير ما يتحوّل لرفض قابل لإعادة التشغيل.
      if (!(error instanceof EmployeeNumbersBatchAbandonedError) || counts.exhausted === 0) {
        throw error;
      }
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
 * ترتيب الأقفال (TD-4): صف العدّاد أولاً، ثم صفوف الموظفين المرشّحة بالترتيب الثابت للترقيم. أي مسار
 * تاني يأخذ العدّاد قبل صفوف الموظفين، والعكس ممنوع. قفل العدّاد اتقفل قبل الـ savepoint، فتراجع
 * المحاولة بيسيب أقفال صفوف الموظفين بس ما بيفكّش قفل العدّاد.
 *
 * ترتيب الجمل (دقة العدّ): البتر قبل قراءة المرشّحين. المعاملة في READ COMMITTED، فكل جملة بتشوف لقطة
 * مستقلة: لو القراءة جت قبل البتر، جملة تانية تقدر ترقّم صفاً متتبَّعاً بين الجملتين، فيشيله البتر من
 * المتتبَّع ويبان «جديد» في الجولة دي فيُحسب مرتين. البتر قبل القراءة بيسكر النافذة: الصف اللي بيطلع من
 * المتتبَّع بقى نهائي (رقمه اتكتب أو الصف اتمسح)، والصف النهائي ما بيرجعش بلا رقم أبداً — الكتابة
 * المدعومة ما بتمسحش رقماً ولا بترجع صفاً محذوفاً — فما فيش صف بيتقرا مرتين. ولأن البتر بييجي قبل
 * القراءة، المرشّحون المقروءين بيبقوا محميّين في المتتبَّع حتى إعادة الفحص اللي بيعملها حد السقف.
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
      // السقف هيتعدّى. قبل الرفض بنعيد فحص الصفوف المتتبَّعة غير الموجودة في المرشّحين الحاليين: يكون
      // الصف اتحسم من معاملة تانية بعد البتر، فالمتتبَّع بيكون عدّه أكبر من الحقيقة. المرشّحون
      // الحاليون محميّين من الفحص ده: لو اتشالوا من المتتبّع بعد قراءتهم، يبقوا «جدد» في الجولة الجاية
      // ويتحسبوا مرتين.
      await pruneTrackedExcept(tx, companyId, tracked, new Set(rows.map((row) => row.id)));
      if (tracked.size + fresh.length > maxTracked) {
        // المتتبَّع ملّ والصفوف الجديدة ما بتدخلش: العدّ الدقيق بقى مستحيل من غير ما نخسر صف ولا نعدّه
        // مرتين، فالخطوة بتتوقف قبل أي كتابة في الدفعة دي وتبقى قابلة لإعادة التشغيل. ده مسار السقف
        // الأول: الحدّ التاني على مستوى الشركة بيقف الجولات المعادة جدولةً (شوف `assignEmployeeNumbers`).
        throw new EmployeeNumbersBatchAbandonedError();
      }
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
      const skipped = await finishSkippedBatch(tx, companyId, rows, batchSize);
      return { read, assigned: 0, exhausted: 0, done: skipped === 'done' };
    }
  }
}

/** نتيجة إنهاء دفعة متخطّاة: الشركة خلصت، ولا فضل شغل يكمل في دفعة تانية. */
type SkippedOutcome = 'done' | 'continue';

/**
 * ينهي دفعة اتخطّت فيها صفوف سبق ترقيمها من معاملة تانية: بيقيس التقدّم الحقيقي، وبيعيد الجدولة لو
 * فضل صفوف بلا رقم، ويفضّي المعاملة عشان الأقفال تتبعت بين المعاملات.
 *
 * التخطّي معناه إن صف من المرشّحين اترقم أو اتمسح من معاملة تانية، فده تقدّم حقيقي على الشغل الباقي.
 * ولو الشركة اترقّمت كلها، الدفعة خلصت.
 *
 * فرع «مفيش تقدّم» (كل المرشّحين لسه بلا رقم) دفاعي ومش ممكن في الكتّابة المدعومة: التخطّي بيحصل
 * بس لما مرشّح يتحلّ — إما ناقص من قفل المرشّحين أو عدد الصفوف اللي اتغيّرت أقل من الخطة — والمرشّح
 * ده ما بيرجعش بلا رقم (العمود NOT NULL وما فيش كاتب بيرجّعه NULL)، فالمتبقّي أقل من المرشّحين دايماً.
 * فالفروع دي مبنية على الدليل مش على افتراض.
 *
 * @param tx معاملة الشركة
 * @param companyId الشركة الجارية
 * @param rows مرشّحو المحاولة الأخيرة
 * @param batchSize أقصى عدد صفوف
 * @returns هل الشركة خلصت
 */
async function finishSkippedBatch(
  tx: Tx,
  companyId: string,
  rows: readonly { id: string }[],
  batchSize: number,
): Promise<SkippedOutcome> {
  const pending = await countPendingCandidates(tx, companyId, rows);
  if (pending === rows.length) {
    throw new EmployeeNumbersBatchAbandonedError();
  }
  const remaining = await readNullBatch(tx, companyId, batchSize);
  if (remaining.length === 0) return 'done';
  // المعاملة دي بتخلص فبتتبت أقفال صف العدّاد وصفوف الموظفين، والدفعة الجاية بتكمّل الباقي.
  return 'continue';
}

/**
 * يفحص حالة الشركة قبل الرفض القابل لإعادة التشغيل: هل خلصت (ولا صف بلا رقم)، ولا النطاق امتلأ؟
 *
 * الفحص بيقفل صف العدّاد (TD-4) وبعدين يقرأ وجود الصفوف بلا رقم وعدد الأرقام المشغولة من العدّاد فما
 * فوق في **جملة واحدة**، فما فيش نافذة بين قراءة الشغل وقراءة الإشغال في READ COMMITTED. لو كاتب تاني
 * (مش بياخد قفل العدّاد) رقّم آخر صف بلا رقم بآخر رقم حر في النافذة دي، كانت قراءة منفصلة هتشوف شغلاً
 * ثم نطاقاً ممتلئاً فتعلن امتلاءً كاذباً والصف كله اترقم فعلاً. الجملة الواحدة بتطلع الحالة من لقطة
 * واحدة: إما الصف لسه بلا رقم فالمعنى شغل قابل لإعادة التشغيل، إما اترقم فالمعنى خلص. والخلوص له
 * الأولوية على الامتلاء.
 *
 * الامتلاء بيتّشت من **عدد** الأرقام المشغولة مقارنةً بسعة النطاق، مش من قائمة الأرقام: سعة النطاق من
 * العدّاد لآخر رقم مسموح هي `EMPLOYEE_NUMBER_MAX - العدّاد + 1`، والمشغول هو عدد الموظفين اللي أرقامهم
 * من العدّاد فما فوق. الفهرس الفريد غير الجزئي على (company_id, employee_number) بيضمن إن كل رقم
 * مشغول مرة واحدة، وconstraint النطاق بيضمن إن كل رقم مشغول داخل 1..999999. خطوة DB بتمرّر العدّاد
 * والمشغول بس لقرار `hasEmployeeNumberRangeCapacity` في نواة domain — من غير ما نولّد مليون صف ولا
 * نبني قائمة أرقام، ومن غير ما تتكرّر قاعدة الامتلاء خارج النواة.
 *
 * @param tx معاملة الشركة
 * @param companyId الشركة الجارية
 * @returns حالة الشركة: خلصت، ولا النطاق امتلأ (مع عدد الصفوف اللي ما اتقدرش ترقم)، ولا لسه فيها شغل
 */
async function inspectCompanyState(tx: Tx, companyId: string): Promise<CompanyState> {
  await ensureSequence(tx, companyId);
  const counter = await lockCounter(tx, companyId);
  if (counter === null) return { kind: 'done' };
  const [state] = await tx.execute<{ pending: number; occupied: number }>(sql`
    WITH pending AS (
      SELECT count(*)::int AS count FROM employees e
      WHERE e.company_id = ${companyId} AND e.employee_number IS NULL
    )
    SELECT pending.count AS pending,
      CASE WHEN pending.count > 0 THEN (
        SELECT count(*)::int FROM employees e
        WHERE e.company_id = ${companyId} AND e.employee_number >= ${counter}
      ) ELSE 0 END AS occupied
    FROM pending`);
  // اللقطة لازم ترجع صف واحد. الغياب معناه إن الفحص نفسه ما اتنفّذش، فالتعامل معاه كـ «خلص» يخفي
  // شغل حقيقي؛ لذلك الخطوة تفشل مغلق بدل ما تعلن نجاحاً أو امتلاءً من غير دليل.
  if (state === undefined) throw new Error('employee-number cap inspection returned no row');
  const { pending, occupied } = state;
  // الخلوص له الأولوية: مفيش صف بلا رقم في اللقطة دي، فالشركة خلصت — حتى لو النطاق ممتلئ.
  if (pending === 0) return { kind: 'done' };
  // قرار السعة حسابي خالص في نواة domain: DB بيمرّر الأدلة من اللقطة الواحدة فقط، من غير ما يولّد
  // أرقاماً أو يحسب قاعدة الامتلاء تاني.
  if (!hasEmployeeNumberRangeCapacity(counter, occupied)) {
    // الصفوف بلا رقم كلها مش هتاخد رقم: النطاق ممتلئ. عددها هو عدد الصفوف اللي ما اتقدرش ترقم.
    return { kind: 'exhausted', exhausted: pending };
  }
  return { kind: 'work' };
}

/**
 * يحاول الدفعة مرة واحدة: يخطّطها ويقفل مرشّحيها ويزرعها جوه savepoint واحد.
 *
 * الـ savepoint واحد بيغطي التخطيط والأقفال والزرع مع بعض. فتراجع المحاولة بيرجّع كل حاجة فيها،
 * وأقفال صفوف الموظفين كمان، والقفل اللي قبله (صف العدّاد) بيفضل مقفول لأنّه اتقفل قبل الـ savepoint.
 * savepoint جوّه savepoint تاني مش موجود: المحاولة واحدة من أولها لآخرها.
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
  try {
    return await tx.transaction(async (attempt): Promise<BatchAttempt> => {
      const plan = await planBatch(attempt, companyId, rows, counter);
      if (plan.kind === 'exhausted') return { kind: 'exhausted', exhausted: plan.exhausted };
      return await applyPlan(attempt, companyId, plan.assignments);
    });
  } catch (error) {
    // مرشّح اتحسم من معاملة تانية: نرجع للقراءة بدل ما نزرع على ترتيب ناقص.
    if (error === CANDIDATE_RESOLVED) return { kind: 'skipped' };
    // تصادم المفتاح الفريد: نعيد قراءة الصفوف والأرقام ونخطّط تاني.
    if (isUniqueViolation(error)) return { kind: 'conflict', error };
    throw error;
  }
}

/**
 * يخطّط أرقام الدفعة: أول رقم حر عند العدّاد أو بعده. ولو الخطة ناقصة (أو فاضية)، بيقفل صفوف
 * المرشّحين اللي لسه بلا رقم بالترتيب الثابت للترقيم وبيعيد قراءة الإشغال تحت القفل، لأن رقماً ممكن
 * يكون اتحرّر بين القراءة والقرار.
 *
 * لو القفل سقط أي مرشّح، فده معناه إن معاملة تانية رقّمته أو مسحته بين قراءتنا وقفلنا: ترتيب
 * المرشّحين اللي قرناه بقى ناقص، فالتخطيط على الناقصين هيكسّب الرقم من موظف أقدم بالتعيين
 * (FR-004). فالمحاولة بتتراجع للـ savepoint (وأقفال صفوف الموظفين كمان بتتسيب) وتُعاد قراءة
 * المرشّحين كاملين بالترتيب قبل أي إسناد.
 *
 * @param tx معاملة الشركة
 * @param companyId الشركة الجارية
 * @param rows صفوف بلا رقم
 * @param counter العدّاد المخزّن
 * @returns الخطة أو دليل الامتلاء
 */
async function planBatch(
  tx: Tx,
  companyId: string,
  rows: readonly { id: string }[],
  counter: number,
): Promise<PlanResult> {
  const plan = planAssignments(rows, counter, await readUsed(tx, companyId, counter));
  if (plan.assignments.length === rows.length)
    return { kind: 'plan', assignments: plan.assignments };
  // الخطة ناقصة: النطاق ما اتسعش لكل المرشّحين. نقفل المرشّحين اللي لسه بلا رقم (صف العدّاد متقفل قبلهم
  // حسب TD-4) وبنعيد قراءة الإشغال تحت القفل، فالصف اللي اتحرّر رقمه بين القراءة والقرار بيرجع في
  // الخطة الجديدة.
  const locked = await lockCandidates(tx, companyId, rows);
  // أي مرشّح ناقص من القفل اتحسم من معاملة تانية، فالترتيب اللي اتقرا بقى ناقص. التخطيط على
  // الناقصين هيكسّب الرقم من موظف أقدم بالتعيين، فالمحاولة بتتراجع للـ savepoint (وأقفال صفوف
  // الموظفين كمان بتتسيب) وبتقرأ المرشّحين كاملين بالترتيب تاني قبل أي إسناد.
  if (locked.length !== rows.length) throw CANDIDATE_RESOLVED;
  const fresh = planAssignments(locked, counter, await readUsed(tx, companyId, counter));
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
  await pruneTrackedExcept(tx, companyId, tracked, new Set());
}

/**
 * يثبت داخل الشركة أي صف من الصفوف المتتبَّعة غير المحميّين اتحسم: بقى له رقم أو الصف اتمسح.
 *
 * الصفوف المحميّة (المرشّحون المقروءين في الجولة دي) ما بيتفحصوش: لو اتشالوا من المتتبّع بعد قراءتهم،
 * يبقوا «جدد» في الجولة الجاية ويتحسبوا مرتين. بسقف المتتبَّع المضمون، الاستعلام بمعامل واحد (JSON) مش
 * بمعامل لكل صف.
 *
 * @param tx معاملة الشركة
 * @param companyId الشركة الجارية
 * @param tracked الصفوف المتتبَّعة
 * @param protectedIds الصفوف اللي ما تتلمسش في الفحص ده
 */
async function pruneTrackedExcept(
  tx: Tx,
  companyId: string,
  tracked: Set<string>,
  protectedIds: ReadonlySet<string>,
): Promise<void> {
  if (tracked.size === 0) return;
  const ids = [...tracked].filter((id) => !protectedIds.has(id));
  if (ids.length === 0) return;
  const pending = await tx.execute<{ id: string }>(sql`
    SELECT e.id FROM employees e
    JOIN jsonb_to_recordset(${candidatePayload(ids)}::jsonb) AS v(id uuid, ord integer) ON e.id = v.id
    WHERE e.company_id = ${companyId} AND e.employee_number IS NULL`);
  const stillPending = new Set(pending.map((row) => row.id));
  for (const id of ids) {
    if (!stillPending.has(id)) tracked.delete(id);
  }
}

/**
 * يبني حمولة JSON واحدة بمعامل واحد: معرّفات الصفوف بترتيبها. كل استعلام عن صفوف بمعرّفاتها بياخد
 * الحمولة دي كـ recordset، فعدد المعاملات يفضل واحد مهما كان عدد الصفوف.
 *
 * @param ids معرّفات الصفوف بالترتيب
 * @returns الحمولة
 */
function candidatePayload(ids: readonly string[]): string {
  return JSON.stringify(ids.map((id, index) => ({ id, ord: index })));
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
 * يقفل صفوف المرشّحين اللي لسه بلا رقم، بالترتيب الثابت للترقيم (تاريخ التعيين ثم وقت الإنشاء ثم
 * المعرّف)، فتبقى قراءة الإشغال تحت القفل صالحة: رقم اتحرّر بين القراءة والقرار ما يفلتش.
 *
 * القفل ده بيشتغل في مسار الخطة الناقصة بس: لما النطاق يتسع لكل المرشّحين، التحديث المحمي نفسه
 * بيكفي (هو بيفحص `employee_number IS NULL` وبيقفل الصف اللي بيعدّله). الأقفال دي جوه savepoint
 * المحاولة، فتراجع المحاولة بيسيبها.
 *
 * ترتيب الأقفال (TD-4): صف العدّاد متقفل قبل صفوف الموظفين، والصفوف نفسها بالترتيب ده فمفيش طريقين
 * معاكسين. القفل يمنع أي كتابة تانية على الصفوف دي حتى نهاية المعاملة.
 *
 * الاستعلام بمعامل واحد (JSON) مش بمعامل لكل صف، عشان عدد المرشّحين مضمون بحجم الدفعة.
 *
 * @param tx معاملة الشركة
 * @param companyId الشركة الجارية
 * @param rows المرشّحين بالترتيب
 * @returns المرشّحون اللي اتقفلوا وما زالوا بلا رقم، بنفس ترتيب المرشّحين
 */
async function lockCandidates(
  tx: Tx,
  companyId: string,
  rows: readonly { id: string }[],
): Promise<readonly { id: string }[]> {
  if (rows.length === 0) return [];
  const locked = await tx.execute<{ id: string }>(sql`
    SELECT e.id FROM employees e
    JOIN jsonb_to_recordset(${candidatePayload(rows.map((row) => row.id))}::jsonb) AS v(id uuid, ord integer) ON e.id = v.id
    WHERE e.company_id = ${companyId} AND e.employee_number IS NULL
    ORDER BY v.ord
    FOR NO KEY UPDATE OF e`);
  const lockedIds = new Set(locked.map((row) => row.id));
  return rows.filter((row) => lockedIds.has(row.id));
}

/**
 * يعدّ مرشّحين لسه بلا رقم: الفرق بين عدد المرشّحين وعدد اللي اتحسموا هو التقدّم الحقيقي.
 *
 * @param tx معاملة الشركة
 * @param companyId الشركة الجارية
 * @param rows المرشّحون
 * @returns عدد المرشّحين اللي ما زالوا بلا رقم
 */
async function countPendingCandidates(
  tx: Tx,
  companyId: string,
  rows: readonly { id: string }[],
): Promise<number> {
  if (rows.length === 0) return 0;
  // بنحتاج عدد المرشّحين لقياس التقدّم، فبنرجّع العدد من الاستعلام نفسه.
  const [row] = await tx.execute<{ pending: number }>(sql`
    SELECT count(*)::int AS pending FROM employees e
    JOIN jsonb_to_recordset(${candidatePayload(rows.map((row) => row.id))}::jsonb) AS v(id uuid, ord integer) ON e.id = v.id
    WHERE e.company_id = ${companyId} AND e.employee_number IS NULL`);
  // صف المجمّع مفروض موجود دايماً؛ غيابه معناه إن الفحص ما اتنفّذش، فبنفشل مغلق بدل ما نفترض تقدّماً.
  if (row === undefined) throw new Error('pending-candidate inspection returned no row');
  return row.pending;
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
 * يطبّق خطة الدفعة في جملة واحدة جوه savepoint المحاولة: تصادم المفتاح الفريد لو حدا بعد قراءة
 * الأرقام المستخدمة يترك المعاملة في حالة 25P02، والرجوع إلى الـ savepoint يرجّعها صالحة لإعادة
 * القراءة. ونفس الـ savepoint بيرجّع أقفال المرشّحين لو اتحسم أي منهم.
 *
 * @param tx معاملة الشركة
 * @param companyId الشركة الجارية
 * @param assignments الخطة
 * @returns الإسناد
 */
async function applyPlan(
  tx: Tx,
  companyId: string,
  assignments: readonly Assignment[],
): Promise<BatchAttempt> {
  if (assignments.length === 0) return { kind: 'assigned', rows: [] };
  // التحديث جوه savepoint المحاولة: تصادم المفتاح الفريد بيسيب المعاملة في حالة 25P02، والرجوع
  // للـ savepoint بيرجّعها صالحة لإعادة القراءة.
  const updated = await tx.execute<AssignedRow>(sql`
    UPDATE employees e SET employee_number = v.n
    FROM jsonb_to_recordset(${JSON.stringify(assignments)}::jsonb) AS v(id uuid, n integer)
    WHERE e.company_id = ${companyId} AND e.id = v.id AND e.employee_number IS NULL
    RETURNING e.id, e.employee_number`);
  // عدد الصفوف اللي اتغيّرت أقل من الخطة: مرشّح اتحسم من معاملة تانية بين التخطيط والزرع.
  if (updated.length !== assignments.length) throw CANDIDATE_RESOLVED;
  return { kind: 'assigned', rows: updated };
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
