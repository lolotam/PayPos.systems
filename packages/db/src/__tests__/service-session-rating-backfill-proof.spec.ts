import { sql } from 'drizzle-orm';
import postgres from 'postgres';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createDatabase, type Database } from '../index.ts';
import { backfillServiceSessionRatingRequestDays } from '../data-steps/service-session-rating-request-days.ts';
import { createTestDatabase, type TestDatabase } from '../../test/test-database.ts';
import { seedTwoTenants, TENANT, USER } from '../../test/tenancy-fixtures.ts';
import { seedOrders, ORDER_IDS as ids } from '../../test/orders-fixture.ts';

let testDb: TestDatabase, db: Database, owner: postgres.Sql;
const asApp = (query: ReturnType<typeof sql>) =>
  db.withTenant(A.company, (tx) => tx.execute(query), { userId: USER });
const { A } = TENANT;
const fresh = '01920000-0000-7000-8000-000000005099';

beforeAll(async () => {
  testDb = await createTestDatabase();
  await seedTwoTenants(testDb.ownerUrl);
  owner = postgres(testDb.ownerUrl, { max: 3, onnotice: () => undefined });
  await seedOrders(owner);
  db = createDatabase({ url: testDb.appUrl, ids: { newId: () => fresh } });
});
afterAll(async () => {
  await db?.close();
  await owner?.end();
  await testDb?.drop();
});

type SeededHours = { weekday: number; intervals: { opens: string; closes: string }[] }[];

/**
 * مواعيد الفروع الليلية 18:00-02:00: وهي مواعيد الفرع الحالية في كل الحالات، فلا يقرّرها
 * شيء — يوم الزيارة يثبته الدليل المحفوظ وحده.
 */
const OVERNIGHT_HOURS: SeededHours = [7, 1, 2, 3, 4, 5, 6].map((w) => ({
  weekday: w,
  intervals: [{ opens: '18:00', closes: '02:00' }],
}));
const DAYTIME_HOURS: SeededHours = [7, 1, 2, 3, 4, 5, 6].map((w) => ({
  weekday: w,
  intervals: [{ opens: '10:00', closes: '23:59' }],
}));
const seedId = (n: number) => `01920000-0000-7000-8000-${String(n).padStart(12, '0')}`;

type StampedRow = { id: string; day: string | null; cutoff: string | null };

/**
 * يقرأ صفوف الزيارات المختبَرة مع يوم طلب التقييم وحد تسجيله المحفوظين.
 *
 * @param customer معرّف العميل المختبَر
 * @returns صفوف الزيارات مرتبة بمعرّفها
 */
async function readStamped(customer: string): Promise<StampedRow[]> {
  return owner<StampedRow[]>`SELECT id, rating_request_day::text AS day, rating_recorded_cutoff::text AS cutoff
    FROM service_sessions WHERE company_id = ${A.company} AND customer_id = ${customer} ORDER BY id`;
}

/**
 * ينتظر أن تُحجب كتابةٌ فعلاً خلف قفل في قاعدة بيانات هذا الاختبار، فيرى الاختبار الحجبَ لا
 * مجرد تأخّر: المراقب مقصور على `datname = current_database()` ومستثنٍ اتصاله هو، ويتوقع نص
 * الاستعلام المحجوب تحديداً فلا يحسبه استعلام آخر محجوب في القاعدة المشتركة.
 *
 * @param expected جزء نص الاستعلام المحجوب المتوقع
 * @returns نص الاستعلام المحجوب، أو نص فارغ إن لم يُحجب شيء
 */
async function waitForLockedBackend(expected: string): Promise<string> {
  const deadline = Date.now() + 5000;
  for (;;) {
    const rows = await owner<{ text: string }[]>`SELECT COALESCE(string_agg(query, ' | '), '') AS text FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND state = 'active' AND pid <> pg_backend_pid() AND query LIKE ${'%' + expected + '%'}`;
    const text = rows[0]?.text ?? '';
    if (text.length > 0) return text;
    if (Date.now() > deadline) return '';
    await delay(50);
  }
}

/**
 * يزرع زيارة قبل القطع وطلب تقييم واحداً، بفرع واحد وساعات معلومة.
 *
 * @param c معطيات الحالة المختبَرة
 * @returns لا شيء
 */
async function seedCase(c: {
  branches: readonly [string, ...string[]];
  hours: SeededHours | null;
  customer: string;
  phone: string;
  session: string;
  occurredAt: string;
  recordedAt?: string;
  requestId: string;
  businessDate: string;
  requestBranch?: string;
  dueAt: string;
  sendDeadline: string | null;
  status?: string;
}): Promise<void> {
  await owner.begin(async (tx) => {
    for (const b of c.branches)
      await tx`INSERT INTO branches (company_id,id,business_id,name_en,timezone,opening_hours) VALUES (${A.company},${b},${A.business},'Synthetic branch','Asia/Kuwait',${c.hours === null ? null : tx.json(c.hours)})`;
    await tx`INSERT INTO customers (company_id,id,name,phone,locale,created_at,updated_at) VALUES (${A.company},${c.customer},'Synthetic',${c.phone},'en',now(),now())`;
    await tx`INSERT INTO service_sessions (company_id,id,business_id,branch_id,customer_id,customer_name,customer_phone_masked,recorded_by,recorded_by_membership_id,occurred_at,recorded_at,business_date,business_timezone,late,rating_pre_cutover)
      VALUES (${A.company},${c.session},${A.business},${c.branches[0]},${c.customer},'Synthetic','***123',${USER},${ids.membership},${c.occurredAt}::timestamptz,${(c.recordedAt ?? c.occurredAt)}::timestamptz,'2026-06-14','Asia/Kuwait',false,true)`;
    await tx`INSERT INTO rating_requests (company_id,id,business_id,customer_id,business_date,branch_id,due_at,send_deadline,status)
      VALUES (${A.company},${c.requestId},${A.business},${c.customer},${c.businessDate},${c.requestBranch ?? c.branches[0]},${c.dueAt}::timestamptz,${c.sendDeadline}::timestamptz,${c.status ?? 'SCHEDULED'})`;
  });
}

/**
 * يشغّل خطوة التعبئة ثم يقرأ صفوف الزيارات المختبَرة.
 *
 * @param customer معرّف العميل المختبَر
 * @returns صفوف الزيارات بعد التعبئة
 */
async function backfillRows(customer: string): Promise<StampedRow[]> {
  await backfillServiceSessionRatingRequestDays(owner, db);
  return readStamped(customer);
}

/**
 * يطلب مطالبة طلب التقييم المختبَر، فتصير لحظة المطالبات دليل الشمول.
 *
 * @param requestId معرّف الطلب المختبَر
 * @param claimedAt لحظة المطالبات
 * @returns لا شيء
 */
async function claimRequest(requestId: string, claimedAt: string): Promise<void> {
  await owner`UPDATE rating_requests SET status = 'SENDING', token_hash = decode(md5(id::text) || md5(id::text), 'hex'), token_key_version = 1, claimed_at = ${claimedAt}::timestamptz, expires_at = (${claimedAt}::timestamptz + interval '7 days'), ready_event_id = id
    WHERE company_id = ${A.company} AND id = ${requestId}`;
}

it('PP-286 T-3: a current-day request proves nothing for a visit recorded after it was computed', async () => {
  const branch = seedId(5601), session = seedId(5602), customer = seedId(5603);
  // زيارة نهارية وقعت 10:00Z وسُجّلت 12:00Z، والطلب اليومي غير مُطالب به بموعد استحقاق
  // 11:00Z — أي أن الطلب جُدول قبل تسجيل الزيارة، فالطلب لم يرَ ما سُجّل بعد حسابه.
  await seedCase({
    branches: [branch], hours: DAYTIME_HOURS, customer, phone: '+965500005601', session,
    occurredAt: '2026-06-14T10:00:00Z', recordedAt: '2026-06-14T12:00:00Z', requestId: seedId(5604),
    businessDate: '2026-06-14', dueAt: '2026-06-14T11:00:00Z', sendDeadline: '2026-06-14T21:00:00Z',
  });
  expect(await backfillRows(customer)).toEqual([{ id: session, day: null, cutoff: null }]);
});

it('PP-286 T-3: a capped current-day request proves nothing', async () => {
  const branch = seedId(5611), session = seedId(5612), customer = seedId(5613);
  // موعد الاستحقاق مسقوف بسقف الإغلاق المحفوظ، فلا يثبت أن الطلب جُدول بعد الزيارة بساعة.
  await seedCase({
    branches: [branch], hours: DAYTIME_HOURS, customer, phone: '+965500005611', session,
    occurredAt: '2026-06-14T10:00:00Z', requestId: seedId(5614), businessDate: '2026-06-14',
    dueAt: '2026-06-14T20:30:00Z', sendDeadline: '2026-06-14T21:00:00Z',
  });
  expect(await backfillRows(customer)).toEqual([{ id: session, day: null, cutoff: null }]);
});

it('PP-286 T-3: a legacy overnight visit stays unstamped when the branch hours were removed before the migration', async () => {
  const branch = seedId(5621), session = seedId(5622), customer = seedId(5623);
  // ساعات الفرع صارت نهارية قبل الترحيل، فالزيارة الليلية 00:30 local صارت تُحسب في اليوم
  // المدني، والطلب اليومي المُطالب به لزيارةٍ لاحقة وإغلاقه الليلي المحفوظ لا يثبتان ذيل
  // فترة الليل: ذيل الليل من اليوم المدني السابق لا من يومه.
  await seedCase({
    branches: [branch], hours: DAYTIME_HOURS, customer, phone: '+965500005621', session,
    occurredAt: '2026-06-14T21:30:00Z', requestId: seedId(5624), businessDate: '2026-06-15',
    dueAt: '2026-06-15T13:00:00Z', sendDeadline: '2026-06-15T23:30:00Z',
  });
  await claimRequest(seedId(5624), '2026-06-15T12:00:00Z');
  expect(await backfillRows(customer)).toEqual([{ id: session, day: null, cutoff: null }]);
});

it('PP-286 T-3: a visit after the historical close is not stamped by the previous-day request', async () => {
  const branch = seedId(5631), session = seedId(5632), customer = seedId(5633);
  // الإغلاق التاريخي المحفوظ 21:15Z والزيارة وقعت 21:30Z بعده، فلا يثبت الطلب السابق شمولها
  // ولو سبقت الموعد النهائي المحفوظ.
  await seedCase({
    branches: [branch], hours: OVERNIGHT_HOURS, customer, phone: '+965500005631', session,
    occurredAt: '2026-06-14T21:30:00Z', requestId: seedId(5634), businessDate: '2026-06-14',
    dueAt: '2026-06-14T21:45:00Z', sendDeadline: '2026-06-14T21:45:00Z',
  });
  await claimRequest(seedId(5634), '2026-06-14T22:00:00Z');
  expect(await backfillRows(customer)).toEqual([{ id: session, day: null, cutoff: null }]);
});

it('PP-286 T-3: a previous-day request claimed before the recording is a mismatch, not an ambiguity', async () => {
  const branch = seedId(5641), session = seedId(5642), customer = seedId(5643);
  // الطلب السابق مُطالب به 00:30Z والزيارة سُجّلت 01:10Z بعده، فهو لم يشملها قطعاً. والطلب
  // اليومي يثبت الزيارة وحدها، فلا يمنعه vetoٌ على أساس طلبٍ لم يشملها.
  await seedCase({
    branches: [branch], hours: DAYTIME_HOURS, customer, phone: '+965500005641', session,
    occurredAt: '2026-06-15T01:00:00Z', recordedAt: '2026-06-15T01:10:00Z', requestId: seedId(5644),
    businessDate: '2026-06-14', dueAt: '2026-06-15T02:00:00Z', sendDeadline: '2026-06-15T02:00:00Z',
  });
  await claimRequest(seedId(5644), '2026-06-15T00:30:00Z');
  await owner`INSERT INTO rating_requests (company_id,id,business_id,customer_id,business_date,branch_id,due_at,send_deadline,status)
    VALUES (${A.company},${seedId(5645)},${A.business},${customer},'2026-06-15',${branch},'2026-06-15T03:00:00Z','2026-06-15T21:00:00Z','SCHEDULED')`;
  expect(await backfillRows(customer)).toEqual([
    { id: session, day: '2026-06-15', cutoff: '2026-06-15 21:00:00+00' },
  ]);
});

it('PP-286 T-3: the backfill waits for a concurrent change of the request deadline before writing it', async () => {
  const branch = seedId(5671), session = seedId(5672), customer = seedId(5673);
  await seedCase({
    branches: [branch], hours: DAYTIME_HOURS, customer, phone: '+965500005671', session,
    occurredAt: '2026-06-14T10:00:00Z', requestId: seedId(5674), businessDate: '2026-06-14',
    dueAt: '2026-06-14T11:00:00Z', sendDeadline: '2026-06-14T21:00:00Z',
  });
  let releaseUpdate!: () => void, markUpdated!: () => void;
  const updateGate = new Promise<void>((resolve) => { releaseUpdate = resolve; });
  const updated = new Promise<void>((resolve) => { markUpdated = resolve; });
  // اتصال منفصل للتغيير المتزامن: فسحة المالك التي تشغّل التعبئة تبقى طليقة وتصل إلى قراءة
  // الدليل المحجوبة خلف القفل.
  const changeOwner = postgres(testDb.ownerUrl, { max: 1, onnotice: () => undefined });
  const change = changeOwner.begin(async (tx) => {
    await tx`UPDATE rating_requests SET send_deadline = '2026-06-14T22:00:00Z'::timestamptz WHERE company_id = ${A.company} AND id = ${seedId(5674)}`;
    markUpdated();
    await updateGate;
  });
  await updated;
  let finished = false;
  const backfill = backfillServiceSessionRatingRequestDays(owner, db).then((r) => { finished = true; return r; });
  const failures: unknown[] = [];
  try {
    // التعبئة محجوبة فعلاً خلف قفل الطلب، لا متأخرة فقط. والمراقب مقصور على قاعدة بيانات هذا
    // الاختبار ويتوقع جملة قراءة الدليل بعينها، فنتحقق من قراءة الدليل لا من ذيل جملة أخرى.
    expect(await waitForLockedBackend('FROM rating_requests AS r')).toContain('FROM rating_requests AS r');
    expect(finished).toBe(false);
  } finally {
    releaseUpdate();
    for (const entry of await Promise.allSettled([change, backfill]))
      if (entry.status === 'rejected') failures.push(entry.reason);
    await changeOwner.end();
  }
  if (failures.length > 0) throw failures[0];
  expect(await readStamped(customer)).toEqual([{ id: session, day: '2026-06-14', cutoff: '2026-06-14 22:00:00+00' }]);
});

it('PP-286 T-3: the backfill locks only the request keys the batch needs', async () => {
  const nearBranch = seedId(5681), nearSession = seedId(5682), nearCustomer = seedId(5683);
  const farBranch = seedId(5685), farSession = seedId(5686), farCustomer = seedId(5687);
  const unrelatedRequest = seedId(5688);
  // زيارة في 14 يونيو وزيارة أخرى في 20 يونيو، وبينهما طلب في 16 يونيو لا تحتاجه أيٌّ من
  // زيارتي الدفعة: يوماهما المحسوبان هما 13 و14 يونيو، و19 و20 يونيو.
  await seedCase({
    branches: [nearBranch], hours: DAYTIME_HOURS, customer: nearCustomer, phone: '+965500005681',
    session: nearSession, occurredAt: '2026-06-14T10:00:00Z', requestId: seedId(5684),
    businessDate: '2026-06-14', dueAt: '2026-06-14T11:00:00Z', sendDeadline: '2026-06-14T21:00:00Z',
  });
  await seedCase({
    branches: [farBranch], hours: DAYTIME_HOURS, customer: farCustomer, phone: '+965500005685',
    session: farSession, occurredAt: '2026-06-20T10:00:00Z', requestId: seedId(5689),
    businessDate: '2026-06-20', dueAt: '2026-06-20T11:00:00Z', sendDeadline: '2026-06-20T21:00:00Z',
  });
  await owner`INSERT INTO rating_requests (company_id,id,business_id,customer_id,business_date,branch_id,due_at,send_deadline,status)
    VALUES (${A.company},${unrelatedRequest},${A.business},${nearCustomer},'2026-06-16',${nearBranch},'2026-06-16T11:00:00Z','2026-06-16T21:00:00Z','SCHEDULED')`;
  let releaseUpdate!: () => void, markUpdated!: () => void;
  const updateGate = new Promise<void>((resolve) => { releaseUpdate = resolve; });
  const updated = new Promise<void>((resolve) => { markUpdated = resolve; });
  const changeOwner = postgres(testDb.ownerUrl, { max: 1, onnotice: () => undefined });
  const change = changeOwner.begin(async (tx) => {
    await tx`UPDATE rating_requests SET send_deadline = '2026-06-16T22:00:00Z'::timestamptz WHERE company_id = ${A.company} AND id = ${unrelatedRequest}`;
    markUpdated();
    await updateGate;
  });
  await updated;
  const backfill = backfillServiceSessionRatingRequestDays(owner, db).then(() => 'done' as const);
  const failures: unknown[] = [];
  const outcome = await (async () => {
    try {
      return await Promise.race([backfill, delay(5000).then(() => 'blocked' as const)]);
    } finally {
      releaseUpdate();
      for (const entry of await Promise.allSettled([change, backfill]))
        if (entry.status === 'rejected') failures.push(entry.reason);
      await changeOwner.end();
    }
  })();
  if (failures.length > 0) throw failures[0];
  // التعبئة لا تقفل إلا مفاتيح الدفعة، فطلب 16 يونيو غير المرتبط بزيارتها لا يحجبها.
  expect(outcome).toBe('done');
});

it('PP-286 T-3: the pre-0273 write path commits on the migrated schema before the worker is recreated', async () => {
  const branch = seedId(5651), customer = seedId(5652), session = seedId(5653), requestId = seedId(5654);
  await owner.begin(async (tx) => {
    await tx`INSERT INTO branches (company_id,id,business_id,name_en,timezone,opening_hours) VALUES (${A.company},${branch},${A.business},'Legacy branch','Asia/Kuwait',${tx.json(DAYTIME_HOURS)})`;
    await tx`INSERT INTO customers (company_id,id,name,phone,locale,created_at,updated_at) VALUES (${A.company},${customer},'Legacy','+965500005651','en',now(),now())`;
    await tx`INSERT INTO rating_requests (company_id,id,business_id,customer_id,business_date,branch_id,due_at,send_deadline,status)
      VALUES (${A.company},${requestId},${A.business},${customer},'2026-06-14',${branch},'2026-06-14T11:00:00Z','2026-06-14T21:00:00Z','SCHEDULED')`;
  });
  // مسار الكتابة القديم: لا يذكر أعمدة الكوكورت ولا حدود التسجيل، فيأخذ القيم الافتراضية. وهو
  // يكتب بدور العامل القديم (pospay_app) داخل معاملة المستأجر، لا باتصال المالك، فالاختبار
  // يثبت أن ذلك الدور ما زال يستطيع الكتابة على المخطط بعد الترحيل.
  await asApp(sql`INSERT INTO service_sessions (company_id,id,business_id,branch_id,customer_id,customer_name,customer_phone_masked,recorded_by,recorded_by_membership_id,occurred_at,recorded_at,business_date,business_timezone,late)
    VALUES (${A.company},${session},${A.business},${branch},${customer},'Legacy','***651',${USER},${ids.membership},'2026-06-14T10:00:00Z'::timestamptz,'2026-06-14T10:00:00Z'::timestamptz,'2026-06-14','Asia/Kuwait',false)`);
  // مسار التحديث القديم: تغيير موعد الطلب النهائي، وهو ما كانت تفعله نسخة العامل القديمة.
  await asApp(sql`UPDATE rating_requests SET send_deadline = '2026-06-14T22:00:00Z'::timestamptz WHERE company_id = ${A.company} AND id = ${requestId}`);
  const rows = await owner<{ preCutover: boolean; day: string | null }[]>`
    SELECT rating_pre_cutover AS "preCutover", rating_request_day::text AS day
    FROM service_sessions WHERE company_id = ${A.company} AND id = ${session}`;
  // الزيارة التي أنشأها العامل القديم بعد الترحيل تأخذ علامة الكوكورت الافتراضية false، فهي
  // زيارة حية لا زيارة قديمة، ويومها يبقى فارغاً حتى يثبته المسار الحي الجديد.
  expect(rows[0]).toEqual({ preCutover: false, day: null });
  const deadline = await owner<{ deadline: string }[]>`
    SELECT send_deadline::text AS deadline FROM rating_requests WHERE company_id = ${A.company} AND id = ${requestId}`;
  expect(deadline[0]?.deadline).toBe('2026-06-14 22:00:00+00');
});

it('PP-286 T-3: the pre-0273 write path waits for the migration table lock and commits after it', async () => {
  const branch = seedId(5661), customer = seedId(5662), session = seedId(5663);
  await owner.begin(async (tx) => {
    await tx`INSERT INTO branches (company_id,id,business_id,name_en,timezone,opening_hours) VALUES (${A.company},${branch},${A.business},'Legacy branch','Asia/Kuwait',${tx.json(DAYTIME_HOURS)})`;
    await tx`INSERT INTO customers (company_id,id,name,phone,locale,created_at,updated_at) VALUES (${A.company},${customer},'Legacy','+965500005661','en',now(),now())`;
  });
  let releaseLock!: () => void, markLocked!: () => void;
  const lockGate = new Promise<void>((resolve) => {
    releaseLock = resolve;
  });
  const locked = new Promise<void>((resolve) => {
    markLocked = resolve;
  });
  // قفل الجدول الذي تحتاجه ترحيل 0273 أثناء إضافة الأعمدة: قفل الحصري على service_sessions.
  const migrationLock = owner.begin(async (tx) => {
    await tx`LOCK TABLE service_sessions IN ACCESS EXCLUSIVE MODE`;
    markLocked();
    await lockGate;
  });
  await locked;
  // مسار الكتابة القديم ينتظر قفل الترحيل ثم يكتب بعد إفلاته، بدور العامل القديم وداخل معاملة
  // المستأجر، لا باتصال المالك.
  const write = asApp(sql`INSERT INTO service_sessions (company_id,id,business_id,branch_id,customer_id,customer_name,customer_phone_masked,recorded_by,recorded_by_membership_id,occurred_at,recorded_at,business_date,business_timezone,late)
    VALUES (${A.company},${session},${A.business},${branch},${customer},'Legacy','***661',${USER},${ids.membership},'2026-06-14T10:00:00Z'::timestamptz,'2026-06-14T10:00:00Z'::timestamptz,'2026-06-14','Asia/Kuwait',false)`);
  const failures: unknown[] = [];
  try {
    // الكتابة القديمة محجوبة فعلاً خلف قفل الترحيل، لا مجرد تأخّر زمني، والمراقب يتوقع جملة
    // الكتابة نفسها في قاعدة بيانات هذا الاختبار.
    expect(await waitForLockedBackend('INSERT INTO service_sessions')).toContain(
      'INSERT INTO service_sessions',
    );
  } finally {
    releaseLock();
    for (const entry of await Promise.allSettled([migrationLock, write]))
      if (entry.status === 'rejected') failures.push(entry.reason);
  }
  if (failures.length > 0) throw failures[0];
  const rows = await owner<{ id: string }[]>`
    SELECT id FROM service_sessions WHERE company_id = ${A.company} AND id = ${session}`;
  expect(rows).toHaveLength(1);
});

it('PP-286 T-3: the persisted proof decides the day even when the branch hours were edited afterwards', async () => {
  const branch = seedId(4471), session = seedId(4472), customer = seedId(4473);
  // ساعات الفرع صارت ليلية في يوم 14 يونيو (18:00-02:00)، فالزيارة الليلية 00:30 local في
  // 15 يونيو تقع في ذيل ذلك اليوم civilاً، بينما يثبّت طلب 15 يونيو المحفوظ أنّها زيارته.
  const editedHours: SeededHours = [
    { weekday: 7, intervals: [{ opens: '18:00', closes: '02:00' }] },
    ...DAYTIME_HOURS.filter((day) => day.weekday !== 7),
  ];
  await seedCase({ branches: [branch], hours: editedHours, customer, phone: '+96550000471', session, occurredAt: '2026-06-14T21:30:00Z', requestId: seedId(4474), businessDate: '2026-06-15', dueAt: '2026-06-14T22:30:00Z', sendDeadline: '2026-06-15T20:30:00Z' });
  // اليوم يثبته الدليل المحفوظ وحده: الموعد غير مسقوف بسقف الإغلاق، والزيارة سُجِّلت قبل
  // موعد الاستحقاق بساعة بالضبط، فتشملها لقطة الطلب.
  expect(await backfillRows(customer)).toEqual([
    { id: session, day: '2026-06-15', cutoff: '2026-06-15 20:30:00+00' },
  ]);
});

it('PP-286 T-3: a previous-day request of another branch still blocks an ambiguous current day', async () => {
  const visitBranch = seedId(4481), requestBranch = seedId(4482), session = seedId(4483), customer = seedId(4484);
  // الزيارة في فرع الزائرة والطلبات في فرع آخر: طلب 14 يونيو مُطالب به بعد تسجيل الزيارة وإغلاقه
  // الليلي المحفوظ يعبر منتصف الليل، فهو قادر على شمل الزيارة، والطلب الذي يثبت 15 يونيو في
  // فرع آخر لا يُنقل حدّه إلى فرع الزيارة. فاليوم غامض ولا يُثبَّت.
  await seedCase({ branches: [visitBranch, requestBranch], hours: DAYTIME_HOURS, customer, phone: '+96550000481', session, occurredAt: '2026-06-14T21:30:00Z', recordedAt: '2026-06-14T21:35:00Z', requestId: seedId(4485), businessDate: '2026-06-14', requestBranch, dueAt: '2026-06-14T18:00:00Z', sendDeadline: '2026-06-14T23:30:00Z' });
  await claimRequest(seedId(4485), '2026-06-14T22:00:00Z');
  await owner`INSERT INTO rating_requests (company_id,id,business_id,customer_id,business_date,branch_id,due_at,send_deadline,status) VALUES (${A.company},${seedId(4486)},${A.business},${customer},'2026-06-15',${requestBranch},'2026-06-15T15:00:00Z','2026-06-15T20:30:00Z','SCHEDULED')`;
  await claimRequest(seedId(4486), '2026-06-15T01:00:00Z');
  expect(await backfillRows(customer)).toEqual([{ id: session, day: null, cutoff: null }]);
});

/**
 * طلب تقييم محفوظ في حالة الجدول: [يوم الطلب، موعد الاستحقاق، الموعد النهائي أو null، لحظة
 * المطالبات أو null، رقم الفرع]. ورقم الفرع صفر هو فرع الزيارة، والرقم واحد فرع آخر.
 */
type SeededRequest = readonly [string, string, string | null, string | null, number];

/** حالة حسم يوم الزيارة: عنوانها وزيارتها وطلباتها المحفوظة والنتيجة المتوقعة. */
interface DayProofCase {
  readonly label: string;
  readonly occurredAt: string;
  readonly recordedAt: string;
  readonly requests: readonly SeededRequest[];
  readonly expectedDay: string | null;
  readonly expectedCutoff: string | null;
}

/**
 * حالات حسم يوم الزيارة من الدليل المحفوظ وحده، بكل نتيجة متوقعة: يوم مثبَّت أو لا شيء.
 *
 * - موعد نهائي فارغ لا يثبت شيئاً: لا الطلب الليلي السابق ولا الطلب اليومي المُطالب به.
 * - الدليلان المتنافسان: يومان مدعومان فلا يُثبَّت يوم واحد، في الاسترداد الليلي وفي المطابقة
 *   المباشرة، سواء كان طلب اليوم مُطالباً به أو غير مُطالب به.
 * - المواعيد الحالية بعد التعديل لا تقرّر: الطلب المحفوظ لثلاثاء يثبت الثلاثاء.
 * - يوم证明了 به طلب فرع آخر: اليوم يُثبَّت ولا يُستعير حدّ ذلك الفرع.
 * - مهلة اليوم نفسه: زيارة بعد الإغلاق بدقائق يغطيها الطلب اليومي المُطالب به.
 */
const DAY_PROOF_CASES: readonly DayProofCase[] = [
  {
    label: 'a null deadline proves nothing, so the overnight visit stays unstamped',
    occurredAt: '2026-06-14T21:30:00Z',
    recordedAt: '2026-06-14T21:35:00Z',
    requests: [
      ['2026-06-14', '2026-06-14T22:30:00Z', null, '2026-06-14T23:00:00Z', 0],
      ['2026-06-15', '2026-06-15T01:00:00Z', null, '2026-06-15T01:30:00Z', 0],
    ],
    expectedDay: null,
    expectedCutoff: null,
  },
  {
    label: 'a claimed current-day request competes with the proven overnight previous day',
    occurredAt: '2026-06-14T21:30:00Z',
    recordedAt: '2026-06-14T21:35:00Z',
    requests: [
      ['2026-06-14', '2026-06-14T22:30:00Z', '2026-06-15T02:30:00Z', '2026-06-14T23:00:00Z', 0],
      ['2026-06-15', '2026-06-15T15:00:00Z', '2026-06-15T20:30:00Z', '2026-06-15T01:00:00Z', 0],
    ],
    expectedDay: null,
    expectedCutoff: null,
  },
  {
    label: 'a claimed current-day request competes with the proven direct previous day',
    occurredAt: '2026-06-15T00:30:00Z',
    recordedAt: '2026-06-15T00:35:00Z',
    requests: [
      ['2026-06-14', '2026-06-15T02:00:00Z', '2026-06-15T05:00:00Z', '2026-06-15T01:00:00Z', 1],
      ['2026-06-15', '2026-06-15T15:00:00Z', '2026-06-15T20:30:00Z', '2026-06-15T01:00:00Z', 0],
    ],
    expectedDay: null,
    expectedCutoff: null,
  },
  {
    label: 'an unclaimed current-day request that proves coverage competes with the proven previous day',
    occurredAt: '2026-06-14T21:30:00Z',
    recordedAt: '2026-06-14T21:35:00Z',
    requests: [
      ['2026-06-14', '2026-06-14T23:00:00Z', '2026-06-15T02:30:00Z', null, 0],
      ['2026-06-15', '2026-06-15T15:00:00Z', '2026-06-15T20:30:00Z', null, 0],
    ],
    expectedDay: null,
    expectedCutoff: null,
  },
  {
    label: 'the persisted Tuesday request proves the day although the branch hours were edited',
    occurredAt: '2026-06-15T21:30:00Z',
    recordedAt: '2026-06-15T21:35:00Z',
    requests: [
      ['2026-06-16', '2026-06-16T00:30:00Z', '2026-06-16T21:00:00Z', '2026-06-16T01:00:00Z', 0],
    ],
    expectedDay: '2026-06-16',
    expectedCutoff: '2026-06-16 21:00:00+00',
  },
  {
    label: 'a Monday proven by another branch pins the day without borrowing its cutoff',
    occurredAt: '2026-06-15T10:00:00Z',
    recordedAt: '2026-06-15T10:05:00Z',
    requests: [
      ['2026-06-15', '2026-06-15T11:00:00Z', '2026-06-15T16:00:00Z', '2026-06-15T11:00:00Z', 1],
    ],
    expectedDay: '2026-06-15',
    expectedCutoff: null,
  },
  {
    label: 'a claimed current-day request covers a visit inside the same-day grace',
    occurredAt: '2026-06-16T07:20:00Z',
    recordedAt: '2026-06-16T07:25:00Z',
    requests: [
      ['2026-06-16', '2026-06-16T08:20:00Z', '2026-06-16T07:30:00Z', '2026-06-16T08:00:00Z', 0],
    ],
    expectedDay: '2026-06-16',
    expectedCutoff: '2026-06-16 07:30:00+00',
  },
];

/**
 * يزرع حالة حسم واحدة: فروعها وزيارتها وطلباتها المحفوظة، ثم يطالب بما فيها.
 *
 * @param index رقم الحالة داخل الجدول
 * @param c الحالة المزروعة
 * @returns معرّف العميل ومعرّف الزيارة المزروعة
 */
async function seedDayProofCase(
  index: number,
  c: DayProofCase,
): Promise<{ readonly customer: string; readonly session: string }> {
  const visitBranch = seedId(5800 + index * 2), otherBranch = seedId(5801 + index * 2);
  const customer = seedId(5900 + index);
  const session = seedId(6000 + index);
  const branchOf = (branchIndex: number): string => (branchIndex === 0 ? visitBranch : otherBranch);
  await owner.begin(async (tx) => {
    for (const branch of [visitBranch, otherBranch])
      await tx`INSERT INTO branches (company_id,id,business_id,name_en,timezone,opening_hours) VALUES (${A.company},${branch},${A.business},'Synthetic branch','Asia/Kuwait',${tx.json(OVERNIGHT_HOURS)})`;
    await tx`INSERT INTO customers (company_id,id,name,phone,locale,created_at,updated_at) VALUES (${A.company},${customer},'Synthetic',${`+9655000${6200 + index}`},'en',now(),now())`;
    await tx`INSERT INTO service_sessions (company_id,id,business_id,branch_id,customer_id,customer_name,customer_phone_masked,recorded_by,recorded_by_membership_id,occurred_at,recorded_at,business_date,business_timezone,late,rating_pre_cutover) VALUES (${A.company},${session},${A.business},${visitBranch},${customer},'Synthetic','***123',${USER},${ids.membership},${c.occurredAt}::timestamptz,${c.recordedAt}::timestamptz,'2026-06-14','Asia/Kuwait',false,true)`;
    for (const [i, r] of c.requests.entries())
      await tx`INSERT INTO rating_requests (company_id,id,business_id,customer_id,business_date,branch_id,due_at,send_deadline,status) VALUES (${A.company},${seedId(6100 + index * 4 + i)},${A.business},${customer},${r[0]},${branchOf(r[4])},${r[1]}::timestamptz,${r[2]}::timestamptz,'SCHEDULED')`;
  });
  for (const [i, r] of c.requests.entries())
    if (r[3] !== null) await claimRequest(seedId(6100 + index * 4 + i), r[3]);
  return { customer, session };
}

it('PP-286 T-3: the persisted proof alone decides the backfilled day, or leaves it null', async () => {
  for (const [index, c] of DAY_PROOF_CASES.entries()) {
    const { customer, session } = await seedDayProofCase(index, c);
    expect(await backfillRows(customer), c.label).toEqual([
      { id: session, day: c.expectedDay, cutoff: c.expectedCutoff },
    ]);
  }
});
