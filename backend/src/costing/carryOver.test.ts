import { describe, expect, it } from 'vitest';
import { carryItemOverrides, matchSegment, type ItemOnFile } from './carryOver';

const onFile = (itemTypeId: number, o: Partial<ItemOnFile> = {}): ItemOnFile => ({
  itemTypeId,
  stitchingCostPerKgOverride: null,
  stitchingCostPerPieceOverride: null,
  packingCostPerKgOverride: null,
  accessoryOverrides: [],
  ...o,
});

describe('matchSegment', () => {
  const segs = [{ productId: 1, n: 'a' }, { productId: 1, n: 'b' }, { productId: 2, n: 'c' }];
  it('prefers the same position, then the first with that product', () => {
    expect(matchSegment(segs, 1, 1)?.n).toBe('b');
    expect(matchSegment(segs, 0, 2)?.n).toBe('c');
    expect(matchSegment(segs, 5, 1)?.n).toBe('a');
    expect(matchSegment(segs, 0, 9)).toBeUndefined();
  });
});

describe('carryItemOverrides', () => {
  it('keeps the overrides of an item whose size was edited', () => {
    const [r] = carryItemOverrides([{ itemTypeId: 5 }], [onFile(5, { stitchingCostPerKgOverride: 22, packingCostPerKgOverride: 9, accessoryOverrides: [{ accessoryTypeId: 3, costPerPiece: 1.5 }] })]);
    expect(r).toMatchObject({ stitchingCostPerKgOverride: 22, packingCostPerKgOverride: 9, accessoryOverrides: [{ accessoryTypeId: 3, costPerPiece: 1.5 }] });
  });
  it('never gives one item another item type\'s cost', () => {
    const [r] = carryItemOverrides([{ itemTypeId: 6 }], [onFile(5, { stitchingCostPerKgOverride: 22 })]);
    expect(r.stitchingCostPerKgOverride).toBeNull();
  });
  it('follows an item that moved, and uses each old item once', () => {
    const old = [onFile(5, { stitchingCostPerKgOverride: 10 }), onFile(6, { stitchingCostPerKgOverride: 20 })];
    const moved = carryItemOverrides([{ itemTypeId: 6 }, { itemTypeId: 5 }, { itemTypeId: 5 }], old);
    expect(moved.map((m) => m.stitchingCostPerKgOverride)).toEqual([20, 10, null]);
  });
  it('lets the edit win where it sent its own accessory costs', () => {
    const [r] = carryItemOverrides([{ itemTypeId: 5, accessoryOverrides: [] }], [onFile(5, { accessoryOverrides: [{ accessoryTypeId: 3, costPerPiece: 1.5 }] })]);
    expect(r.accessoryOverrides).toEqual([]);
  });
});
