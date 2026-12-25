import { type ReactNode } from 'react';
import { useSortableTable } from '../hooks/useSortableTable';
import { exportRowsToCsv } from '../lib/exportCsv';
import { date, dateTime, dayInput, money, num, pct } from '../lib/format';
import { Alert } from './Alert';
import { SortableTh } from './SortableTh';

/** One column of a report. `kind` decides how the figure reads on screen, how it lines up, and what goes
 * into the CSV - plain numbers there, so Excel can add them up. */
export interface ReportColumn<T> {
  key: string;
  label: string;
  kind?: 'text' | 'count' | 'number' | 'money' | 'rate' | 'percent' | 'date' | 'dateTime';
  value: (row: T) => string | number | null | undefined;
  // Something richer than the plain value on screen (a badge, a link). The CSV still gets the value.
  show?: (row: T) => ReactNode;
}

const RIGHT = ['count', 'number', 'money', 'rate', 'percent'];

function onScreen<T extends { currency?: string }>(c: ReportColumn<T>, r: T): string {
  const v = c.value(r);
  if (v == null || v === '') return '-';
  switch (c.kind) {
    case 'count':
      return num(Number(v));
    case 'number':
      return num(Number(v), 2);
    case 'money':
      return money(Number(v), r.currency ?? 'INR');
    case 'rate':
      return money(Number(v), r.currency ?? 'INR', 4);
    case 'percent':
      return pct(Number(v));
    case 'date':
      return date(v);
    case 'dateTime':
      return dateTime(v);
    default:
      return String(v);
  }
}

function inCsv<T extends { currency?: string }>(c: ReportColumn<T>, r: T): string | number {
  const v = c.value(r);
  if (v == null || v === '') return '';
  if (c.kind === 'money' || c.kind === 'number') return Number(v).toFixed(2);
  if (c.kind === 'rate') return Number(v).toFixed(4);
  if (c.kind === 'count') return Number(v);
  return onScreen(c, r);
}

export function ReportTable<T extends { currency?: string }>({
  file,
  columns,
  rows,
  loading,
  error,
  empty,
  filters,
  note,
}: {
  file: string;
  columns: ReportColumn<T>[];
  rows: T[];
  loading: boolean;
  error: string | null;
  empty: string;
  filters?: ReactNode;
  note?: string;
}) {
  const { sorted, sortKey, sortDir, toggleSort } = useSortableTable(rows, Object.fromEntries(columns.map((c) => [c.key, (r: T) => c.value(r) ?? ''])));

  function exportCsv() {
    // A bare 43472.68 needs its currency beside it.
    const needsCurrency = columns.some((c) => c.kind === 'money' || c.kind === 'rate') && !columns.some((c) => c.key === 'currency');
    exportRowsToCsv(
      `${file}-${dayInput()}.csv`,
      [...columns, ...(needsCurrency ? [{ key: 'currency', label: 'Currency' }] : [])],
      sorted.map((r) => ({ currency: r.currency, ...Object.fromEntries(columns.map((c) => [c.key, inCsv(c, r)])) })),
    );
  }

  return (
    <>
      <div className="report-tools">
        <div className="filters">{filters}</div>
        <button className="btn" onClick={exportCsv} disabled={loading || rows.length === 0}>
          Export CSV
        </button>
      </div>
      {note && <p className="muted">{note}</p>}
      {error ? (
        <Alert type="error">{error}</Alert>
      ) : (
        <div className="panel" aria-busy={loading}>
          <table>
            <thead>
              <tr>
                {columns.map((c) => (
                  <SortableTh key={c.key} label={c.label} sortKey={c.key} activeKey={sortKey} dir={sortDir} onSort={toggleSort} className={RIGHT.includes(c.kind ?? '') ? 'right' : undefined} />
                ))}
              </tr>
            </thead>
            <tbody>
              {!loading &&
                sorted.map((r, i) => (
                  <tr key={i}>
                    {columns.map((c) => (
                      <td key={c.key} className={RIGHT.includes(c.kind ?? '') ? 'right mono' : undefined}>
                        {c.show ? c.show(r) : onScreen(c, r)}
                      </td>
                    ))}
                  </tr>
                ))}
              {(loading || rows.length === 0) && (
                <tr>
                  <td className="empty" colSpan={columns.length}>
                    {loading ? 'Loading...' : empty}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
