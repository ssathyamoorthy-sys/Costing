import { computeFreightAllocation, type FreightAllocationInput } from '../costing/freightAllocation';
import type { CostingBreakup } from '../costing/engine';
import { itemSizeText } from './itemSize';
import { pileYarnDescription } from './pileYarn';

// What can go on a proforma invoice: every item of the quote, with its price, and how much of it other
// proformas already cover.

export interface QuoteForProforma extends Omit<FreightAllocationInput, 'lines'> {
  currency: string;
  lines: {
    id: number;
    color: string;
    articleRef: string | null;
    qtySets: number;
    segments: {
      product: { code: string; name: string | null };
      yarnComponents: Parameters<typeof pileYarnDescription>[0]['yarnComponents'];
      items: {
        itemType: { name: string };
        hsnCode: { hsCode: string } | null;
        lengthCm: number;
        widthCm: number;
        gsm: number;
        qtyPerSet: number;
        qtyKg: number | null;
        pieceWeightGrams: number | null;
        costBreakupJson: string | null;
      }[];
    }[];
  }[];
}

/** What is copied from the quote onto the proforma and is not typed in by anyone. */
export interface ItemFacts {
  quoteLineId: number | null;
  itemIndex: number;
  itemName: string;
  quality: string;
  pileYarn: string;
  size: string;
  gsm: number;
  hsnCode: string | null;
  pieceWeightGrams: number | null;
  unitPrice: number;
}

export interface QuotedItem extends Omit<ItemFacts, 'unitPrice'> {
  quoteLineId: number;
  setNo: number;
  color: string;
  articleRef: string | null;
  quotedQty: number;
  unitPrice: number | null; // null: not priced yet, so it cannot be invoiced
}

/** The two-decimal figure a price is printed as. The buyer checks quantity x price, so that is what is charged. */
const asPrinted = (n: number) => Number(n.toLocaleString('en-US', { useGrouping: false, minimumFractionDigits: 2, maximumFractionDigits: 2 }));

export const amountOf = (item: { qty: number; unitPrice: number }) => Math.round(item.qty * item.unitPrice * 100) / 100;
export const totalOf = (items: { qty: number; unitPrice: number }[]) => Math.round(items.reduce((sum, i) => sum + amountOf(i), 0) * 100) / 100;

export const itemKey = (i: { quoteLineId: number | null; itemIndex: number }) => `${i.quoteLineId}:${i.itemIndex}`;

export function quotedItems(quote: QuoteForProforma): QuotedItem[] {
  const freight = computeFreightAllocation(quote);
  return quote.lines.flatMap((line, li) =>
    line.segments
      .flatMap((seg) => seg.items.map((item) => ({ seg, item })))
      .map(({ seg, item }, itemIndex) => {
        const breakup: CostingBreakup | null = item.costBreakupJson ? JSON.parse(item.costBreakupJson) : null;
        const rate = breakup?.ratePerPiece?.[quote.currency];
        return {
          quoteLineId: line.id,
          itemIndex,
          setNo: li + 1,
          itemName: item.itemType.name,
          quality: seg.product.name || seg.product.code,
          pileYarn: pileYarnDescription(seg),
          size: itemSizeText({ widthCm: item.widthCm, lengthCm: item.lengthCm }),
          gsm: item.gsm,
          hsnCode: item.hsnCode?.hsCode ?? null,
          pieceWeightGrams: item.pieceWeightGrams,
          color: line.color,
          articleRef: line.articleRef,
          quotedQty: line.qtySets * item.qtyPerSet,
          // The rate and the freight as the quotation prints them, so the two papers agree.
          unitPrice: rate == null ? null : asPrinted(asPrinted(rate) + asPrinted(freight.perPiece(item.pieceWeightGrams))),
        };
      }),
  );
}

/** Pieces of each quoted item already on these proformas. */
export function quantitiesByItem(items: { quoteLineId: number | null; itemIndex: number; qty: number }[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const i of items) if (i.quoteLineId != null) totals.set(itemKey(i), (totals.get(itemKey(i)) ?? 0) + i.qty);
  return totals;
}

/** The number after the highest one used this year: PI-2026-0007 -> PI-2026-0008. */
export function nextPiNo(year: number, used: string[]): string {
  const prefix = `PI-${year}-`;
  const highest = Math.max(0, ...used.filter((n) => n.startsWith(prefix)).map((n) => Number(n.slice(prefix.length)) || 0));
  return `${prefix}${String(highest + 1).padStart(4, '0')}`;
}

/** "Label: text" lines as pairs (printed with the texts lined up), any other line as it is. */
export function termLines(text: string | null | undefined): (string | [string, string])[] {
  return (text ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const m = /^([^:]{1,32}):\s+(.+)$/.exec(l);
      return m ? [m[1].trim(), m[2].trim()] : l;
    });
}
