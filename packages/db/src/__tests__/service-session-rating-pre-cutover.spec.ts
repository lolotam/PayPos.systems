import { readFile } from 'node:fs/promises';
import { sql } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { createDatabase, type Database } from '../index.ts';
import { createTestDatabase, type TestDatabase } from '../../test/test-database.ts';
import { seedTwoTenants, TENANT, USER } from '../../test/tenancy-fixtures.ts';
import { seedOrders, ORDER_IDS as ids } from '../../test/orders-fixture.ts';

const MIGRATION = new URL(
  '../../migrations/0273_2026-11-28_service-session-rating-request-day.sql',
  import.meta.url,
);

let testDb: TestDatabase, db: Database, owner: postgres.Sql;
const { A } = TENANT;
const preCutoverSession = '01920000-0000-7000-8000-000000009001';

beforeAll(async () => {
  testDb = await createTestDatabase();
  await seedTwoTenants(testDb.ownerUrl);
  owner = postgres(testDb.ownerUrl, { max: 1, onnotice: () => undefined });
  await seedOrders(owner);
  db = createDatabase({ url: testDb.appUrl, ids: { newId: () => ids.session } });
});
afterAll(async () => {
  await db?.close();
  await owner?.end();
  await testDb?.drop();
});

const asA = (query: ReturnType<typeof sql>) =>
  db.withTenant(A.company, (tx) => tx.execute(query), { userId: USER });

/** خطأ قاعدة البيانات يصل في سبب الاستثناء، فنطابق رسالته الحقيقية لا غلاف المحرك. */
async function rejected(work: Promise<unknown>, match: RegExp) {
  const error = await work.then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(Error);
  const cause = (error as Error & { cause?: Error }).cause;
  expect(cause?.message ?? (error as Error).message).toMatch(match);
}

it('PP-286 T-3: the cutover marker is true for the visits that existed and false for the visits recorded after it', async () => {
  const migration = await readFile(MIGRATION, 'utf8');
  const statements = [
    ...migration.matchAll(/ALTER TABLE "service_sessions"[^;]*rating_pre_cutover[^;]*;/g),
  ].map((match) => match[0]);
  // جملتان بالضبط: إضافة العمود بقيمة افتراضية true للصفوف القائمة، ثم قلب الافتراضي إلى false.
  expect(statements).toHaveLength(2);
  expect(statements[0]).toContain('DEFAULT true');
  expect(statements[1]).toContain('SET DEFAULT false');

  await owner`CREATE TABLE probe_service_sessions (id int primary key)`;
  await owner`INSERT INTO probe_service_sessions (id) VALUES (1)`;
  for (const statement of statements) {
    await owner.unsafe(statement.replaceAll('"service_sessions"', '"probe_service_sessions"'));
  }
  const existing = await owner<{ id: number; rating_pre_cutover: boolean }[]>`
    SELECT id, rating_pre_cutover FROM probe_service_sessions ORDER BY id`;
  expect(existing).toEqual([{ id: 1, rating_pre_cutover: true }]);

  await owner`INSERT INTO probe_service_sessions (id) VALUES (2)`;
  const after = await owner<{ id: number; rating_pre_cutover: boolean }[]>`
    SELECT id, rating_pre_cutover FROM probe_service_sessions ORDER BY id`;
  expect(after).toEqual([
    { id: 1, rating_pre_cutover: true },
    { id: 2, rating_pre_cutover: false },
  ]);
  await owner`DROP TABLE probe_service_sessions`;
});

it('PP-286 T-3: the marker is NOT NULL with a false default, so every visit recorded now is post-cutover', async () => {
  const [column] = await owner<{ is_nullable: string; column_default: string | null }[]>`
    SELECT is_nullable, column_default FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'service_sessions'
       AND column_name = 'rating_pre_cutover'`;
  expect(column).toEqual({ is_nullable: 'NO', column_default: 'false' });
  expect(
    await asA(sql`SELECT rating_pre_cutover FROM service_sessions WHERE id = ${ids.session}`),
  ).toEqual([{ rating_pre_cutover: false }]);
});

it('PP-286 T-3: the cohort of a visit never moves, and no runtime role may move it', async () => {
  // لا صلاحية UPDATE على العلامة لأي دور وقت تشغيل: الكوكورت يُقرأ ولا يُكتب.
  await rejected(
    asA(sql`UPDATE service_sessions SET rating_pre_cutover = true WHERE id = ${ids.session}`),
    /permission denied/,
  );
  // ودور الترحيل نفسه لا ينقل زيارة من كوكورت ما قبل القطع إلى كوكورت ما بعده ولا العكس.
  await rejected(
    owner`UPDATE service_sessions SET rating_pre_cutover = true
           WHERE company_id = ${A.company} AND id = ${ids.session}`,
    /rating_pre_cutover is immutable/,
  );
  await owner`INSERT INTO service_sessions(company_id,id,business_id,branch_id,customer_id,customer_name,customer_phone_masked,
    recorded_by,recorded_by_membership_id,occurred_at,recorded_at,business_date,business_timezone,late,rating_pre_cutover)
    VALUES(${A.company},${preCutoverSession},${A.business},${A.branch},${ids.customer},'Synthetic','***123',${USER},${ids.membership},
      now(),now(),current_date,'Asia/Kuwait',false,true)`;
  await rejected(
    owner`UPDATE service_sessions SET rating_pre_cutover = false
           WHERE company_id = ${A.company} AND id = ${preCutoverSession}`,
    /rating_pre_cutover is immutable/,
  );
  expect(
    await asA(sql`SELECT rating_pre_cutover FROM service_sessions WHERE id = ${ids.session}`),
  ).toEqual([{ rating_pre_cutover: false }]);
});
