import { describe, expect, it } from 'vitest';
import { detectImageType, distinctGsm, formatColorways, formatSizes, parseColorways, parseSizes } from './designSpec';

describe('parseSizes', () => {
  it('reads width x length with optional gsm', () => {
    const { sizes, invalid } = parseSizes('70x140@500, 50x90 ; 30 X 30@400gsm\n33*33');
    expect(invalid).toEqual([]);
    expect(sizes).toEqual([
      { widthCm: 70, lengthCm: 140, gsm: 500 },
      { widthCm: 50, lengthCm: 90, gsm: null },
      { widthCm: 30, lengthCm: 30, gsm: 400 },
      { widthCm: 33, lengthCm: 33, gsm: null },
    ]);
  });
  it('reports unreadable pieces instead of dropping them silently', () => {
    const { sizes, invalid } = parseSizes('70x140, big, 0x10, 50x');
    expect(sizes).toHaveLength(1);
    expect(invalid).toEqual(['big', '0x10', '50x']);
  });
  it('round-trips through formatSizes', () => {
    const text = '70x140@500, 50x90, 33.5x33.5@400';
    expect(formatSizes(parseSizes(text).sizes)).toBe(text);
  });
  it('treats blank as no sizes', () => {
    expect(parseSizes('')).toEqual({ sizes: [], invalid: [] });
    expect(parseSizes(null)).toEqual({ sizes: [], invalid: [] });
  });
});

describe('parseColorways', () => {
  it('reads names with optional hex', () => {
    const { colorways, invalid } = parseColorways('Teal:#2F6F8F; Wine:#8a2d3b, Ivory');
    expect(invalid).toEqual([]);
    expect(colorways).toEqual([{ name: 'Teal', hex: '#2f6f8f' }, { name: 'Wine', hex: '#8a2d3b' }, { name: 'Ivory' }]);
  });
  it('flags a bad hex and a missing name', () => {
    const { colorways, invalid } = parseColorways('Teal:blue, :#112233, Sand');
    expect(colorways).toEqual([{ name: 'Sand' }]);
    expect(invalid).toEqual(['Teal:blue', ':#112233']);
  });
  it('round-trips through formatColorways', () => {
    const text = 'Teal:#2f6f8f; Ivory';
    expect(formatColorways(parseColorways(text).colorways)).toBe(text);
  });
});

describe('detectImageType', () => {
  it('recognises JPEG and PNG by their bytes', () => {
    expect(detectImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toBe('image/jpeg');
    expect(detectImageType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe('image/png');
  });
  it('rejects anything else, whatever it claims to be', () => {
    expect(detectImageType(Buffer.from('GIF89a....'))).toBeNull();
    expect(detectImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
    expect(detectImageType(Buffer.alloc(0))).toBeNull();
  });
});

describe('distinctGsm', () => {
  it('lists each gsm once, ascending, ignoring blanks', () => {
    expect(distinctGsm([{ widthCm: 1, lengthCm: 1, gsm: 500 }, { widthCm: 1, lengthCm: 1, gsm: 450 }, { widthCm: 1, lengthCm: 1, gsm: 500 }, { widthCm: 1, lengthCm: 1, gsm: null }])).toEqual([450, 500]);
  });
});

import { MAX_DETAILS_SIX_UP, detailCount } from './designSpec';
describe('detailCount', () => {
  it('does not count the photo as a detail line', () => {
    expect(detailCount(['photo', 'sizes', 'gsm'])).toBe(2);
    expect(detailCount(['photo'])).toBe(0);
    expect(MAX_DETAILS_SIX_UP).toBeGreaterThanOrEqual(5); // the default selection must always fit
  });
});

import { matchPhotoFileToCode } from './designSpec';
describe('matchPhotoFileToCode', () => {
  const codes = ['ALI-BT-0412', 'ALI-BT-04', 'ALI-HT-0207', 'ALI-BT-0412-X'];
  it('matches the code, with or without a numbered/described suffix, ignoring case and extension', () => {
    expect(matchPhotoFileToCode('ALI-BT-0412.jpg', codes)).toBe('ALI-BT-0412');
    expect(matchPhotoFileToCode('ali-bt-0412-2.JPG', codes)).toBe('ALI-BT-0412');
    expect(matchPhotoFileToCode('ALI-HT-0207_detail.png', codes)).toBe('ALI-HT-0207');
    expect(matchPhotoFileToCode('ALI-HT-0207 (1).jpeg', codes)).toBe('ALI-HT-0207');
  });
  it('never lets a shorter code claim a longer one\'s file', () => {
    expect(matchPhotoFileToCode('ALI-BT-0412.jpg', ['ALI-BT-04'])).toBeNull();
    expect(matchPhotoFileToCode('ALI-BT-04-2.jpg', codes)).toBe('ALI-BT-04');
  });
  it('prefers the longest matching code', () => {
    expect(matchPhotoFileToCode('ALI-BT-0412-X-2.jpg', codes)).toBe('ALI-BT-0412-X');
  });
  it('returns null when nothing fits, and handles folder paths', () => {
    expect(matchPhotoFileToCode('holiday.jpg', codes)).toBeNull();
    expect(matchPhotoFileToCode('C:\\photos\\ALI-HT-0207.jpg', codes)).toBe('ALI-HT-0207');
    expect(matchPhotoFileToCode('photos/ALI-HT-0207-3.jpg', codes)).toBe('ALI-HT-0207');
  });
});
