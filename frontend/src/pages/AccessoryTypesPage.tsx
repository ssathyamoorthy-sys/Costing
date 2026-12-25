import { useEffect, useState, type FormEvent } from 'react';
import { api, errorMessage } from '../api';
import type { AccessoryType } from '../types';
import { useAuth } from '../AuthContext';
import { Alert } from '../components/Alert';
import { Field } from '../components/Field';
import { useAction } from '../hooks/useAction';

export function AccessoryTypesPage() {
  const { user } = useAuth();
  const canEdit = user?.role === 'SUPERVISOR' || user?.role === 'ADMIN';
  const [items, setItems] = useState<AccessoryType[]>([]);
  const [newName, setNewName] = useState('');
  const [added, setAdded] = useState<string | null>(null);
  const { busy, error, setError, run } = useAction();

  function load() {
    api
      .get<AccessoryType[]>('/accessory-types')
      .then(setItems)
      .catch((e) => setError(errorMessage(e)));
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, []);

  function add(e: FormEvent) {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    setAdded(null);
    run(async () => {
      await api.post('/accessory-types', { name });
      setNewName('');
      setAdded(name);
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
      <div className="panel">
        {canEdit && (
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
        <ul className="name-list">
          {items.map((it) => (
            <li key={it.id}>{it.name}</li>
          ))}
          {items.length === 0 && <li className="muted">None yet.</li>}
        </ul>
      </div>
    </div>
  );
}
