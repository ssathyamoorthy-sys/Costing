import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../api';
import { SOURCING_LABELS, type Product } from '../types';
import { useAuth } from '../AuthContext';
import { Alert } from '../components/Alert';
import { ImportExportBar } from '../components/ImportExportBar';
import { SortableTh } from '../components/SortableTh';
import { useSortableTable } from '../hooks/useSortableTable';
import { pct } from '../lib/format';

export function ProductsPage() {
  const { user } = useAuth();
  const canEdit = user?.role === 'SUPERVISOR' || user?.role === 'ADMIN';
  const [items, setItems] = useState<Product[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [filterText, setFilterText] = useState('');

  function load() {
    api.get<Product[]>('/products').then(setItems).catch((e) => setError(errorMessage(e)));
  }
  useEffect(load, []);

  const filtered = items.filter((p) => {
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
        {canEdit && (
          <Link to="/products/new" className="btn primary">
            + Add product
          </Link>
        )}
      </div>
      {error && <Alert type="error">{error}</Alert>}
      <ImportExportBar
        exportUrl="/products/export.xlsx"
        exportFilename="products.xlsx"
        importUrl="/products/import"
        canEdit={canEdit}
        onImported={load}
      >
        <input type="search" placeholder="Code or name" aria-label="Search products" value={filterText} onChange={(e) => setFilterText(e.target.value)} />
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
              {canEdit && <th />}
            </tr>
          </thead>
          <tbody>
            {sorted.map((p) => (
              <tr key={p.id}>
                <td>
                  <strong>{p.code}</strong>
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
                {canEdit && (
                  <td className="right">
                    <Link to={`/products/${p.id}`} className="btn small">
                      Edit
                    </Link>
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
    </div>
  );
}
