import { useEffect, useState, type FormEvent } from 'react';
import { api, errorMessage } from '../api';
import type { AccessoryType } from '../types';
import { useCan } from '../AuthContext';
import { Alert } from '../components/Alert';
import { Field } from '../components/Field';
import { Modal } from '../components/Modal';
import { useRemoval } from '../components/useRemoval';
import { useAction } from '../hooks/useAction';

export function AccessoryTypesPage() {
  const can = useCan();
  const canEdit = can('accessoryTypes.edit');
  const [items, setItems] = useState<AccessoryType[]>([]);
  const [newName, setNewName] = useState('');
  const [added, setAdded] = useState<string | null>(null);
  const [editing, setEditing] = useState<AccessoryType | null>(null);
  const { busy, error, setError, run } = useAction();
  const saving = useAction();

  function load() {
    api
      .get<AccessoryType[]>('/accessory-types')
      .then(setItems)
      .catch((e) => setError(errorMessage(e)));
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, []);
  const removal = useRemoval({ path: '/accessory-types', right: 'accessoryTypes.delete', rows: items, nameOf: (it) => it.name, reload: load });

  function add(e: FormEvent) {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    setAdded(null);
    removal.clearNotice();
    run(async () => {
      await api.post('/accessory-types', { name });
      setNewName('');
      setAdded(name);
      load();
    });
  }

  function rename() {
    if (!editing) return;
    saving.run(async () => {
      await api.put(`/accessory-types/${editing.id}`, { name: editing.name.trim() });
      setEditing(null);
      load();
    });
  }

  return (
    <div>
      <div className="toolbar">
        <h2>Accessory types</h2>
      </div>
      <p className="muted">Trims such as brand label, wash care, barcode and tag. Each product sets its own cost per piece, and a quote can override it.</p>
      {error && <Alert type="error">{error}</Alert>}
      {added && <Alert type="success">{added} added.</Alert>}
      {removal.notice}
      {removal.toggle}
      <div className="panel">
        {can('accessoryTypes.add') && (
          <form className="report-tools" style={{ justifyContent: 'flex-start' }} onSubmit={add}>
            <Field style={{ width: 280 }}>
              <label>New accessory type</label>
              <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="e.g. Hang tag" />
            </Field>
            <button className="btn primary" disabled={busy || !newName.trim()}>
              Add
            </button>
          </form>
        )}
        {canEdit || removal.mayDelete ? (
          <table>
            <thead>
              <tr>
                <th>Accessory type</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {removal.shown.map((it) => (
                <tr key={it.id}>
                  <td>
                    {it.name} {removal.badge(it)}
                  </td>
                  <td className="right">
                    {removal.actions(
                      it,
                      canEdit && (
                        <button
                          className="btn small"
                          onClick={() => {
                            saving.setError(null);
                            setAdded(null);
                            removal.clearNotice();
                            setEditing(it);
                          }}
                        >
                          Edit
                        </button>
                      ),
                    )}
                  </td>
                </tr>
              ))}
              {removal.shown.length === 0 && (
                <tr>
                  <td colSpan={2} className="empty">
                    None yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        ) : (
          <ul className="name-list">
            {removal.shown.map((it) => (
              <li key={it.id}>{it.name}</li>
            ))}
            {removal.shown.length === 0 && <li className="muted">None yet.</li>}
          </ul>
        )}
      </div>

      {editing && (
        <Modal title="Edit accessory type" onClose={() => setEditing(null)} error={saving.error}>
          <Field>
            <label>Name</label>
            <input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
          </Field>
          <div className="modal-actions">
            <button className="btn" onClick={() => setEditing(null)}>
              Cancel
            </button>
            <button className="btn primary" onClick={rename} disabled={saving.busy || !editing.name.trim()}>
              {saving.busy ? 'Saving...' : 'Save'}
            </button>
          </div>
        </Modal>
      )}
      {removal.dialog}
    </div>
  );
}
