// Reading numbers out of a filled-in import sheet. A blank or missing cell means "leave as it is", never
// zero (an older export simply doesn't have newer columns), and text that isn't a number stops the import
// with the row and column named rather than being saved as NaN or quietly turned into 0.

type Row = Record<string, string | undefined>;

export function textCell(row: Row, column: string): string | undefined {
  const v = row[column]?.trim();
  return v ? v : undefined;
}

export function numberCell(row: Row, column: string, where: string, opts: { min?: number } = { min: 0 }): number | undefined {
  const raw = textCell(row, column);
  if (raw === undefined) return undefined;
  const n = Number(raw.replace(/,/g, '').replace(/%$/, ''));
  if (!Number.isFinite(n)) throw new Error(`${where}: ${column} is "${raw}", which is not a number. Nothing was imported.`);
  if (opts.min !== undefined && n < opts.min) throw new Error(`${where}: ${column} is ${raw}, but it can't be below ${opts.min}. Nothing was imported.`);
  return n;
}

/** A percentage typed as 3 for 3%, returned as the stored fraction 0.03. */
export function percentCell(row: Row, column: string, where: string, opts: { min?: number } = { min: 0 }): number | undefined {
  const n = numberCell(row, column, where, opts);
  if (n === undefined) return undefined;
  if (n >= 100) throw new Error(`${where}: ${column} is ${n}%, but it must be below 100%. Nothing was imported.`);
  return Math.round(n * 1e8) / 1e10;
}

/** A stored fraction as the percentage to write in an export, without floating-point noise (0.07 -> 7, not 7.000000000000001). */
export function asPercent(fraction: number): number {
  return Math.round(fraction * 1e10) / 1e8;
}
