import type { Tx } from '@pospay/db';
import { sql, type SQL } from 'drizzle-orm';

/** حالة يوم طلب التقييم المحفوظ على الزيارة كما تُقرأ من جدول الزيارات. */
export interface SessionRequestDayStateRead {
  readonly requestDay: string | null;
  readonly preCutover: boolean;
}

export interface ActiveLineRead {
  readonly lineId: string;
  readonly sessionId: string;
  readonly branchId: string;
  readonly occurredAt: Date;
  readonly recordedAt: Date;
  readonly businessTimezone: string;
  readonly requestDay: string | null;
  readonly ratingRecordedCutoff: Date | null;
  readonly performers: { employeeId: string; shareBps: number }[];
}

type ActiveLineRow = {
  readonly line_id: string;
  readonly session_id: string;
  readonly branch_id: string;
  readonly occurred_at: Date | string;
  readonly recorded_at: Date | string;
  readonly business_timezone: string;
  readonly rating_request_day: string | null;
  readonly rating_recorded_cutoff: Date | string | null;
  readonly employee_id: string;
  readonly share_bps: number;
};

function instant(value: Date | string): Date {
  return new Date(value instanceof Date ? value.getTime() : value);
}

// حالة يوم جدولة التقييم تقرأ البنود النشطة ومنفذيها من أوامر الخدمة (FR-B06).
export function activeLinesOfCustomerStatement(
  companyId: string,
  businessId: string,
  customerId: string,
  fromInstant: Date,
  toInstant: Date,
): SQL {
  const from = fromInstant.toISOString();
  const to = toInstant.toISOString();
  return sql`SELECT l.id AS line_id, s.id AS session_id, s.branch_id,
      s.occurred_at, s.recorded_at, s.business_timezone,
      s.rating_request_day::text AS rating_request_day,
      s.rating_recorded_cutoff AS rating_recorded_cutoff,
      p.employee_id, p.share_bps
    FROM service_sessions s
    JOIN service_lines l ON l.company_id = s.company_id AND l.business_id = s.business_id
      AND l.session_id = s.id AND l.status = 'ACTIVE'
    JOIN line_performers p ON p.company_id = l.company_id AND p.business_id = l.business_id
      AND p.line_id = l.id
    WHERE s.company_id = ${companyId} AND s.company_id = app_company_id()
      AND s.business_id = ${businessId} AND s.customer_id = ${customerId}
      AND s.occurred_at >= ${from}::timestamptz AND s.occurred_at < ${to}::timestamptz
      AND s.business_date BETWEEN (${from}::date - 1) AND (${to}::date + 1)
      AND (s.rating_pre_cutover = false OR s.rating_request_day IS NOT NULL)
    ORDER BY s.occurred_at, s.id, l.ordinal, p.performer_ordinal`;
}

export async function listActiveLinesOfCustomer(
  tx: Tx,
  companyId: string,
  businessId: string,
  customerId: string,
  fromInstant: Date,
  toInstant: Date,
): Promise<ActiveLineRead[]> {
  const rows = await tx.execute<ActiveLineRow>(
    activeLinesOfCustomerStatement(companyId, businessId, customerId, fromInstant, toInstant),
  );
  const lines = new Map<string, ActiveLineRead>();
  for (const row of rows) {
    let line = lines.get(row.line_id);
    if (line === undefined) {
      line = {
        lineId: row.line_id,
        sessionId: row.session_id,
        branchId: row.branch_id,
        occurredAt: instant(row.occurred_at),
        recordedAt: instant(row.recorded_at),
        businessTimezone: row.business_timezone,
        requestDay: row.rating_request_day,
        ratingRecordedCutoff:
          row.rating_recorded_cutoff === null ? null : instant(row.rating_recorded_cutoff),
        performers: [],
      };
      lines.set(row.line_id, line);
    }
    line.performers.push({ employeeId: row.employee_id, shareBps: row.share_bps });
  }
  return [...lines.values()];
}

/** يقرأ حالة يوم طلب التقييم المحفوظ للزيارة: يومها إن ثبت، وكونها من كوكورت ما قبل القطع. */
export async function readSessionRequestDayState(
  tx: Tx,
  companyId: string,
  businessId: string,
  sessionId: string,
): Promise<SessionRequestDayStateRead | null> {
  const rows = await tx.execute<{ rating_request_day: string | null; rating_pre_cutover: boolean }>(
    sql`
    SELECT rating_request_day::text AS rating_request_day, rating_pre_cutover
      FROM service_sessions
     WHERE company_id = ${companyId} AND company_id = app_company_id()
       AND business_id = ${businessId} AND id = ${sessionId}`,
  );
  const row = rows[0];
  if (row === undefined) return null;
  return { requestDay: row.rating_request_day, preCutover: row.rating_pre_cutover };
}

/** يقرأ لحظة تسجيل الزيارة الأصلية من جدول الزيارات دون الاعتماد على وقت تعديل أو إلحاق البنود. */
export async function readSessionRecordedAt(
  tx: Tx,
  companyId: string,
  businessId: string,
  sessionId: string,
): Promise<Date | null> {
  const rows = await tx.execute<{ recorded_at: Date | string }>(sql`
    SELECT recorded_at
      FROM service_sessions
     WHERE company_id = ${companyId} AND company_id = app_company_id()
       AND business_id = ${businessId} AND id = ${sessionId}`);
  const value = rows[0]?.recorded_at;
  return value === undefined ? null : instant(value);
}
