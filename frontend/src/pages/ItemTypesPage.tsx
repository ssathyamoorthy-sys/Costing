import { useEffect, useState } from 'react';
import { api, errorMessage } from '../api';
import type { ItemType, SizingMethod } from '../types';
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

const empty: { name: string; stitchingCostPerKg: number; packingCostPerKg: number; sizingMethod: SizingMethod; stitchingCostPerPiece: number } = {
  name: '',
  stitchingCostPerKg: 0,
  packingCostPerKg: 0,
  sizingMethod: 'DIMENSIONS',
  stitchingCostPerPiece: 0,
};

export function ItemTypesPage() {
  const can = useCan();
  const canEdit = can('itemTypes.edit');
  const [items, setItems] = useState<ItemType[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<ItemType | null>(null);
  const [form, setForm] = useState(empty);
  const [showForm, setShowForm] = useState(false);
  const saving = useAction();

  function load() {
    api.get<ItemType[]>('/item-types').then(setItems).catch((e) => setError(errorMessage(e)));
  }
  useEffect(load, []);
  const removal = useRemoval({ path: '/item-types', right: 'itemTypes.delete', rows: items, nameOf: (it) => it.name, reload: load });
  const hasActions = canEdit || removal.mayDelete;

  const { sorted, sortKey, sortDir, toggleSort } = useSortableTable(removal.shown, {
    name: (it) => it.name,
    sizingMethod: (it) => it.sizingMethod ?? '',
    stitchingCost: (it) => (it.sizingMethod === 'FABRIC_CONSUMPTION' ? it.stitchingCostPerPiece ?? 0 : it.stitchingCostPerKg),
    packingCostPerKg: (it) => it.packingCostPerKg,
  });

  function openNew() {
    saving.setError(null);
    removal.clearNotice();
    setEditing(null);
    setForm(empty);
    setShowForm(true);
  }
  function openEdit(it: ItemType) {
    saving.setError(null);
    removal.clearNotice();
    setEditing(it);
    setForm({
      name: it.name,
      stitchingCostPerKg: it.stitchingCostPerKg,
      packingCostPerKg: it.packingCostPerKg,
      sizingMethod: it.sizingMethod ?? 'DIMENSIONS',
      stitchingCostPerPiece: it.stitchingCostPerPiece ?? 0,
    });
    setShowForm(true);
  }

  function save() {
    saving.run(async () => {
      if (editing) await api.put(`/item-types/${editing.id}`, form);
      else await api.post('/item-types', form);
      setShowForm(false);
      load();
    });
  }

  return (
    <div>
      <div className="toolbar">
        <h2>Item types</h2>
        {can('itemTypes.add') && (
          <button className="btn primary" onClick={openNew}>
            + Add item type
          </button>
        )}
      </div>
      <p className="muted">What each kind of article costs to stitch and pack.</p>
      {error && <Alert type="error">{error}</Alert>}
      {removal.notice}
      {removal.toggle}
      <div className="panel">
        <table>
          <thead>
            <tr>
              <SortableTh label="Item type" sortKey="name" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              <SortableTh label="Sizing" sortKey="sizingMethod" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              <SortableTh label="Stitching" sortKey="stitchingCost" activeKey={sortKey} dir={sortDir} onSort={toggleSort} className="right" />
              <SortableTh label="Packing" sortKey="packingCostPerKg" activeKey={sortKey} dir={sortDir} onSort={toggleSort} className="right" />
              {hasActions && <th />}
            </tr>
          </thead>
          <tbody>
            {sorted.map((it) => (
              <tr key={it.id}>
                <td>
                  {it.name} {removal.badge(it)}
                </td>
                <td>{it.sizingMethod === 'FABRIC_CONSUMPTION' ? 'Garment, by fabric consumption' : 'Flat, by length and width'}</td>
                <td className="right mono">
                  {it.sizingMethod === 'FABRIC_CONSUMPTION' ? `${money(it.stitchingCostPerPiece, 'INR')}/pc` : `${money(it.stitchingCostPerKg, 'INR')}/kg`}
                </td>
                <td className="right mono">{money(it.packingCostPerKg, 'INR')}/kg</td>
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
                <td className="empty" colSpan={5}>
                  No item types yet. A quote needs at least one, such as Bath Towel.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {showForm && (
        <Modal title={editing ? 'Edit item type' : 'New item type'} onClose={() => setShowForm(false)} error={saving.error}>
          <div className="form-grid">
            <Field>
              <label>Name</label>
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Bath Towel" />
            </Field>
            <Field>
              <label>Sizing method</label>
              <select value={form.sizingMethod} onChange={(e) => setForm({ ...form, sizingMethod: e.target.value as 'DIMENSIONS' | 'FABRIC_CONSUMPTION' })}>
                <option value="DIMENSIONS">L x W x GSM (flat items, e.g. towels)</option>
                <option value="FABRIC_CONSUMPTION">Fabric consumption x GSM (garments, e.g. bathrobes)</option>
              </select>
            </Field>
            {form.sizingMethod === 'FABRIC_CONSUMPTION' ? (
              <Field>
                <label>Stitching cost / piece (₹)</label>
                <NumberInput value={form.stitchingCostPerPiece} onChange={(n) => setForm({ ...form, stitchingCostPerPiece: n })} />
              </Field>
            ) : (
              <Field>
                <label>Stitching cost / kg (₹)</label>
                <NumberInput value={form.stitchingCostPerKg} onChange={(n) => setForm({ ...form, stitchingCostPerKg: n })} />
              </Field>
            )}
            <Field>
              <label>Packing cost / kg (₹)</label>
              <NumberInput value={form.packingCostPerKg} onChange={(n) => setForm({ ...form, packingCostPerKg: n })} />
            </Field>
          </div>
          <p className="muted" style={{ marginTop: 10, marginBottom: 0 }}>
            Packing is always per kg, because it follows the weight of the article.
          </p>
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
