import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError, openBinary } from '../api';
import { useAuth } from '../AuthContext';
import { Alert } from '../components/Alert';
import { Modal } from '../components/Modal';
import { CATALOGUE_LAYOUT_LABELS, canUseCatalogues, type Catalogue } from '../types';

export function CataloguesPage() {
  const { user } = useAuth();
  const [list, setList] = useState<Catalogue[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<Catalogue | null>(null);
  const privileged = user?.role === 'SUPERVISOR' || user?.role === 'ADMIN';

  const load = () => api.get<Catalogue[]>('/catalogues').then(setList).catch((e) => setError(e instanceof ApiError ? e.message : String(e)));
  useEffect(() => {
    if (canUseCatalogues(user?.role)) load();
  }, [user]);

  if (!canUseCatalogues(user?.role)) return <Alert type="error">Catalogues are for merchandisers, Supervisors and Admins.</Alert>;

  async function pdf(c: Catalogue) {
    setError(null);
    try {
      await openBinary(`/catalogues/${c.id}/pdf`, `${c.name}.pdf`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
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
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }

  return (
    <div>
      <div className="toolbar">
        <h2>Catalogues</h2>
        <Link to="/catalogues/new" className="btn primary">
          + New catalogue
        </Link>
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
            No catalogues yet. Start one here, or tick designs in the <Link to="/library">Product Library</Link> and choose "Add to catalogue".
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
                <th className="right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {list.map((c) => {
                const mayChange = privileged; // only a Supervisor/Admin changes or deletes a saved catalogue
                return (
                  <tr key={c.id}>
                    <td>
                      <Link to={`/catalogues/${c.id}`}>{c.name}</Link>
                    </td>
                    <td className="muted">{c.customer?.name ?? '-'}</td>
                    <td className="muted">{CATALOGUE_LAYOUT_LABELS[c.layout]}</td>
                    <td className="right">{c.designIds.length}</td>
                    <td className="muted">{c.createdByName}</td>
                    <td className="muted">{new Date(c.updatedAt).toLocaleDateString()}</td>
                    <td className="right" style={{ whiteSpace: 'nowrap' }}>
                      <button className="btn small" style={{ marginRight: 6 }} onClick={() => pdf(c)}>
                        PDF
                      </button>
                      <Link className="btn small" style={{ marginRight: 6 }} to={`/catalogues/${c.id}`}>
                        {mayChange ? 'Edit' : 'View'}
                      </Link>
                      {mayChange && (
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
