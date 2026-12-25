import { describe, expect, it } from 'vitest';
import { figure, fillWidth, longDate } from './layout';

describe('fillWidth', () => {
  it('gives the spare width to the text columns only', () => {
    expect(fillWidth([50, 100, 50], [false, true, false], 300)).toEqual([50, 200, 50]);
    expect(fillWidth([50, 100, 50], [true, true, false], 260)).toEqual([70, 140, 50]);
  });

  it('spreads it over every column when there is no text column', () => {
    expect(fillWidth([50, 100], [false, false], 300)).toEqual([100, 200]);
  });

  it('says so when the columns do not fit', () => {
    expect(fillWidth([60, 200], [false, true], 200)).toBeNull();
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
