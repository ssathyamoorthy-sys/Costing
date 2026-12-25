import type { ProformaItem, QuotedItem } from '../types';

/** A row of the form. `fromRowId` is the saved row it carries on from: that row's price is kept. */
export interface Row extends ProformaItem {
  key: number;
  fromRowId: number | null;
}

let lastKey = 0;
export const toRow = (item: ProformaItem): Row => ({ ...item, key: ++lastKey, fromRowId: item.id ?? null });

export const rowFromQuote = (item: QuotedItem, qty: number): Row => toRow({ ...item, unitPrice: item.unitPrice ?? 0, delivery: null, qty });

/** The same figure the PDF prints: quantity times the two-decimal price. */
export const amountOf = (r: { qty: number; unitPrice: number }) => Math.round(r.qty * r.unitPrice * 100) / 100;

const sameItem = (a: { quoteLineId: number | null; itemIndex: number }, b: { quoteLineId: number | null; itemIndex: number }) =>
  a.quoteLineId != null && a.quoteLineId === b.quoteLineId && a.itemIndex === b.itemIndex;

export const quotedFor = (row: Row, quoted: QuotedItem[]) => quoted.find((q) => sameItem(q, row));
export const piecesOf = (item: QuotedItem, rows: Row[]) => rows.filter((r) => sameItem(r, item)).reduce((sum, r) => sum + r.qty, 0);

/** Takes `qty` pieces off a row and puts them on a new one right below it. */
export function splitRow(rows: Row[], key: number, qty: number, delivery: string): Row[] {
  return rows.flatMap((r) => (r.key === key ? [{ ...r, qty: r.qty - qty }, { ...r, key: ++lastKey, qty, delivery: delivery || null }] : [r]));
}

/** Sets every item to this share of its quoted quantity. Rows an item is split over keep their proportions,
 * and the last one takes the rounding. */
export function setShare(rows: Row[], quoted: QuotedItem[], percent: number): Row[] {
  const next = new Map<number, number>();
  for (const item of quoted) {
    const mine = rows.filter((r) => sameItem(r, item));
    if (!mine.length) continue;
    const target = Math.round((item.quotedQty * percent) / 100);
    const now = mine.reduce((sum, r) => sum + r.qty, 0);
    let left = target;
    mine.forEach((r, i) => {
      const qty = i === mine.length - 1 ? left : Math.floor(now ? (target * r.qty) / now : target / mine.length);
      next.set(r.key, qty);
      left -= qty;
    });
  }
  return rows.map((r) => ({ ...r, qty: next.get(r.key) ?? r.qty }));
}
