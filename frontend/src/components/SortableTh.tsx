import type { SortDir } from '../hooks/useSortableTable';

export function SortableTh({
  label,
  sortKey,
  activeKey,
  dir,
  onSort,
  className,
}: {
  label: string;
  sortKey: string;
  activeKey: string | null;
  dir: SortDir;
  onSort: (key: string) => void;
  className?: string;
}) {
  const active = activeKey === sortKey;
  return (
    <th className={className} aria-sort={active ? (dir === 'asc' ? 'ascending' : 'descending') : undefined}>
      <button type="button" className="sort-btn" onClick={() => onSort(sortKey)}>
        {label}
        <span className={`sort-mark${active ? ` ${dir}` : ''}`} aria-hidden="true" />
      </button>
    </th>
  );
}
