import {
  allocateEmployeeNumberBatch,
  EMPLOYEE_NUMBER_MAX,
  firstFreeEmployeeNumber,
  nextEmployeeNumberCounter,
} from '@pospay/domain';
import { sql } from 'drizzle-orm';

import type { Tx } from './with-tenant.ts';

const EMPLOYEE_NUMBER_PAGE_SIZE = 256;

/**
 * نتيجة التخصيص في الذاكرة: الأرقام المسنَدة (المصفوفة مملوكة للمخصِّص ومفيش نسخة تانية منها) والعدّاد
 * التالي بالضبط.
 */
interface FreeNumberAllocation {
  readonly numbers: number[];
  readonly nextCounter: number;
}

/**
 * رفض إسناد رقم تلقائي لأن نطاق 1…999999 امتلأ.
 * الـ API يحوّله إلى 422، واستيراد الموظفين يفشل المعاينة كلها دون أن يتحرك العدّاد.
 */
export class EmployeeNumberExhaustedError extends Error {
  readonly code = 'EMPLOYEE_NUMBER_EXHAUSTED' as const;

  constructor() {
    super('EMPLOYEE_NUMBER_EXHAUSTED');
    this.name = 'EmployeeNumberExhaustedError';
  }
}

/**
 * يقفل صف عدّاد الرقم الوظيفي حتى لا يتسابق الإسناد التلقائي مع تعديل يدوي لنفس الشركة.
 * التعديل اليدوي يستعير هذا القفل ولا يحرّك العدّاد؛ الإسناد وحده يحدّثه بعد التعيين.
 *
 * @param tx معاملة الشركة المفتوحة
 * @param companyId الشركة التي يُقفل عدّادها
 * @returns الرقم التالي المخزّن كما هو
 */
export async function lockEmployeeNumberCounter(tx: Tx, companyId: string): Promise<number> {
  await tx.execute(
    sql`INSERT INTO employee_number_sequences(company_id) VALUES (${companyId}) ON CONFLICT DO NOTHING`,
  );
  const [sequence] = await tx.execute<{ next_number: number }>(
    sql`SELECT next_number FROM employee_number_sequences WHERE company_id = ${companyId} FOR UPDATE`,
  );
  if (sequence === undefined) throw new Error('EMPLOYEE_PERSISTENCE_FAILED');
  return sequence.next_number;
}

/**
 * يسند أول رقم وظيفي حر عند العدّاد أو بعده، ويقفل صف العدّاد قبل أي صف موظف.
 *
 * تستخدمه واجهة إنشاء موظف واحد، ويستخدم استيراد الملفات `assignEmployeeNumberBatch`. يشترك المساران
 * مع التعديل اليدوي في قفل صف عدّاد الشركة حسب ترتيب TD-4.
 *
 * @param tx معاملة الشركة المفتوحة
 * @param companyId الشركة التي يُحجز رقمها
 * @returns الرقم المسنَد
 */
export async function assignEmployeeNumber(tx: Tx, companyId: string): Promise<number> {
  // ترتيب الأقفال: الشركة، ثم العضويات بالمعرف، ثم أقفال معاينة الاستيراد ومفتاح التكرار (مسارات الاستيراد فقط)، ثم صف العدّاد، ثم صفوف الموظفين، ثم المرفقات والتدقيق.
  const nextNumber = await lockEmployeeNumberCounter(tx, companyId);
  const assigned = await firstUnused(tx, companyId, nextNumber);
  if (assigned === null) throw new EmployeeNumberExhaustedError();
  await tx.execute(sql`
    UPDATE employee_number_sequences
    SET next_number = GREATEST(next_number, ${nextEmployeeNumberCounter(assigned)}), updated_at = now()
    WHERE company_id = ${companyId}`);
  return assigned;
}

/**
 * يسند دفعة أرقام وظيفية متتالية في معاملة واحدة: يقفل العدّاد مرة واحدة، ويقرأ الأرقام المستخدمة في صفحات
 * مرتّبة محدودة، ويخصّص الأرقام في الذاكرة بالترتيب نفسه، ثم يحدّث العدّاد مرة واحدة.
 *
 * المسار الدفعي: كل الأرقام بتتخصّص من قفل واحد ومن قراءة واحدة لكل صفحة، وده مسار استيراد الملف. وهو
 * بيشارك القفل نفسه مع المسار المفرد والتعديل اليدوي (TD-4)، فالترتيب واحد والنتائج متسلسلة.
 *
 * @param tx معاملة الشركة المفتوحة
 * @param companyId الشركة التي تُحجز أرقامها
 * @param count عدد الأرقام المطلوب إسنادها
 * @returns الأرقام المسنَدة بالترتيب نفسه
 */
export async function assignEmployeeNumberBatch(
  tx: Tx,
  companyId: string,
  count: number,
): Promise<number[]> {
  if (!Number.isInteger(count) || count < 0) {
    throw new RangeError('count must be a non-negative integer');
  }
  if (count === 0) return [];
  // ترتيب الأقفال (TD-4): معاينة الاستيراد -> صف العدّاد -> صفوف الموظفين.
  const nextNumber = await lockEmployeeNumberCounter(tx, companyId);
  const allocation = await allocateFreeNumbers(tx, companyId, nextNumber, count);
  if (allocation === null) throw new EmployeeNumberExhaustedError();
  await tx.execute(sql`
    UPDATE employee_number_sequences
    SET next_number = GREATEST(next_number, ${allocation.nextCounter}), updated_at = now()
    WHERE company_id = ${companyId}`);
  return allocation.numbers;
}

/**
 * يقرأ الأرقام المشغولة من الشركة في صفحات مرتّبة محدودة (TD-4: 256 صفاً) ويحسب الأرقام الحرة من الفجوات
 * اللي بين الأرقام المشغولة.
 *
 * كل صفحة تُقرأ مرة واحدة والمؤشر بيتقدّم للأمام، والذاكرة مقيّدة بصفحة واحدة والمخرج المطلوب: مفيش مسح
 * تاني من أول العدّاد، ومفيش تخزين لكل الأرقام المشغولة. الأرقام الحرة بتتأكد من جولة مرتّبة، وده اللي
 * بياخد منها دالة `packages/domain`، فالترتيب/rules بتظل واحدة.
 *
 * @param tx معاملة الشركة المفتوحة
 * @param companyId الشركة التي تُحجز أرقامها
 * @param start أول رقم يُفحص
 * @param count عدد الأرقام المطلوب
 * @returns الأرقام المسنَدة والعدّاد التالي، أو null إذا امتلأ النطاق
 */
async function allocateFreeNumbers(
  tx: Tx,
  companyId: string,
  start: number,
  count: number,
): Promise<FreeNumberAllocation | null> {
  const numbers: number[] = [];
  let cursor = start;
  let readFrom = start;
  for (;;) {
    const page = await readOccupiedPage(tx, companyId, readFrom);
    for (const row of page) {
      const chunk = takeFreeRun(cursor, row.employee_number, count - numbers.length);
      if (chunk === null) return null;
      appendNumbers(numbers, chunk.numbers);
      if (numbers.length === count) return { numbers, nextCounter: chunk.next };
      cursor = row.employee_number + 1;
    }
    // صفحة ناقصة معناها أن الذيل كله مقروء، فالأرقام الحرة معروفة بدقّة.
    if (page.length < EMPLOYEE_NUMBER_PAGE_SIZE) {
      const wanted = count - numbers.length;
      const chunk = takeFreeRun(cursor, EMPLOYEE_NUMBER_MAX + 1, wanted);
      if (chunk === null || chunk.numbers.length < wanted) return null;
      appendNumbers(numbers, chunk.numbers);
      return { numbers, nextCounter: chunk.next };
    }
    const last = page[page.length - 1]?.employee_number;
    if (last === undefined) return null;
    readFrom = last + 1;
  }
}

/**
 * يضيف أرقام جولة حرة للمخزن خطوة بخطوة: النشر (push) بمعامل واحد بيقع فوق حد V8 (نحو 125 ألف معامل)
 * فيكسر على الجولة الكبيرة، والعدد المسنَد ممكن يوصل 999999.
 *
 * @param target المخزن
 * @param chunk الأرقام المضافة
 */
function appendNumbers(target: number[], chunk: readonly number[]): void {
  for (const number of chunk) target.push(number);
}

/**
 * ياخد من جولة أرقام حرة مؤكدة أرقام الدفعة المطلوبة، بنفس قواعد `packages/domain`.
 *
 * @param cursor أول الرقم الحر في الجولة
 * @param runEnd نهاية الجولة (غير شاملة)
 * @param wanted عدد الأرقام المطلوبة لسه
 * @returns الأرقام المأخوذة والرقم التالي، أو null إذا الدالة نفسها رفضت التخصيص
 */
function takeFreeRun(
  cursor: number,
  runEnd: number,
  wanted: number,
): { readonly numbers: readonly number[]; readonly next: number } | null {
  const end = Math.min(runEnd, EMPLOYEE_NUMBER_MAX + 1);
  const available = Math.max(0, end - cursor);
  const take = Math.min(available, wanted);
  if (take === 0) return { numbers: [], next: cursor };
  const chunk = allocateEmployeeNumberBatch(cursor, take, []);
  if (chunk === null) return null;
  return { numbers: chunk.numbers, next: chunk.nextCounter };
}

/**
 * يقرأ صفحة واحدة من الأرقام المشغولة، مرتّبة تصاعدياً وحدودة بالحجم الثابت.
 *
 * @param tx معاملة الشركة المفتوحة
 * @param companyId الشركة الجارية
 * @param from أول رقم يُفحص
 * @returns الأرقام المشغولة في الصفحة
 */
async function readOccupiedPage(
  tx: Tx,
  companyId: string,
  from: number,
): Promise<readonly { employee_number: number }[]> {
  return tx.execute<{ employee_number: number }>(sql`
    SELECT employee_number FROM employees
    WHERE company_id = ${companyId} AND employee_number >= ${from}
    ORDER BY employee_number
    LIMIT ${EMPLOYEE_NUMBER_PAGE_SIZE}`);
}

async function firstUnused(tx: Tx, companyId: string, start: number): Promise<number | null> {
  let candidate = start;
  for (;;) {
    const page = await tx.execute<{ employee_number: number }>(sql`
      SELECT employee_number FROM employees
      WHERE company_id = ${companyId} AND employee_number >= ${candidate}
      ORDER BY employee_number
      LIMIT ${EMPLOYEE_NUMBER_PAGE_SIZE}`);
    const numbers = page.map((row) => row.employee_number);
    const free = firstFreeEmployeeNumber(candidate, numbers);
    if (free === null) return null;
    const last = numbers[numbers.length - 1];
    if (numbers.length < EMPLOYEE_NUMBER_PAGE_SIZE || (last !== undefined && free < last))
      return free;
    candidate = free;
  }
}
