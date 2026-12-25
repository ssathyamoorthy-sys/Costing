import { describe, expect, it } from 'vitest';
import { detectImageType, distinctGsm, formatColorways, formatSizes, isGarmentDesign, parseColorways, parseSizes, sizeText } from './designSpec';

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
  it('does not turn a stray word into a size for a flat item', () => {
    // "M" is only a size when the design is a garment - on a towel it is a typo to report.
    expect(parseSizes('M@400, 70x140')).toEqual({ sizes: [{ widthCm: 70, lengthCm: 140, gsm: null }], invalid: ['M@400'] });
  });
});

describe('parseSizes for a garment (bathrobe)', () => {
  const garment = { garment: true };
  it('reads a size label with optional gsm - no length or width', () => {
    const { sizes, invalid } = parseSizes('S@400, M@400gsm; L/XL , 2XL@450\nFree size', garment);
    expect(invalid).toEqual([]);
    expect(sizes).toEqual([
      { label: 'S', widthCm: null, lengthCm: null, gsm: 400 },
      { label: 'M', widthCm: null, lengthCm: null, gsm: 400 },
      { label: 'L/XL', widthCm: null, lengthCm: null, gsm: null },
      { label: '2XL', widthCm: null, lengthCm: null, gsm: 450 },
      { label: 'Free size', widthCm: null, lengthCm: null, gsm: null },
    ]);
  });
  it('rejects a width x length (not applicable to a garment), a bare number and a half-typed size', () => {
    const { sizes, invalid } = parseSizes('M@400, 70x140, 400, 70x, @400', garment);
    expect(sizes.map((s) => s.label)).toEqual(['M']);
    expect(invalid).toEqual(['70x140', '400', '70x', '@400']);
  });
  it('rejects a label that is too long to print', () => {
    expect(parseSizes('A'.repeat(25), garment).invalid).toHaveLength(1);
    expect(parseSizes('A'.repeat(24), garment).invalid).toHaveLength(0);
  });
  it('round-trips through formatSizes, and mixes cleanly with flat sizes when printing', () => {
    const text = 'S@400, M@400, L, Free size@450';
    expect(formatSizes(parseSizes(text, garment).sizes)).toBe(text);
    expect(formatSizes([{ widthCm: 70, lengthCm: 140, gsm: 500 }])).toBe('70x140@500');
  });
});

describe('sizeText', () => {
  it('prints a flat size as width x length and a garment size as its label', () => {
    expect(sizeText({ widthCm: 70, lengthCm: 140.5, gsm: 500 })).toBe('70 x 140.5 cm');
    expect(sizeText({ label: ' XL ', widthCm: null, lengthCm: null, gsm: 400 })).toBe('XL');
  });
});

describe('isGarmentDesign', () => {
  it('follows the linked item type when there is one, whatever the category says', () => {
    expect(isGarmentDesign('FABRIC_CONSUMPTION', 'Bath towel')).toBe(true);
    expect(isGarmentDesign('DIMENSIONS', 'Bathrobe')).toBe(false);
  });
  it('falls back to the category only when no item type is linked', () => {
    for (const c of ['Bathrobe', 'Bath robe', 'Hooded Bathrobe', 'Kimono robe', 'robe', 'Robes']) expect(isGarmentDesign(null, c)).toBe(true);
    for (const c of ['Bath towel', 'Wardrobe liner', 'Hand towel', '', null, undefined]) expect(isGarmentDesign(undefined, c)).toBe(false);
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
