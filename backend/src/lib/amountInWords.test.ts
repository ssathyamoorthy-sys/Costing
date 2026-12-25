import { describe, expect, it } from 'vitest';
import { amountInWords } from './amountInWords';

describe('amountInWords', () => {
  it('writes dollars in thousands and millions', () => {
    expect(amountInWords(504620, 'USD')).toBe('US Dollars Five Hundred Four Thousand Six Hundred Twenty Only');
    expect(amountInWords(1000001, 'USD')).toBe('US Dollars One Million One Only');
  });

  it('writes rupees in lakhs and crores', () => {
    expect(amountInWords(2561988.02, 'INR')).toBe('Rupees Twenty Five Lakh Sixty One Thousand Nine Hundred Eighty Eight and Paise Two Only');
    expect(amountInWords(1234567890, 'INR')).toBe('Rupees One Hundred Twenty Three Crore Forty Five Lakh Sixty Seven Thousand Eight Hundred Ninety Only');
  });

  it('includes the cents, without the errors of floating-point sums', () => {
    expect(amountInWords(19.99, 'EUR')).toBe('Euros Nineteen and Cents Ninety Nine Only');
    expect(amountInWords(0.1 + 0.2, 'GBP')).toBe('Pounds Sterling Zero and Pence Thirty Only');
  });
});
