import { describe, expect, it } from 'vitest';
import { decrypt, encrypt } from './secret';

describe('stored passwords', () => {
  it('come back as they were, and never look the same twice', () => {
    const [a, b] = [encrypt('abcd efgh ₹'), encrypt('abcd efgh ₹')];
    expect(decrypt(a)).toBe('abcd efgh ₹');
    expect(a).not.toBe(b);
    expect(a).not.toContain('abcd');
  });
  it('are refused when changed or not readable', () => {
    const [iv, tag, data] = encrypt('secret').split('.');
    expect(decrypt([iv, tag, Buffer.from('x' + Buffer.from(data, 'base64').toString('latin1').slice(1), 'latin1').toString('base64')].join('.'))).toBeNull();
    expect(decrypt('nonsense')).toBeNull();
    expect(decrypt('')).toBeNull();
  });
});
