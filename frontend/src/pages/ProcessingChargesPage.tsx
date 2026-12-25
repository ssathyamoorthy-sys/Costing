import { useEffect, useState } from 'react';
import { api, errorMessage } from '../api';
import type { ProcessingCharge } from '../types';
import { useCan } from '../AuthContext';
import { Alert } from '../components/Alert';
import { Modal } from '../components/Modal';
import { SortableTh } from '../components/SortableTh';
import { useSortableTable } from '../hooks/useSortableTable';
import { useAction } from '../hooks/useAction';
import { money } from '../lib/format';
import { Field } from '../components/Field';
import { useRemoval } from '../components/useRemoval';
import { NumberInput } from '../components/NumberInput';

const empty = { color: '', ratePerKg: 0 };

export function ProcessingChargesPage() {
  const can = useCan();
  const canEdit = can('processingCharges.edit');
  const [items, setItems] = useState<ProcessingCharge[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<ProcessingCharge | null>(null);
  const [form, setForm] = useState(empty);
  const [showForm, setShowForm] = useState(false);
  const saving = useAction();

  function load() {
    api.get<ProcessingCharge[]>('/processing-charges').then(setItems).catch((e) => setError(errorMessage(e)));
  }
  useEffect(load, []);
  const removal = useRemoval({ path: '/processing-charges', right: 'processingCharges.delete', rows: items, nameOf: (it) => it.color, reload: load });
  const hasActions = canEdit || removal.mayDelete;

  const { sorted, sortKey, sortDir, toggleSort } = useSortableTable(removal.shown, {
    color: (c) => c.color,
    ratePerKg: (c) => c.ratePerKg,
  });

  function openNew() {
    saving.setError(null);
    removal.clearNotice();
    setEditing(null);
    setForm(empty);
    setShowForm(true);
  }
  function openEdit(it: ProcessingCharge) {
    saving.setError(null);
    removal.clearNotice();
    setEditing(it);
    setForm({ color: it.color, ratePerKg: it.ratePerKg });
    setShowForm(true);
  }

  function save() {
    saving.run(async () => {
      if (editing) await api.put(`/processing-charges/${editing.id}`, form);
      else await api.post('/processing-charges', form);
      setShowForm(false);
      load();
    });
  }

  return (
    <div>
      <div className="toolbar">
        <h2>Processing charges</h2>
        {can('processingCharges.add') && (
          <button className="btn primary" onClick={openNew}>
            + Add colour
          </button>
        )}
      </div>
      <p className="muted">The dyeing charge for each colour. A piece-dyed set on a quote takes its charge from here, so its colour must be on this list.</p>
      {error && <Alert type="error">{error}</Alert>}
      {removal.notice}
      {removal.toggle}
      <div className="panel">
        <table>
          <thead>
            <tr>
              <SortableTh label="Colour" sortKey="color" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              <SortableTh label="Rate per kg" sortKey="ratePerKg" activeKey={sortKey} dir={sortDir} onSort={toggleSort} className="right" />
              {hasActions && <th />}
            </tr>
          </thead>
          <tbody>
            {sorted.map((it) => (
              <tr key={it.id}>
                <td>
                  {it.color} {removal.badge(it)}
                </td>
                <td className="right mono">{money(it.ratePerKg, 'INR')}</td>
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
                <td className="empty" colSpan={3}>
                  No colours yet. Add White first; most quotes need it.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {showForm && (
        <Modal title={editing ? 'Edit processing charge' : 'New processing charge'} onClose={() => setShowForm(false)} error={saving.error}>
          <div className="form-grid">
            <Field>
              <label>Colour</label>
              <input value={form.color} onChange={(e) => setForm({ ...form, color: e.target.value })} placeholder="e.g. White" />
            </Field>
            <Field>
              <label>Rate / kg (₹)</label>
              <NumberInput value={form.ratePerKg} onChange={(n) => setForm({ ...form, ratePerKg: n })} />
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
