import type { Quote, QuoteLine } from '../types';

// What a quote's status is called and coloured, everywhere it appears.
const STATUS: Record<string, { label: string; tone: string }> = {
  DRAFT: { label: 'Draft', tone: 'draft' },
  PENDING_APPROVAL: { label: 'Pending approval', tone: 'pending' },
  RETURNED: { label: 'Returned for correction', tone: 'returned' },
  APPROVED: { label: 'Approved', tone: 'approved' },
  REJECTED: { label: 'Rejected', tone: 'rejected' },
  SENT: { label: 'Sent', tone: 'sent' },
  CONVERTED_TO_ORDER: { label: 'Converted to order', tone: 'approved' },
  LOST_PRICE: { label: 'Lost - price', tone: 'rejected' },
  LOST_MOQ: { label: 'Lost - MOQ', tone: 'rejected' },
  LOST_LEAD_TIME: { label: 'Lost - lead time', tone: 'rejected' },
};

export const QUOTE_STATUSES = Object.keys(STATUS);

export function statusLabel(status: string): string {
  if (STATUS[status]) return STATUS[status].label;
  const words = status.replace(/_/g, ' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function statusTone(status: string): string {
  return STATUS[status]?.tone ?? 'draft';
}

/** An unapproved quote has only a temporary number ("DRAFT-1798182983691"); its last six digits are
 * enough to tell one from another in a list, and still find it in the search box. */
export function shortQuoteNo(quoteNo: string): string {
  const m = /^DRAFT-\d*?(\d{1,6})$/.exec(quoteNo);
  return m ? `Draft ${m[1]}` : quoteNo;
}

/** A set's stored price per set, by currency. Null until it has been priced. */
export function ratePerSet(line: Pick<QuoteLine, 'costBreakupJson'>): Record<string, number> | null {
  if (!line.costBreakupJson) return null;
  try {
    return (JSON.parse(line.costBreakupJson) as { ratePerSet?: Record<string, number> }).ratePerSet ?? null;
  } catch {
    return null;
  }
}

/** What the quote comes to in its own currency. 0 while nothing in it has been priced. */
export function quoteValue(quote: Pick<Quote, 'currency' | 'lines'>): number {
  return quote.lines.reduce((sum, l) => sum + (ratePerSet(l)?.[quote.currency] ?? 0) * l.qtySets, 0);
}
