import { describe, expect, it } from 'vitest';
import { isLateEntry, trustedRecordedCutoff } from '../late-entry.ts';
import type { OpeningHoursValue } from '../opening-hours.ts';

const KUWAIT = 'Asia/Kuwait';
const DAY = '2026-10-05';

const mondayHours: OpeningHoursValue = [
  { weekday: 1, intervals: [{ opens: '09:00', closes: '22:00' }] },
];

describe('isLateEntry', () => {
  it('accepts recording 15 minutes after a 22:00 close', () => {
    expect(isLateEntry(new Date('2026-10-05T19:15:00Z'), DAY, KUWAIT, mondayHours)).toBe(false);
  });

  it('accepts recording exactly 30 minutes after a 22:00 close', () => {
    expect(isLateEntry(new Date('2026-10-05T19:30:00Z'), DAY, KUWAIT, mondayHours)).toBe(false);
  });

  it('rejects recording 31 minutes after a 22:00 close', () => {
    expect(isLateEntry(new Date('2026-10-05T19:31:00Z'), DAY, KUWAIT, mondayHours)).toBe(true);
  });

  it('accepts exactly 30 minutes and rejects 31 minutes after an overnight close', () => {
    const hours: OpeningHoursValue = [
      { weekday: 1, intervals: [{ opens: '18:00', closes: '02:00' }] },
    ];
    expect(isLateEntry(new Date('2026-10-05T23:30:00Z'), DAY, KUWAIT, hours)).toBe(false);
    expect(isLateEntry(new Date('2026-10-05T23:31:00Z'), DAY, KUWAIT, hours)).toBe(true);
  });

  it('uses next local midnight without hours for a 23:50 visit recorded after midnight', () => {
    expect(isLateEntry(new Date('2026-10-05T21:15:00Z'), DAY, KUWAIT, null)).toBe(false);
    expect(isLateEntry(new Date('2026-10-05T21:31:00Z'), DAY, KUWAIT, null)).toBe(true);
  });

  it('ends the day at the branch-local midnight for a missing weekday and for an empty list', () => {
    const missingWeekday: OpeningHoursValue = [
      { weekday: 2, intervals: [{ opens: '09:00', closes: '22:00' }] },
    ];
    const emptyList: OpeningHoursValue = [];
    expect(isLateEntry(new Date('2026-10-05T21:30:00Z'), DAY, KUWAIT, missingWeekday)).toBe(false);
    expect(isLateEntry(new Date('2026-10-05T21:31:00Z'), DAY, KUWAIT, missingWeekday)).toBe(true);
    expect(isLateEntry(new Date('2026-10-05T21:30:00Z'), DAY, KUWAIT, emptyList)).toBe(false);
    expect(isLateEntry(new Date('2026-10-05T21:31:00Z'), DAY, KUWAIT, emptyList)).toBe(true);
  });
});

describe('isLateEntry historical cutoff', () => {
  it('PP-286 T-3: keeps an anchored 00:45 overnight visit eligible after hours are cleared or shortened', () => {
    const occurredAt = new Date('2026-10-05T21:45:00Z');
    const recordedLive = new Date('2026-10-05T21:45:00Z');
    const recordedLaterWithinOvernight = new Date('2026-10-05T22:50:00Z');
    const historicalSendDeadline = new Date('2026-10-05T23:30:00Z');
    expect(isLateEntry(recordedLive, DAY, KUWAIT, null, occurredAt)).toBe(false);
    expect(
      isLateEntry(recordedLaterWithinOvernight, DAY, KUWAIT, null, occurredAt, {
        request: historicalSendDeadline,
      }),
    ).toBe(false);
    expect(
      isLateEntry(new Date('2026-10-05T23:31:00Z'), DAY, KUWAIT, null, occurredAt, {
        request: historicalSendDeadline,
      }),
    ).toBe(true);
  });

  it('PP-286 T-3: never accepts the recording time as its own historical cutoff', () => {
    const occurredAt = new Date('2026-10-05T21:45:00Z');
    const historicalCutoff = new Date('2026-10-05T23:15:00Z');
    expect(
      isLateEntry(new Date('2026-10-05T23:40:00Z'), DAY, KUWAIT, null, occurredAt, {
        request: historicalCutoff,
      }),
    ).toBe(true);
    expect(
      isLateEntry(new Date('2026-10-05T23:15:00Z'), DAY, KUWAIT, null, occurredAt, {
        request: historicalCutoff,
      }),
    ).toBe(false);
  });

  it('PP-286 T-3: a visit that occurred before the current close keeps its request deadline', () => {
    // الزيارة وقعت قبل الإغلاق الحالي، فليست في ذيل فترة الليل، والطلب المحفوظ يثبت أنها
    // سُجِّلت قبل موعده النهائي: فلا يُرفض تسجيلها لمجرد أن ساعات الفرع قصرت إغلاقها.
    const occurredAt = new Date('2026-10-05T18:45:00Z');
    const requestDeadline = new Date('2026-10-05T20:30:00Z');
    const shortened: OpeningHoursValue = [
      { weekday: 1, intervals: [{ opens: '09:00', closes: '19:00' }] },
    ];
    expect(
      isLateEntry(new Date('2026-10-05T19:40:00Z'), DAY, KUWAIT, shortened, occurredAt, {
        request: requestDeadline,
      }),
    ).toBe(false);
    expect(
      isLateEntry(new Date('2026-10-05T20:31:00Z'), DAY, KUWAIT, shortened, occurredAt, {
        request: requestDeadline,
      }),
    ).toBe(true);
  });

  it('PP-286 T-3: the request deadline never shortens the current-hours limit', () => {
    const occurredAt = new Date('2026-10-05T18:45:00Z');
    const earlyRequestDeadline = new Date('2026-10-05T18:00:00Z');
    expect(
      isLateEntry(new Date('2026-10-05T19:29:00Z'), DAY, KUWAIT, mondayHours, occurredAt, {
        request: earlyRequestDeadline,
      }),
    ).toBe(false);
  });
});

describe('trustedRecordedCutoff', () => {
  it('PP-286 T-3: builds the visit branch own close plus the recording grace', () => {
    expect(trustedRecordedCutoff(DAY, KUWAIT, mondayHours)?.toISOString()).toBe(
      '2026-10-05T19:30:00.000Z',
    );
  });

  it('PP-286 T-3: rolls an overnight close to the next civil day', () => {
    const hours: OpeningHoursValue = [
      { weekday: 1, intervals: [{ opens: '18:00', closes: '02:00' }] },
    ];
    expect(trustedRecordedCutoff(DAY, KUWAIT, hours)?.toISOString()).toBe(
      '2026-10-05T23:30:00.000Z',
    );
  });

  it('PP-286 T-3: has no trusted cutoff without a known close', () => {
    expect(trustedRecordedCutoff(DAY, KUWAIT, null)).toBeNull();
    expect(trustedRecordedCutoff(DAY, KUWAIT, [])).toBeNull();
    const otherWeekday: OpeningHoursValue = [
      { weekday: 2, intervals: [{ opens: '09:00', closes: '22:00' }] },
    ];
    expect(trustedRecordedCutoff(DAY, KUWAIT, otherWeekday)).toBeNull();
  });
});

describe('isLateEntry stored visit cutoff', () => {
  it('PP-286 T-3: the stored cutoff of the visit applies even without an overnight tail', () => {
    const occurredAt = new Date('2026-10-05T16:00:00Z');
    const storedCutoff = new Date('2026-10-05T21:29:00Z');
    const shortened: OpeningHoursValue = [
      { weekday: 1, intervals: [{ opens: '09:00', closes: '20:00' }] },
    ];
    expect(
      isLateEntry(new Date('2026-10-05T19:00:00Z'), DAY, KUWAIT, shortened, occurredAt, {
        session: storedCutoff,
      }),
    ).toBe(false);
    expect(
      isLateEntry(new Date('2026-10-05T19:00:00Z'), DAY, KUWAIT, shortened, occurredAt, {
        session: null,
      }),
    ).toBe(true);
  });

  it('PP-286 T-3: the stored cutoff is authoritative when the branch hours are lengthened or cleared', () => {
    // حد الزيارة المثبَّت: إغلاق 22:00	local مع مهلة التسجيل، أي 19:29Z.
    const storedCutoff = new Date('2026-10-05T19:29:00Z');
    const recordedAfterTheStoredCutoff = new Date('2026-10-05T19:45:00Z');
    const lengthened: OpeningHoursValue = [
      { weekday: 1, intervals: [{ opens: '09:00', closes: '23:59' }] },
    ];
    // بلا حد محفوظ تمتد ساعات الفرع الحالية إلى 21:29Z فتقبل التسجيل المتأخر.
    expect(isLateEntry(recordedAfterTheStoredCutoff, DAY, KUWAIT, lengthened)).toBe(false);
    // والحد المحفوظ وحده هو المرجع: تطويل الساعات لا يمدّه.
    expect(
      isLateEntry(recordedAfterTheStoredCutoff, DAY, KUWAIT, lengthened, undefined, {
        session: storedCutoff,
      }),
    ).toBe(true);
    // ومسح الساعات لا يمدّه أيضاً: بلا إغلاق معروف يصبح نهاية اليوم منتصف الليل المحلي.
    expect(
      isLateEntry(recordedAfterTheStoredCutoff, DAY, KUWAIT, null, undefined, {
        session: storedCutoff,
      }),
    ).toBe(true);
    // وتسجيل داخل الحد المحفوظ يبقى مؤهلاً.
    expect(
      isLateEntry(new Date('2026-10-05T19:00:00Z'), DAY, KUWAIT, null, undefined, {
        session: storedCutoff,
      }),
    ).toBe(false);
  });
});
