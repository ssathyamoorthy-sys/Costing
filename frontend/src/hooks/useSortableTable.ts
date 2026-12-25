import { useMemo, useState } from 'react';

export type SortDir = 'asc' | 'desc';

// Generic click-to-sort for a plain array of rows. `getters` maps a sort key (matching the
// `sortKey` passed to SortableTh) to a function that pulls the comparable value out of a row.
export function useSortableTable<T>(
  rows: T[],
  getters: Record<string, (row: T) => string | number>,
  defaultKey?: string,
  defaultDir: SortDir = 'asc',
) {
  const [sortKey, setSortKey] = useState<string | null>(defaultKey ?? null);
  const [sortDir, setSortDir] = useState<SortDir>(defaultDir);

  const sorted = useMemo(() => {
    const getter = sortKey ? getters[sortKey] : undefined;
    if (!getter) return rows;
    const copy = [...rows];
    copy.sort((a, b) => {
      const av = getter(a);
      const bv = getter(b);
      // Names as a person would file them: "apple" next to "Apple", "PDD2" before "PDD10".
      const order = typeof av === 'string' && typeof bv === 'string' ? av.localeCompare(bv, 'en', { numeric: true, sensitivity: 'base' }) : av < bv ? -1 : av > bv ? 1 : 0;
      return sortDir === 'asc' ? order : -order;
    });
    return copy;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, sortKey, sortDir]);

  /** Sorts by a column, or turns the order round if it already is. `first` is the direction a newly picked
   * column starts in: dates are more useful newest first. Returns the direction now in use. */
  function toggleSort(key: string, first: SortDir = 'asc'): SortDir {
    const dir = sortKey !== key ? first : sortDir === 'asc' ? 'desc' : 'asc';
    setSortKey(key);
    setSortDir(dir);
    return dir;
  }

  return { sorted, sortKey, sortDir, toggleSort };
}
