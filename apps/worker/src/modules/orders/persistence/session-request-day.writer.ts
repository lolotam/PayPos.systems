import type { Tx } from '@pospay/db';
import { sql } from 'drizzle-orm';

/**
 * نتيجة تثبيت يوم الطلب: القيم المحفوظة على صف الزيارة، أو بقاؤها بلا يوم مثبَّت.
 * الحالة الثانية هي نتيجة `PRE_CUTOVER_UNRESOLVED` بعينها: الزيارة من كوكورت ما قبل القطع
 * ولم يثبُت لها يوم، فلا يُكتب لها يوم ولا حد، وتبقى بلا طلب تقييم ولا نسبة.
 */
export type SessionRequestDayWriteResult =
  | { readonly status: 'STORED'; readonly requestDay: string; readonly recordedCutoff: Date | null }
  | {
      readonly status: 'PRE_CUTOVER_UNRESOLVED';
      readonly requestDay: null;
      readonly recordedCutoff: null;
    };

type StoredRequestDayRow = {
  readonly rating_request_day: string | null;
  readonly rating_recorded_cutoff: Date | string | null;
};

/**
 * يقرأ القيم المحفوظة على صف الزيارة داخل نفس المعاملة والمستأجر.
 *
 * @param tx معاملة المستأجر
 * @param companyId الشركة المالكة للزيارة
 * @param businessId النشاط المطلوب
 * @param sessionId معرّف الزيارة
 * @returns القيم المحفوظة أو null عند غياب الزيارة
 */
async function readStoredSessionRequestDay(
  tx: Tx,
  companyId: string,
  businessId: string,
  sessionId: string,
): Promise<StoredRequestDayRow | null> {
  const rows = await tx.execute<StoredRequestDayRow>(sql`
    SELECT rating_request_day::text AS rating_request_day, rating_recorded_cutoff
      FROM service_sessions
     WHERE company_id = ${companyId} AND company_id = app_company_id()
       AND business_id = ${businessId} AND id = ${sessionId}`);
  return rows[0] ?? null;
}

/**
 * يحفظ يوم طلب التقييم للزيارة أول مرة مع حد التسجيل الموثوق لفرعها، في كتابة واحدة ذرّية:
 * الحد يُثبَّت مع اليوم نفسه ولا يُثبَّت بعده، وقاعدة البيانات ترفض تغييره أو مسحه.
 *
 * الكتابة تشترط أن يكون يوم الطلب لم يُثبَّت بعد، فالزيارة المثبَّتة لا تُعاد كتابتها ولا
 * تفوز عليها محفِّزات الصف ولا يتغير رقم نسختها. فإن لم يُرجِع التحديث صفاً — إما لأن الكتابة
 * فازت بها أخرى أو لأن الزيارة مثبَّتة سلفاً — تُقرأ القيم المحفوظة فعلاً في مسار قراءة
 * منفصل ومستأجر محدود، فتفوز الكتابة الأولى.
 *
 * والكتابة لا تمسّ زيارة من كوكورت ما قبل القطع: علامة `rating_pre_cutover` تجعلها غير قابلة
 * للتثبيت هنا، فتبقى الزيارة بلا يوم مثبَّت إلى الأبد — إلا إذا أثبتت خطوة التعبئة `0274` يومَها
 * فتصير محفوظاً على الصف كغيرها. وهذا هو مسار الرجوع الحقيقي: القراءة المنفصلة ترى أن اليوم
 * ما زال فارغاً، فتردّ النتيجة `PRE_CUTOVER_UNRESOLVED` صريحةً بدل أن تبتلع الرفض.
 *
 * @param tx معاملة المستأجر
 * @param companyId الشركة المالكة للزيارة
 * @param businessId النشاط المطلوب
 * @param sessionId معرّف الزيارة
 * @param requestDay يوم الطلب المحسوب لأول مرة بصيغة YYYY-MM-DD
 * @param recordedCutoff حد التسجيل الموثوق لفرع الزيارة أو null بلا إغلاق معروف
 * @returns القيم المحفوظة، أو `PRE_CUTOVER_UNRESOLVED` لزيارة من كوكورت ما قبل القطع بلا يوم مثبَّت
 */
export async function assignSessionRequestDay(
  tx: Tx,
  companyId: string,
  businessId: string,
  sessionId: string,
  requestDay: string,
  recordedCutoff: Date | null,
): Promise<SessionRequestDayWriteResult> {
  const cutoff = recordedCutoff === null ? null : recordedCutoff.toISOString();
  const updated = await tx.execute<StoredRequestDayRow>(sql`
    UPDATE service_sessions
       SET rating_request_day = ${requestDay}::date,
           rating_recorded_cutoff = ${cutoff}::timestamptz
     WHERE company_id = ${companyId} AND company_id = app_company_id()
       AND business_id = ${businessId} AND id = ${sessionId}
       AND rating_request_day IS NULL
       AND rating_pre_cutover = false
     RETURNING rating_request_day::text AS rating_request_day, rating_recorded_cutoff`);
  const row = updated[0];
  if (row !== undefined && row.rating_request_day !== null) {
    return {
      status: 'STORED',
      requestDay: row.rating_request_day,
      recordedCutoff:
        row.rating_recorded_cutoff === null ? null : new Date(row.rating_recorded_cutoff),
    };
  }
  const stored = await readStoredSessionRequestDay(tx, companyId, businessId, sessionId);
  if (stored === null) throw new Error('SERVICE_SESSION_NOT_FOUND');
  if (stored.rating_request_day === null)
    return { status: 'PRE_CUTOVER_UNRESOLVED', requestDay: null, recordedCutoff: null };
  return {
    status: 'STORED',
    requestDay: stored.rating_request_day,
    recordedCutoff:
      stored.rating_recorded_cutoff === null ? null : new Date(stored.rating_recorded_cutoff),
  };
}
