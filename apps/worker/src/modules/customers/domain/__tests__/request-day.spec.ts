import { describe, expect, it } from 'vitest';
import type { OpeningHoursValue } from '../opening-hours.ts';
import {
  dayClose,
  dayEnd,
  isCoveredByPreviousDayOvernightRequest,
  requestDayOf,
} from '../request-day.ts';

const KUWAIT = 'Asia/Kuwait';

const overnight: OpeningHoursValue = [
  { weekday: 1, intervals: [{ opens: '18:00', closes: '02:00' }] },
];

const splitDay: OpeningHoursValue = [
  {
    weekday: 1,
    intervals: [
      { opens: '10:00', closes: '13:00' },
      { opens: '16:00', closes: '22:00' },
    ],
  },
];

describe('requestDayOf', () => {
  it('uses the branch-local calendar date by default', () => {
    expect(requestDayOf(new Date('2026-10-05T09:00:00Z'), KUWAIT, splitDay)).toBe('2026-10-05');
  });

  it('keeps the earlier-instant Dubai visit on a different day from the Kuwait visit', () => {
    const hours: OpeningHoursValue = [
      { weekday: 1, intervals: [{ opens: '09:00', closes: '22:00' }] },
      { weekday: 2, intervals: [{ opens: '09:00', closes: '22:00' }] },
    ];
    const kuwaitVisit = new Date('2026-10-05T20:30:00Z');
    const dubaiVisitTwentyMinutesEarlier = new Date('2026-10-05T20:10:00Z');
    expect(requestDayOf(kuwaitVisit, KUWAIT, hours)).toBe('2026-10-05');
    expect(requestDayOf(dubaiVisitTwentyMinutesEarlier, 'Asia/Dubai', hours)).toBe('2026-10-06');
  });

  it('keeps a 23:00 visit on its own overnight start day', () => {
    expect(requestDayOf(new Date('2026-10-05T20:00:00Z'), KUWAIT, overnight)).toBe('2026-10-05');
  });

  it('assigns a strictly-before-close overnight tail visit to the previous day', () => {
    expect(requestDayOf(new Date('2026-10-05T21:30:00Z'), KUWAIT, overnight)).toBe('2026-10-05');
  });

  it('assigns a visit exactly at the overnight close to its own calendar date', () => {
    expect(requestDayOf(new Date('2026-10-05T23:00:00Z'), KUWAIT, overnight)).toBe('2026-10-06');
  });

  it('uses the local date within either interval of a split day', () => {
    expect(requestDayOf(new Date('2026-10-05T08:00:00Z'), KUWAIT, splitDay)).toBe('2026-10-05');
    expect(requestDayOf(new Date('2026-10-05T17:00:00Z'), KUWAIT, splitDay)).toBe('2026-10-05');
  });

  it('uses the local calendar date for null and empty hours', () => {
    const at = new Date('2026-10-05T20:30:00Z');
    expect(requestDayOf(at, KUWAIT, null)).toBe('2026-10-05');
    expect(requestDayOf(at, KUWAIT, [])).toBe('2026-10-05');
  });
});

describe('dayClose and dayEnd', () => {
  it('uses the last close of a split day', () => {
    expect(dayClose('2026-10-05', KUWAIT, splitDay)?.toISOString()).toBe(
      '2026-10-05T19:00:00.000Z',
    );
  });

  it('moves an overnight close to the civil day after its start day', () => {
    expect(dayClose('2026-10-05', KUWAIT, overnight)?.toISOString()).toBe(
      '2026-10-05T23:00:00.000Z',
    );
  });

  it('returns null for null hours, empty hours, a missing weekday and an entry without intervals', () => {
    const withoutIntervals: OpeningHoursValue = [{ weekday: 1, intervals: [] }];
    expect(dayClose('2026-10-05', KUWAIT, null)).toBeNull();
    expect(dayClose('2026-10-05', KUWAIT, [])).toBeNull();
    expect(dayClose('2026-10-06', KUWAIT, splitDay)).toBeNull();
    expect(dayClose('2026-10-05', KUWAIT, withoutIntervals)).toBeNull();
  });

  it('ends a day without a close at the next branch-local midnight', () => {
    expect(dayEnd('2026-10-05', KUWAIT, null).toISOString()).toBe('2026-10-05T21:00:00.000Z');
    expect(dayEnd('2026-10-06', KUWAIT, splitDay).toISOString()).toBe('2026-10-06T21:00:00.000Z');
  });

  it('uses the overnight close rather than midnight as the day end', () => {
    expect(dayEnd('2026-10-05', KUWAIT, overnight).toISOString()).toBe('2026-10-05T23:00:00.000Z');
  });
});

describe('isCoveredByPreviousDayOvernightRequest', () => {
  it('accepts a legacy overnight session scheduled by the previous day request and rejects post-hours new visits', () => {
    const legacyScheduled = {
      businessDate: '2026-10-05',
      branchId: 'branch-a',
      dueAt: new Date('2026-10-05T22:15:00Z'),
      sendDeadline: new Date('2026-10-05T23:30:00Z'),
      claimedAt: null,
    };
    const earlierEveningSent = {
      businessDate: '2026-10-05',
      branchId: 'branch-a',
      dueAt: new Date('2026-10-05T18:00:00Z'),
      sendDeadline: new Date('2026-10-05T23:30:00Z'),
      claimedAt: new Date('2026-10-05T18:00:00Z'),
    };
    const visit = {
      branchId: 'branch-a',
      occurredAt: new Date('2026-10-05T21:15:00Z'),
      recordedAt: new Date('2026-10-05T21:15:00Z'),
    };
    expect(isCoveredByPreviousDayOvernightRequest(visit, legacyScheduled, KUWAIT)).toBe(true);
    expect(isCoveredByPreviousDayOvernightRequest(visit, earlierEveningSent, KUWAIT)).toBe(false);
    expect(
      isCoveredByPreviousDayOvernightRequest(
        { ...visit, branchId: 'branch-dubai' },
        { ...legacyScheduled, dueAt: new Date('2026-10-05T23:00:00Z') },
        KUWAIT,
      ),
    ).toBe(false);
    expect(
      isCoveredByPreviousDayOvernightRequest(
        visit,
        {
          ...legacyScheduled,
          claimedAt: new Date('2026-10-05T21:00:00Z'),
        },
        KUWAIT,
      ),
    ).toBe(false);
    expect(
      isCoveredByPreviousDayOvernightRequest(
        visit,
        { ...legacyScheduled, sendDeadline: new Date('2026-10-05T20:59:00Z') },
        KUWAIT,
      ),
    ).toBe(false);
  });
});

describe('isCoveredByPreviousDayOvernightRequest evidence', () => {
  it('PP-286 T-3: rejects a new visit absorbed by an unclaimed request whose due time is capped at the close', () => {
    const cappedUnclaimed = {
      businessDate: '2026-10-05',
      branchId: 'branch-a',
      dueAt: new Date('2026-10-05T23:00:00Z'),
      sendDeadline: new Date('2026-10-05T23:30:00Z'),
      claimedAt: null,
    };
    const newVisitAfterHoursChange = {
      branchId: 'branch-a',
      occurredAt: new Date('2026-10-05T22:50:00Z'),
      recordedAt: new Date('2026-10-05T22:50:00Z'),
    };
    expect(isCoveredByPreviousDayOvernightRequest(newVisitAfterHoursChange, cappedUnclaimed, KUWAIT)).toBe(
      false,
    );
    const uncappedUnclaimed = { ...cappedUnclaimed, dueAt: new Date('2026-10-05T22:30:00Z') };
    expect(isCoveredByPreviousDayOvernightRequest(newVisitAfterHoursChange, uncappedUnclaimed, KUWAIT)).toBe(
      false,
    );
    const visitBeforeTheLatestSession = {
      ...newVisitAfterHoursChange,
      occurredAt: new Date('2026-10-05T21:30:00Z'),
      recordedAt: new Date('2026-10-05T21:30:00Z'),
    };
    expect(isCoveredByPreviousDayOvernightRequest(visitBeforeTheLatestSession, uncappedUnclaimed, KUWAIT)).toBe(
      true,
    );
  });

  it('PP-286 T-3: accepts a claimed request only for visits recorded before the claim', () => {
    const claimed = {
      businessDate: '2026-10-05',
      branchId: 'branch-a',
      dueAt: new Date('2026-10-05T23:00:00Z'),
      sendDeadline: new Date('2026-10-05T23:30:00Z'),
      claimedAt: new Date('2026-10-05T22:30:00Z'),
    };
    const recordedBeforeTheClaim = {
      branchId: 'branch-a',
      occurredAt: new Date('2026-10-05T21:30:00Z'),
      recordedAt: new Date('2026-10-05T21:30:00Z'),
    };
    expect(isCoveredByPreviousDayOvernightRequest(recordedBeforeTheClaim, claimed, KUWAIT)).toBe(true);
    expect(
      isCoveredByPreviousDayOvernightRequest(
        { ...recordedBeforeTheClaim, recordedAt: new Date('2026-10-05T22:50:00Z') },
        claimed,
        KUWAIT,
      ),
    ).toBe(false);
  });
});

describe('isCoveredByPreviousDayOvernightRequest inclusion evidence', () => {
  it('PP-286 T-3: an unclaimed request proves coverage only for a visit recorded before it was computed', () => {
    // الطلب غير مسقوف: موعد استحقاقه 02:00 local، أي 23:00Z، وإغلاقه 03:00 local.
    const unclaimed = {
      businessDate: '2026-10-05',
      branchId: 'branch-a',
      dueAt: new Date('2026-10-05T23:00:00Z'),
      sendDeadline: new Date('2026-10-06T00:00:00Z'),
      claimedAt: null,
    };
    // زيارة 00:45 local سُجّلت 01:40 local: أي بعد لحظة جدولة الطلب، فالطلب لم يرها.
    const recordedAfterTheRequest = {
      branchId: 'branch-a',
      occurredAt: new Date('2026-10-05T21:45:00Z'),
      recordedAt: new Date('2026-10-05T22:40:00Z'),
    };
    expect(
      isCoveredByPreviousDayOvernightRequest(recordedAfterTheRequest, unclaimed, KUWAIT),
    ).toBe(false);
    // الزيارة نفسها سُجّلت قبل جدولة الطلب فتدخله.
    expect(
      isCoveredByPreviousDayOvernightRequest(
        { ...recordedAfterTheRequest, recordedAt: new Date('2026-10-05T21:45:00Z') },
        unclaimed,
        KUWAIT,
      ),
    ).toBe(true);
  });
});
