// قارئ زيارات اليوم بيجي من orders عن طريق نفس السهم اللي جذر العامل بيحقنه (ADR-0041)؛ السهم هنا للاختبار فقط.
import postgres from 'postgres';
import { createDatabase } from '@pospay/db';
import { systemUuidV7 } from '@pospay/ids';
import { createLogger } from '@pospay/observability';
import { createTestDatabase } from '../../../../../packages/db/test/test-database.ts';
import { seedTwoTenants, TENANT } from '../../../../../packages/db/test/tenancy-fixtures.ts';
import { ORDER_IDS, seedOrders } from '../../../../../packages/db/test/orders-fixture.ts';
import { createDeliverer } from '../../outbox/deliver.ts';
import { daySessionsReader } from '../../modules/orders/index.ts';
import {
  createRatingBootstrap,
  createRatingSchedulingConsumer,
} from '../../modules/customers/index.ts';
import type { RatingRequestsSwitchPort } from '../../modules/customers/ports/rating-requests-switch.port.ts';
import { schedulingData } from './rating-scheduling-data.ts';

export { everyDay } from './rating-scheduling-data.ts';
export type { BranchOptions, RatingEventType, SessionOptions } from './rating-scheduling-data.ts';

/** المفتاح اللي بيتقفل عليه الطلب: النشاط والعميل ويوم الطلب. */
export interface SwitchFake extends RatingRequestsSwitchPort {
  on: boolean;
}

/**
 * لحظة الزيارة البذرة: ثابتة في الماضي، أقدم من كل يوم اختبار في المجموعة دي
 * وبعيدة عن كل cutoff بتاع الـ bootstrap.
 */
export const SEEDED_SESSION_AT = '2026-05-01T00:00:00.000Z';

/** يوم الزيارة البذرة بالحساب المحلي (Asia/Kuwait) لنفس اللحظة. */
export const SEEDED_SESSION_DAY = '2026-05-01';

/**
 * يثبّت وقت الزيارة البذرة على لحظة ثابتة.
 * بذرة الطلبات بتزرع الزيارة بساعة القاعدة (now())، واختبارات الـ bootstrap بتمر على نوافذ زمنية
 * ثابتة (من 2026-12-01 فما بعد)، فلو الوقت الحقيقي دخل النافذة كان العدّ المتوقع بيطلع زائد
 * والاختبار بيقع حسب تاريخ التشغيل مش حسب الكود. التثبيت بيخلي النتيجة واحدة مهما كان اليوم.
 *
 * @param owner اتصال المالك: التثبيت على بذرة المخزن مش على بيانات المستأجر
 */
async function pinSeededSession(owner: postgres.Sql): Promise<void> {
  await owner`UPDATE service_sessions SET occurred_at=${SEEDED_SESSION_AT}::timestamptz,
      recorded_at=${SEEDED_SESSION_AT}::timestamptz, business_date=${SEEDED_SESSION_DAY}::date
    WHERE id=${ORDER_IDS.session}`;
}

export async function ratingSchedulingFixture() {
  const testDb = await createTestDatabase();
  await seedTwoTenants(testDb.ownerUrl);
  const owner = postgres(testDb.ownerUrl, { max: 4, onnotice: () => undefined });
  await seedOrders(owner);
  await pinSeededSession(owner);
  const ids = systemUuidV7();
  const db = createDatabase({ url: testDb.appUrl, ids, maxConnections: 6 });
  const clock = {
    at: new Date('2026-06-01T00:00:00.000Z'),
    now(): Date {
      return this.at;
    },
  };
  const enabled: SwitchFake = {
    on: true,
    enabled: async () => enabled.on,
  };
  const consumer = createRatingSchedulingConsumer({
    ids,
    clock,
    daySessions: daySessionsReader,
    ratingSwitch: enabled,
  });
  const deliver = createDeliverer(db, [consumer], createLogger('silent'), {
    knownEventTypes: consumer.eventTypes,
  });
  return {
    testDb,
    owner,
    db,
    ids,
    clock,
    enabled,
    consumer,
    deliver,
    tenant: TENANT.A,
    bootstrap: (log: (line: string) => void, daySessions = daySessionsReader) =>
      createRatingBootstrap({
        ids,
        clock,
        daySessions,
        ratingSwitch: enabled,
        db,
        log,
      }),
    ...schedulingData({ owner, db, ids }),
    close: async () => {
      await db.close();
      await owner.end();
      await testDb.drop();
    },
  };
}
export type RatingSchedulingFixture = Awaited<ReturnType<typeof ratingSchedulingFixture>>;
