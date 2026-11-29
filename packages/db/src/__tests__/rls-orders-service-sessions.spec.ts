import { sql } from 'drizzle-orm';
import postgres from 'postgres';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../index.ts';
import {
  backfillServiceSessionRatingRequestDays,
  ServiceSessionRatingRequestDaysRoleRefusedError,
} from '../data-steps/service-session-rating-request-days.ts';
import { createTestDatabase, type TestDatabase } from '../../test/test-database.ts';
import { seedTwoTenants, TENANT, USER } from '../../test/tenancy-fixtures.ts';
import { seedOrders, ORDER_IDS as ids } from '../../test/orders-fixture.ts';

let testDb: TestDatabase, db: Database, owner: postgres.Sql;
const { A, B } = TENANT;
const tables = ['service_sessions','service_lines','line_performers'] as const;
const fresh = '01920000-0000-7000-8000-000000004099';
const otherBusiness = '01920000-0000-7000-8000-000000004098';
const otherEmployee = '01920000-0000-7000-8000-000000004097';
beforeAll(async () => {
  testDb = await createTestDatabase(); await seedTwoTenants(testDb.ownerUrl);
  owner = postgres(testDb.ownerUrl, { max: 1, onnotice: () => undefined });
  await seedOrders(owner);
  await owner`INSERT INTO businesses(company_id,id,name_en,vertical_type) VALUES(${A.company},${otherBusiness},'Synthetic second business','salon')`;
  await owner`INSERT INTO employees(company_id,id,business_id,primary_branch_id,name_en,name_en_key,role_code,hire_date,employee_number)
    VALUES(${A.company},${otherEmployee},${A.business},${A.branch},'Synthetic second employee','synthetic second employee','staff','2026-01-01',2)`;
  db = createDatabase({ url: testDb.appUrl, ids: { newId: () => fresh } });
});
afterAll(async () => { await db?.close(); await owner?.end(); await testDb?.drop(); });
const asA = (query: ReturnType<typeof sql>) => db.withTenant(A.company, (tx) => tx.execute(query), { userId: USER });
const asB = (query: ReturnType<typeof sql>) => db.withTenant(B.company, (tx) => tx.execute(query), { userId: USER });
function insert(table: typeof tables[number], company: string, business: string, parent = ids.session, employee = ids.employee, share = 1, warning = false) {
  if (table === 'service_sessions') return sql`INSERT INTO service_sessions(company_id,id,business_id,branch_id,customer_id,customer_name,customer_phone_masked,
    recorded_by,recorded_by_membership_id,occurred_at,recorded_at,business_date,business_timezone,late)
    VALUES(${company},${fresh},${business},${A.branch},${ids.customer},'Synthetic','***123',${USER},${ids.membership},now(),now(),current_date,'Asia/Kuwait',false)`;
  if (table === 'service_lines') return sql`INSERT INTO service_lines(company_id,id,business_id,session_id,service_id,ordinal,input_index,status,revision,list_price,price,discount,net,
    effective_discount_bps,limit_source,limit_bps_applied,name_en,catalog_revision,rule_kind,counts_toward_threshold,has_performer_warning,recorded_by,recorded_by_membership_id,recorded_at,late)
    VALUES(${company},${fresh},${business},${parent},${ids.service},2,0,'ACTIVE',1,1.000,1.000,0.000,1.000,0,'OWNER',NULL,'Synthetic',1,'ZERO',true,false,${USER},${ids.membership},now(),false)`;
  return sql`INSERT INTO line_performers(company_id,id,business_id,line_id,employee_id,performer_ordinal,share_bps,name_en,not_clocked_in_warning,approved_leave_warning)
    VALUES(${company},${fresh},${business},${parent},${employee},2,${share},'Synthetic',${warning},false)`;
}
async function rejected(work: Promise<unknown>, match: RegExp) {
  const error = await work.then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(Error);
  const cause = (error as Error & { cause?: Error }).cause;
  expect(cause?.message ?? (error as Error).message).toMatch(match);
}
describe.each(tables)('%s forced isolation and insert-only privileges', (table) => {
  it('FORCE RLS and both policy predicates; runtime owns no table and has no bypass', async () => {
    const [row] = await owner`SELECT c.relrowsecurity,c.relforcerowsecurity,r.rolname FROM pg_class c JOIN pg_roles r ON r.oid=c.relowner WHERE c.oid=${table}::regclass`;
    expect(row).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true }); expect(row?.['rolname']).not.toBe('pospay_app');
    const [policy] = await owner`SELECT qual,with_check FROM pg_policies WHERE tablename=${table}`;
    expect(policy?.['qual']).toContain('app_company_id()'); expect(policy?.['with_check']).toContain('app_company_id()');
    const [role] = await owner`SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname='pospay_app'`;
    expect(role).toEqual({ rolsuper: false, rolbypassrls: false });
  });
  it('same ID in two companies is isolated; cross-company insert and foreign-business parents fail', async () => {
    expect(await asA(sql`SELECT company_id,id FROM ${sql.identifier(table)}`)).toEqual([{ company_id: A.company, id: table === 'service_sessions' ? ids.session : table === 'service_lines' ? ids.line : ids.performer }]);
    await rejected(asA(insert(table, B.company, B.business)), /row-level security/);
    await rejected(asA(insert(table, A.company, B.business, table === 'line_performers' ? fresh : ids.session)), /foreign key/);
  });
  it('UPDATE/DELETE/TRUNCATE are refused by actual runtime grants', async () => {
    await rejected(asA(sql`UPDATE ${sql.identifier(table)} SET business_id=${B.business}`), /permission denied/);
    await rejected(asA(sql`DELETE FROM ${sql.identifier(table)}`), table === 'line_performers' ? /change header/ : /permission denied/);
    await rejected(asA(sql`TRUNCATE ${sql.identifier(table)}`), /permission denied/);
  });
  it('same-company parents in another business are refused by the qualified FK', async () => {
    await rejected(asA(insert(table, A.company, otherBusiness, table === 'line_performers' ? ids.line : ids.session, otherEmployee)), /foreign key/);
  });
});
it('no context, pool reuse, rollback and concurrent tenant transactions never leak', async () => {
  const app = postgres(testDb.appUrl, { max: 1, onnotice: () => undefined });
  try { for (const table of tables) expect(await app.unsafe(`SELECT id FROM ${table}`)).toEqual([]); } finally { await app.end(); }
  await expect(db.withTenant(B.company, async (tx) => { await tx.execute(sql`SELECT id FROM service_sessions`); throw new Error('rollback'); })).rejects.toThrow('rollback');
  const results = await Promise.all([A.company,B.company,A.company].map((company) => db.withTenant(company, (tx) => tx.execute(sql`SELECT company_id FROM service_sessions`))));
  expect(results.map((r) => r[0]?.company_id)).toEqual([A.company,B.company,A.company]);
});
it('deferred invoker trigger rejects a line with no performers, wrong sum, or warning mismatch at commit', async () => {
  await rejected(asA(insert('service_lines', A.company, A.business)), /Invalid performer set/);
  await rejected(db.withTenant(A.company, async (tx) => {
    await tx.execute(insert('service_lines', A.company, A.business));
    await tx.execute(insert('line_performers', A.company, A.business, fresh));
  }), /Invalid performer set/);
  await rejected(db.withTenant(A.company, async (tx) => {
    await tx.execute(insert('service_lines', A.company, A.business));
    await tx.execute(insert('line_performers', A.company, A.business, fresh, ids.employee, 10000, true));
  }), /Invalid performer set/);
  const functions = await owner`SELECT proname,prosecdef FROM pg_proc WHERE proname IN ('orders_check_performers','orders_performer_consistency')`;
  expect(functions).toHaveLength(2); expect(functions.every((r) => r['prosecdef'] === false)).toBe(true);
});
it('PP-286 T-3: pospay_app may set rating_request_day once, respects RLS, and refuses clearing or changing it', async () => {
  expect(
    await asB(sql`UPDATE service_sessions SET rating_request_day = '2026-10-09'::date WHERE company_id = ${A.company} AND id = ${ids.session} RETURNING id`),
  ).toEqual([]);
  await asB(sql`UPDATE service_sessions SET rating_request_day = '2026-10-09'::date WHERE id = ${ids.session}`);
  expect(await asA(sql`SELECT rating_request_day::text AS day FROM service_sessions WHERE id = ${ids.session}`)).toEqual([{ day: null }]);
  await rejected(asA(sql`UPDATE service_sessions SET rating_request_day = NULL WHERE id = ${ids.session}`), /rating_request_day is immutable/);
  await asA(sql`UPDATE service_sessions SET rating_request_day = '2026-10-05'::date WHERE id = ${ids.session}`);
  await asA(sql`UPDATE service_sessions SET rating_request_day = '2026-10-05'::date WHERE id = ${ids.session}`);
  const stored = await asA(sql`SELECT rating_request_day::text AS day FROM service_sessions WHERE id = ${ids.session}`);
  expect(stored[0]?.['day']).toBe('2026-10-05');
  await rejected(asA(sql`UPDATE service_sessions SET rating_request_day = '2026-10-06'::date WHERE id = ${ids.session}`), /rating_request_day is immutable/);
  await rejected(asA(sql`UPDATE service_sessions SET rating_request_day = NULL WHERE id = ${ids.session}`), /rating_request_day is immutable/);
});

const cutoffSession = '01920000-0000-7000-8000-000000004150';
it('PP-286 T-3: rating_recorded_cutoff is set with the first rating_request_day and is immutable afterwards', async () => {
  await owner`INSERT INTO service_sessions(company_id,id,business_id,branch_id,customer_id,customer_name,customer_phone_masked,
    recorded_by,recorded_by_membership_id,occurred_at,recorded_at,business_date,business_timezone,late)
    VALUES(${A.company},${cutoffSession},${A.business},${A.branch},${ids.customer},'Synthetic','***123',${USER},${ids.membership},now(),now(),current_date,'Asia/Kuwait',false)`;
  // حد بلا يوم طلب مرفوض: الحد يُثبَّت مع اليوم لا وحده.
  await rejected(
    asA(sql`UPDATE service_sessions SET rating_recorded_cutoff = '2026-10-05T20:29:00Z'::timestamptz WHERE id = ${cutoffSession}`),
    /rating_recorded_cutoff requires rating_request_day/,
  );
  await asA(sql`UPDATE service_sessions SET rating_request_day = '2026-10-05'::date,
    rating_recorded_cutoff = '2026-10-05T20:29:00Z'::timestamptz WHERE id = ${cutoffSession}`);
  const stored = await asA(sql`SELECT rating_recorded_cutoff::text AS cutoff FROM service_sessions WHERE id = ${cutoffSession}`);
  expect(stored[0]?.['cutoff']).toBe('2026-10-05 20:29:00+00');
  await rejected(
    asA(sql`UPDATE service_sessions SET rating_recorded_cutoff = '2026-10-06T20:29:00Z'::timestamptz WHERE id = ${cutoffSession}`),
    /rating_recorded_cutoff is immutable/,
  );
  await rejected(
    asA(sql`UPDATE service_sessions SET rating_recorded_cutoff = NULL WHERE id = ${cutoffSession}`),
    /rating_recorded_cutoff is immutable/,
  );
  const unchanged = await asA(sql`SELECT rating_recorded_cutoff::text AS cutoff FROM service_sessions WHERE id = ${cutoffSession}`);
  expect(unchanged[0]?.['cutoff']).toBe('2026-10-05 20:29:00+00');
  expect(
    await asB(sql`UPDATE service_sessions SET rating_recorded_cutoff = '2026-10-07T20:29:00Z'::timestamptz WHERE id = ${cutoffSession} RETURNING id`),
  ).toEqual([]);
});

async function seedBackfillScenarios(idsByCase: {
  branchA: string; branchB: string; branchC: string;
  customer1: string; customer2: string; customer3: string; customer4: string; customer5: string;
  sOvernightA: string; sLaterB: string; sRemovedHours: string; sNewAfterSent: string; sPreDeployPostSentA: string; sEditedToOvernight: string;
}) {
  const overnightHours = [7, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, intervals: [{ opens: '18:00', closes: '02:00' }] }));
  const daytimeHours = [7, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, intervals: [{ opens: '10:00', closes: '23:59' }] }));
  await owner.begin(async (tx) => {
    await tx`INSERT INTO branches (company_id, id, business_id, name_en, timezone, opening_hours) VALUES
      (${A.company}, ${idsByCase.branchA}, ${A.business}, 'Branch A Kuwait Overnight', 'Asia/Kuwait', ${tx.json(overnightHours)}),
      (${A.company}, ${idsByCase.branchB}, ${A.business}, 'Branch B West Evening', 'America/New_York', ${tx.json(daytimeHours)}),
      (${A.company}, ${idsByCase.branchC}, ${A.business}, 'Branch C Daytime', 'Asia/Kuwait', ${tx.json(daytimeHours)})`;
    await tx`INSERT INTO customers (company_id, id, name, phone, locale, created_at, updated_at) VALUES
      (${A.company}, ${idsByCase.customer1}, 'Customer 1', '+96550000111', 'en', now(), now()),
      (${A.company}, ${idsByCase.customer2}, 'Customer 2', '+96550000112', 'en', now(), now()),
      (${A.company}, ${idsByCase.customer3}, 'Customer 3', '+96550000113', 'en', now(), now()),
      (${A.company}, ${idsByCase.customer4}, 'Customer 4', '+96550000114', 'en', now(), now()),
      (${A.company}, ${idsByCase.customer5}, 'Customer 5', '+96550000115', 'en', now(), now())`;
    const addSession = (id: string, branchId: string, customerId: string, occurredAt: string) => tx`
      INSERT INTO service_sessions (company_id, id, business_id, branch_id, customer_id, customer_name, customer_phone_masked,
        recorded_by, recorded_by_membership_id, occurred_at, recorded_at, business_date, business_timezone, late, rating_pre_cutover)
      VALUES (${A.company}, ${id}, ${A.business}, ${branchId}, ${customerId}, 'Customer', '***111',
        ${USER}, ${ids.membership}, ${occurredAt}::timestamptz, ${occurredAt}::timestamptz, '2026-06-14', 'Asia/Kuwait', false, true)`;
    await addSession(idsByCase.sOvernightA, idsByCase.branchA, idsByCase.customer1, '2026-06-14T21:30:00Z');
    await addSession(idsByCase.sLaterB, idsByCase.branchB, idsByCase.customer1, '2026-06-14T21:45:00Z');
    await addSession(idsByCase.sRemovedHours, idsByCase.branchC, idsByCase.customer2, '2026-06-14T21:30:00Z');
    await addSession(idsByCase.sNewAfterSent, idsByCase.branchC, idsByCase.customer3, '2026-06-14T21:15:00Z');
    await addSession(idsByCase.sPreDeployPostSentA, idsByCase.branchA, idsByCase.customer4, '2026-06-14T21:15:00Z');
    await addSession(idsByCase.sEditedToOvernight, idsByCase.branchA, idsByCase.customer5, '2026-06-14T21:30:00Z');
    const r3 = '01920000-0000-7000-8000-000000004134';
    const r4 = '01920000-0000-7000-8000-000000004136';
    const r5Prev = '01920000-0000-7000-8000-000000004137';
    const r5Curr = '01920000-0000-7000-8000-000000004138';
    await tx`INSERT INTO rating_requests (company_id, id, business_id, customer_id, business_date, branch_id, due_at, send_deadline, status) VALUES
      (${A.company}, '01920000-0000-7000-8000-000000004131', ${A.business}, ${idsByCase.customer1}, '2026-06-14', ${idsByCase.branchB}, '2026-06-14T22:45:00Z', '2026-06-15T04:29:00Z', 'SCHEDULED'),
      (${A.company}, '01920000-0000-7000-8000-000000004132', ${A.business}, ${idsByCase.customer1}, '2026-06-15', ${idsByCase.branchA}, '2026-06-15T15:00:00Z', '2026-06-15T23:30:00Z', 'SCHEDULED'),
      (${A.company}, '01920000-0000-7000-8000-000000004133', ${A.business}, ${idsByCase.customer2}, '2026-06-14', ${idsByCase.branchC}, '2026-06-14T22:30:00Z', '2026-06-14T23:30:00Z', 'SCHEDULED'),
      (${A.company}, ${r3}, ${A.business}, ${idsByCase.customer3}, '2026-06-14', ${idsByCase.branchC}, '2026-06-14T18:00:00Z', '2026-06-14T23:30:00Z', 'SCHEDULED'),
      (${A.company}, ${r4}, ${A.business}, ${idsByCase.customer4}, '2026-06-14', ${idsByCase.branchA}, '2026-06-14T18:00:00Z', '2026-06-14T23:30:00Z', 'SCHEDULED'),
      (${A.company}, ${r5Prev}, ${A.business}, ${idsByCase.customer5}, '2026-06-14', ${idsByCase.branchA}, '2026-06-14T20:59:00Z', '2026-06-14T21:29:00Z', 'SCHEDULED'),
      (${A.company}, ${r5Curr}, ${A.business}, ${idsByCase.customer5}, '2026-06-15', ${idsByCase.branchA}, '2026-06-14T22:30:00Z', '2026-06-15T21:29:00Z', 'SCHEDULED')`;
    await tx`UPDATE rating_requests SET status = 'SENDING', token_hash = decode(concat(replace(id::text, '-', ''), replace(id::text, '-', '')), 'hex'), token_key_version = 1,
      claimed_at = CASE WHEN id = ${r5Curr} THEN '2026-06-14T22:30:00Z'::timestamptz ELSE '2026-06-14T18:00:00Z'::timestamptz END,
      expires_at = CASE WHEN id = ${r5Curr} THEN '2026-06-21T22:30:00Z'::timestamptz ELSE '2026-06-21T18:00:00Z'::timestamptz END,
      ready_event_id = id
      WHERE company_id = ${A.company} AND id IN (${r3}, ${r4}, ${r5Prev}, ${r5Curr})`;
    await tx`UPDATE rating_requests SET status = 'SENT', sent_at = '2026-06-14T22:31:00Z'
      WHERE company_id = ${A.company} AND id IN (${r3}, ${r4}, ${r5Prev}, ${r5Curr})`;
  });
}

it('PP-286 T-3: backfillServiceSessionRatingRequestDays runs under withTenant, handles multi-branch overnight sessions, and distinguishes active overnight vs post-hours SENT', async () => {
  const idsByCase = {
    branchA: '01920000-0000-7000-8000-000000004101',
    branchB: '01920000-0000-7000-8000-000000004102',
    branchC: '01920000-0000-7000-8000-000000004103',
    customer1: '01920000-0000-7000-8000-000000004111',
    customer2: '01920000-0000-7000-8000-000000004112',
    customer3: '01920000-0000-7000-8000-000000004113',
    customer4: '01920000-0000-7000-8000-000000004114',
    customer5: '01920000-0000-7000-8000-000000004115',
    sOvernightA: '01920000-0000-7000-8000-000000004121',
    sLaterB: '01920000-0000-7000-8000-000000004122',
    sRemovedHours: '01920000-0000-7000-8000-000000004123',
    sNewAfterSent: '01920000-0000-7000-8000-000000004124',
    sPreDeployPostSentA: '01920000-0000-7000-8000-000000004125',
    sEditedToOvernight: '01920000-0000-7000-8000-000000004126',
  };
  await seedBackfillScenarios(idsByCase);
  const nonBypassApp = postgres(testDb.appUrl, { max: 1, onnotice: () => undefined });
  try {
    await expect(backfillServiceSessionRatingRequestDays(nonBypassApp, db)).rejects.toBeInstanceOf(
      ServiceSessionRatingRequestDaysRoleRefusedError,
    );
  } finally {
    await nonBypassApp.end();
  }
  const firstRun = await backfillServiceSessionRatingRequestDays(owner, db);
  expect(firstRun.assigned).toBeGreaterThanOrEqual(3);
  const days = await owner<{ id: string; day: string | null }[]>`
    SELECT id, rating_request_day::text AS day FROM service_sessions
    WHERE company_id = ${A.company} AND id IN (${idsByCase.sOvernightA}, ${idsByCase.sLaterB}, ${idsByCase.sRemovedHours}, ${idsByCase.sNewAfterSent}, ${idsByCase.sPreDeployPostSentA}, ${idsByCase.sEditedToOvernight})
    ORDER BY id`;
  expect(days).toEqual([
    { id: idsByCase.sOvernightA, day: '2026-06-14' },
    { id: idsByCase.sLaterB, day: '2026-06-14' },
    { id: idsByCase.sRemovedHours, day: '2026-06-14' },
    { id: idsByCase.sNewAfterSent, day: null },
    { id: idsByCase.sPreDeployPostSentA, day: null },
    { id: idsByCase.sEditedToOvernight, day: null },
  ]);
  const rerun = await backfillServiceSessionRatingRequestDays(owner, db);
  expect(rerun.assigned).toBe(0);
});

it('PP-286 T-3: the backfill writes the persisted deadline of the proven same-branch request and leaves it null without one', async () => {
  const idsByCase = {
    branchA: '01920000-0000-7000-8000-000000004201',
    branchB: '01920000-0000-7000-8000-000000004202',
    customer1: '01920000-0000-7000-8000-000000004211',
    customer2: '01920000-0000-7000-8000-000000004212',
    sOvernightA: '01920000-0000-7000-8000-000000004221',
    sNoHours: '01920000-0000-7000-8000-000000004222',
  };
  const overnightHours = [7, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, intervals: [{ opens: '18:00', closes: '02:00' }] }));
  await owner.begin(async (tx) => {
    await tx`INSERT INTO branches (company_id, id, business_id, name_en, timezone, opening_hours) VALUES
      (${A.company}, ${idsByCase.branchA}, ${A.business}, 'Branch A Kuwait Overnight', 'Asia/Kuwait', ${tx.json(overnightHours)}),
      (${A.company}, ${idsByCase.branchB}, ${A.business}, 'Branch B Kuwait No Hours', 'Asia/Kuwait', NULL)`;
    await tx`INSERT INTO customers (company_id, id, name, phone, locale, created_at, updated_at) VALUES
      (${A.company}, ${idsByCase.customer1}, 'Customer Cutoff 1', '+96550000211', 'en', now(), now()),
      (${A.company}, ${idsByCase.customer2}, 'Customer Cutoff 2', '+96550000212', 'en', now(), now())`;
    const addSession = (id: string, branchId: string, customerId: string, occurredAt: string) => tx`
      INSERT INTO service_sessions (company_id, id, business_id, branch_id, customer_id, customer_name, customer_phone_masked,
        recorded_by, recorded_by_membership_id, occurred_at, recorded_at, business_date, business_timezone, late, rating_pre_cutover)
      VALUES (${A.company}, ${id}, ${A.business}, ${branchId}, ${customerId}, 'Customer', '***211',
        ${USER}, ${ids.membership}, ${occurredAt}::timestamptz, ${occurredAt}::timestamptz, '2026-06-14', 'Asia/Kuwait', false, true)`;
    await addSession(idsByCase.sOvernightA, idsByCase.branchA, idsByCase.customer1, '2026-06-14T21:30:00Z');
    await addSession(idsByCase.sNoHours, idsByCase.branchB, idsByCase.customer2, '2026-06-14T21:30:00Z');
    await tx`INSERT INTO rating_requests (company_id, id, business_id, customer_id, business_date, branch_id, due_at, send_deadline, status) VALUES
      (${A.company}, '01920000-0000-7000-8000-000000004231', ${A.business}, ${idsByCase.customer1}, '2026-06-14', ${idsByCase.branchA}, '2026-06-14T22:45:00Z', '2026-06-14T23:30:00Z', 'SCHEDULED'),
      (${A.company}, '01920000-0000-7000-8000-000000004232', ${A.business}, ${idsByCase.customer2}, '2026-06-14', ${idsByCase.branchB}, '2026-06-14T22:30:00Z', NULL, 'SCHEDULED')`;
  });
  await backfillServiceSessionRatingRequestDays(owner, db);
  const rows = await owner<{ id: string; day: string | null; cutoff: string | null }[]>`
    SELECT id, rating_request_day::text AS day, rating_recorded_cutoff::text AS cutoff
    FROM service_sessions
    WHERE company_id = ${A.company} AND id IN (${idsByCase.sOvernightA}, ${idsByCase.sNoHours})
    ORDER BY id`;
  // الطلب الذي أثبت اليوم لفرع الزيارة نفسه: حده هو الموعد النهائي المحفوظ فيه.
  expect(rows[0]).toEqual({ id: idsByCase.sOvernightA, day: '2026-06-14', cutoff: '2026-06-14 23:30:00+00' });
  // فرع بلا إغلاق معروف: طلبه بلا موعد نهائي محفوظ، فلا دليل على يوم ولا على حد، فيبقى الاثنان فارغين.
  expect(rows[1]).toEqual({ id: idsByCase.sNoHours, day: null, cutoff: null });
});

it('PP-286 T-3: backfill leaves unscheduled overnight-tail sessions unstamped when prevReq is absent and currReq is SCHEDULED', async () => {
  const branch = '01920000-0000-7000-8000-000000004104';
  const customer6 = '01920000-0000-7000-8000-000000004116';
  const sUnscheduled = '01920000-0000-7000-8000-000000004127';
  const overnightHours = [7, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, intervals: [{ opens: '18:00', closes: '02:00' }] }));
  await owner.begin(async (tx) => {
    await tx`INSERT INTO branches (company_id, id, business_id, name_en, timezone, opening_hours) VALUES
      (${A.company}, ${branch}, ${A.business}, 'Branch Overnight Unscheduled', 'Asia/Kuwait', ${tx.json(overnightHours)})`;
    await tx`INSERT INTO customers (company_id, id, name, phone, locale, created_at, updated_at) VALUES
      (${A.company}, ${customer6}, 'Customer 6', '+96550000116', 'en', now(), now())`;
    await tx`INSERT INTO service_sessions (company_id, id, business_id, branch_id, customer_id, customer_name, customer_phone_masked,
        recorded_by, recorded_by_membership_id, occurred_at, recorded_at, business_date, business_timezone, late, rating_pre_cutover)
      VALUES (${A.company}, ${sUnscheduled}, ${A.business}, ${branch}, ${customer6}, 'Customer', '***116',
        ${USER}, ${ids.membership}, '2026-06-14T21:30:00Z'::timestamptz, '2026-06-14T21:30:00Z'::timestamptz, '2026-06-14', 'Asia/Kuwait', false, true)`;
    await tx`INSERT INTO rating_requests (company_id, id, business_id, customer_id, business_date, branch_id, due_at, send_deadline, status) VALUES
      (${A.company}, '01920000-0000-7000-8000-000000004139', ${A.business}, ${customer6}, '2026-06-15', ${branch}, '2026-06-15T15:00:00Z', '2026-06-15T23:30:00Z', 'SCHEDULED')`;
  });
  await backfillServiceSessionRatingRequestDays(owner, db);
  const rows = await owner<{ day: string | null }[]>`SELECT rating_request_day::text AS day FROM service_sessions WHERE company_id = ${A.company} AND id = ${sUnscheduled}`;
  expect(rows[0]?.day).toBeNull();
});

it('PP-286 T-3: backfill does not infer a next-day assignment from a claimed previous-day request alone', async () => {
  const branch = '01920000-0000-7000-8000-000000004105';
  const customer7 = '01920000-0000-7000-8000-000000004117';
  const sOvernightAfterClaim = '01920000-0000-7000-8000-000000004128';
  const overnightHours = [7, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, intervals: [{ opens: '18:00', closes: '02:00' }] }));
  await owner.begin(async (tx) => {
    await tx`INSERT INTO branches (company_id, id, business_id, name_en, timezone, opening_hours) VALUES
      (${A.company}, ${branch}, ${A.business}, 'Branch Overnight Claimed Prev', 'Asia/Kuwait', ${tx.json(overnightHours)})`;
    await tx`INSERT INTO customers (company_id, id, name, phone, locale, created_at, updated_at) VALUES
      (${A.company}, ${customer7}, 'Customer 7', '+96550000117', 'en', now(), now())`;
    await tx`INSERT INTO service_sessions (company_id, id, business_id, branch_id, customer_id, customer_name, customer_phone_masked,
        recorded_by, recorded_by_membership_id, occurred_at, recorded_at, business_date, business_timezone, late, rating_pre_cutover)
      VALUES (${A.company}, ${sOvernightAfterClaim}, ${A.business}, ${branch}, ${customer7}, 'Customer', '***117',
        ${USER}, ${ids.membership}, '2026-06-14T21:30:00Z'::timestamptz, '2026-06-14T21:30:00Z'::timestamptz, '2026-06-14', 'Asia/Kuwait', false, true)`;
    await tx`INSERT INTO rating_requests (company_id, id, business_id, customer_id, business_date, branch_id, due_at, send_deadline, status) VALUES
      (${A.company}, '01920000-0000-7000-8000-000000004140', ${A.business}, ${customer7}, '2026-06-14', ${branch}, '2026-06-14T18:00:00Z', '2026-06-15T04:29:00Z', 'SCHEDULED'),
      (${A.company}, '01920000-0000-7000-8000-000000004141', ${A.business}, ${customer7}, '2026-06-15', ${branch}, '2026-06-15T15:00:00Z', '2026-06-15T23:30:00Z', 'SCHEDULED')`;
    await tx`UPDATE rating_requests SET status = 'SENDING', token_hash = decode(repeat('cd', 32), 'hex'), token_key_version = 1,
      claimed_at = '2026-06-14T18:00:00Z'::timestamptz, expires_at = '2026-06-21T18:00:00Z'::timestamptz, ready_event_id = id
      WHERE company_id = ${A.company} AND id = '01920000-0000-7000-8000-000000004140'`;
    await tx`UPDATE rating_requests SET status = 'SENT', sent_at = '2026-06-14T18:01:00Z'
      WHERE company_id = ${A.company} AND id = '01920000-0000-7000-8000-000000004140'`;
  });
  await backfillServiceSessionRatingRequestDays(owner, db);
  const rows = await owner<{ day: string | null }[]>`SELECT rating_request_day::text AS day FROM service_sessions WHERE company_id = ${A.company} AND id = ${sOvernightAfterClaim}`;
  expect(rows[0]?.day).toBeNull();
});

type SeededHours = { weekday: number; intervals: { opens: string; closes: string }[] }[];

const OVERNIGHT_HOURS: SeededHours = [7, 1, 2, 3, 4, 5, 6].map((w) => ({ weekday: w, intervals: [{ opens: '18:00', closes: '02:00' }] }));
const DAYTIME_HOURS: SeededHours = [7, 1, 2, 3, 4, 5, 6].map((w) => ({ weekday: w, intervals: [{ opens: '10:00', closes: '23:59' }] }));
const seedId = (n: number) => `01920000-0000-7000-8000-${String(n).padStart(12, '0')}`;

/** يزرع فروعاً وزيارة وطلباً واحداً باختبار واحد، بمعرفات مستقلة عن باقي الملف. */
async function seedCase(c: { branches: readonly [string, ...string[]]; hours: SeededHours | null; customer: string; phone: string; session: string; occurredAt: string; recordedAt?: string; requestId: string; businessDate: string; requestBranch?: string; dueAt: string; sendDeadline: string | null; status?: string; cancelReason?: string }): Promise<void> {
  await owner.begin(async (tx) => {
    for (const b of c.branches)
      await tx`INSERT INTO branches (company_id,id,business_id,name_en,timezone,opening_hours) VALUES (${A.company},${b},${A.business},'Synthetic branch','Asia/Kuwait',${c.hours === null ? null : tx.json(c.hours)})`;
    await tx`INSERT INTO customers (company_id,id,name,phone,locale,created_at,updated_at) VALUES (${A.company},${c.customer},'Synthetic',${c.phone},'en',now(),now())`;
    await tx`INSERT INTO service_sessions (company_id,id,business_id,branch_id,customer_id,customer_name,customer_phone_masked,recorded_by,recorded_by_membership_id,occurred_at,recorded_at,business_date,business_timezone,late,rating_pre_cutover)
      VALUES (${A.company},${c.session},${A.business},${c.branches[0]},${c.customer},'Synthetic','***123',${USER},${ids.membership},${c.occurredAt}::timestamptz,${(c.recordedAt ?? c.occurredAt)}::timestamptz,'2026-06-14','Asia/Kuwait',false,true)`;
    await tx`INSERT INTO rating_requests (company_id,id,business_id,customer_id,business_date,branch_id,due_at,send_deadline,status,cancel_reason)
      VALUES (${A.company},${c.requestId},${A.business},${c.customer},${c.businessDate},${c.requestBranch ?? c.branches[0]},${c.dueAt}::timestamptz,${c.sendDeadline}::timestamptz,${c.status ?? 'SCHEDULED'},${c.cancelReason ?? null})`;
  });
}

type StampedRow = { id: string; day: string | null; cutoff: string | null };

async function readStamped(customer: string): Promise<StampedRow[]> {
  const rows = await owner<StampedRow[]>`SELECT id, rating_request_day::text AS day, rating_recorded_cutoff::text AS cutoff FROM service_sessions WHERE company_id = ${A.company} AND customer_id = ${customer} ORDER BY id`;
  return rows;
}

it('PP-286 T-3: a capped unclaimed previous-day request proves no overnight coverage', async () => {
  const branch = seedId(4401), session = seedId(4402), customer = seedId(4403);
  // الموعد مسقوف بسقف الإغلاق: الطلب غير المُطالب به لا يثبت متى جُدول، فلا يثبت تغطية.
  await seedCase({ branches: [branch], hours: OVERNIGHT_HOURS, customer, phone: '+96550000401', session, occurredAt: '2026-06-14T21:30:00Z', requestId: seedId(4404), businessDate: '2026-06-14', dueAt: '2026-06-14T23:30:00Z', sendDeadline: '2026-06-15T00:00:00Z' });
  await backfillServiceSessionRatingRequestDays(owner, db);
  expect(await readStamped(customer)).toEqual([{ id: session, day: null, cutoff: null }]);
});

it('PP-286 T-3: a cancelled previous-day or current-day request is no evidence at all', async () => {
  const overnightBranch = seedId(4411), overnightSession = seedId(4412), overnightCustomer = seedId(4413);
  await seedCase({ branches: [overnightBranch], hours: OVERNIGHT_HOURS, customer: overnightCustomer, phone: '+96550000411', session: overnightSession, occurredAt: '2026-06-14T21:30:00Z', requestId: seedId(4414), businessDate: '2026-06-14', dueAt: '2026-06-14T22:45:00Z', sendDeadline: '2026-06-14T23:30:00Z', status: 'CANCELLED', cancelReason: 'NO_ACTIVE_LINE' });
  const daytimeBranch = seedId(4415), daytimeSession = seedId(4416), daytimeCustomer = seedId(4417);
  await seedCase({ branches: [daytimeBranch], hours: DAYTIME_HOURS, customer: daytimeCustomer, phone: '+96550000415', session: daytimeSession, occurredAt: '2026-06-14T10:00:00Z', requestId: seedId(4418), businessDate: '2026-06-14', dueAt: '2026-06-14T11:00:00Z', sendDeadline: '2026-06-14T21:29:00Z', status: 'CANCELLED', cancelReason: 'NO_ACTIVE_LINE' });
  await backfillServiceSessionRatingRequestDays(owner, db);
  expect([...(await readStamped(overnightCustomer)), ...(await readStamped(daytimeCustomer))]).toEqual([{ id: overnightSession, day: null, cutoff: null }, { id: daytimeSession, day: null, cutoff: null }]);
});

it('PP-286 T-3: the cutoff is the persisted deadline of the request, not the present-day close', async () => {
  const branch = seedId(4421), session = seedId(4422), customer = seedId(4423);
  // الموعد المحفوظ مختلف عن إغلاق الساعات الحالية (21:29Z)، فالمحفوظ هو الحد.
  await seedCase({ branches: [branch], hours: DAYTIME_HOURS, customer, phone: '+96550000421', session, occurredAt: '2026-06-14T10:00:00Z', requestId: seedId(4424), businessDate: '2026-06-14', dueAt: '2026-06-14T11:00:00Z', sendDeadline: '2026-06-14T21:00:00Z' });
  await backfillServiceSessionRatingRequestDays(owner, db);
  expect(await readStamped(customer)).toEqual([{ id: session, day: '2026-06-14', cutoff: '2026-06-14 21:00:00+00' }]);
});

it('PP-286 T-3: a request of another branch or without a deadline leaves the cutoff empty', async () => {
  const visitBranch = seedId(4431), otherBranch = seedId(4432), wrongBranchSession = seedId(4433), wrongBranchCustomer = seedId(4434);
  // طلب فرع آخر: يثبت يوم الزيارة ولا يثبت حد فرعها.
  await seedCase({ branches: [visitBranch, otherBranch], hours: DAYTIME_HOURS, customer: wrongBranchCustomer, phone: '+96550000431', session: wrongBranchSession, occurredAt: '2026-06-14T10:00:00Z', requestId: seedId(4435), businessDate: '2026-06-14', requestBranch: otherBranch, dueAt: '2026-06-14T11:00:00Z', sendDeadline: '2026-06-14T21:00:00Z' });
  const noDeadlineBranch = seedId(4436), noDeadlineSession = seedId(4437), noDeadlineCustomer = seedId(4438);
  // طلب بلا موعد نهائي محفوظ: يثبت اليوم ولا يثبت حداً.
  await seedCase({ branches: [noDeadlineBranch], hours: DAYTIME_HOURS, customer: noDeadlineCustomer, phone: '+96550000436', session: noDeadlineSession, occurredAt: '2026-06-14T10:00:00Z', requestId: seedId(4439), businessDate: '2026-06-14', dueAt: '2026-06-14T11:00:00Z', sendDeadline: null });
  await backfillServiceSessionRatingRequestDays(owner, db);
  expect([...(await readStamped(wrongBranchCustomer)), ...(await readStamped(noDeadlineCustomer))]).toEqual([{ id: wrongBranchSession, day: '2026-06-14', cutoff: null }, { id: noDeadlineSession, day: '2026-06-14', cutoff: null }]);
});

it('PP-286 T-3: a claimed current-day request does not stamp an overnight-tail visit of the previous branch day', async () => {
  const branch = seedId(4441), session = seedId(4442), customer = seedId(4443);
  // ذيل فترة الليل يتبع يوم بدايته (2026-06-14) لا اليوم المحلي للزيارة (2026-06-15).
  await seedCase({ branches: [branch], hours: OVERNIGHT_HOURS, customer, phone: '+96550000441', session, occurredAt: '2026-06-14T21:30:00Z', requestId: seedId(4444), businessDate: '2026-06-15', dueAt: '2026-06-14T22:30:00Z', sendDeadline: '2026-06-15T21:29:00Z' });
  // الطلب الحالي مُطالب به: المطالبة تثبت أن الزيارة سُجّلت قبلها، لا أنها تخصّ يومه.
  await owner`UPDATE rating_requests SET status = 'SENDING', token_hash = decode(repeat('ef', 32), 'hex'), token_key_version = 1,
    claimed_at = '2026-06-14T22:30:00Z'::timestamptz, expires_at = '2026-06-21T22:30:00Z'::timestamptz, ready_event_id = id
    WHERE company_id = ${A.company} AND id = ${seedId(4444)}`;
  await backfillServiceSessionRatingRequestDays(owner, db);
  expect(await readStamped(customer)).toEqual([{ id: session, day: null, cutoff: null }]);
});

/** يعبّئ أيام الزيارات ويقرأ ما خُزّن للعميل. */
async function backfillRows(customer: string): Promise<StampedRow[]> {
  await backfillServiceSessionRatingRequestDays(owner, db);
  return readStamped(customer);
}

it('PP-286 T-3: an unclaimed request proves nothing for a visit recorded after it was computed', async () => {
  const branch = seedId(4451), session = seedId(4452), customer = seedId(4453);
  // ذيل فترة الليل: زيارة 00:30 local على 2026-06-15 تنتمي ليوم 2026-06-14. وطلب ذلك اليوم غير
  // مسقوف، فموعد استحقاقه 22:30Z أي أن لحظة جدولته 21:30Z، والزيارة سُجّلت 21:45Z بعد حسابه.
  await seedCase({ branches: [branch], hours: OVERNIGHT_HOURS, customer, phone: '+96550000451', session, occurredAt: '2026-06-14T21:30:00Z', recordedAt: '2026-06-14T21:45:00Z', requestId: seedId(4454), businessDate: '2026-06-14', dueAt: '2026-06-14T22:30:00Z', sendDeadline: '2026-06-14T23:30:00Z' });
  expect(await backfillRows(customer)).toEqual([{ id: session, day: null, cutoff: null }]);
});

it('PP-286 T-3: an ambiguous legacy overnight stays unstamped when the next day has a competing request', async () => {
  const branch = seedId(4461), session = seedId(4462), customer = seedId(4463);
  // ساعات الفرع صارت نهارية، لكن طلب اليوم المدني السابق محفوظ بإغلاق ليلي 02:00 وموعد مسقوف
  // عليه، فلا يثبت شمل الزيارة، ويبقى غامضاً.
  await seedCase({ branches: [branch], hours: DAYTIME_HOURS, customer, phone: '+96550000461', session, occurredAt: '2026-06-14T21:15:00Z', requestId: seedId(4464), businessDate: '2026-06-14', dueAt: '2026-06-14T23:30:00Z', sendDeadline: '2026-06-15T00:00:00Z' });
  await owner`INSERT INTO rating_requests (company_id,id,business_id,customer_id,business_date,branch_id,due_at,send_deadline,status) VALUES (${A.company},${seedId(4465)},${A.business},${customer},'2026-06-15',${branch},'2026-06-15T15:00:00Z','2026-06-15T20:29:00Z','SCHEDULED')`;
  expect(await backfillRows(customer)).toEqual([{ id: session, day: null, cutoff: null }]);
});

it('PP-286 T-3: the backfill waits for a concurrent change of the request deadline before writing it', async () => {
  const branch = seedId(4471), session = seedId(4472), customer = seedId(4473);
  await seedCase({ branches: [branch], hours: DAYTIME_HOURS, customer, phone: '+96550000471', session, occurredAt: '2026-06-14T10:00:00Z', requestId: seedId(4474), businessDate: '2026-06-14', dueAt: '2026-06-14T11:00:00Z', sendDeadline: '2026-06-14T21:00:00Z' });
  let releaseUpdate!: () => void, markUpdated!: () => void;
  const updateGate = new Promise<void>((resolve) => { releaseUpdate = resolve; });
  const updated = new Promise<void>((resolve) => { markUpdated = resolve; });
  const change = owner.begin(async (tx) => {
    await tx`UPDATE rating_requests SET send_deadline = '2026-06-14T22:00:00Z'::timestamptz WHERE company_id = ${A.company} AND id = ${seedId(4474)}`;
    markUpdated();
    await updateGate;
  });
  await updated;
  let finished = false;
  const backfill = backfillServiceSessionRatingRequestDays(owner, db).then((r) => { finished = true; return r; });
  await delay(500);
  // الطلب مقفل في معاملة أخرى، فالتعبئة لا تكتب حداً قديماً.
  expect(finished).toBe(false);
  releaseUpdate();
  await Promise.all([change, backfill]);
  expect(await readStamped(customer)).toEqual([{ id: session, day: '2026-06-14', cutoff: '2026-06-14 22:00:00+00' }]);
});
