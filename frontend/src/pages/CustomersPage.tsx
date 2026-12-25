import { useEffect, useState } from 'react';
import { api, errorMessage } from '../api';
import type { Currency, Customer, Region } from '../types';
import { useCan } from '../AuthContext';
import { Alert } from '../components/Alert';
import { Modal } from '../components/Modal';
import { ImportExportBar } from '../components/ImportExportBar';
import { SortableTh } from '../components/SortableTh';
import { useSortableTable } from '../hooks/useSortableTable';
import { useAction } from '../hooks/useAction';
import { SearchableSelect } from '../components/SearchableSelect';
import { pct, toPercentInput } from '../lib/format';
import { COUNTRIES } from '../countries';
import { Field } from '../components/Field';
import { NumberInput } from '../components/NumberInput';
import { useRemoval } from '../components/useRemoval';

const REGIONS: Region[] = ['Asia', 'Europe', 'UK', 'US', 'Oceania', 'Far East', 'Domestic (India)'];
const CURRENCIES: Currency[] = ['INR', 'USD', 'GBP', 'EUR'];

const empty = {
  name: '',
  region: 'Domestic (India)' as Region,
  countries: [] as string[],
  currency: 'INR' as Currency,
  paymentTerms: '',
  freightTerms: '',
  wcInterestPct: 1,
  lcInterestPct: 1,
  marginPct: -3,
  commissionPct: 3,
};

export function CustomersPage() {
  const can = useCan();
  const canEdit = can('customers.edit');
  // What the customer pays on top of cost: the server keeps these from whoever may not see costs.
  const seesTerms = can('quotes.costs');
  const [items, setItems] = useState<Customer[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Customer | null>(null);
  const [form, setForm] = useState(empty);
  const [showForm, setShowForm] = useState(false);
  const [filterText, setFilterText] = useState('');
  const saving = useAction();

  function load() {
    api.get<Customer[]>('/customers').then(setItems).catch((e) => setError(errorMessage(e)));
  }
  useEffect(load, []);
  const removal = useRemoval({ path: '/customers', right: 'customers.delete', rows: items, nameOf: (c) => c.name, reload: load });
  const hasActions = canEdit || removal.mayDelete;

  const filtered = removal.shown.filter((c) => {
    if (!filterText.trim()) return true;
    const needle = filterText.trim().toLowerCase();
    return c.name.toLowerCase().includes(needle) || (c.countries ?? '').toLowerCase().includes(needle);
  });
  const { sorted, sortKey, sortDir, toggleSort } = useSortableTable(filtered, {
    name: (c) => c.name,
    region: (c) => c.region,
    currency: (c) => (c.region === 'Domestic (India)' ? 'INR' : c.currency),
    marginPct: (c) => c.marginPct,
    commissionPct: (c) => c.commissionPct,
  });

  function openNew() {
    saving.setError(null);
    removal.clearNotice();
    setEditing(null);
    setForm(empty);
    setShowForm(true);
  }
  function openEdit(c: Customer) {
    saving.setError(null);
    removal.clearNotice();
    setEditing(c);
    setForm({
      name: c.name,
      region: c.region,
      countries: c.countries ? c.countries.split(',') : [],
      currency: c.currency,
      paymentTerms: c.paymentTerms || '',
      freightTerms: c.freightTerms || '',
      wcInterestPct: toPercentInput(c.wcInterestPct),
      lcInterestPct: toPercentInput(c.lcInterestPct),
      marginPct: toPercentInput(c.marginPct),
      commissionPct: toPercentInput(c.commissionPct),
    });
    setShowForm(true);
  }

  function save() {
    const payload = {
      name: form.name,
      region: form.region,
      countries: form.countries,
      currency: form.currency,
      paymentTerms: form.paymentTerms,
      freightTerms: form.freightTerms,
      ...(seesTerms && {
        wcInterestPct: form.wcInterestPct / 100,
        lcInterestPct: form.lcInterestPct / 100,
        marginPct: form.marginPct / 100,
        commissionPct: form.commissionPct / 100,
      }),
    };
    saving.run(async () => {
      if (editing) await api.put(`/customers/${editing.id}`, payload);
      else await api.post('/customers', payload);
      setShowForm(false);
      load();
    });
  }

  return (
    <div>
      <div className="toolbar">
        <h2>Customers</h2>
        {can('customers.add') && (
          <button className="btn primary" onClick={openNew}>
            + Add customer
          </button>
        )}
      </div>
      {error && <Alert type="error">{error}</Alert>}
      {removal.notice}
      <ImportExportBar
        exportUrl="/customers/export.xlsx"
        exportFilename="customers.xlsx"
        importUrl="/customers/import"
        canExport={canEdit && seesTerms}
        canImport={canEdit && seesTerms && can('customers.add')}
        onImported={load}
      >
        <input type="search" placeholder="Name or country" aria-label="Search customers" value={filterText} onChange={(e) => setFilterText(e.target.value)} />
        {removal.toggle}
      </ImportExportBar>
      <div className="panel">
        <table>
          <thead>
            <tr>
              <SortableTh label="Customer" sortKey="name" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              <SortableTh label="Region" sortKey="region" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              <th>Countries</th>
              <SortableTh label="Currency" sortKey="currency" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              <th>Payment terms</th>
              <th>Freight terms</th>
              {seesTerms && (
                <>
                  <th className="right">Working capital interest</th>
                  <th className="right">LC interest</th>
                  <SortableTh label="Margin" sortKey="marginPct" activeKey={sortKey} dir={sortDir} onSort={toggleSort} className="right" />
                  <SortableTh label="Commission" sortKey="commissionPct" activeKey={sortKey} dir={sortDir} onSort={toggleSort} className="right" />
                </>
              )}
              {hasActions && <th />}
            </tr>
          </thead>
          <tbody>
            {sorted.map((c) => (
              <tr key={c.id}>
                <td>
                  <strong>{c.name}</strong> {removal.badge(c)}
                </td>
                <td className="muted">{c.region}</td>
                <td className="muted">{c.countries?.split(',').join(', ')}</td>
                <td className="muted">{c.region === 'Domestic (India)' ? 'INR' : c.currency}</td>
                <td className="muted">{c.paymentTerms}</td>
                <td className="muted">{c.freightTerms}</td>
                {seesTerms && (
                  <>
                    <td className="right mono">{pct(c.wcInterestPct)}</td>
                    <td className="right mono">{pct(c.lcInterestPct)}</td>
                    <td className="right mono">{pct(c.marginPct)}</td>
                    <td className="right mono">{pct(c.commissionPct)}</td>
                  </>
                )}
                {hasActions && (
                  <td className="right">
                    {removal.actions(
                      c,
                      canEdit && (
                        <button className="btn small" onClick={() => openEdit(c)}>
                          Edit
                        </button>
                      ),
                    )}
                  </td>
                )}
              </tr>
            ))}
            {sorted.length === 0 && (
              <tr>
                <td className="empty" colSpan={11}>
                  {items.length === 0 ? 'No customers yet. A quote needs one.' : 'No customer matches that search.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {showForm && (
        <Modal title={editing ? 'Edit customer' : 'New customer'} onClose={() => setShowForm(false)} error={saving.error}>
          <div className="form-grid">
            <Field style={{ gridColumn: '1 / -1' }}>
              <label>Customer name</label>
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </Field>
            <Field>
              <label>Region</label>
              <select
                value={form.region}
                onChange={(e) => {
                  const region = e.target.value as Region;
                  setForm({ ...form, region, currency: region === 'Domestic (India)' ? 'INR' : form.currency });
                }}
              >
                {REGIONS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </Field>
            <Field>
              <label>Currency {form.region === 'Domestic (India)' && <span className="muted">(always INR in India)</span>}</label>
              <select
                value={form.currency}
                disabled={form.region === 'Domestic (India)'}
                onChange={(e) => setForm({ ...form, currency: e.target.value as Currency })}
              >
                {CURRENCIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </Field>
            <Field style={{ gridColumn: '1 / -1' }}>
              <label>Countries they buy for (at least one)</label>
              <SearchableSelect<string>
                value=""
                placeholder="Type a country to add it"
                onChange={(c) => c && setForm((f) => ({ ...f, countries: [...f.countries, c] }))}
                options={COUNTRIES.filter((c) => !form.countries.includes(c)).map((c) => ({ value: c, label: c }))}
              />
              {form.countries.length > 0 && (
                <div className="tag-row" style={{ marginTop: 4 }}>
                  {form.countries.map((c) => (
                    <button key={c} type="button" className="chip on" title={`Remove ${c}`} onClick={() => setForm((f) => ({ ...f, countries: f.countries.filter((x) => x !== c) }))}>
                      {c} <span aria-hidden="true">&nbsp;&times;</span>
                    </button>
                  ))}
                </div>
              )}
            </Field>
            <Field style={{ gridColumn: '1 / -1' }}>
              <label>Payment terms</label>
              <input value={form.paymentTerms} onChange={(e) => setForm({ ...form, paymentTerms: e.target.value })} />
            </Field>
            <Field style={{ gridColumn: '1 / -1' }}>
              <label>Freight terms</label>
              <input value={form.freightTerms} onChange={(e) => setForm({ ...form, freightTerms: e.target.value })} />
            </Field>
            {seesTerms && (
              <>
            <Field>
              <label>Working capital interest %</label>
              <NumberInput step="0.01" value={form.wcInterestPct} onChange={(n) => setForm({ ...form, wcInterestPct: n })} />
            </Field>
            <Field>
              <label>LC interest %</label>
              <NumberInput step="0.01" value={form.lcInterestPct} onChange={(n) => setForm({ ...form, lcInterestPct: n })} />
            </Field>
            <Field>
              <label>Margin %</label>
              <NumberInput step="0.01" value={form.marginPct} onChange={(n) => setForm({ ...form, marginPct: n })} />
              {form.marginPct < 0 && <div className="hint warn">Below zero: quotes come out under cost.</div>}
            </Field>
            <Field>
              <label>Commission %</label>
              <NumberInput step="0.01" value={form.commissionPct} onChange={(n) => setForm({ ...form, commissionPct: n })} />
            </Field>
              </>
            )}
          </div>
          <div className="modal-actions">
            <button className="btn" onClick={() => setShowForm(false)}>
              Cancel
            </button>
            <button className="btn primary" onClick={save} disabled={saving.busy || !form.name.trim() || form.countries.length === 0}>
              {saving.busy ? 'Saving...' : 'Save'}
            </button>
          </div>
        </Modal>
      )}
      {removal.dialog}
    </div>
  );
}
