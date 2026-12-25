import { useEffect, useState } from 'react';
import { api, errorMessage } from '../api';
import { useAuth } from '../AuthContext';
import { Alert } from '../components/Alert';
import { useAction } from '../hooks/useAction';

interface Setting {
  key: string;
  value: string;
}

// The settings costing reads. Listed even before they have a value, so a missing one can be filled in.
const KNOWN: Record<string, { label: string; hint: string }> = {
  freightExportPerKg: { label: 'Export freight (₹ per kg)', hint: 'Added to every quote unless the quote sets its own freight.' },
};

export function GeneralSettingsPage() {
  const { user } = useAuth();
  const canEdit = user?.role === 'SUPERVISOR' || user?.role === 'ADMIN';
  const [items, setItems] = useState<Setting[] | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState<string | null>(null);
  const { busy, error, setError, run } = useAction();

  function load() {
    return api
      .get<Setting[]>('/general-settings')
      .then((rows) => {
        const missing = Object.keys(KNOWN).filter((key) => !rows.some((r) => r.key === key));
        setItems([...missing.map((key) => ({ key, value: '' })), ...rows]);
        setEdits(Object.fromEntries(rows.map((r) => [r.key, r.value])));
      })
      .catch((e) => setError(errorMessage(e)));
  }
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const nameOf = (key: string) => KNOWN[key]?.label ?? key;

  function save(key: string) {
    setSaved(null);
    run(async () => {
      await api.put(`/general-settings/${key}`, { value: edits[key] });
      await load();
      setSaved(`${nameOf(key)} saved. Quotes priced from now on use it.`);
    });
  }

  return (
    <div>
      <div className="toolbar">
        <h2>General settings</h2>
      </div>
      <p className="muted">Costs that are the same for every product and customer.</p>
      {error && <Alert type="error">{error}</Alert>}
      {saved && <Alert type="success">{saved}</Alert>}
      {!items && !error && <p className="muted">Loading...</p>}
      {items && (
        <div className="panel" style={{ maxWidth: 760 }}>
          <table>
            <thead>
              <tr>
                <th>Setting</th>
                <th className="right">Value</th>
                {canEdit && <th />}
              </tr>
            </thead>
            <tbody>
              {items.map((s) => (
                <tr key={s.key}>
                  <td>
                    {nameOf(s.key)}
                    {KNOWN[s.key] && <div className="muted">{KNOWN[s.key].hint}</div>}
                  </td>
                  <td className="right">
                    <input
                      aria-label={nameOf(s.key)}
                      type={KNOWN[s.key] ? 'number' : 'text'}
                      min={0}
                      step="any"
                      style={{ width: 120, textAlign: 'right' }}
                      value={edits[s.key] ?? ''}
                      onChange={(e) => setEdits({ ...edits, [s.key]: e.target.value })}
                      disabled={!canEdit}
                    />
                  </td>
                  {canEdit && (
                    <td className="right">
                      <button className="btn small" onClick={() => save(s.key)} disabled={busy || !edits[s.key]?.trim() || edits[s.key] === s.value}>
                        Save
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
