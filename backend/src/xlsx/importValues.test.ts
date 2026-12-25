import { describe, expect, it } from 'vitest';
import { asPercent, numberCell, percentCell, textCell } from './importValues';

describe('import cells', () => {
  it('treats blank and missing as "leave as it is"', () => {
    expect(numberCell({ a: '' }, 'a', 'Row')).toBeUndefined();
    expect(numberCell({}, 'a', 'Row')).toBeUndefined();
    expect(percentCell({ a: '  ' }, 'a', 'Row')).toBeUndefined();
    expect(textCell({ a: ' x ' }, 'a')).toBe('x');
  });
  it('keeps a real zero', () => {
    expect(numberCell({ a: '0' }, 'a', 'Row')).toBe(0);
    expect(percentCell({ a: '0' }, 'a', 'Row')).toBe(0);
  });
  it('reads percentages without rounding noise', () => {
    expect(percentCell({ a: '7' }, 'a', 'Row')).toBe(0.07);
    expect(percentCell({ a: '7.000000000000001' }, 'a', 'Row')).toBe(0.07);
    expect(percentCell({ a: '2.5%' }, 'a', 'Row')).toBe(0.025);
    expect(percentCell({ a: '-3' }, 'a', 'Row', { min: -99 })).toBe(-0.03);
  });
  it('names the cell that is wrong', () => {
    expect(() => numberCell({ cost: 'abc' }, 'cost', 'Product "PDD"')).toThrow('Product "PDD": cost is "abc", which is not a number');
    expect(() => numberCell({ cost: '-1' }, 'cost', 'Product "PDD"')).toThrow("can't be below 0");
    expect(() => percentCell({ loss: '100' }, 'loss', 'Product "PDD"')).toThrow('must be below 100%');
  });
  it('writes percentages without noise, and reads its own output back unchanged', () => {
    expect(asPercent(0.07)).toBe(7);
    for (const f of [0.07, 0.029, -0.03, 0.123456, 0]) expect(percentCell({ a: String(asPercent(f)) }, 'a', 'Row', { min: -99 })).toBe(f);
  });
});
