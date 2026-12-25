import { describe, expect, it } from 'vitest';
import { pickRate, type ApprovedRate } from './rates';

const at = (day: number, h = 0) => new Date(2026, 11, day, h);
const rate = (id: number, from: Date, to: Date | null, approvedAt: Date | null = from): ApprovedRate => ({ id, pricePerKg: 100 + id, validFrom: from, validTo: to, approvedAt });

describe('pickRate', () => {
  it('keeps a rate for the whole of its last day', () => {
    expect(pickRate([rate(1, at(1), at(25))], at(25, 18))).toMatchObject({ rateId: 1, isStale: false });
    expect(pickRate([rate(1, at(1), at(25))], at(26, 1))).toMatchObject({ rateId: 1, isStale: true });
  });
  it('uses the replacement from the day it starts', () => {
    const rates = [rate(1, at(1), at(25)), rate(2, at(25), null)];
    expect(pickRate(rates, at(25, 9))?.rateId).toBe(2);
    expect(pickRate(rates, at(24, 9))?.rateId).toBe(1);
  });
  it('takes the last one approved when two start the same day, whatever the time of day', () => {
    const rates = [rate(1, at(25, 7), at(25), at(25, 7)), rate(2, at(25), null, at(25, 11))];
    expect(pickRate(rates, at(25, 12))?.rateId).toBe(2);
  });
  it('never uses a future rate as the overdue fallback when an earlier one exists', () => {
    expect(pickRate([rate(1, at(1), at(10)), rate(2, at(28), null)], at(25))).toMatchObject({ rateId: 1, isStale: true });
    expect(pickRate([rate(2, at(28), null)], at(25))).toMatchObject({ rateId: 2, isStale: true });
    expect(pickRate([], at(25))).toBeNull();
  });
});
