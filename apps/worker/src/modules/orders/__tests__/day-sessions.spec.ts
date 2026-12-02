import { beforeAll, afterAll, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { ORDER_IDS } from '../../../../../../packages/db/test/orders-fixture.ts';
import { TENANT } from '../../../../../../packages/db/test/tenancy-fixtures.ts';
import { assignSessionRequestDay } from '../persistence/session-request-day.writer.ts';
import {
  countSessionsSince,
  listSessionsSince,
} from '../queries/day-sessions-since.query.ts';
import {
  listActiveLinesOfCustomer,
  readSessionRecordedAt,
  readSessionRequestDayState,
} from '../queries/day-sessions.query.ts';
import { daySessionsFixture, type DaySessionsFixture } from './day-sessions.fixture.ts';

let f: DaySessionsFixture;
beforeAll(async () => {
  f = await daySessionsFixture();
});
afterAll(async () => {
  await f?.close();
});

const CUSTOMER = ORDER_IDS.customer;

/** خطأ قاعدة البيانات يصل في سبب الاستثناء، فنطابق رسالته الحقيقية لا غلاف المحرك. */
async function rejected(work: Promise<unknown>, match: RegExp): Promise<void> {
  const error = await work.then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(Error);
  const cause = (error as Error & { cause?: Error }).cause;
  expect(cause?.message ?? (error as Error).message).toMatch(match);
}

it('reads the active lines with the session recording time and the performers in ordinal order', async () => {
  const occurredAt = new Date('2026-05-05T09:00:00.000Z');
  const recordedAt = new Date('2026-05-05T09:05:00.000Z');
  const employee = await f.addEmployee();
  const session = await f.session({
    occurredAt,
    recordedAt,
    performers: [
      { employeeId: ORDER_IDS.employee, shareBps: 6000 },
      { employeeId: employee, shareBps: 4000 },
    ],
  });
  const lines = await read(f.tenant.business, CUSTOMER, occurredAt, hour(occurredAt));
  expect(lines).toHaveLength(1);
  const line = lines[0];
  expect(line?.lineId).toBe(session.lineId);
  expect(line?.sessionId).toBe(session.sessionId);
  expect(line?.branchId).toBe(f.tenant.branch);
  expect(line?.occurredAt).toEqual(occurredAt);
  expect(line?.recordedAt).toEqual(recordedAt);
  expect(line?.businessTimezone).toBe('Asia/Kuwait');
  expect(line?.performers).toEqual([
    { employeeId: ORDER_IDS.employee, shareBps: 6000 },
    { employeeId: employee, shareBps: 4000 },
  ]);
});

it('leaves out the cancelled lines and the sessions without an active line', async () => {
  const occurredAt = new Date('2026-05-06T09:00:00.000Z');
  const mixed = await f.session({ occurredAt });
  await f.addLine(mixed.sessionId, 'CANCELLED');
  const dead = await f.session({ occurredAt });
  await f.cancelLine(dead.lineId);
  const lines = await read(f.tenant.business, CUSTOMER, occurredAt, hour(occurredAt));
  expect(lines.map((line) => line.lineId)).toEqual([mixed.lineId]);
});

it('includes the session at the window start and leaves out the one at its end', async () => {
  const from = new Date('2026-05-07T09:00:00.000Z');
  const to = new Date('2026-05-07T10:00:00.000Z');
  const inside = await f.session({ occurredAt: from });
  const outside = await f.session({ occurredAt: to });
  const lines = await read(f.tenant.business, CUSTOMER, from, to);
  expect(lines.map((line) => line.sessionId)).toEqual([inside.sessionId]);
  expect(lines.map((line) => line.sessionId)).not.toContain(outside.sessionId);
});

it('leaves out the sessions of another customer and of another business', async () => {
  const occurredAt = new Date('2026-05-08T09:00:00.000Z');
  const customer = await f.addCustomer();
  const foreign = await f.session({ occurredAt, customerId: customer });
  const business = await f.addBusiness();
  const other = await f.session({ occurredAt, businessId: business.businessId });
  expect(await read(f.tenant.business, CUSTOMER, occurredAt, hour(occurredAt))).toHaveLength(0);
  const byCustomer = await read(f.tenant.business, customer, occurredAt, hour(occurredAt));
  expect(byCustomer.map((line) => line.sessionId)).toEqual([foreign.sessionId]);
  const byBusiness = await read(business.businessId, CUSTOMER, occurredAt, hour(occurredAt));
  expect(byBusiness.map((line) => line.sessionId)).toEqual([other.sessionId]);
});

it('never shows another tenant and reads nothing when the company is not the transaction tenant', async () => {
  const occurredAt = new Date('2026-05-09T09:00:00.000Z');
  await f.session({ occurredAt });
  expect(await read(f.tenant.business, CUSTOMER, occurredAt, hour(occurredAt))).toHaveLength(1);
  const foreign = await f.db.withTenant(TENANT.B.company, (tx) =>
    listActiveLinesOfCustomer(
      tx,
      TENANT.A.company,
      TENANT.A.business,
      CUSTOMER,
      occurredAt,
      hour(occurredAt),
    ),
  );
  expect(foreign).toHaveLength(0);
  const mismatch = await f.db.withTenant(f.tenant.company, (tx) =>
    listActiveLinesOfCustomer(
      tx,
      TENANT.B.company,
      TENANT.B.business,
      CUSTOMER,
      occurredAt,
      hour(occurredAt),
    ),
  );
  expect(mismatch).toHaveLength(0);
});

it('PP-286 T-3: assignSessionRequestDay persists once and keeps the first cutoff', async () => {
  const occurredAt = new Date('2026-05-10T09:00:00.000Z');
  const first = await f.session({ occurredAt });
  expect(
    await f.db.withTenant(f.tenant.company, (tx) =>
      readSessionRequestDayState(tx, f.tenant.company, f.tenant.business, first.sessionId),
    ),
  ).toEqual({ requestDay: null, preCutover: false });

  const cutoff = new Date('2026-05-10T20:29:00.000Z');
  const stored = await f.db.withTenant(f.tenant.company, (tx) =>
    assignSessionRequestDay(
      tx,
      f.tenant.company,
      f.tenant.business,
      first.sessionId,
      '2026-05-10',
      cutoff,
    ),
  );
  expect(stored).toEqual({ status: 'STORED', requestDay: '2026-05-10', recordedCutoff: cutoff });
  expect(
    await f.db.withTenant(f.tenant.company, (tx) =>
      assignSessionRequestDay(
        tx,
        f.tenant.company,
        f.tenant.business,
        first.sessionId,
        '2026-05-11',
        new Date('2026-05-11T20:29:00.000Z'),
      ),
    ),
  ).toEqual({ status: 'STORED', requestDay: '2026-05-10', recordedCutoff: cutoff });
  expect(
    await f.db.withTenant(f.tenant.company, (tx) =>
      readSessionRequestDayState(tx, f.tenant.company, f.tenant.business, first.sessionId),
    ),
  ).toEqual({ requestDay: '2026-05-10', preCutover: false });
  const lines = await read(f.tenant.business, CUSTOMER, occurredAt, hour(occurredAt));
  expect(lines[0]?.requestDay).toBe('2026-05-10');
  expect(lines[0]?.ratingRecordedCutoff).toEqual(cutoff);
});

it('PP-286 T-3: concurrent stamps keep the winning day and its cutoff', async () => {
  const occurredAt = new Date('2026-05-10T09:00:00.000Z');
  const second = await f.session({ occurredAt });
  const winners = await Promise.all([
    f.db.withTenant(f.tenant.company, (tx) =>
      assignSessionRequestDay(
        tx,
        f.tenant.company,
        f.tenant.business,
        second.sessionId,
        '2026-05-10',
        new Date('2026-05-10T20:29:00.000Z'),
      ),
    ),
    f.db.withTenant(f.tenant.company, (tx) =>
      assignSessionRequestDay(
        tx,
        f.tenant.company,
        f.tenant.business,
        second.sessionId,
        '2026-05-11',
        new Date('2026-05-11T20:29:00.000Z'),
      ),
    ),
  ]);
  expect(['2026-05-10', '2026-05-11']).toContain(winners[0]?.requestDay);
  expect(winners[1]).toEqual(winners[0]);
  expect(
    await f.db.withTenant(f.tenant.company, (tx) =>
      readSessionRequestDayState(tx, f.tenant.company, f.tenant.business, second.sessionId),
    ),
  ).toEqual({ requestDay: winners[0]?.requestDay ?? null, preCutover: false });
});

it('PP-286 T-3: an already stamped visit is not rewritten and its winning pair is read back', async () => {
  const occurredAt = new Date('2026-05-13T09:00:00.000Z');
  const session = await f.session({ occurredAt });
  const cutoff = new Date('2026-05-13T20:29:00.000Z');
  await f.db.withTenant(f.tenant.company, (tx) =>
    assignSessionRequestDay(
      tx,
      f.tenant.company,
      f.tenant.business,
      session.sessionId,
      '2026-05-13',
      cutoff,
    ),
  );
  const before = await f.owner<{ version: string }[]>`
    SELECT xmin::text AS version FROM service_sessions
    WHERE company_id = ${f.tenant.company} AND id = ${session.sessionId}`;

  // الكتابة الثانية لا تُعيد الكتابة على الصف المثبَّت سلفاً، وتقرأ القيم المحفوظة فعلاً.
  const again = await f.db.withTenant(f.tenant.company, (tx) =>
    assignSessionRequestDay(
      tx,
      f.tenant.company,
      f.tenant.business,
      session.sessionId,
      '2026-05-14',
      new Date('2026-05-14T20:29:00.000Z'),
    ),
  );
  expect(again).toEqual({ status: 'STORED', requestDay: '2026-05-13', recordedCutoff: cutoff });

  // رقم نسخة الصف لا يتغير: لم يُكتب الصف مرة أخرى ولا تفوقت عليه محفزاته.
  const after = await f.owner<{ version: string }[]>`
    SELECT xmin::text AS version FROM service_sessions
    WHERE company_id = ${f.tenant.company} AND id = ${session.sessionId}`;
  expect(after[0]?.version).toBe(before[0]?.version);
});

it('PP-286 T-3: the trusted recording cutoff is stamped with the first day and never replaced or cleared', async () => {
  const occurredAt = new Date('2026-05-11T09:00:00.000Z');
  const session = await f.session({ occurredAt });
  const cutoff = new Date('2026-05-11T20:29:00.000Z');
  await f.db.withTenant(f.tenant.company, (tx) =>
    assignSessionRequestDay(
      tx,
      f.tenant.company,
      f.tenant.business,
      session.sessionId,
      '2026-05-11',
      cutoff,
    ),
  );
  const stored = await f.owner<{ cutoff: Date | null }[]>`
    SELECT rating_recorded_cutoff AS cutoff FROM service_sessions
    WHERE company_id = ${f.tenant.company} AND id = ${session.sessionId}`;
  expect(stored[0]?.cutoff).toEqual(cutoff);

  // محاولة تغيير الحد أو مسحه مرفوضة من قاعدة البيانات مهما كان القارئ.
  await rejected(
    f.db.withTenant(f.tenant.company, (tx) =>
      tx.execute(
        sql`UPDATE service_sessions SET rating_recorded_cutoff = ${'2026-05-12T20:29:00.000Z'}::timestamptz
          WHERE company_id = ${f.tenant.company} AND id = ${session.sessionId}`,
      ),
    ),
    /rating_recorded_cutoff is immutable/,
  );
  await rejected(
    f.db.withTenant(f.tenant.company, (tx) =>
      tx.execute(
        sql`UPDATE service_sessions SET rating_recorded_cutoff = NULL
          WHERE company_id = ${f.tenant.company} AND id = ${session.sessionId}`,
      ),
    ),
    /rating_recorded_cutoff is immutable/,
  );

  const unchanged = await f.owner<{ cutoff: Date | null }[]>`
    SELECT rating_recorded_cutoff AS cutoff FROM service_sessions
    WHERE company_id = ${f.tenant.company} AND id = ${session.sessionId}`;
  expect(unchanged[0]?.cutoff).toEqual(cutoff);
});

it('PP-286 T-3: a visit without a trusted cutoff keeps it null and gains no eligibility from it', async () => {
  const occurredAt = new Date('2026-05-12T09:00:00.000Z');
  const session = await f.session({ occurredAt });
  const stored = await f.db.withTenant(f.tenant.company, (tx) =>
    assignSessionRequestDay(
      tx,
      f.tenant.company,
      f.tenant.business,
      session.sessionId,
      '2026-05-12',
      null,
    ),
  );
  expect(stored).toEqual({ status: 'STORED', requestDay: '2026-05-12', recordedCutoff: null });
  const lines = await read(f.tenant.business, CUSTOMER, occurredAt, hour(occurredAt));
  expect(lines[0]?.ratingRecordedCutoff).toBeNull();
  await rejected(
    f.db.withTenant(f.tenant.company, (tx) =>
      tx.execute(
        sql`UPDATE service_sessions SET rating_recorded_cutoff = ${'2026-05-12T20:29:00.000Z'}::timestamptz
          WHERE company_id = ${f.tenant.company} AND id = ${session.sessionId}`,
      ),
    ),
    /rating_recorded_cutoff is immutable/,
  );
});

it('PP-286 T-3: assignSessionRequestDay rejects missing, wrong-business, or foreign-tenant sessions', async () => {
  const occurredAt = new Date('2026-05-10T09:00:00.000Z');
  const session = await f.session({ occurredAt });
  const otherBusiness = await f.addBusiness();
  await expect(
    f.db.withTenant(f.tenant.company, (tx) =>
      assignSessionRequestDay(
        tx,
        f.tenant.company,
        f.tenant.business,
        '01920000-0000-7000-8000-000000009999',
        '2026-05-10',
        null,
      ),
    ),
  ).rejects.toThrow('SERVICE_SESSION_NOT_FOUND');
  await expect(
    f.db.withTenant(f.tenant.company, (tx) =>
      assignSessionRequestDay(
        tx,
        f.tenant.company,
        otherBusiness.businessId,
        session.sessionId,
        '2026-05-10',
        null,
      ),
    ),
  ).rejects.toThrow('SERVICE_SESSION_NOT_FOUND');
  await expect(
    f.db.withTenant(TENANT.B.company, (tx) =>
      assignSessionRequestDay(
        tx,
        TENANT.A.company,
        TENANT.A.business,
        session.sessionId,
        '2026-05-10',
        null,
      ),
    ),
  ).rejects.toThrow('SERVICE_SESSION_NOT_FOUND');
  expect(
    await f.db.withTenant(f.tenant.company, (tx) =>
      readSessionRequestDayState(tx, f.tenant.company, f.tenant.business, session.sessionId),
    ),
  ).toEqual({ requestDay: null, preCutover: false });
});

it('PP-286 T-3: the day state leaves out the pre-cutover visit without a proven day and keeps the proven one', async () => {
  const occurredAt = new Date('2026-05-20T09:00:00.000Z');
  const unresolved = await f.session({ occurredAt, preCutover: true });
  const proven = await f.session({ occurredAt, preCutover: true });
  const afterCutover = await f.session({ occurredAt });
  // الدليل يثبّت يوم الزيارة القديمة، فتصير مؤهلة بيومها المحفوظ.
  await f.owner`UPDATE service_sessions SET rating_request_day = '2026-05-20'::date
    WHERE company_id = ${f.tenant.company} AND id = ${proven.sessionId}`;
  const lines = await read(f.tenant.business, CUSTOMER, occurredAt, hour(occurredAt));
  const ids = lines.map((line) => line.sessionId);
  expect(ids).not.toContain(unresolved.sessionId);
  expect(ids).toContain(proven.sessionId);
  expect(ids).toContain(afterCutover.sessionId);
});

it('PP-286 T-3: the bootstrap page and count leave out the pre-cutover visit without a proven day', async () => {
  const occurredAt = new Date('2026-05-21T09:00:00.000Z');
  const unresolved = await f.session({ occurredAt, preCutover: true });
  const proven = await f.session({ occurredAt, preCutover: true });
  await f.owner`UPDATE service_sessions SET rating_request_day = '2026-05-21'::date
    WHERE company_id = ${f.tenant.company} AND id = ${proven.sessionId}`;
  const range = {
    cutoff: new Date('2000-01-01T00:00:00.000Z'),
    maxSessionId: 'ffffffff-ffff-ffff-ffff-ffffffffffff',
    recordedAtOrBefore: new Date('2100-01-01T00:00:00.000Z'),
  };
  const page = await f.db.withTenant(f.tenant.company, (tx) =>
    listSessionsSince(tx, f.tenant.company, range, null, 200),
  );
  const count = await f.db.withTenant(f.tenant.company, (tx) =>
    countSessionsSince(tx, f.tenant.company, range),
  );
  const [total] = await f.owner<{ count: number }[]>`
    SELECT count(*)::int AS count FROM service_sessions WHERE company_id = ${f.tenant.company}`;
  const [excluded] = await f.owner<{ count: number }[]>`
    SELECT count(*)::int AS count FROM service_sessions
     WHERE company_id = ${f.tenant.company} AND rating_pre_cutover = true AND rating_request_day IS NULL`;
  const ids = page.map((session) => session.sessionId);
  expect(ids).not.toContain(unresolved.sessionId);
  expect(ids).toContain(proven.sessionId);
  // العد يطابق الصفحة: الزيارات غير المحسومة خارج النطاق المحسوب للتغطية.
  expect(count).toBe((total?.count ?? 0) - (excluded?.count ?? 0));
});

it('PP-286 T-3: readSessionRecordedAt returns the stored session recorded_at and enforces tenant/business scope', async () => {
  const occurredAt = new Date('2026-05-10T21:30:00.000Z');
  const recordedAt = new Date('2026-05-10T22:00:00.000Z');
  const session = await f.session({ occurredAt, recordedAt });
  const otherBusiness = await f.addBusiness();
  const actual = await f.db.withTenant(f.tenant.company, (tx) =>
    readSessionRecordedAt(tx, f.tenant.company, f.tenant.business, session.sessionId),
  );
  expect(actual?.toISOString()).toBe(recordedAt.toISOString());
  expect(
    await f.db.withTenant(f.tenant.company, (tx) =>
      readSessionRecordedAt(tx, f.tenant.company, otherBusiness.businessId, session.sessionId),
    ),
  ).toBeNull();
  expect(
    await f.db.withTenant(TENANT.B.company, (tx) =>
      readSessionRecordedAt(tx, TENANT.A.company, TENANT.A.business, session.sessionId),
    ),
  ).toBeNull();
});

function read(businessId: string, customerId: string, from: Date, to: Date) {
  return f.db.withTenant(f.tenant.company, (tx) =>
    listActiveLinesOfCustomer(tx, f.tenant.company, businessId, customerId, from, to),
  );
}

function hour(instant: Date): Date {
  return new Date(instant.getTime() + 3_600_000);
}
