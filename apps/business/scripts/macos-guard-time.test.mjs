// الطوابع الزمنية بتاعة الحارس (#617): UTC بس، وكل تاريخ مش مفهوم بيتقفل فورًا.
// التشغيل: node --test apps/business/scripts/macos-guard-time.test.mjs
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { cycleStartMs, parseTimestamp } from './macos-guard-time.mjs';

describe('the strict timestamps (#617)', () => {
  it('accepts the UTC timestamps GitHub sends', () => {
    assert.equal(parseTimestamp('2026-10-24T12:00:00Z', 'the lease'), Date.UTC(2026, 9, 24, 12));
    assert.equal(
      parseTimestamp('2026-10-24T12:00:00.123Z', 'the lease'),
      Date.UTC(2026, 9, 24, 12, 0, 0, 123),
    );
  });

  it('refuses a date-only value, a rolled-over date and a non-UTC offset', () => {
    assert.throws(() => parseTimestamp('2026-10-24', 'the lease'), /not a valid timestamp/);
    assert.throws(
      () => parseTimestamp('2026-02-30T00:00:00Z', 'the lease'),
      /not a valid timestamp/,
    );
    assert.throws(
      () => parseTimestamp('2026-10-24T12:00:00+02:00', 'the lease'),
      /not a valid timestamp/,
    );
  });

  it('refuses a missing or empty value', () => {
    assert.throws(() => parseTimestamp('', 'the lease'), /is missing/);
    assert.throws(() => parseTimestamp(undefined, 'the lease'), /is missing/);
  });
});

describe('the billing cycle', () => {
  it('starts the cycle on the first day of the month in UTC', () => {
    assert.equal(cycleStartMs(Date.parse('2026-10-10T00:00:00.000Z')), Date.UTC(2026, 9, 1));
    assert.equal(cycleStartMs(Date.parse('2026-10-01T00:00:00.000Z')), Date.UTC(2026, 9, 1));
    assert.equal(cycleStartMs(Date.parse('2026-11-30T23:59:59.999Z')), Date.UTC(2026, 10, 1));
  });

  it('refuses an invalid clock', () => {
    assert.throws(() => cycleStartMs(Number.NaN), /invalid/);
  });
});
