import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../api';
import { SOURCING_LABELS, type Product } from '../types';
import { useCan } from '../AuthContext';
import { Alert } from '../components/Alert';
import { ImportExportBar } from '../components/ImportExportBar';
import { useRemoval } from '../components/useRemoval';
import { SortableTh } from '../components/SortableTh';
import { useSortableTable } from '../hooks/useSortableTable';
import { pct } from '../lib/format';

export function ProductsPage() {
  const can = useCan();
  const canEdit = can('products.edit');
  const [items, setItems] = useState<Product[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [filterText, setFilterText] = useState('');

  function load() {
    api.get<Product[]>('/products').then(setItems).catch((e) => setError(errorMessage(e)));
  }
  useEffect(load, []);
  const removal = useRemoval({ path: '/products', right: 'products.delete', rows: items, nameOf: (p) => p.code, reload: load });
  const hasActions = canEdit || removal.mayDelete;

  const filtered = removal.shown.filter((p) => {
    if (!filterText.trim()) return true;
    const needle = filterText.trim().toLowerCase();
    return p.code.toLowerCase().includes(needle) || (p.name ?? '').toLowerCase().includes(needle);
  });
  const { sorted, sortKey, sortDir, toggleSort } = useSortableTable(filtered, {
    code: (p) => p.code,
    name: (p) => p.name ?? '',
    sourcingType: (p) => p.sourcingType,
    colorMethod: (p) => p.colorMethod,
    weavingWastagePct: (p) => p.weavingWastagePct,
    rejectionPct: (p) => p.rejectionPct,
  });

  return (
    <div>
      <div className="toolbar">
        <h2>Products</h2>
        {can('products.add') && (
          <Link to="/products/new" className="btn primary">
            + Add product
          </Link>
        )}
      </div>
      {error && <Alert type="error">{error}</Alert>}
      {removal.notice}
      <ImportExportBar
        exportUrl="/products/export.xlsx"
        exportFilename="products.xlsx"
        importUrl="/products/import"
        canExport={canEdit}
        canImport={canEdit && can('products.add')}
        onImported={load}
      >
        <input type="search" placeholder="Code or name" aria-label="Search products" value={filterText} onChange={(e) => setFilterText(e.target.value)} />
        {removal.toggle}
      </ImportExportBar>
      <div className="panel">
        <table>
          <thead>
            <tr>
              <SortableTh label="Code" sortKey="code" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              <SortableTh label="Name" sortKey="name" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              <SortableTh label="Sourcing" sortKey="sourcingType" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              <SortableTh label="Dyeing" sortKey="colorMethod" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              <th>Yarn recipe</th>
              <SortableTh label="Weaving wastage" sortKey="weavingWastagePct" activeKey={sortKey} dir={sortDir} onSort={toggleSort} className="right" />
              <SortableTh label="Rejection" sortKey="rejectionPct" activeKey={sortKey} dir={sortDir} onSort={toggleSort} className="right" />
              {hasActions && <th />}
            </tr>
          </thead>
          <tbody>
            {sorted.map((p) => (
              <tr key={p.id}>
                <td>
                  <strong>{p.code}</strong> {removal.badge(p)}
                </td>
                <td className="muted">{p.name}</td>
                <td>{SOURCING_LABELS[p.sourcingType] ?? p.sourcingType}</td>
                <td>
                  {p.sourcingType === 'TRADED_FINISHED' ? (
                    <span className="muted">-</span>
                  ) : (
                    <>{p.colorMethod === 'YARN_DYED' ? 'Yarn dyed' : 'Piece dyed'}</>
                  )}
                </td>
                <td className="muted">
                  {p.yarnComponents.map((c) => `${c.slot} ${c.mixingPct}%`).join(', ')}
                </td>
                {/* Weaving doesn't happen for either traded type - the stored value is unused. */}
                <td className="right mono">{p.sourcingType === 'MANUFACTURED' ? pct(p.weavingWastagePct) : '-'}</td>
                <td className="right mono">{pct(p.rejectionPct)}</td>
                {hasActions && (
                  <td className="right">
                    {removal.actions(
                      p,
                      canEdit && (
                        <Link to={`/products/${p.id}`} className="btn small">
                          Edit
                        </Link>
                      ),
                    )}
                  </td>
                )}
              </tr>
            ))}
            {sorted.length === 0 && (
              <tr>
                <td className="empty" colSpan={8}>
                  {items.length === 0 ? 'No products yet.' : 'No product matches that search.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {removal.dialog}
    </div>
  );
}
