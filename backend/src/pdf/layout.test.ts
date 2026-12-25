import { describe, expect, it } from 'vitest';
import { figure, fitColumns, longDate } from './layout';

const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);

describe('fitColumns', () => {
  it('fills the page when everything fits', () => {
    const widths = fitColumns([50, 100, 50], [50, 100, 50], 300)!;
    expect(sum(widths)).toBeCloseTo(300, 6);
    widths.forEach((w, i) => expect(w).toBeGreaterThanOrEqual([50, 100, 50][i]));
  });

  it('takes the space from the columns that can give it, never below their minimum', () => {
    const widths = fitColumns([60, 200, 200], [60, 80, 80], 300)!;
    expect(widths[0]).toBeCloseTo(60, 6); // a figure column: it cannot shrink
    expect(sum(widths)).toBeCloseTo(300, 6);
    expect(widths[1]).toBeGreaterThanOrEqual(80);
    expect(widths[2]).toBeGreaterThanOrEqual(80);
  });

  it('says so when even the narrowest columns do not fit', () => {
    expect(fitColumns([60, 200], [60, 150], 200)).toBeNull();
  });
});

describe('figures and dates', () => {
  it('groups lakhs for rupees and thousands for other currencies', () => {
    expect(figure(1234567.5, 2, 'INR')).toBe('12,34,567.50');
    expect(figure(1234567.5, 2, 'USD')).toBe('1,234,567.50');
  });

  it('writes the month as a word, so day and month cannot be mixed up', () => {
    expect(longDate(new Date(2026, 9, 7))).toBe('7 Oct 2026');
  });
});
