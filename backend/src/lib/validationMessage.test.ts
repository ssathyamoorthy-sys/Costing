import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { validationMessage } from './validationMessage';

const msg = (schema: z.ZodType, value: unknown) => {
  const r = schema.safeParse(value);
  if (r.success) throw new Error('expected a failure');
  return validationMessage(r.error);
};

describe('validationMessage', () => {
  it('names the field in plain words', () => {
    expect(msg(z.object({ name: z.string().min(1) }), { name: '' })).toBe('Name is required.');
    expect(msg(z.object({ stitchingCostPerKg: z.number().nonnegative() }), { stitchingCostPerKg: -1 })).toBe('Stitching cost per kg must be 0 or more.');
    expect(msg(z.object({ gsm: z.number().positive() }), { gsm: 0 })).toBe('GSM must be more than 0.');
    expect(msg(z.object({ gsm: z.number() }), {})).toBe('GSM is required.');
    expect(msg(z.object({ gsm: z.number() }), { gsm: NaN })).toBe('GSM must be a number.');
    expect(msg(z.object({ qtySets: z.number().int() }), { qtySets: 1.5 })).toBe('Quantity must be a whole number.');
  });
  it('points at the row inside a list', () => {
    const s = z.object({ yarnComponents: z.array(z.object({ mixingPct: z.number().positive() })).min(1) });
    expect(msg(s, { yarnComponents: [{ mixingPct: 100 }, { mixingPct: 0 }] })).toBe('Yarn components, row 2, mixing % must be more than 0.');
    expect(msg(s, { yarnComponents: [] })).toBe('Yarn components: add at least one.');
  });
  it('shows percentage limits as percentages', () => {
    expect(msg(z.object({ marginPct: z.number().max(1) }), { marginPct: 1.2 })).toBe('Margin % must be 100% or less.');
    expect(msg(z.object({ marginPctOverride: z.number().lt(1) }), { marginPctOverride: 1 })).toBe('Margin % must be less than 100%.');
  });
  it('keeps messages written for the field, and says how many were left out', () => {
    expect(msg(z.object({ code: z.string().min(1, 'Give the design a code') }), { code: '' })).toBe('Code: Give the design a code.');
    const many = z.object(Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f'].map((k) => [k, z.string()])));
    expect(msg(many, {})).toMatch(/And 2 more\.$/);
  });
});
