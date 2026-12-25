// One place for how figures and dates read on screen, so the same amount never appears three ways.

const SYMBOL: Record<string, string> = { INR: '₹', USD: '$', GBP: '£', EUR: '€' };

/** Rupees group in lakhs (25,61,988.02); every other currency in thousands (43,472.68). */
const localeFor = (currency?: string) => (currency === 'INR' ? 'en-IN' : 'en-GB');

export function currencySymbol(currency: string): string {
  return SYMBOL[currency] ?? `${currency} `;
}

/** "£43,472.68", "-£1,304.18" (sign before the symbol), "-" when there is no figure. */
export function money(value: number | null | undefined, currency: string, decimals = 2): string {
  if (value == null || !Number.isFinite(value)) return '-';
  const digits = Math.abs(value).toLocaleString(localeFor(currency), { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  const isZero = !/[1-9]/.test(digits);
  return `${value < 0 && !isZero ? '-' : ''}${currencySymbol(currency)}${digits}`;
}

export function num(value: number | null | undefined, decimals = 0, currency?: string): string {
  if (value == null || !Number.isFinite(value)) return '-';
  return value.toLocaleString(localeFor(currency ?? 'INR'), { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

/** A stored fraction as a percentage: 0.0825 -> "8.25%". */
export function pct(fraction: number | null | undefined, decimals = 2): string {
  if (fraction == null || !Number.isFinite(fraction)) return '-';
  return `${(fraction * 100).toFixed(decimals)}%`;
}

/** A stored fraction as the number to put in a % box, without 7.000000000000001. */
export function toPercentInput(fraction: number): number {
  return Math.round(fraction * 1e8) / 1e6;
}

type DateLike = string | number | Date | null | undefined;

/** "25 Dec 2026" - the month in words, because 12/03 means different days to different people. */
export function date(value: DateLike): string {
  if (!value) return '-';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '-' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function dateTime(value: DateLike): string {
  if (!value) return '-';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '-' : `${date(d)}, ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
}

/** Today (or any day) as YYYY-MM-DD in the viewer's own time zone, for a date box. toISOString() gives the
 * day in London, which is still yesterday in India until 05:30. */
export function dayInput(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** "3 sets", "1 set". */
export function count(n: number, one: string, many = `${one}s`): string {
  return `${num(n)} ${n === 1 ? one : many}`;
}

/** How long ago, for lists of things waiting: "today", "yesterday", "5 days ago". */
export function daysAgo(value: DateLike): string {
  if (!value) return '-';
  const then = new Date(value);
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((midnight(new Date()) - midnight(then)) / 86400000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  return days < 45 ? `${days} days ago` : date(then);
}
