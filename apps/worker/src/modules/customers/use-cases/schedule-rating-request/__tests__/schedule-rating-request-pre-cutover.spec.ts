import type { Tx } from '@pospay/db';
import { expect, it } from 'vitest';
import type { RatingRequestKey, RatingRequestRow } from '../../../ports/rating-request.repository.ts';
import { ScheduleRatingRequest } from '../schedule-rating-request.ts';

const tx = {} as Tx;
const companyId = '01920000-0000-7000-8000-0000000000b2';
const businessId = '01920000-0000-7000-8000-0000000000c3';
const branchId = '01920000-0000-7000-8000-0000000000d4';
const customerId = '01920000-0000-7000-8000-0000000000e5';
const sessionId = '01920000-0000-7000-8000-0000000000f6';
const employeeId = '01920000-0000-7000-8000-000000000a17';
const otherSessionId = '01920000-0000-7000-8000-000000009f7';

// ساعات ليلية في أيام العمل فقط: زيارة بعد منتصف الليل في سبت لا تتبع ليل الجمعة، فمональيد
// الفرع الحالية لا تعطي ذيلاً ليلياً في ذلك اليوم.
const OVERNIGHT_WEEKDAYS = [1, 2, 3, 4, 5].map((weekday) => ({
  weekday,
  intervals: [{ opens: '18:00', closes: '02:00' }],
}));
const DAYTIME_ALL_WEEKDAYS = [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
  weekday,
  intervals: [{ opens: '09:00', closes: '23:59' }],
}));

const scheduledRow: RatingRequestRow = {
  id: '01920000-0000-7000-8000-000000000101',
  status: 'SCHEDULED',
  cancelReason: null,
  branchId,
  dueAt: new Date('2026-10-05T13:00:00Z'),
  sendDeadline: new Date('2026-10-05T20:59:00Z'),
};

function activeLine(
  occurredAt: string,
  recordedAt: string,
  requestDay: string | null,
  lineSessionId: string = sessionId,
) {
  return {
    lineId: 'line-1',
    sessionId: lineSessionId,
    branchId,
    occurredAt: new Date(occurredAt),
    recordedAt: new Date(recordedAt),
    businessTimezone: 'Asia/Kuwait',
    requestDay,
    performers: [{ employeeId, shareBps: 10_000 }],
  };
}

interface Harness {
  readonly useCase: ScheduleRatingRequest;
  readonly locked: RatingRequestKey[];
  readonly assigned: string[];
}

function harness(options: {
  readonly requestDay: string | null;
  readonly preCutover: boolean;
  readonly occurredAt: string;
  readonly now: string;
  readonly hours: typeof OVERNIGHT_WEEKDAYS;
  readonly line: ReturnType<typeof activeLine>;
  readonly extraLines?: readonly ReturnType<typeof activeLine>[];
  readonly existing?: RatingRequestRow | null;
  readonly refuseSessionIds?: readonly string[];
}): Harness {
  const locked: RatingRequestKey[] = [];
  const assigned: string[] = [];
  let existing = options.existing === undefined ? null : options.existing;
  const useCase = new ScheduleRatingRequest(
    {
      switch: { enabled: async () => true },
      hours: { hours: async () => ({ openingHours: options.hours, timeZone: 'Asia/Kuwait' }) },
      daySessions: {
        activeLines: async () => [options.line, ...(options.extraLines ?? [])],
        readRequestDayState: async () => ({
          requestDay: options.requestDay,
          preCutover: options.preCutover,
        }),
        assignRequestDay: async (_tx, _c, _b, id, requestDay) => {
          if (options.refuseSessionIds?.includes(id) === true) {
            // النتيجة الحقيقية تحمل الحقلين الفارغين مع الحالة: فالزيارة بلا يوم مثبَّت ولا حد
            // موثوق، والاختصار هنا يجعل المحاكي يكذب العقد على قارئه.
            return { status: 'PRE_CUTOVER_UNRESOLVED', requestDay: null, recordedCutoff: null };
          }
          assigned.push(`${id}:${requestDay}`);
          return { status: 'STORED', requestDay, recordedCutoff: null };
        },
        sessionsSince: async () => [],
        countSince: async () => 0,
        watermark: async () => null,
      },
      requests: {
        lock: async (_tx, key) => {
          locked.push(key);
          return existing;
        },
        insertIfAbsent: async () => {
          existing = scheduledRow;
        },
        schedule: async () => undefined,
        cancel: async () => undefined,
      },
    },
    { newId: () => '01920000-0000-7000-8000-000000000201' },
    { now: () => new Date(options.now) },
  );
  return { useCase, locked, assigned };
}

it('PP-286 T-3: a pre-cutover visit without a proven day gets no request, no lock and no day', async () => {
  const { useCase, locked, assigned } = harness({
    requestDay: null,
    preCutover: true,
    occurredAt: '2026-10-04T21:15:00Z',
    now: '2026-10-04T22:00:00Z',
    hours: OVERNIGHT_WEEKDAYS,
    line: activeLine('2026-10-04T21:15:00Z', '2026-10-04T21:15:00Z', null),
  });
  const outcome = await useCase.execute(tx, {
    companyId,
    businessId,
    customerId,
    branchId,
    sessionId,
    occurredAt: new Date('2026-10-04T21:15:00Z'),
    recordedAt: new Date('2026-10-04T21:15:00Z'),
  });
  // الزيارة الغامضة: لا يوم يُشتق من المواعيد الحالية، ولا طلب تقييم، ولا نسبة.
  expect(outcome).toBe('PRE_CUTOVER_UNRESOLVED');
  // والنتيجة تُعدّ فتُسجَّل مجمّعةً بلا هوية، فلا تسقط في مسار صامت.
  expect(useCase.unresolvedPreCutover).toBe(1);
  expect(locked).toEqual([]);
  expect(assigned).toEqual([]);
});

it('PP-286 T-3: a pre-cutover visit with a proven day keeps that day and is scheduled on it', async () => {
  const { useCase, locked, assigned } = harness({
    requestDay: '2026-10-04',
    preCutover: true,
    occurredAt: '2026-10-04T21:15:00Z',
    now: '2026-10-04T22:00:00Z',
    hours: OVERNIGHT_WEEKDAYS,
    line: activeLine('2026-10-04T21:15:00Z', '2026-10-04T21:15:00Z', '2026-10-04'),
    existing: scheduledRow,
  });
  const outcome = await useCase.execute(tx, {
    companyId,
    businessId,
    customerId,
    branchId,
    sessionId,
    occurredAt: new Date('2026-10-04T21:15:00Z'),
    recordedAt: new Date('2026-10-04T21:15:00Z'),
  });
  // المواعيد الحالية تحسب يوم '2026-10-05' للزيارة، لكن اليوم المثبَّت مسبقاً هو '2026-10-04'.
  expect(outcome).toBe('SCHEDULED');
  expect(useCase.unresolvedPreCutover).toBe(0);
  expect(locked.map((key) => key.businessDate)).toEqual(['2026-10-04']);
  expect(assigned).toEqual([]);
});

it('PP-286 T-3: a refused pre-cutover visit in the batch is counted and never joins the request day', async () => {
  const { useCase, locked, assigned } = harness({
    requestDay: '2026-10-04',
    preCutover: true,
    occurredAt: '2026-10-04T21:15:00Z',
    now: '2026-10-04T22:00:00Z',
    hours: OVERNIGHT_WEEKDAYS,
    line: activeLine('2026-10-04T21:15:00Z', '2026-10-04T21:15:00Z', '2026-10-04'),
    // زيارة أخرى من الكوكورت بلا يوم مثبَّت، فيرفضها الكتّاب فلا تدخل يوم الطلب.
    extraLines: [
      activeLine('2026-10-04T10:00:00Z', '2026-10-04T10:00:00Z', null, otherSessionId),
    ],
    existing: scheduledRow,
    refuseSessionIds: [otherSessionId],
  });
  const outcome = await useCase.execute(tx, {
    companyId,
    businessId,
    customerId,
    branchId,
    sessionId,
    occurredAt: new Date('2026-10-04T21:15:00Z'),
    recordedAt: new Date('2026-10-04T21:15:00Z'),
  });
  // الزيارة المرفوضة من الكوكورت لا تُثبَّت لها يوم، وتُعدّ فتدخل العدّ المجموع بلا هوية.
  expect(outcome).toBe('SCHEDULED');
  expect(useCase.unresolvedPreCutover).toBe(1);
  expect(assigned).toEqual([]);
  expect(locked.map((key) => key.businessDate)).toEqual(['2026-10-04']);
});

it('PP-286 T-3: a visit recorded after the cutover with a backdated occurrence still resolves on its own day', async () => {
  const { useCase, locked, assigned } = harness({
    requestDay: null,
    preCutover: false,
    occurredAt: '2026-10-01T10:00:00Z',
    now: '2026-10-01T12:00:00Z',
    hours: DAYTIME_ALL_WEEKDAYS,
    line: activeLine('2026-10-01T10:00:00Z', '2026-10-01T10:00:00Z', null),
  });
  const outcome = await useCase.execute(tx, {
    companyId,
    businessId,
    customerId,
    branchId,
    sessionId,
    occurredAt: new Date('2026-10-01T10:00:00Z'),
    recordedAt: new Date('2026-10-01T10:00:00Z'),
  });
  expect(outcome).toBe('SCHEDULED');
  expect([...new Set(locked.map((key) => key.businessDate))]).toEqual(['2026-10-01']);
  expect(assigned).toEqual([`${sessionId}:2026-10-01`]);
});
