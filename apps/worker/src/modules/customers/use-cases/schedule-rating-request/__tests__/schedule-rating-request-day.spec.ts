import type { Tx } from '@pospay/db';
import { expect, it } from 'vitest';
import type { RatingRequestRow } from '../../../ports/rating-request.repository.ts';
import {
  ScheduleRatingRequest,
  SessionRequestDayMismatchError,
  type ScheduleRatingRequestPorts,
} from '../schedule-rating-request.ts';

const tx = {} as Tx;
const companyId = '01920000-0000-7000-8000-0000000000b2';
const businessId = '01920000-0000-7000-8000-0000000000c3';
const branchId = '01920000-0000-7000-8000-0000000000d4';
const customerId = '01920000-0000-7000-8000-0000000000e5';
const sessionId = '01920000-0000-7000-8000-0000000000f6';
const employeeId = '01920000-0000-7000-8000-000000000a17';

const scheduledRow: RatingRequestRow = {
  id: '01920000-0000-7000-8000-000000000101',
  status: 'SCHEDULED',
  cancelReason: null,
  branchId,
  dueAt: new Date('2026-10-05T13:00:00Z'),
  sendDeadline: new Date('2026-10-05T20:59:00Z'),
};

function activeLine(occurredAt: string, recordedAt: string) {
  return {
    lineId: 'line-1',
    sessionId,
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
        hours: async () => ({
          openingHours: [{ weekday: 1, intervals: [{ opens: '09:00', closes: '23:59' }] }],
          timeZone: 'Asia/Kuwait',
        }),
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
        lock: async () => scheduledRow,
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

it('PP-286 T-3: keeps the first calculated request day of a late triggering visit', async () => {
  const assigned: string[] = [];
  const useCase = useCaseWith({
    daySessions: {
      activeLines: async () => [activeLine('2026-10-05T10:00:00Z', '2026-10-05T21:30:00Z')],
      readRequestDayState: async () => ({ requestDay: null, preCutover: false }),
      assignRequestDay: async (_tx, _c, _b, id, requestDay, recordedCutoff) => {
        assigned.push(`${id}:${requestDay}`);
        return { status: 'STORED', requestDay, recordedCutoff };
      },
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
  });
  const outcome = await useCase.execute(tx, {
    companyId,
    businessId,
    customerId,
    branchId,
    sessionId,
    occurredAt: new Date('2026-10-05T10:00:00Z'),
    recordedAt: new Date('2026-10-05T21:30:00Z'),
  });
  expect(outcome).toBe('NOTHING_TO_SCHEDULE');
  expect(assigned).toEqual([`${sessionId}:2026-10-05`]);
});

it('PP-286 T-3: a late triggering visit keeps its first calculated day with an existing SCHEDULED request', async () => {
  const triggerId = '01920000-0000-7000-8000-000000000301';
  const eligibleId = '01920000-0000-7000-8000-000000000302';
  const otherBranchId = '01920000-0000-7000-8000-0000000000d7';
  const assigned: { id: string; day: string; cutoff: Date | null }[] = [];
  const useCase = useCaseWith({
    hours: {
      hours: async (_tx, _c, branch) =>
        branch === otherBranchId
          ? {
              openingHours: [{ weekday: 1, intervals: [{ opens: '10:00', closes: '20:00' }] }],
              timeZone: 'Asia/Kuwait',
            }
          : {
              openingHours: [{ weekday: 1, intervals: [{ opens: '09:00', closes: '23:59' }] }],
              timeZone: 'Asia/Kuwait',
            },
    },
    daySessions: {
      activeLines: async () => [
        {
          ...activeLine('2026-10-05T10:00:00Z', '2026-10-05T21:30:00Z'),
          lineId: 'line-trigger',
          sessionId: triggerId,
        },
        {
          ...activeLine('2026-10-05T09:00:00Z', '2026-10-05T09:00:00Z'),
          lineId: 'line-eligible',
          sessionId: eligibleId,
          branchId: otherBranchId,
        },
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
  });
  const outcome = await useCase.execute(tx, {
    companyId,
    businessId,
    customerId,
    branchId,
    sessionId: triggerId,
    occurredAt: new Date('2026-10-05T10:00:00Z'),
    recordedAt: new Date('2026-10-05T21:30:00Z'),
  });
  expect(outcome).toBe('SCHEDULED');
  // الزيارة المحفِّزة المتأخرة تُكتب في ترتيب القفل الموحّد مع غيرها، وكل زيارة بحد فرعها هي.
  expect(assigned).toEqual([
    { id: triggerId, day: '2026-10-05', cutoff: new Date('2026-10-05T21:29:00Z') },
    { id: eligibleId, day: '2026-10-05', cutoff: new Date('2026-10-05T17:30:00Z') },
  ]);
});

it('PP-286 T-3: a late triggering visit keeps its first calculated day with a revivable request', async () => {
  const triggerId = '01920000-0000-7000-8000-000000000311';
  const assigned: string[] = [];
  const useCase = useCaseWith({
    daySessions: {
      activeLines: async () => [
        { ...activeLine('2026-10-05T10:00:00Z', '2026-10-05T21:30:00Z'), sessionId: triggerId },
      ],
      readRequestDayState: async () => ({ requestDay: null, preCutover: false }),
      assignRequestDay: async (_tx, _c, _b, id, requestDay, recordedCutoff) => {
        assigned.push(`${id}:${requestDay}`);
        return { status: 'STORED', requestDay, recordedCutoff };
      },
      sessionsSince: async () => [],
      countSince: async () => 0,
      watermark: async () => null,
    },
    requests: {
      lock: async () => ({
        ...scheduledRow,
        status: 'CANCELLED',
        cancelReason: 'NO_ACTIVE_LINE',
      }),
      insertIfAbsent: async () => undefined,
      schedule: async () => undefined,
      cancel: async () => undefined,
    },
  });
  const outcome = await useCase.execute(tx, {
    companyId,
    businessId,
    customerId,
    branchId,
    sessionId: triggerId,
    occurredAt: new Date('2026-10-05T10:00:00Z'),
    recordedAt: new Date('2026-10-05T21:30:00Z'),
  });
  expect(outcome).toBe('NO_ACTIVE_LINE');
  expect(assigned).toEqual([`${triggerId}:2026-10-05`]);
});

it('PP-286 T-3: a cancelled previous-day request fails the locked legacy recheck', async () => {
  const assigned: string[] = [];
  const cancelledRow: RatingRequestRow = {
    ...scheduledRow,
    status: 'CANCELLED',
    cancelReason: 'NO_ACTIVE_LINE',
    dueAt: new Date('2026-10-05T22:30:00Z'),
    sendDeadline: new Date('2026-10-05T23:30:00Z'),
  };
  const useCase = useCaseWith({
    daySessions: {
      activeLines: async () => [activeLine('2026-10-05T21:15:00Z', '2026-10-05T21:15:00Z')],
      readRequestDayState: async () => ({ requestDay: null, preCutover: false }),
      readRecordedAt: async () => new Date('2026-10-05T21:15:00Z'),
      assignRequestDay: async (_tx, _c, _b, id, requestDay, recordedCutoff) => {
        assigned.push(`${id}:${requestDay}`);
        return { status: 'STORED', requestDay, recordedCutoff };
      },
      sessionsSince: async () => [],
      countSince: async () => 0,
      watermark: async () => null,
    },
    requests: {
      lock: async () => cancelledRow,
      insertIfAbsent: async () => undefined,
      schedule: async () => undefined,
      cancel: async () => undefined,
      findPreviousDayRequest: async () => ({
        businessDate: '2026-10-05',
        branchId,
        dueAt: new Date('2026-10-05T22:30:00Z'),
        sendDeadline: new Date('2026-10-05T23:30:00Z'),
        claimedAt: null,
      }),
    },
  });
  const execution = useCase.execute(tx, {
    companyId,
    businessId,
    customerId,
    branchId,
    sessionId,
    occurredAt: new Date('2026-10-05T21:15:00Z'),
    recordedAt: new Date('2026-10-05T21:15:00Z'),
  });
  await expect(execution).rejects.toBeInstanceOf(SessionRequestDayMismatchError);
  await expect(execution).rejects.toMatchObject<Partial<SessionRequestDayMismatchError>>({
    expectedDay: '2026-10-05',
    persistedDay: '2026-10-06',
  });
  expect(assigned).toEqual([]);
});

it('PP-286 T-3: stamps the trusted recording cutoff of the visit own branch with the request day', async () => {
  const cutoffs: (Date | null)[] = [];
  const useCase = useCaseWith({
    daySessions: {
      activeLines: async () => [activeLine('2026-10-05T10:00:00Z', '2026-10-05T21:30:00Z')],
      readRequestDayState: async () => ({ requestDay: null, preCutover: false }),
      assignRequestDay: async (_tx, _c, _b, _id, requestDay, recordedCutoff) => {
        cutoffs.push(recordedCutoff);
        return { status: 'STORED', requestDay, recordedCutoff };
      },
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
  });
  await useCase.execute(tx, {
    companyId,
    businessId,
    customerId,
    branchId,
    sessionId,
    occurredAt: new Date('2026-10-05T10:00:00Z'),
    recordedAt: new Date('2026-10-05T21:30:00Z'),
  });
  // The branch closes at 23:59 Kuwait (20:59Z) and the recording grace adds thirty minutes.
  expect(cutoffs).toEqual([new Date('2026-10-05T21:29:00Z')]);
});

it('PP-286 T-3: a branch without a known close gets no trusted recording cutoff', async () => {
  const cutoffs: (Date | null)[] = [];
  const useCase = useCaseWith({
    hours: { hours: async () => ({ openingHours: null, timeZone: 'Asia/Kuwait' }) },
    daySessions: {
      activeLines: async () => [activeLine('2026-10-05T10:00:00Z', '2026-10-05T21:31:00Z')],
      readRequestDayState: async () => ({ requestDay: null, preCutover: false }),
      assignRequestDay: async (_tx, _c, _b, _id, requestDay, recordedCutoff) => {
        cutoffs.push(recordedCutoff);
        return { status: 'STORED', requestDay, recordedCutoff };
      },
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
  });
  await useCase.execute(tx, {
    companyId,
    businessId,
    customerId,
    branchId,
    sessionId,
    occurredAt: new Date('2026-10-05T10:00:00Z'),
    recordedAt: new Date('2026-10-05T21:31:00Z'),
  });
  expect(cutoffs).toEqual([null]);
});

it.each([
  { status: 'SENT', outcome: 'LEFT_AS_IS' },
  { status: 'SCHEDULED', outcome: 'SCHEDULED' },
] as const)('PP-286 T-3: $status legacy recovery stores the proven deadline', async ({ status, outcome }) => {
  const cutoffs: (Date | null)[] = [];
  const provenDeadline = new Date('2026-10-05T23:30:00Z');
  const useCase = useCaseWith({
    hours: { hours: async () => ({ openingHours: null, timeZone: 'Asia/Kuwait' }) },
    daySessions: {
      // زيارة 00:45 local سُجّلت 01:50 local: ضمن الموعد النهائي المحفوظ للطلب السابق.
      activeLines: async () => [activeLine('2026-10-05T21:45:00Z', '2026-10-05T21:50:00Z')],
      readRequestDayState: async () => ({ requestDay: null, preCutover: false }),
      readRecordedAt: async () => new Date('2026-10-05T21:50:00Z'),
      assignRequestDay: async (_tx, _c, _b, _id, requestDay, recordedCutoff) => {
        cutoffs.push(recordedCutoff);
        return { status: 'STORED', requestDay, recordedCutoff };
      },
      sessionsSince: async () => [],
      countSince: async () => 0,
      watermark: async () => null,
    },
    requests: {
      lock: async () => ({
        ...scheduledRow,
        status,
        dueAt: new Date('2026-10-05T22:55:00Z'),
        sendDeadline: provenDeadline,
        claimedAt: status === 'SENT' ? new Date('2026-10-05T22:00:00Z') : null,
      }),
      insertIfAbsent: async () => undefined,
      schedule: async () => undefined,
      cancel: async () => undefined,
      findPreviousDayRequest: async () => ({
        businessDate: '2026-10-05',
        branchId,
        dueAt: new Date('2026-10-05T22:55:00Z'),
        sendDeadline: provenDeadline,
        claimedAt: status === 'SENT' ? new Date('2026-10-05T22:00:00Z') : null,
      }),
    },
  });
  const result = await useCase.execute(tx, {
    companyId,
    businessId,
    customerId,
    branchId,
    sessionId,
    occurredAt: new Date('2026-10-05T21:45:00Z'),
    recordedAt: new Date('2026-10-05T21:50:00Z'),
  });
  expect(result).toBe(outcome);
  // الموعد النهائي المحفوظ للطلب الذي أثبت الانتماء هو الحد الموثوق، لا حد ساعات الفرع المسحوبة.
  expect(cutoffs).toEqual([provenDeadline]);
});
