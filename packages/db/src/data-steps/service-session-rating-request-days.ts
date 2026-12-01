import { sql } from 'drizzle-orm';
import type postgres from 'postgres';

import type { Tx } from '../with-tenant.ts';
import type { DataStepApp } from './coverage.ts';

const BATCH_SIZE = 200;
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const RATING_DELAY_MS = 60 * MINUTE_MS;
const SEND_GRACE_MS = 30 * MINUTE_MS;

interface OpeningIntervalValue {
  readonly opens: string;
  readonly closes: string;
}

interface OpeningDayValue {
  readonly weekday: number;
  readonly intervals: readonly OpeningIntervalValue[];
}

type SessionCandidateRow = {
  readonly id: string;
  readonly business_id: string;
  readonly branch_id: string;
  readonly customer_id: string;
  readonly occurred_at: Date | string;
  readonly recorded_at: Date | string;
  readonly opening_hours: unknown;
  readonly visit_timezone: string | null;
};

type CandidateRequestRow = {
  readonly business_id: string;
  readonly branch_id: string;
  readonly customer_id: string;
  readonly business_date: string;
  readonly due_at: Date | string;
  readonly send_deadline: Date | string | null;
  readonly claimed_at: Date | string | null;
  readonly request_timezone: string | null;
};

interface ParsedRequest {
  readonly businessDate: string;
  readonly branchId: string;
  readonly dueAt: Date;
  readonly sendDeadline: Date | null;
  readonly claimedAt: Date | null;
  readonly requestTimeZone: string;
}

/**
 * رفض ثابت النص لدور ترحيل بلا تجاوز للعزل: بدون هذا التجاوز تعيد قراءة الشركات تحت FORCE RLS
 * صفر صفوف فتفشل الخطوة صامتةً دون تعبئة أي زيارة قائمة.
 */
export class ServiceSessionRatingRequestDaysRoleRefusedError extends Error {
  readonly code = '42501';
  constructor() {
    super(
      'Migration data step service-session-rating-request-days needs a superuser or BYPASSRLS migration role; it would read no companies under FORCE RLS',
    );
  }
}

/** عدّادات تعبئة يوم طلب التقييم للزيارات السابقة بلا أسماء أو بيانات مستأجرين. */
export interface ServiceSessionRatingRequestDaysResult {
  /** عدد الشركات المقروءة معرفاتها من اتصال المالك. */
  readonly companies: number;
  /** عدد الزيارات غير الموسومة المرشحة للمطابقة. */
  readonly read: number;
  /** عدد الزيارات التي ثُبِّت يوم طلب التقييم لها. */
  readonly assigned: number;
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? new Date(value.getTime()) : new Date(value);
}

function localParts(
  instant: Date,
  timeZone: string,
): { readonly date: string; readonly minutes: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    minutes: Number(get('hour')) * 60 + Number(get('minute')),
  };
}

function addCivilDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

function isoWeekdayOf(date: string): number {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return weekday === 0 ? 7 : weekday;
}

function clockMinutes(clock: string): number {
  const [hours = '0', minutes = '0'] = clock.split(':');
  return Number(hours) * 60 + Number(minutes);
}

/**
 * حد التسجيل الموثوق للزيارة: لا يأتي إلا من الموعد النهائي المحفوظ في الطلب الذي أثبت يوم
 * الزيارة، وبشرط أن يكون ذلك الطلب لفرع الزيارة نفسه. مواعيد الفرع الحالية لا تثبت شيئاً عن
 * يوم زيارة قد مضى، فبلا طلب محفوظ يبقى الحد فارغاً ولا يمنح أي أهلية.
 */
function trustedCutoffOf(visitBranchId: string, request: ParsedRequest | undefined): Date | null {
  if (request === undefined) return null;
  if (request.branchId !== visitBranchId) return null;
  return request.sendDeadline;
}

function parseOpeningHours(value: unknown): readonly OpeningDayValue[] | null {
  if (!Array.isArray(value)) return null;
  const days: OpeningDayValue[] = [];
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) continue;
    const candidate = entry as { weekday?: unknown; intervals?: unknown };
    if (typeof candidate.weekday !== 'number' || !Array.isArray(candidate.intervals)) continue;
    const intervals: OpeningIntervalValue[] = [];
    for (const item of candidate.intervals) {
      if (typeof item !== 'object' || item === null) continue;
      const interval = item as { opens?: unknown; closes?: unknown };
      if (typeof interval.opens === 'string' && typeof interval.closes === 'string') {
        intervals.push({ opens: interval.opens, closes: interval.closes });
      }
    }
    days.push({ weekday: candidate.weekday, intervals });
  }
  return days;
}

function branchRequestDayOf(
  occurredAt: Date,
  timeZone: string,
  openingHours: unknown,
): { readonly localDate: string; readonly previousDate: string; readonly branchDay: string } {
  const local = localParts(occurredAt, timeZone);
  const previousDate = addCivilDays(local.date, -1);
  const parsedHours = parseOpeningHours(openingHours);
  if (parsedHours === null || parsedHours.length === 0) {
    return { localDate: local.date, previousDate, branchDay: local.date };
  }
  const previousDay = parsedHours.find((day) => day.weekday === isoWeekdayOf(previousDate));
  const inOvernightTail = previousDay?.intervals.some(
    (interval) =>
      clockMinutes(interval.closes) < clockMinutes(interval.opens) &&
      local.minutes < clockMinutes(interval.closes),
  );
  return {
    localDate: local.date,
    previousDate,
    branchDay: inOvernightTail === true ? previousDate : local.date,
  };
}

/**
 * يثبت أن الطلب شمل الزيارة: الطلب المُطالب به يثبت الشمول بلقطة المؤدين وقت المطالبات، والطلب
 * غير المُطالب به لا يثبت شيئاً إلا إذا كان موعد استحقاقه غير مسقوف بسقف الإغلاق — فمعه تكون
 * لحظة جدولته معروفة قبل موعد الاستحقاق بساعة — وأن تكون الزيارة قد سُجِّلت قبل تلك اللحظة؛
 * فالطلب لم يرَ ما سُجّل بعد حسابه.
 */
function requestProvesCoverage(recordedAt: Date, request: ParsedRequest, closeMs: number): boolean {
  if (request.claimedAt !== null) return recordedAt.getTime() <= request.claimedAt.getTime();
  if (request.dueAt.getTime() >= closeMs) return false;
  return recordedAt.getTime() <= request.dueAt.getTime() - RATING_DELAY_MS;
}

/**
 * ذيل فترة الليل: زيارة تقع قبل وقت الإغلاق الليلي المحفوظ في يوم الطلب، فأنها من اليوم
 * المدني السابق لا من يومه، فلا يثبت طلبُ اليوم انتماءها.
 */
function fallsInOvernightTail(
  occurredAt: Date,
  closeMs: number,
  request: ParsedRequest,
): boolean {
  const closeLocal = localParts(new Date(closeMs), request.requestTimeZone);
  if (closeLocal.date <= request.businessDate) return false;
  const visitLocal = localParts(occurredAt, request.requestTimeZone);
  return visitLocal.date === request.businessDate && visitLocal.minutes < closeLocal.minutes;
}

/**
 * مطابقة قاعدة التغطية الليلية الحية في `customers/domain/request-day.ts`: نفس الفرع، وموعد نهائي
 * محفوظ، وإغلاق ليلي بعد يوم الطلب، وحد استحقاق لا يقل عن ساعة بعد الزيارة. والطلب المُطالب به
 * يثبت التغطية بلقطة المؤدين وقت المطالبات، والطلب غير المُطالب به لا يثبت شيئاً إلا بالشرط
 * المذكور في `requestProvesCoverage`.
 */
function matchesOvernightFallback(
  branchId: string,
  occurredAt: Date,
  recordedAt: Date,
  previousDate: string,
  prevReq: ParsedRequest,
): boolean {
  if (prevReq.branchId !== branchId) return false;
  if (prevReq.sendDeadline === null) return false;
  const closeMs = prevReq.sendDeadline.getTime() - SEND_GRACE_MS;
  if (localParts(new Date(closeMs), prevReq.requestTimeZone).date <= previousDate) return false;
  const occurredMs = occurredAt.getTime();
  if (occurredMs >= closeMs) return false;
  if (prevReq.dueAt.getTime() < Math.min(occurredMs + RATING_DELAY_MS, closeMs)) return false;
  if (recordedAt.getTime() > prevReq.sendDeadline.getTime()) return false;
  return requestProvesCoverage(recordedAt, prevReq, closeMs);
}

/**
 * يميّز التغطية الليلية التاريخية الغامضة عن عدم التطابق القاطع: الطلب السابق قد يكون شمل
 * الزيارة لولا أنه لا يثبتها (موعد استحقاق مسقوف أو طلب غير مُطالب به)، فتبقى الزيارة غامضة
 * ولا يجوز تثبيتها ليوم آخر على أساس توقيت الطلب التالي وحده. والطلب المُطالب به قبل تسجيل
 * الزيارة لا يمكن أن يكون شملها، فهذا عدم تطابق قاطع لا غموض.
 */
function previousDayCouldHaveCovered(
  branchId: string,
  occurredAt: Date,
  recordedAt: Date,
  previousDate: string,
  prevReq: ParsedRequest,
): boolean {
  if (prevReq.branchId !== branchId || prevReq.sendDeadline === null) return false;
  if (prevReq.claimedAt !== null && recordedAt.getTime() > prevReq.claimedAt.getTime()) return false;
  const closeMs = prevReq.sendDeadline.getTime() - SEND_GRACE_MS;
  if (localParts(new Date(closeMs), prevReq.requestTimeZone).date <= previousDate) return false;
  return occurredAt.getTime() < closeMs && recordedAt.getTime() <= prevReq.sendDeadline.getTime();
}

/**
 * مطابقة اليوم المدني السابق على الدليل المحفوظ وحده: الإغلاق التاريخي المحفوظ يحدّ لحظة
 * الزيارة، وحد الاستحقاق يثبت أن الطلب جُدول بعد الزيارة بساعة على الأقل، والموعد النهائي
 * المحفوظ يحدّ لحظة التسجيل. فلا يُشهر طلبٌ زيارةً وقعت بعد مواعيده المنقضية، ولا تغيّر
 * مواعيد الفرع الحالية هذه المطابقة.
 */
function matchesDirectPreviousDay(
  occurredAt: Date,
  recordedAt: Date,
  prevReq: ParsedRequest,
): boolean {
  if (prevReq.sendDeadline === null) return false;
  const closeMs = prevReq.sendDeadline.getTime() - SEND_GRACE_MS;
  const occurredMs = occurredAt.getTime();
  if (occurredMs >= closeMs) return false;
  if (prevReq.dueAt.getTime() < Math.min(occurredMs + RATING_DELAY_MS, closeMs)) return false;
  if (recordedAt.getTime() > prevReq.sendDeadline.getTime()) return false;
  return requestProvesCoverage(recordedAt, prevReq, closeMs);
}

/**
 * مطابقة طلب اليوم على الدليل المحفوظ وحده: موعد نهائي محفوظ يحدّ لحظة الزيارة، وإثبات
 * الشمول نفسه، ولا ذيل فترة الليل — فزيارةٌ قبل الإغلاق الليلي المحفوظ في يوم الطلب من اليوم
 * المدني السابق، فلا يثبت طلبُ اليوم انتماءها.
 */
function matchesCurrentDayRequest(
  occurredAt: Date,
  recordedAt: Date,
  currReq: ParsedRequest | undefined,
): boolean {
  if (currReq === undefined) return false;
  if (currReq.sendDeadline === null) return false;
  const closeMs = currReq.sendDeadline.getTime() - SEND_GRACE_MS;
  if (fallsInOvernightTail(occurredAt, closeMs, currReq)) return false;
  if (occurredAt.getTime() >= closeMs) return false;
  return requestProvesCoverage(recordedAt, currReq, closeMs);
}

function resolveSessionDay(
  row: SessionCandidateRow,
  byCustomerDay: ReadonlyMap<string, ParsedRequest>,
): { readonly day: string; readonly cutoff: Date | null } | null {
  const timeZone = row.visit_timezone ?? 'Asia/Kuwait';
  const occurredAt = toDate(row.occurred_at);
  const recordedAt = toDate(row.recorded_at);
  const { localDate, previousDate, branchDay } = branchRequestDayOf(
    occurredAt,
    timeZone,
    row.opening_hours,
  );
  const keyPrefix = `${row.business_id}|${row.customer_id}|`;
  const prevReq = byCustomerDay.get(`${keyPrefix}${previousDate}`);
  const currReq = byCustomerDay.get(`${keyPrefix}${localDate}`);
  const currMatches = matchesCurrentDayRequest(occurredAt, recordedAt, currReq);

  if (prevReq !== undefined) {
    if (matchesOvernightFallback(row.branch_id, occurredAt, recordedAt, previousDate, prevReq)) {
      return { day: previousDate, cutoff: trustedCutoffOf(row.branch_id, prevReq) };
    }
    if (
      branchDay === previousDate &&
      matchesDirectPreviousDay(occurredAt, recordedAt, prevReq)
    ) {
      if (currMatches && currReq?.claimedAt !== null) return null;
      return { day: previousDate, cutoff: trustedCutoffOf(row.branch_id, prevReq) };
    }
  }
  if (branchDay === localDate && currMatches) {
    // التغطية الليلية التاريخية الغامضة: إن كان الطلب السابق قادراً على شمل الزيارة لكنه لا
    // يثبتها، فلا يُكتب لليوم التالي يوم ثابت على أساس توقيت الطلب الحالي وحده، وتبقى الزيارة
    // بلا يوم مثبَّت تُحسم وقت التشغيل بساعات الفرع الفعلية.
    const ambiguous =
      prevReq !== undefined &&
      previousDayCouldHaveCovered(row.branch_id, occurredAt, recordedAt, previousDate, prevReq);
    if (ambiguous) return null;
    return { day: localDate, cutoff: trustedCutoffOf(row.branch_id, currReq) };
  }
  // ذيل فترة الليل يتبع يوم بدايته: طلب اليوم المُطالب به يثبت فقط أن الزيارة سُجّلت قبل المطالبة،
  // لا أنها تخصّ يومه، فقد استثنى حساب اليوم وقت المطالبة الزيارات الليلية لما قبله. فلا يُثبَّت
  // للزيارة يوم اليوم المحسوب محلياً إلا بدليلٍ يغطيها فعلاً، وإلا بقيت بلا يوم مثبَّت وتُحسم وقت
  // التشغيل بساعات الفرع الفعلية.
  return null;
}

/**
 * يقرأ طلبات التقييم المرشَّحة دليلاً على تغطية الزيارات، مقفلاً صفوفها بترتيب معرّف فريد
 * تصاعدي: فالموعد النهائي المحفوظ فيها يُكتب على الزيارة إلى الأبد، فلا يصحّ قراءته دون قفل
 * قد يتغيّر بعد القراءة. وترتيب القفل بالمعرّف يطابق ترتيب الأقفال في المسار الحي (قفل الطلب
 * ثم قفل الزيارة) فلا يتعارض الطرفان.
 *
 * والمفاتيح المطلوبة هي مفتاحا كل زيارة بالضبط — يومها المحسوب واليوم المدني السابق — فلا
 * يُقفل من طلبات الشركة إلا ما تحتاجه هذه الزيارات، ولا يمتد القفل إلى سنوات من طلبات
 * عملاء آخرين بسبب تاريخ متطرّف في الدفعة.
 */
async function loadCandidateRequests(
  tx: Tx,
  companyId: string,
  rows: readonly SessionCandidateRow[],
): Promise<Map<string, ParsedRequest>> {
  const keys = new Map<
    string,
    { readonly businessId: string; readonly customerId: string; readonly businessDate: string }
  >();
  for (const row of rows) {
    const timeZone = row.visit_timezone ?? 'Asia/Kuwait';
    const { localDate, previousDate } = branchRequestDayOf(
      toDate(row.occurred_at),
      timeZone,
      row.opening_hours,
    );
    for (const businessDate of [previousDate, localDate]) {
      keys.set(`${row.business_id}|${row.customer_id}|${businessDate}`, {
        businessId: row.business_id,
        customerId: row.customer_id,
        businessDate,
      });
    }
  }
  if (keys.size === 0) return new Map();
  const keyList = sql.join(
    [...keys.values()].map(
      (key) =>
        sql`(${key.businessId}::uuid, ${key.customerId}::uuid, ${key.businessDate}::date)`,
    ),
    sql`, `,
  );
  const requests = await tx.execute<CandidateRequestRow>(sql`
    SELECT r.business_id, r.branch_id, r.customer_id, r.business_date::text AS business_date,
           r.due_at, r.send_deadline, r.claimed_at,
           COALESCE(rb.timezone, rbu.timezone) AS request_timezone
    FROM rating_requests AS r
    JOIN branches AS rb ON rb.company_id = r.company_id AND rb.business_id = r.business_id AND rb.id = r.branch_id
    JOIN businesses AS rbu ON rbu.company_id = rb.company_id AND rbu.id = rb.business_id
    JOIN (VALUES ${keyList}) AS k(business_id, customer_id, business_date)
      ON k.business_id = r.business_id AND k.customer_id = r.customer_id AND k.business_date = r.business_date
    WHERE r.company_id = ${companyId}::uuid
      AND r.status IN ('SENT', 'SENDING', 'SCHEDULED')
    ORDER BY r.id ASC
    FOR SHARE OF r
  `);
  const map = new Map<string, ParsedRequest>();
  for (const req of requests) {
    map.set(`${req.business_id}|${req.customer_id}|${req.business_date}`, {
      businessDate: req.business_date,
      branchId: req.branch_id,
      dueAt: toDate(req.due_at),
      sendDeadline: req.send_deadline === null ? null : toDate(req.send_deadline),
      claimedAt: req.claimed_at === null ? null : toDate(req.claimed_at),
      requestTimeZone: req.request_timezone ?? 'Asia/Kuwait',
    });
  }
  return map;
}

async function bulkAssignSessionDays(
  tx: Tx,
  companyId: string,
  updates: readonly {
    readonly id: string;
    readonly day: string;
    readonly cutoff: Date | null;
  }[],
): Promise<number> {
  if (updates.length === 0) return 0;
  const values = sql.join(
    updates.map((entry) => {
      const cutoff = entry.cutoff === null ? null : entry.cutoff.toISOString();
      return sql`(${entry.id}::uuid, ${entry.day}::date, ${cutoff}::timestamptz)`;
    }),
    sql`, `,
  );
  const updated = await tx.execute<{ id: string }>(sql`
    WITH target AS (
      SELECT v.id, v.day, v.cutoff FROM (VALUES ${values}) AS v(id, day, cutoff) ORDER BY v.id ASC
    ),
    locked AS (
      SELECT s.id, t.day, t.cutoff, s.rating_request_day
      FROM service_sessions AS s
      JOIN target AS t ON t.id = s.id
      WHERE s.company_id = ${companyId}::uuid AND s.rating_request_day IS NULL
        AND s.rating_pre_cutover = true
      ORDER BY s.id ASC
      FOR NO KEY UPDATE OF s
    )
    UPDATE service_sessions AS s
    SET rating_request_day = locked.day,
        rating_recorded_cutoff = locked.cutoff
    FROM locked
    WHERE s.company_id = ${companyId}::uuid AND s.id = locked.id AND s.rating_request_day IS NULL
      AND s.rating_pre_cutover = true
    RETURNING s.id
  `);
  return updated.length;
}

async function backfillCompanyBatch(
  tx: Tx,
  companyId: string,
  afterId: string | null,
): Promise<{ readonly read: number; readonly assigned: number; readonly lastId: string | null }> {
  const afterFilter = afterId === null ? sql`TRUE` : sql`s.id > ${afterId}::uuid`;
  const rows = await tx.execute<SessionCandidateRow>(sql`
    SELECT s.id, s.business_id, s.branch_id, s.customer_id, s.occurred_at, s.recorded_at,
           b.opening_hours, COALESCE(b.timezone, bu.timezone) AS visit_timezone
    FROM service_sessions AS s
    JOIN branches AS b ON b.company_id = s.company_id AND b.business_id = s.business_id AND b.id = s.branch_id
    JOIN businesses AS bu ON bu.company_id = b.company_id AND bu.id = b.business_id
    WHERE s.company_id = ${companyId}::uuid AND ${afterFilter} AND s.rating_request_day IS NULL
      AND s.rating_pre_cutover = true AND s.customer_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM rating_requests AS r WHERE r.company_id = s.company_id AND r.business_id = s.business_id AND r.customer_id = s.customer_id)
    ORDER BY s.id ASC
    LIMIT ${BATCH_SIZE}
  `);
  if (rows.length === 0) return { read: 0, assigned: 0, lastId: null };
  const requests = await loadCandidateRequests(tx, companyId, rows);
  const updates = rows.flatMap((row) => {
    const resolved = resolveSessionDay(row, requests);
    return resolved === null ? [] : [{ id: row.id, day: resolved.day, cutoff: resolved.cutoff }];
  });
  const assigned = await bulkAssignSessionDays(tx, companyId, updates);
  return { read: rows.length, assigned, lastId: rows.at(-1)?.id ?? null };
}

/**
 * يعبّئ `service_sessions.rating_request_day` للزيارات السابقة التي تطابق طلب تقييم قائماً في معاملات
 * مستأجر محدودة الحجم (`withTenant` على `pospay_app`)، بالاعتماد على مواعيد فرع الزيارة نفسها لا على
 * `rating_requests.branch_id`، وتلمس كوكورت ما قبل القطع وحده (`rating_pre_cutover = true`).
 *
 * @param owner اتصال الترحيل لاكتشاف معرفات الشركات فقط
 * @param app واجهة التطبيق المقيدة بعزل الشركات
 * @returns أعداد الشركات والزيارات المقروءة والموسومة دون أسماء
 */
export async function backfillServiceSessionRatingRequestDays(
  owner: postgres.Sql,
  app: DataStepApp,
): Promise<ServiceSessionRatingRequestDaysResult> {
  const [role] = await owner<{ bypass: boolean }[]>`
    SELECT rolsuper OR rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user`;
  if (role?.bypass !== true) throw new ServiceSessionRatingRequestDaysRoleRefusedError();

  const companies = await owner<{ id: string }[]>`SELECT id FROM companies ORDER BY id`;
  const counts = { companies: companies.length, read: 0, assigned: 0 };
  for (const { id: companyId } of companies) {
    let afterId: string | null = null;
    for (;;) {
      const batch = await app.withTenant(companyId, (tx) =>
        backfillCompanyBatch(tx, companyId, afterId),
      );
      counts.read += batch.read;
      counts.assigned += batch.assigned;
      if (batch.lastId === null || batch.read < BATCH_SIZE) break;
      afterId = batch.lastId;
    }
  }
  return counts;
}
