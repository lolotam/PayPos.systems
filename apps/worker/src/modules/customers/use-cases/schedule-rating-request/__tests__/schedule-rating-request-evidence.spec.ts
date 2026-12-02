import type { Tx } from '@pospay/db';
import { expect, it } from 'vitest';
import {
  ScheduleRatingRequest,
  type ScheduleRatingRequestPorts,
} from '../schedule-rating-request.ts';

const tx = {} as Tx;
const companyId = '01920000-0000-7000-8000-0000000000b2';
const businessId = '01920000-0000-7000-8000-0000000000c3';
const branchId = '01920000-0000-7000-8000-0000000000d4';
const customerId = '01920000-0000-7000-8000-0000000000e5';
const sessionId = '01920000-0000-7000-8000-0000000000f6';
const overnightSessionId = '01920000-0000-7000-8000-0000000000f8';
const employeeId = '01920000-0000-7000-8000-000000000a17';

const MONDAY_HOURS = [{ weekday: 1, intervals: [{ opens: '09:00', closes: '23:59' }] }];
const WEEKEND_HOURS = [
  { weekday: 6, intervals: [{ opens: '09:00', closes: '23:59' }] },
  { weekday: 7, intervals: [{ opens: '09:00', closes: '23:59' }] },
];

function visitLine(session: string, occurredAt: string, recordedAt: string) {
  return {
    lineId: `line-${session}`,
    sessionId: session,
    branchId,
    occurredAt: new Date(occurredAt),
    recordedAt: new Date(recordedAt),
    businessTimezone: 'Asia/Kuwait',
    requestDay: null as string | null,
    performers: [{ employeeId, shareBps: 10_000 }],
  };
}

function useCaseWith(ports: Partial<ScheduleRatingRequestPorts>): ScheduleRatingRequest {
  return new ScheduleRatingRequest(
    {
      switch: { enabled: async () => true },
      hours: {
        hours: async () => ({ openingHours: MONDAY_HOURS, timeZone: 'Asia/Kuwait' }),
      },
      daySessions: {
        activeLines: async () => [],
        readRequestDayState: async () => ({ requestDay: null, preCutover: false }),
        assignRequestDay: async (_tx, _c, _b, _s, requestDay, recordedCutoff) => ({
          status: 'STORED',
          requestDay,
          recordedCutoff,
        }),
        sessionsSince: async () => [],
        countSince: async () => 0,
        watermark: async () => null,
      },
      requests: {
        lock: async () => null,
        insertIfAbsent: async () => undefined,
        schedule: async () => undefined,
        cancel: async () => undefined,
      },
      ...ports,
    },
    { newId: () => '01920000-0000-7000-8000-000000000201' },
    { now: () => new Date('2026-10-05T10:00:00Z') },
  );
}

it('PP-286 T-3: the triggering visit keeps the verified recovery cutoff even without active lines', async () => {
  const assigned: { id: string; day: string; cutoff: Date | null }[] = [];
  const provenDeadline = new Date('2026-10-03T23:30:00Z');
  const useCase = useCaseWith({
    hours: {
      hours: async () => ({ openingHours: WEEKEND_HOURS, timeZone: 'Asia/Kuwait' }),
    },
    daySessions: {
      activeLines: async () => [],
      readRequestDayState: async () => ({ requestDay: null, preCutover: false }),
      readRecordedAt: async () => new Date('2026-10-03T21:40:00Z'),
      assignRequestDay: async (_tx, _c, _b, id, requestDay, recordedCutoff) => {
        assigned.push({ id, day: requestDay, cutoff: recordedCutoff });
        return { status: 'STORED', requestDay, recordedCutoff };
      },
      sessionsSince: async () => [],
      countSince: async () => 0,
      watermark: async () => null,
    },
    requests: {
      lock: async () => ({
        id: '01920000-0000-7000-8000-000000000501',
        status: 'SCHEDULED' as const,
        cancelReason: null,
        branchId,
        dueAt: new Date('2026-10-03T22:45:00Z'),
        sendDeadline: provenDeadline,
      }),
      insertIfAbsent: async () => undefined,
      schedule: async () => undefined,
      cancel: async () => undefined,
      findPreviousDayRequest: async () => ({
        businessDate: '2026-10-03',
        branchId,
        dueAt: new Date('2026-10-03T22:45:00Z'),
        sendDeadline: provenDeadline,
        claimedAt: null,
      }),
    },
  });
  await useCase.execute(tx, {
    companyId,
    businessId,
    customerId,
    branchId,
    sessionId,
    occurredAt: new Date('2026-10-03T21:30:00Z'),
  });
  // الزيارة المحفِّزة بلا بنود نشطة، فحدّها المُثبَت هو الموعد النهائي المحفوظ للطلب الذي
  // أثبت انتماءها، لا حد ساعات الفرع المسحوبة ولا لحظة تسجيل الزيارة.
  expect(assigned).toEqual([{ id: sessionId, day: '2026-10-03', cutoff: provenDeadline }]);
});

it('PP-286 T-3: a revivable cancelled request proves neither the day nor the cutoff of another visit', async () => {
  const assigned: { id: string; day: string; cutoff: Date | null }[] = [];
  const revived: string[] = [];
  const cancelledDeadline = new Date('2026-10-06T02:30:00Z');
  const useCase = useCaseWith({
    daySessions: {
      activeLines: async () => [
        visitLine(sessionId, '2026-10-05T10:00:00Z', '2026-10-05T10:10:00Z'),
        visitLine(overnightSessionId, '2026-10-05T21:30:00Z', '2026-10-05T21:40:00Z'),
      ],
      readRequestDayState: async () => ({ requestDay: null, preCutover: false }),
      assignRequestDay: async (_tx, _c, _b, id, requestDay, recordedCutoff) => {
        assigned.push({ id, day: requestDay, cutoff: recordedCutoff });
        return { status: 'STORED', requestDay, recordedCutoff };
      },
      sessionsSince: async () => [],
      countSince: async () => 0,
      watermark: async () => null,
    },
    requests: {
      lock: async () => ({
        id: '01920000-0000-7000-8000-000000000401',
        status: 'CANCELLED' as const,
        cancelReason: 'NO_ACTIVE_LINE',
        branchId,
        dueAt: new Date('2026-10-05T22:45:00Z'),
        sendDeadline: cancelledDeadline,
      }),
      insertIfAbsent: async () => undefined,
      schedule: async (_tx, key) => {
        revived.push(key.businessDate);
      },
      cancel: async () => undefined,
      findPreviousDayRequest: async () => null,
    },
  });
  const outcome = await useCase.execute(tx, {
    companyId,
    businessId,
    customerId,
    branchId,
    sessionId,
    occurredAt: new Date('2026-10-05T10:00:00Z'),
    recordedAt: new Date('2026-10-05T10:10:00Z'),
  });
  // الطلب الملغى يبقى متاحاً لإحياءه، لكنه لا دليل تاريخي: لا يثبت يوم الزيارة الليلية ولا
  // حدّها، فلا تُثبَّت من مواعيده المنقضية، والإحياء نفسه يبقى كما هو.
  expect(assigned.map((entry) => entry.id)).toEqual([sessionId]);
  expect(assigned[0]?.cutoff).not.toEqual(cancelledDeadline);
  expect(revived).toEqual(['2026-10-05']);
  expect(outcome).toBe('SCHEDULED');
});
