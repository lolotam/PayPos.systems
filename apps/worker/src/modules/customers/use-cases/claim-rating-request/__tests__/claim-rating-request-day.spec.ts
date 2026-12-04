import { expect, it } from 'vitest';
import type { Tx } from '@pospay/db';
import { ratingBusinessName } from '@pospay/i18n';

import type { DueRatingRequest, RatingCustomer } from '../../../ports/rating-claim.repository.ts';
import { ClaimRatingRequest, type ClaimRatingRequestPorts } from '../claim-rating-request.ts';

const tx = {} as Tx;
const companyId = '01920000-0000-7000-8000-0000000000b2';
const businessId = '01920000-0000-7000-8000-0000000000c3';
const branchId = '01920000-0000-7000-8000-0000000000d4';
const customerId = '01920000-0000-7000-8000-0000000000e5';
const requestId = '01920000-0000-7000-8000-0000000000f6';
const employeeId = '01920000-0000-7000-8000-000000000a17';

const stored: DueRatingRequest = {
  id: requestId,
  businessId,
  customerId,
  businessDate: '2026-10-05',
  branchId,
  dueAt: new Date('2026-10-05T13:10:00Z'),
  sendDeadline: new Date('2026-10-05T23:30:00Z'),
  status: 'SCHEDULED',
};

const customer: RatingCustomer = {
  id: customerId,
  name: 'فاطمة علي',
  phone: '+96550000000',
  locale: 'ar',
  optedOutAt: null,
};

function basePorts(overrides: Partial<ClaimRatingRequestPorts> = {}): ClaimRatingRequestPorts {
  return {
    switch: { enabled: async () => true },
    hours: {
      hours: async () => ({
        openingHours: [{ weekday: 1, intervals: [{ opens: '09:00', closes: '23:59' }] }],
        timeZone: 'Asia/Kuwait',
      }),
    },
    names: { names: async () => ({ name_ar: 'مطعم البحر', name_en: 'Sea Restaurant' }) },
    daySessions: {
      activeLines: async () => [],
      sessionsSince: async () => [],
      countSince: async () => 0,
      watermark: async () => null,
    },
    performers: { firstNames: async () => [{ employeeId, nameAr: 'أحمد', nameEn: 'Ahmed' }] },
    label: {
      format: (choice) => (choice.kind === 'TEAM' ? 'TEAM' : choice.names.join('|')),
      businessName: ratingBusinessName,
    },
    claims: {
      upperId: async () => null,
      pageIds: async () => [],
      findRequest: async () => null,
      lockCustomer: async () => customer,
      lockRequest: async () => stored,
      reschedule: async () => undefined,
      cancel: async () => undefined,
      claim: async () => undefined,
      snapshotPerformers: async () => undefined,
    },
    token: { claim: () => ({ tokenHash: new Uint8Array(32), keyVersion: 1 }) },
    outbox: { append: async () => undefined },
    ...overrides,
  };
}

function useCase(overrides: Partial<ClaimRatingRequestPorts>): ClaimRatingRequest {
  let seq = 0;
  return new ClaimRatingRequest(
    basePorts(overrides),
    { newId: () => `01920000-0000-7000-8000-${String(seq++).padStart(12, '0')}` },
    { now: () => new Date('2026-10-05T21:20:00Z') },
  );
}

it('persists a missing session requestDay when claiming a scheduled request', async () => {
  const assigned: {
    companyId: string;
    businessId: string;
    sessionId: string;
    requestDay: string;
  }[] = [];
  const base = basePorts();
  const claim = useCase({
    daySessions: {
      ...base.daySessions,
      activeLines: async () => [
        {
          lineId: 'line-missing-day',
          sessionId: 'session-missing-day',
          branchId,
          occurredAt: new Date('2026-10-05T11:00:00Z'),
          recordedAt: new Date('2026-10-05T11:00:00Z'),
          businessTimezone: 'Asia/Kuwait',
          requestDay: null,
          performers: [{ employeeId, shareBps: 10_000 }],
        },
      ],
      assignRequestDay: async (_tx, cId, bId, sessionId, requestDay, recordedCutoff) => {
        assigned.push({ companyId: cId, businessId: bId, sessionId, requestDay });
        return { status: 'STORED', requestDay, recordedCutoff };
      },
    },
  });

  expect(await claim.execute(tx, { companyId, request: stored })).toBe('CLAIMED');
  expect(assigned).toEqual([
    { companyId, businessId, sessionId: 'session-missing-day', requestDay: '2026-10-05' },
  ]);
});

it('reuses a stored requestDay without reassigning even when overnight hours are removed', async () => {
  const claims: { branchId: string; dueAt: Date; sendDeadline: Date | null }[] = [];
  let assignCalls = 0;
  const base = basePorts();
  const claim = useCase({
    daySessions: {
      ...base.daySessions,
      activeLines: async () => [
        {
          lineId: 'line-overnight',
          sessionId: 'session-overnight',
          branchId,
          occurredAt: new Date('2026-10-05T21:15:00Z'),
          recordedAt: new Date('2026-10-05T21:15:00Z'),
          businessTimezone: 'Asia/Kuwait',
          requestDay: '2026-10-05',
          performers: [{ employeeId, shareBps: 10_000 }],
        },
      ],
      assignRequestDay: async () => {
        assignCalls += 1;
        return { status: 'STORED', requestDay: '2026-10-05', recordedCutoff: null };
      },
    },
    claims: {
      ...base.claims,
      claim: async (_tx, _companyId, _requestId, value) => {
        claims.push(value);
      },
    },
  });

  expect(await claim.execute(tx, { companyId, request: stored })).toBe('CLAIMED');
  expect(assignCalls).toBe(0);
  expect(claims[0]).toMatchObject({
    branchId,
    dueAt: new Date('2026-10-05T20:59:00Z'),
    sendDeadline: new Date('2026-10-05T21:29:00Z'),
  });
});

it('assigns missing same-day sessions in ascending sessionId order without touching adjacent days', async () => {
  const assignedIds: string[] = [];
  const base = basePorts();
  const claim = useCase({
    daySessions: {
      ...base.daySessions,
      activeLines: async () => [
        {
          lineId: 'line-prev-day',
          sessionId: 'session-0-prev',
          branchId,
          occurredAt: new Date('2026-10-04T11:00:00Z'),
          recordedAt: new Date('2026-10-04T11:00:00Z'),
          businessTimezone: 'Asia/Kuwait',
          requestDay: null,
          performers: [{ employeeId, shareBps: 10_000 }],
        },
        {
          lineId: 'line-b',
          sessionId: 'session-b',
          branchId,
          occurredAt: new Date('2026-10-05T11:00:00Z'),
          recordedAt: new Date('2026-10-05T11:00:00Z'),
          businessTimezone: 'Asia/Kuwait',
          requestDay: null,
          performers: [{ employeeId, shareBps: 10_000 }],
        },
        {
          lineId: 'line-a',
          sessionId: 'session-a',
          branchId,
          occurredAt: new Date('2026-10-05T11:00:00Z'),
          recordedAt: new Date('2026-10-05T11:00:00Z'),
          businessTimezone: 'Asia/Kuwait',
          requestDay: null,
          performers: [{ employeeId, shareBps: 10_000 }],
        },
      ],
      assignRequestDay: async (_tx, _cId, _bId, sessionId, requestDay, recordedCutoff) => {
        assignedIds.push(sessionId);
        return { status: 'STORED', requestDay, recordedCutoff };
      },
    },
  });

  expect(await claim.execute(tx, { companyId, request: stored })).toBe('CLAIMED');
  expect(assignedIds).toEqual(['session-a', 'session-b']);
});

it('recovers and assigns an unassigned legacy overnight session at claim time when overnight hours were removed', async () => {
  const assignedIds: string[] = [];
  const cutoffs: (Date | null)[] = [];
  const base = basePorts();
  const legacyStored: DueRatingRequest = {
    ...stored,
    dueAt: new Date('2026-10-05T22:15:00Z'),
    sendDeadline: new Date('2026-10-05T23:30:00Z'),
  };
  let seq = 0;
  const claim = new ClaimRatingRequest(
    basePorts({
      claims: { ...base.claims, lockRequest: async () => legacyStored },
      daySessions: {
        ...base.daySessions,
        activeLines: async () => [
          {
            lineId: 'line-legacy-overnight',
            sessionId: 'session-legacy-overnight',
            branchId,
            occurredAt: new Date('2026-10-05T21:15:00Z'),
            recordedAt: new Date('2026-10-05T21:15:00Z'),
            businessTimezone: 'Asia/Kuwait',
            requestDay: null,
            performers: [{ employeeId, shareBps: 10_000 }],
          },
        ],
        assignRequestDay: async (_tx, _cId, _bId, sessionId, requestDay, recordedCutoff) => {
          assignedIds.push(`${sessionId}:${requestDay}`);
          cutoffs.push(recordedCutoff);
          return { status: 'STORED', requestDay, recordedCutoff };
        },
      },
    }),
    { newId: () => `01920000-0000-7000-8000-${String(seq++).padStart(12, '0')}` },
    { now: () => new Date('2026-10-05T21:20:00Z') },
  );

  expect(await claim.execute(tx, { companyId, request: legacyStored })).toBe('CLAIMED');
  expect(assignedIds).toEqual(['session-legacy-overnight:2026-10-05']);
  // الموعد النهائي المحفوظ للطلب الذي أثبت الانتماء هو الحد الموثوق للزيارة.
  expect(cutoffs).toEqual([new Date('2026-10-05T23:30:00Z')]);
});

it('PP-286 T-3: a visit whose day cannot be stamped gets no rating request and no attribution', async () => {
  const cancelled: string[] = [];
  const snapshotted: string[] = [];
  const base = basePorts();
  const claim = useCase({
    daySessions: {
      ...base.daySessions,
      activeLines: async () => [
        {
          lineId: 'line-pre-cutover',
          sessionId: 'session-pre-cutover',
          branchId,
          occurredAt: new Date('2026-10-05T11:00:00Z'),
          recordedAt: new Date('2026-10-05T11:00:00Z'),
          businessTimezone: 'Asia/Kuwait',
          requestDay: null,
          performers: [{ employeeId, shareBps: 10_000 }],
        },
      ],
      // الكاتب يرفض تثبيت يوم لزيارة من كوكورت ما قبل القطع بلا يوم مثبَّت.
      assignRequestDay: async () => ({
        status: 'PRE_CUTOVER_UNRESOLVED',
        requestDay: null,
        recordedCutoff: null,
      }),
    },
    claims: {
      ...base.claims,
      cancel: async (_tx, _companyId, _requestId, reason) => {
        cancelled.push(reason);
      },
      snapshotPerformers: async (_tx, _companyId, _requestId, _businessId, performers) => {
        snapshotted.push(...performers.map((performer) => performer.employeeId));
      },
    },
  });

  // الزيارة بلا يوم مثبَّت لا تدخل يوم الطلب، فيلغى الطلب ولا يُنسب منسوب ولا منفذ.
  expect(await claim.execute(tx, { companyId, request: stored })).toBe('NO_ACTIVE_LINE');
  expect(cancelled).toEqual(['NO_ACTIVE_LINE']);
  expect(snapshotted).toEqual([]);
});

it('keeps an anchored 00:45 overnight visit recorded at 01:50 eligible for claim after hours-clear reschedule', async () => {  const base = basePorts();
  const overnightStored: DueRatingRequest = {
    ...stored,
    dueAt: new Date('2026-10-05T22:45:00Z'),
    sendDeadline: null,
  };
  let seq = 0;
  const claim = new ClaimRatingRequest(
    basePorts({
      hours: { hours: async () => ({ openingHours: null, timeZone: 'Asia/Kuwait' }) },
      claims: { ...base.claims, lockRequest: async () => overnightStored },
      daySessions: {
        ...base.daySessions,
        activeLines: async () => [
          {
            lineId: 'line-overnight-0045',
            sessionId: 'session-overnight-0045',
            branchId,
            occurredAt: new Date('2026-10-05T21:45:00Z'),
            recordedAt: new Date('2026-10-05T22:50:00Z'),
            businessTimezone: 'Asia/Kuwait',
            requestDay: '2026-10-05',
            performers: [{ employeeId, shareBps: 10_000 }],
          },
        ],
      },
    }),
    { newId: () => `01920000-0000-7000-8000-${String(seq++).padStart(12, '0')}` },
    { now: () => new Date('2026-10-05T22:55:00Z') },
  );

  expect(await claim.execute(tx, { companyId, request: overnightStored })).toBe('CLAIMED');
});
