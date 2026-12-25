/** What a picker offers: everything that isn't hidden, and whatever is already chosen even if it is. */
export function offered<T extends { id: number; active: boolean }>(rows: T[], chosen?: number | '' | null): T[] {
  return rows.filter((r) => r.active || r.id === chosen);
}
