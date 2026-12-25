import { useEffect, useState } from 'react';
import { api, errorMessage } from '../api';
import type { HsnCode } from '../types';
import { useCan } from '../AuthContext';
import { Alert } from '../components/Alert';
import { Modal } from '../components/Modal';
import { SortableTh } from '../components/SortableTh';
import { useSortableTable } from '../hooks/useSortableTable';
import { useAction } from '../hooks/useAction';
import { pct, toPercentInput } from '../lib/format';
import { Field } from '../components/Field';
import { useRemoval } from '../components/useRemoval';
import { NumberInput } from '../components/NumberInput';

const empty = { description: '', hsCode: '', uom: 'PCS', dbkPct: 0, rosctlRodepPct: 0 };

export function HsnCodesPage() {
  const can = useCan();
  const canEdit = can('hsnCodes.edit');
  const [items, setItems] = useState<HsnCode[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<HsnCode | null>(null);
  const [form, setForm] = useState(empty);
  const [showForm, setShowForm] = useState(false);
  const saving = useAction();

  function load() {
    api.get<HsnCode[]>('/hsn-codes').then(setItems).catch((e) => setError(errorMessage(e)));
  }
  useEffect(load, []);
  const removal = useRemoval({ path: '/hsn-codes', right: 'hsnCodes.delete', rows: items, nameOf: (it) => it.description, reload: load });
  const hasActions = canEdit || removal.mayDelete;

  const { sorted, sortKey, sortDir, toggleSort } = useSortableTable(removal.shown, {
    description: (it) => it.description,
    hsCode: (it) => it.hsCode,
    uom: (it) => it.uom,
    dbkPct: (it) => it.dbkPct,
    rosctlRodepPct: (it) => it.rosctlRodepPct,
    total: (it) => it.dbkPct + it.rosctlRodepPct,
  });

  function openNew() {
    saving.setError(null);
    removal.clearNotice();
    setEditing(null);
    setForm(empty);
    setShowForm(true);
  }
  function openEdit(it: HsnCode) {
    saving.setError(null);
    removal.clearNotice();
    setEditing(it);
    setForm({
      description: it.description,
      hsCode: it.hsCode,
      uom: it.uom,
      dbkPct: toPercentInput(it.dbkPct),
      rosctlRodepPct: toPercentInput(it.rosctlRodepPct),
    });
    setShowForm(true);
  }

  function save() {
    saving.run(async () => {
      const payload = { ...form, dbkPct: form.dbkPct / 100, rosctlRodepPct: form.rosctlRodepPct / 100 };
      if (editing) await api.put(`/hsn-codes/${editing.id}`, payload);
      else await api.post('/hsn-codes', payload);
      setShowForm(false);
      load();
    });
  }

  return (
    <div>
      <div className="toolbar">
        <h2>HSN codes</h2>
        {can('hsnCodes.add') && (
          <button className="btn primary" onClick={openNew}>
            + Add HSN code
          </button>
        )}
      </div>
      <p className="muted">Export incentives by HS code: duty drawback (DBK) plus RoSCTL or RoDTEP.</p>
      {error && <Alert type="error">{error}</Alert>}
      {removal.notice}
      {removal.toggle}
      <div className="panel">
        <table>
          <thead>
            <tr>
              <SortableTh label="Description" sortKey="description" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              <SortableTh label="HS code" sortKey="hsCode" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              <SortableTh label="Unit" sortKey="uom" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              <SortableTh label="DBK %" sortKey="dbkPct" activeKey={sortKey} dir={sortDir} onSort={toggleSort} className="right" />
              <SortableTh label="RoSCTL/RoDTEP %" sortKey="rosctlRodepPct" activeKey={sortKey} dir={sortDir} onSort={toggleSort} className="right" />
              <SortableTh label="Total %" sortKey="total" activeKey={sortKey} dir={sortDir} onSort={toggleSort} className="right" />
              {hasActions && <th />}
            </tr>
          </thead>
          <tbody>
            {sorted.map((it) => (
              <tr key={it.id}>
                <td>
                  {it.description} {removal.badge(it)}
                </td>
                <td className="mono">{it.hsCode}</td>
                <td>{it.uom}</td>
                <td className="right mono">{pct(it.dbkPct)}</td>
                <td className="right mono">{pct(it.rosctlRodepPct)}</td>
                <td className="right mono">{pct(it.dbkPct + it.rosctlRodepPct)}</td>
                {hasActions && (
                  <td className="right">
                    {removal.actions(
                      it,
                      canEdit && (
                        <button className="btn small" onClick={() => openEdit(it)}>
                          Edit
                        </button>
                      ),
                    )}
                  </td>
                )}
              </tr>
            ))}
            {items.length === 0 && (
              <tr>
                <td className="empty" colSpan={7}>
                  No HSN codes yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {showForm && (
        <Modal title={editing ? 'Edit HSN code' : 'New HSN code'} onClose={() => setShowForm(false)} error={saving.error}>
          <div className="form-grid">
            <Field>
              <label>Description</label>
              <input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="e.g. Bath Towel" />
            </Field>
            <Field>
              <label>HS code</label>
              <input value={form.hsCode} onChange={(e) => setForm({ ...form, hsCode: e.target.value })} placeholder="e.g. 63049250" />
            </Field>
            <Field>
              <label>Unit</label>
              <input value={form.uom} onChange={(e) => setForm({ ...form, uom: e.target.value })} placeholder="e.g. PCS" />
            </Field>
            <Field>
              <label>DBK %</label>
              <NumberInput step="0.01" value={form.dbkPct} onChange={(n) => setForm({ ...form, dbkPct: n })} />
            </Field>
            <Field>
              <label>RoSCTL/RoDTEP %</label>
              <NumberInput
                step="0.01"
                value={form.rosctlRodepPct}
                onChange={(n) => setForm({ ...form, rosctlRodepPct: n })}
              />
            </Field>
          </div>
          <div className="modal-actions">
            <button className="btn" onClick={() => setShowForm(false)}>
              Cancel
            </button>
            <button className="btn primary" onClick={save} disabled={saving.busy}>
              {saving.busy ? 'Saving...' : 'Save'}
            </button>
          </div>
        </Modal>
      )}
      {removal.dialog}
    </div>
  );
}
