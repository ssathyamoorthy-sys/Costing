import { describe, expect, it } from 'vitest';
import { dayRange, endOfDay, parseDay, startOfDay } from './dates';

describe('day helpers', () => {
  it('covers the whole of both days in a from/to filter', () => {
    const r = dayRange('2026-12-01', '2026-12-25')!;
    expect(r.gte).toEqual(new Date(2026, 11, 1, 0, 0, 0, 0));
    expect(r.lte).toEqual(new Date(2026, 11, 25, 23, 59, 59, 999));
    // something created on the afternoon of the "to" date is inside the range
    expect(new Date(2026, 11, 25, 15, 0) <= r.lte!).toBe(true);
  });
  it('takes either end on its own, and ignores nothing or nonsense', () => {
    expect(dayRange('2026-12-01')).toEqual({ gte: new Date(2026, 11, 1) });
    expect(dayRange(undefined, '2026-12-01')).toEqual({ lte: endOfDay(new Date(2026, 11, 1)) });
    expect(dayRange()).toBeUndefined();
    expect(dayRange('not a date')).toBeUndefined();
  });
  it('reads a picked date as that day in local time', () => {
    expect(parseDay('2026-03-09')).toEqual(new Date(2026, 2, 9));
    expect(parseDay('nope')).toBeNull();
    expect(startOfDay(new Date(2026, 2, 9, 18, 30))).toEqual(new Date(2026, 2, 9));
  });
});
