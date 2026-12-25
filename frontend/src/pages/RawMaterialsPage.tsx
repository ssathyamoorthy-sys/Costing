import { useEffect, useState } from 'react';
import { api, errorMessage } from '../api';
import type { RawMaterial, RawMaterialRate } from '../types';
import { useCan } from '../AuthContext';
import { Alert } from '../components/Alert';
import { Modal } from '../components/Modal';
import { ImportExportBar } from '../components/ImportExportBar';
import { SortableTh } from '../components/SortableTh';
import { useSortableTable } from '../hooks/useSortableTable';
import { useAction } from '../hooks/useAction';
import { count, date, dayInput, money } from '../lib/format';
import { Field } from '../components/Field';
import { NumberInput } from '../components/NumberInput';
import { useRemoval } from '../components/useRemoval';

export function RawMaterialsPage() {
  const can = useCan();
  const canAdd = can('rawMaterials.add');
  const canEdit = can('rawMaterials.edit');
  const canEnterRates = can('rawMaterials.enterRates');
  const canApproveRates = can('rawMaterials.approveRates');

  const [materials, setMaterials] = useState<RawMaterial[]>([]);
  const [pending, setPending] = useState<RawMaterialRate[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [newMaterialForm, setNewMaterialForm] = useState(false);
  const [materialCode, setMaterialCode] = useState('');
  const [materialDesc, setMaterialDesc] = useState('');

  const [editMaterial, setEditMaterial] = useState<{ id: number; code: string; description: string } | null>(null);

  const [rateForm, setRateForm] = useState<{ materialId: number; code: string } | null>(null);
  const [price, setPrice] = useState(0);
  const [validFrom, setValidFrom] = useState(dayInput());
  const [validTo, setValidTo] = useState('');
  const [filterText, setFilterText] = useState('');
  const saving = useAction();
  const [rejectDialog, setRejectDialog] = useState<{ rateId: number; reasonInput: string } | null>(null);

  function load() {
    api.get<RawMaterial[]>('/raw-materials').then(setMaterials).catch((e) => setError(errorMessage(e)));
    if (canApproveRates) {
      api
        .get<RawMaterialRate[]>('/raw-materials/rates/pending')
        .then(setPending)
        .catch((e) => setError(errorMessage(e)));
    }
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [canApproveRates]);
  const removal = useRemoval({ path: '/raw-materials', right: 'rawMaterials.delete', rows: materials, nameOf: (m) => m.code, reload: load });
  const hasActions = canEdit || canEnterRates || removal.mayDelete;

  // Clears what the last action left on the page, so an old "submitted" never sits above a new error.
  function begin() {
    setError(null);
    setSuccess(null);
    saving.setError(null);
    removal.clearNotice();
  }

  function addMaterial() {
    saving.run(async () => {
      await api.post('/raw-materials', { code: materialCode, description: materialDesc || undefined });
      setNewMaterialForm(false);
      setMaterialCode('');
      setMaterialDesc('');
      load();
    });
  }

  function saveEditMaterial() {
    if (!editMaterial) return;
    saving.run(async () => {
      await api.put(`/raw-materials/${editMaterial.id}`, { code: editMaterial.code, description: editMaterial.description || undefined });
      setEditMaterial(null);
      load();
    });
  }

  function submitRate() {
    if (!rateForm) return;
    saving.run(async () => {
      await api.post(`/raw-materials/${rateForm.materialId}/rates`, {
        pricePerKg: price,
        validFrom,
        validTo: validTo || null,
      });
      setSuccess(`New rate for ${rateForm.code} submitted. Quotes keep using the current rate until the new one is approved.`);
      setRateForm(null);
      load();
    });
  }

  async function approve(rateId: number) {
    begin();
    try {
      await api.post(`/raw-materials/rates/${rateId}/approve`);
      load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  function reject(rateId: number) {
    begin();
    setRejectDialog({ rateId, reasonInput: '' });
  }
  async function doReject(rateId: number, reason: string | undefined) {
    try {
      await api.post(`/raw-materials/rates/${rateId}/reject`, { reason });
      load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const filteredMaterials = removal.shown.filter((m) => {
    if (!filterText.trim()) return true;
    const needle = filterText.trim().toLowerCase();
    return m.code.toLowerCase().includes(needle) || (m.description ?? '').toLowerCase().includes(needle);
  });
  const { sorted: sortedMaterials, sortKey, sortDir, toggleSort } = useSortableTable(filteredMaterials, {
    code: (m) => m.code,
    description: (m) => m.description ?? '',
    rate: (m) => m.currentRate?.pricePerKg ?? -1,
    validFrom: (m) => m.currentRate?.validFrom ?? '',
  });

  return (
    <div>
      <div className="toolbar">
        <h2>Raw materials</h2>
        {canAdd && (
          <button className="btn primary" onClick={() => { begin(); setNewMaterialForm(true); }}>
            + Add raw material
          </button>
        )}
      </div>
      {error && <Alert type="error">{error}</Alert>}
      {success && <Alert type="success">{success}</Alert>}
      {removal.notice}

      {canEdit && (
        <ImportExportBar
          exportUrl="/raw-materials/export.xlsx"
          exportFilename="raw_materials.xlsx"
          importUrl="/raw-materials/import"
          canExport
          canImport={canAdd && canApproveRates}
          onImported={load}
        />
      )}

      {canApproveRates && pending.length > 0 && (
        <div className="panel">
          <h3>{count(pending.length, 'rate')} waiting for approval</h3>
          <table>
            <thead>
              <tr>
                <th>Material</th>
                <th className="right">Now</th>
                <th className="right">New rate per kg</th>
                <th>From</th>
                <th>Submitted by</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {pending.map((r) => (
                <tr key={r.id}>
                  <td>{r.rawMaterial?.code}</td>
                  <td className="right mono muted">{money(materials.find((m) => m.id === r.rawMaterialId)?.currentRate?.pricePerKg, 'INR')}</td>
                  <td className="right mono">{money(r.pricePerKg, 'INR')}</td>
                  <td>{date(r.validFrom)}</td>
                  <td className="muted">{r.enteredBy?.name}</td>
                  <td className="right">
                    <button className="btn small success" onClick={() => approve(r.id)} style={{ marginRight: 6 }}>
                      Approve
                    </button>
                    <button className="btn small danger-ghost" onClick={() => reject(r.id)}>
                      Reject
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="filters">
        <input type="search" placeholder="Code or description" aria-label="Search raw materials" value={filterText} onChange={(e) => setFilterText(e.target.value)} />
        {removal.toggle}
      </div>
      <div className="panel">
        <table>
          <thead>
            <tr>
              <SortableTh label="Code" sortKey="code" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              <SortableTh label="Description" sortKey="description" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              <SortableTh label="Rate per kg" sortKey="rate" activeKey={sortKey} dir={sortDir} onSort={toggleSort} className="right" />
              <SortableTh label="Valid from" sortKey="validFrom" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              {hasActions && <th />}
            </tr>
          </thead>
          <tbody>
            {sortedMaterials.map((m) => (
              <tr key={m.id}>
                <td>
                  {m.code} {removal.badge(m)}
                </td>
                <td className="muted">{m.description}</td>
                <td className="right mono">{m.currentRate ? money(m.currentRate.pricePerKg, 'INR') : <span className="badge rejected">No rate</span>}</td>
                <td>
                  {date(m.currentRate?.validFrom)} {m.currentRate?.isStale && <span className="badge pending">Expired, still in use</span>}
                </td>
                {hasActions && (
                  <td className="right">
                    {removal.actions(
                      m,
                      <>
                        {canEdit && (
                          <button className="btn small" onClick={() => { begin(); setEditMaterial({ id: m.id, code: m.code, description: m.description ?? '' }); }}>
                            Edit
                          </button>
                        )}
                        {canEnterRates && m.active && (
                          <button
                            className="btn small"
                            onClick={() => {
                              begin();
                              setRateForm({ materialId: m.id, code: m.code });
                              setPrice(m.currentRate?.pricePerKg ?? 0);
                              setValidFrom(dayInput());
                              setValidTo('');
                            }}
                          >
                            Submit new rate
                          </button>
                        )}
                      </>,
                    )}
                  </td>
                )}
              </tr>
            ))}
            {sortedMaterials.length === 0 && (
              <tr>
                <td className="empty" colSpan={5}>
                  {materials.length === 0 ? 'No raw materials yet.' : 'Nothing matches that search.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {newMaterialForm && (
        <Modal title="New raw material" onClose={() => setNewMaterialForm(false)} error={saving.error}>
          <div className="form-grid">
            <Field>
              <label>Code (yarn count/type)</label>
              <input value={materialCode} onChange={(e) => setMaterialCode(e.target.value)} placeholder="e.g. 2/20s OE" />
            </Field>
            <Field>
              <label>Description</label>
              <input value={materialDesc} onChange={(e) => setMaterialDesc(e.target.value)} placeholder="e.g. Ground yarn" />
            </Field>
          </div>
          <div className="modal-actions">
            <button className="btn" onClick={() => setNewMaterialForm(false)}>
              Cancel
            </button>
            <button className="btn primary" onClick={addMaterial} disabled={saving.busy}>
              Save
            </button>
          </div>
        </Modal>
      )}

      {editMaterial && (
        <Modal title="Edit raw material" onClose={() => setEditMaterial(null)} error={saving.error}>
          <div className="form-grid">
            <Field>
              <label>Code (yarn count/type)</label>
              <input
                value={editMaterial.code}
                onChange={(e) => setEditMaterial({ ...editMaterial, code: e.target.value })}
              />
            </Field>
            <Field>
              <label>Description</label>
              <input
                value={editMaterial.description}
                onChange={(e) => setEditMaterial({ ...editMaterial, description: e.target.value })}
              />
            </Field>
          </div>
          <div className="modal-actions">
            <button className="btn" onClick={() => setEditMaterial(null)}>
              Cancel
            </button>
            <button className="btn primary" onClick={saveEditMaterial} disabled={saving.busy}>
              Save
            </button>
          </div>
        </Modal>
      )}

      {rateForm && (
        <Modal title={`New rate for ${rateForm.code}`} onClose={() => setRateForm(null)} error={saving.error}>
          <div className="form-grid">
            <Field>
              <label>Price / kg (₹)</label>
              <NumberInput value={price} onChange={(n) => setPrice(n)} />
            </Field>
            <Field>
              <label>Valid from</label>
              <input type="date" value={validFrom} onChange={(e) => setValidFrom(e.target.value)} />
            </Field>
            <Field>
              <label>Valid to (optional)</label>
              <input type="date" value={validTo} onChange={(e) => setValidTo(e.target.value)} />
            </Field>
          </div>
          <div className="modal-actions">
            <button className="btn" onClick={() => setRateForm(null)}>
              Cancel
            </button>
            <button className="btn primary" onClick={submitRate} disabled={saving.busy}>
              Submit for approval
            </button>
          </div>
        </Modal>
      )}

      {rejectDialog && (
        <Modal title="Reject rate" onClose={() => setRejectDialog(null)}>
          <Field>
            <label>Reason (optional, the person who entered it will see this)</label>
            <input value={rejectDialog.reasonInput} onChange={(e) => setRejectDialog({ ...rejectDialog, reasonInput: e.target.value })} />
          </Field>
          <div className="modal-actions">
            <button className="btn" onClick={() => setRejectDialog(null)}>
              Cancel
            </button>
            <button
              className="btn danger"
              onClick={() => {
                const { rateId, reasonInput } = rejectDialog;
                setRejectDialog(null);
                doReject(rateId, reasonInput.trim() || undefined);
              }}
            >
              Reject
            </button>
          </div>
        </Modal>
      )}
      {removal.dialog}
    </div>
  );
}
