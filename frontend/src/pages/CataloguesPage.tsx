import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, openBinary, errorMessage } from '../api';
import { useCan } from '../AuthContext';
import { date } from '../lib/format';
import { Alert } from '../components/Alert';
import { Modal } from '../components/Modal';
import { CATALOGUE_LAYOUT_LABELS, type Catalogue } from '../types';

export function CataloguesPage() {
  const can = useCan();
  const canAdd = can('catalogues.add');
  const canEdit = can('catalogues.edit');
  const canDelete = can('catalogues.delete');
  const [list, setList] = useState<Catalogue[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<Catalogue | null>(null);

  const load = () => api.get<Catalogue[]>('/catalogues').then(setList).catch((e) => setError(errorMessage(e)));
  useEffect(() => {
    load();
  }, []);

  async function pdf(c: Catalogue) {
    setError(null);
    try {
      await openBinary(`/catalogues/${c.id}/pdf`, `${c.name}.pdf`);
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  async function del() {
    if (!toDelete) return;
    try {
      await api.del(`/catalogues/${toDelete.id}`);
      setToDelete(null);
      load();
    } catch (e) {
      setToDelete(null);
      setError(errorMessage(e));
    }
  }

  return (
    <div>
      <div className="toolbar">
        <h2>Catalogues</h2>
        {canAdd && (
          <Link to="/catalogues/new" className="btn primary">
            + New catalogue
          </Link>
        )}
      </div>
      <p className="muted" style={{ marginTop: 0 }}>
        A catalogue is a saved selection of library designs for a customer, exported as a PDF. Prices are never included.
      </p>
      {error && <Alert type="error">{error}</Alert>}
      {list === null ? (
        <p className="muted">Loading...</p>
      ) : list.length === 0 ? (
        <div className="panel">
          <p className="muted" style={{ margin: 0 }}>
            No catalogues yet.{' '}
            {canAdd && (
              <>
                Start one here, or tick designs in the <Link to="/library">product library</Link> and choose "Add to catalogue".
              </>
            )}
          </p>
        </div>
      ) : (
        <div className="panel">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Customer</th>
                <th>Layout</th>
                <th className="right">Designs</th>
                <th>Created by</th>
                <th>Updated</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.map((c) => {
                return (
                  <tr key={c.id}>
                    <td>
                      <Link to={`/catalogues/${c.id}`}>{c.name}</Link>
                    </td>
                    <td className="muted">{c.customer?.name ?? '-'}</td>
                    <td className="muted">{CATALOGUE_LAYOUT_LABELS[c.layout]}</td>
                    <td className="right">{c.designIds.length}</td>
                    <td className="muted">{c.createdByName}</td>
                    <td className="muted">{date(c.updatedAt)}</td>
                    <td className="right" style={{ whiteSpace: 'nowrap' }}>
                      <button className="btn small" style={{ marginRight: 6 }} onClick={() => pdf(c)}>
                        PDF
                      </button>
                      <Link className="btn small" style={{ marginRight: 6 }} to={`/catalogues/${c.id}`}>
                        {canEdit ? 'Edit' : 'View'}
                      </Link>
                      {canDelete && (
                        <button className="btn small danger-ghost" onClick={() => setToDelete(c)}>
                          Delete
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {toDelete && (
        <Modal title={`Delete "${toDelete.name}"?`} onClose={() => setToDelete(null)}>
          <p className="muted" style={{ marginTop: 0 }}>The catalogue is removed. The designs in it stay in the library.</p>
          <div className="modal-actions">
            <button className="btn" onClick={() => setToDelete(null)}>
              Cancel
            </button>
            <button className="btn danger" onClick={del}>
              Delete catalogue
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
