import { useEffect, useState } from 'react';
import { api, errorMessage } from '../api';
import type { ExchangeRate } from '../types';
import { useAuth } from '../AuthContext';
import { Alert } from '../components/Alert';
import { Field } from '../components/Field';
import { Modal } from '../components/Modal';
import { NumberInput } from '../components/NumberInput';
import { useAction } from '../hooks/useAction';
import { currencySymbol, date, dayInput, money } from '../lib/format';

const CURRENCIES = ['USD', 'GBP', 'EUR'];
const emptyForm = () => ({ currency: 'USD', ratePerInr: 0, validFrom: dayInput() });

export function ExchangeRatesPage() {
  const { user } = useAuth();
  const canEdit = user?.role === 'SUPERVISOR' || user?.role === 'ADMIN';
  const [items, setItems] = useState<ExchangeRate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState(emptyForm());
  const [showForm, setShowForm] = useState(false);
  const saving = useAction();

  function load() {
    api
      .get<ExchangeRate[]>('/exchange-rates')
      .then(setItems)
      .catch((e) => setError(errorMessage(e)))
      .finally(() => setLoading(false));
  }
  useEffect(load, []);

  function openNew(currency: string) {
    saving.setError(null);
    setForm({ ...emptyForm(), currency });
    setShowForm(true);
  }

  function save() {
    saving.run(async () => {
      await api.post('/exchange-rates', form);
      setShowForm(false);
      load();
    });
  }

  // Newest first from the server. The one in use is the latest that has already started: a rate entered
  // ahead for next week is on file but not yet what quotes are priced at.
  const today = dayInput();
  const startsOn = (r: ExchangeRate) => dayInput(new Date(r.validFrom));

  return (
    <div>
      <div className="toolbar">
        <h2>Exchange rates</h2>
        {canEdit && (
          <button className="btn primary" onClick={() => openNew('USD')}>
            + Add rate
          </button>
        )}
      </div>
      <p className="muted">What one unit of each currency is worth in rupees. Quotes use the latest rate that has started.</p>
      {error && <Alert type="error">{error}</Alert>}
      {loading && <p className="muted">Loading...</p>}
      <div className="rate-cards">
        {!loading &&
          CURRENCIES.map((cur) => {
            const rows = items.filter((r) => r.currency === cur);
            const current = rows.find((r) => startsOn(r) <= today);
            const older = rows.filter((r) => r !== current);
            return (
              <section key={cur} className="panel">
                <div className="panel-head">
                  <h3>
                    {cur} <span className="muted">{currencySymbol(cur)}1</span>
                  </h3>
                  {canEdit && (
                    <button className="btn small" onClick={() => openNew(cur)}>
                      Update
                    </button>
                  )}
                </div>
                {current ? (
                  <>
                    <div className="figure">{money(current.ratePerInr, 'INR')}</div>
                    <div className="muted">since {date(current.validFrom)}</div>
                  </>
                ) : (
                  <span className="badge rejected">No rate, so {cur} quotes can't be priced</span>
                )}
                {older.length > 0 && (
                  <table style={{ marginTop: 14 }}>
                    <thead>
                      <tr>
                        <th>From</th>
                        <th className="right">Rate</th>
                      </tr>
                    </thead>
                    <tbody>
                      {older.map((r) => (
                        <tr key={r.id}>
                          <td>
                            {date(r.validFrom)} {startsOn(r) > today && <span className="badge pending">Not started</span>}
                          </td>
                          <td className="right mono">{money(r.ratePerInr, 'INR')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>
            );
          })}
      </div>

      {showForm && (
        <Modal title="New exchange rate" onClose={() => setShowForm(false)} error={saving.error}>
          <div className="form-grid">
            <Field>
              <label>Currency</label>
              <select value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })}>
                {CURRENCIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </Field>
            <Field>
              <label>Rupees for {currencySymbol(form.currency)}1</label>
              <NumberInput value={form.ratePerInr} onChange={(n) => setForm({ ...form, ratePerInr: n })} />
            </Field>
            <Field>
              <label>Valid from</label>
              <input type="date" value={form.validFrom} onChange={(e) => setForm({ ...form, validFrom: e.target.value })} />
            </Field>
          </div>
          <div className="modal-actions">
            <button className="btn" onClick={() => setShowForm(false)}>
              Cancel
            </button>
            <button className="btn primary" onClick={save} disabled={saving.busy || !(form.ratePerInr > 0) || !form.validFrom}>
              {saving.busy ? 'Saving...' : 'Save'}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
