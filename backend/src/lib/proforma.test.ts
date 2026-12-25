import { describe, expect, it } from 'vitest';
import { amountOf, nextPiNo, quantitiesByItem, quotedItems, termLines, totalOf, type QuoteForProforma } from './proforma';

const item = (name: string, qtyPerSet: number, rate: number | null, grams: number) => ({
  itemType: { name },
  hsnCode: null,
  widthCm: 70,
  lengthCm: 140,
  gsm: 500,
  qtyPerSet,
  qtyKg: (grams * qtyPerSet) / 1000,
  pieceWeightGrams: grams,
  costBreakupJson: rate == null ? null : JSON.stringify({ ratePerPiece: { USD: rate } }),
});
const segment = (...items: ReturnType<typeof item>[]) => ({ product: { code: 'PWD', name: 'Piece White Dobby' }, yarnComponents: [], items });
const quote = (over: Partial<QuoteForProforma> = {}): QuoteForProforma => ({
  currency: 'USD',
  incoterm: null,
  containerCostTotal: null,
  freightTerms: null,
  lines: [{ id: 11, color: 'White', articleRef: 'A1', qtySets: 4000, segments: [segment(item('Bath Towel', 1, 2.0585, 490)), segment(item('Hand Towel', 2, 0.9569, 225))] }],
  ...over,
});

describe('quotedItems', () => {
  it('lists each item of a set in pieces, at the price printed on the quotation', () => {
    const items = quotedItems(quote());
    expect(items.map((i) => [i.itemName, i.itemIndex, i.quotedQty, i.unitPrice])).toEqual([
      ['Bath Towel', 0, 4000, 2.06],
      ['Hand Towel', 1, 8000, 0.96],
    ]);
  });

  it('adds the freight per piece the quotation shows when the price includes delivery', () => {
    // 4000 x 0.49 + 8000 x 0.225 = 3760 kg; 3760 / 3760 kg = 1.00 per kg -> 0.49 and 0.225 (0.23) per piece
    const items = quotedItems(quote({ incoterm: 'CIF', containerCostTotal: 3760 }));
    expect(items.map((i) => i.unitPrice)).toEqual([2.55, 1.19]);
  });

  it('has no price for an item that has not been priced', () => {
    const q = quote();
    q.lines[0].segments[0].items[0].costBreakupJson = null;
    expect(quotedItems(q)[0].unitPrice).toBeNull();
  });
});

describe('amounts', () => {
  it('charges quantity times the printed price', () => {
    expect(amountOf({ qty: 12000, unitPrice: 2.06 })).toBe(24720);
    expect(totalOf([{ qty: 3, unitPrice: 1.1 }, { qty: 3, unitPrice: 2.2 }])).toBe(9.9);
  });

  it('adds up what is already on other proformas, item by item', () => {
    const q = quantitiesByItem([
      { quoteLineId: 11, itemIndex: 0, qty: 500 },
      { quoteLineId: 11, itemIndex: 1, qty: 70 },
      { quoteLineId: 11, itemIndex: 0, qty: 250 },
      { quoteLineId: null, itemIndex: 0, qty: 999 }, // its set has since been removed from the quote
    ]);
    expect([...q]).toEqual([['11:0', 750], ['11:1', 70]]);
  });
});

describe('nextPiNo', () => {
  it('counts on within the year and starts again in a new one', () => {
    expect(nextPiNo(2026, [])).toBe('PI-2026-0001');
    expect(nextPiNo(2026, ['PI-2026-0009', 'PI-2026-0010', 'PI-2025-0400'])).toBe('PI-2026-0011');
    expect(nextPiNo(2027, ['PI-2026-0010'])).toBe('PI-2027-0001');
  });
});

describe('termLines', () => {
  it('splits a label from its text, and leaves other lines alone', () => {
    expect(termLines('Quantity tolerance: +/- 5%\n\nGoods once sold are not returned.\nBank: ABC: Coimbatore ')).toEqual([
      ['Quantity tolerance', '+/- 5%'],
      'Goods once sold are not returned.',
      ['Bank', 'ABC: Coimbatore'],
    ]);
  });
});
