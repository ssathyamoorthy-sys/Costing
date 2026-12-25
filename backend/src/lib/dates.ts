// Day boundaries in the server's own time zone (the on-prem server runs on Indian time). Dates
// picked in the app arrive as "YYYY-MM-DD", which `new Date()` reads as midnight UTC - 05:30 in
// India - so "valid until the 25th" or "quotes up to the 25th" has to be widened to the whole day.

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function endOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** "2026-12-25" as local midnight on that day; any other date text is parsed as usual. Null if it isn't a date. */
export function parseDay(value: string): Date | null {
  const m = DATE_ONLY.exec(value.trim());
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** A from/to filter covering both days in full. Undefined when neither end is given (or readable). */
export function dayRange(from?: string, to?: string): { gte?: Date; lte?: Date } | undefined {
  const start = from ? parseDay(from) : null;
  const end = to ? parseDay(to) : null;
  if (!start && !end) return undefined;
  return { ...(start ? { gte: startOfDay(start) } : {}), ...(end ? { lte: endOfDay(end) } : {}) };
}
