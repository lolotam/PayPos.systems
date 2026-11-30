import { describe, expect, it } from 'vitest';

import {
  EMPLOYEE_NUMBER_MAX,
  allocateEmployeeNumberBatch,
  employeeNumberCounterAfterStart,
  firstFreeEmployeeNumber,
  hasEmployeeNumberRangeCapacity,
  nextEmployeeNumberCounter,
  parseEmployeeNumber,
} from '../employee-number.js';

describe('firstFreeEmployeeNumber', () => {
  it('starts at the counter when nothing is used', () => {
    expect(firstFreeEmployeeNumber(1, [])).toBe(1);
    expect(firstFreeEmployeeNumber(1000, [])).toBe(1000);
  });

  it('skips a single used number and consecutive used numbers', () => {
    expect(firstFreeEmployeeNumber(1, [1])).toBe(2);
    expect(firstFreeEmployeeNumber(4, [4, 5, 6, 8])).toBe(7);
  });

  it('is not moved by a hand number far above the counter (the 1050 example)', () => {
    const used = [1050];
    let counter = 1002;
    for (let n = 1002; n < 1050; n++) {
      const next = firstFreeEmployeeNumber(counter, used);
      expect(next).toBe(n);
      counter = (next ?? 0) + 1;
    }
    expect(firstFreeEmployeeNumber(counter, used)).toBe(1051);
  });

  it('accepts a prebuilt Set and gives the same answer as the array', () => {
    const used = new Set([4, 5, 6, 8]);
    expect(firstFreeEmployeeNumber(4, used)).toBe(7);
    expect(firstFreeEmployeeNumber(4, used)).toBe(firstFreeEmployeeNumber(4, [4, 5, 6, 8]));
    used.add(7);
    expect(firstFreeEmployeeNumber(4, used)).toBe(9);
  });

  it('does not need the used list to be sorted or free of smaller numbers', () => {
    expect(firstFreeEmployeeNumber(10, [12, 3, 10, 11, 1])).toBe(13);
  });

  it('reaches the last allowed number and then refuses', () => {
    expect(firstFreeEmployeeNumber(EMPLOYEE_NUMBER_MAX, [])).toBe(EMPLOYEE_NUMBER_MAX);
    expect(firstFreeEmployeeNumber(EMPLOYEE_NUMBER_MAX, [EMPLOYEE_NUMBER_MAX])).toBeNull();
    expect(
      firstFreeEmployeeNumber(EMPLOYEE_NUMBER_MAX - 1, [
        EMPLOYEE_NUMBER_MAX - 1,
        EMPLOYEE_NUMBER_MAX,
      ]),
    ).toBeNull();
  });

  it.each([0, -1, 1.5, EMPLOYEE_NUMBER_MAX + 1, 1_000_000, Number.NaN])(
    'refuses the counter %s',
    (counter) => {
      expect(firstFreeEmployeeNumber(counter, [])).toBeNull();
    },
  );
});

describe('nextEmployeeNumberCounter', () => {
  it.each([
    [1, 2],
    [999_998, 999_999],
    [999_999, 1_000_000],
    [1_000_000, 1_000_000],
  ])('moves %s to %s and stops at one million', (assigned, next) => {
    expect(nextEmployeeNumberCounter(assigned)).toBe(next);
  });
});

describe('employeeNumberCounterAfterStart', () => {
  it.each([
    [4, 1000, 1000],
    [4, 2, 4],
    [4, 4, 4],
    [1, 1, 1],
    [1, 999_999, 999_999],
    [1_000_000, 999_999, 1_000_000],
    [1_000_000, 1, 1_000_000],
    [999_999, 1, 999_999],
  ])('does not lower the counter (%s, %s) -> %s', (nextNumber, start, expected) => {
    expect(employeeNumberCounterAfterStart(nextNumber, start)).toBe(expected);
  });

  it('never returns a value below the stored counter', () => {
    for (const nextNumber of [1, 2, 4, 999_999, 1_000_000]) {
      for (const start of [1, 2, 4, 999_999]) {
        expect(employeeNumberCounterAfterStart(nextNumber, start)).toBe(Math.max(nextNumber, start));
      }
    }
  });
});

describe('parseEmployeeNumber', () => {
  it('reads plain digits and strips leading zeros', () => {
    expect(parseEmployeeNumber('7')).toBe(7);
    expect(parseEmployeeNumber('007')).toBe(7);
    expect(parseEmployeeNumber('0000007')).toBe(7);
    expect(parseEmployeeNumber('1')).toBe(1);
    expect(parseEmployeeNumber('999999')).toBe(EMPLOYEE_NUMBER_MAX);
    expect(parseEmployeeNumber('000999999')).toBe(EMPLOYEE_NUMBER_MAX);
  });
  it.each(['', '0', '000', '1000000', '0001000000', '12345678901234567890'])(
    'refuses out-of-range %j',
    (text) => {
      expect(parseEmployeeNumber(text)).toBeNull();
    },
  );
  it.each([' 7', '7 ', '+7', '-7', '7.0', '1e3', '0x7', '7a', 'seven', '٧', '1,000'])(
    'refuses non-digits %j',
    (text) => {
      expect(parseEmployeeNumber(text)).toBeNull();
    },
  );
});

describe('allocateEmployeeNumberBatch', () => {
  it('allocates zero items without advancing the counter', () => {
    expect(allocateEmployeeNumberBatch(10, 0, [])).toEqual({ numbers: [], nextCounter: 10 });
  });

  it('allocates sequential numbers in memory and skips used numbers', () => {
    expect(allocateEmployeeNumberBatch(10, 4, new Set([11, 13, 5]))).toEqual({
      numbers: [10, 12, 14, 15],
      nextCounter: 16,
    });
  });

  it('caps nextCounter at 1000000 on 999999 and returns null when exhausted', () => {
    expect(allocateEmployeeNumberBatch(999_998, 2, [])).toEqual({
      numbers: [999_998, 999_999],
      nextCounter: 1_000_000,
    });
    expect(allocateEmployeeNumberBatch(999_998, 3, [])).toBeNull();
    expect(allocateEmployeeNumberBatch(999_997, 2, [999_998, 999_999])).toBeNull();
  });

  it('throws RangeError on negative or fractional count', () => {
    expect(() => allocateEmployeeNumberBatch(1, -1, [])).toThrow(RangeError);
    expect(() => allocateEmployeeNumberBatch(1, 1.5, [])).toThrow(RangeError);
  });
});

describe('hasEmployeeNumberRangeCapacity', () => {
  it('counts capacity from the first counter without generating numbers', () => {
    expect(hasEmployeeNumberRangeCapacity(1, EMPLOYEE_NUMBER_MAX - 1)).toBe(true);
    expect(hasEmployeeNumberRangeCapacity(1, EMPLOYEE_NUMBER_MAX)).toBe(false);
  });

  it('allows the last free number and refuses once that number is occupied', () => {
    expect(hasEmployeeNumberRangeCapacity(EMPLOYEE_NUMBER_MAX, 0)).toBe(true);
    expect(hasEmployeeNumberRangeCapacity(EMPLOYEE_NUMBER_MAX, 1)).toBe(false);
  });

  it('treats the exhausted counter sentinel as zero capacity', () => {
    expect(hasEmployeeNumberRangeCapacity(1_000_000, 0)).toBe(false);
    expect(hasEmployeeNumberRangeCapacity(1_000_000, 999_999)).toBe(false);
  });

  it('compares occupancy to the capacity remaining at the counter', () => {
    expect(hasEmployeeNumberRangeCapacity(10, 9)).toBe(true);
    expect(hasEmployeeNumberRangeCapacity(10, EMPLOYEE_NUMBER_MAX - 10)).toBe(true);
    expect(hasEmployeeNumberRangeCapacity(10, EMPLOYEE_NUMBER_MAX - 9)).toBe(false);
  });

  it.each([0, -1, 1.5, Number.NaN])('fails closed on invalid counter %s', (counter) => {
    expect(hasEmployeeNumberRangeCapacity(counter, 0)).toBe(false);
  });

  it.each([-1, 1.5, Number.NaN])('fails closed on invalid occupancy %s', (occupied) => {
    expect(hasEmployeeNumberRangeCapacity(1, occupied)).toBe(false);
  });
});
