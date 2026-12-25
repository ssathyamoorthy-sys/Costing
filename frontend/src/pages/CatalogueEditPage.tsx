import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError, fetchBlobUrl, openBinary } from '../api';
import { useAuth } from '../AuthContext';
import { Alert } from '../components/Alert';
import { DesignImage } from '../components/DesignImage';
import { DesignPicker } from '../components/DesignPicker';
import { Modal } from '../components/Modal';
import { SearchableSelect } from '../components/SearchableSelect';
import {
  CATALOGUE_FIELD_OPTIONS,
  CATALOGUE_LAYOUT_LABELS,
  DEFAULT_CATALOGUE_FIELDS,
  MAX_DETAILS_SIX_UP,
  canUseCatalogues,
  distinctGsm,
  sizeLabel2,
  type Catalogue,
  type CatalogueLayout,
  type Customer,
  type Design,
} from '../types';
import { Field } from '../components/Field';

const errText = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : String(e));
const detailCount = (fields: string[]) => fields.filter((f) => f !== 'photo').length;

export function CatalogueEditPage() {
  const { id } = useParams();
  const isNew = !id;
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const allowed = canUseCatalogues(user?.role);

  const [saved, setSaved] = useState<Catalogue | null>(null);
  const [name, setName] = useState('');
  const [customerId, setCustomerId] = useState<number | ''>('');
  const [layout, setLayout] = useState<CatalogueLayout>('FOUR_UP');
  const [fields, setFields] = useState<string[]>(DEFAULT_CATALOGUE_FIELDS);
  const [designIds, setDesignIds] = useState<number[]>([]);
  const [library, setLibrary] = useState<Design[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [picker, setPicker] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);

  useEffect(() => {
    if (!allowed) return;
    Promise.all([api.get<Design[]>('/designs'), api.get<Customer[]>('/customers')])
      .then(([d, c]) => { setLibrary(d); setCustomers(c); })
      .catch((e) => setError(errText(e)));
  }, [allowed]);
  useEffect(() => {
    if (!allowed || isNew) return;
    api
      .get<Catalogue>(`/catalogues/${id}`)
      .then((c) => {
        setSaved(c);
        setName(c.name);
        setCustomerId(c.customerId ?? '');
        setLayout(c.layout);
        setFields(c.fields);
        setDesignIds(c.designIds);
      })
      .catch((e) => setError(errText(e)));
  }, [id, isNew, allowed]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const pending = (location.state as { then?: 'notice' | 'preview' | 'export' } | null)?.then;
  useEffect(() => {
    if (!saved || !pending) return;
    navigate('.', { replace: true, state: null }); // once only, not again on a reload
    if (pending === 'preview') showPreview();
    else if (pending === 'export') exportPdf();
    else setNotice('Saved.');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved, pending]);

  const byId = useMemo(() => new Map(library.map((d) => [d.id, d])), [library]);
  // Anyone who can quote may START a catalogue; once it is saved only a Supervisor/Admin changes it.
  const privileged = user?.role === 'SUPERVISOR' || user?.role === 'ADMIN';
  const mayChange = isNew || (saved != null && privileged);
  const payload = { name: name.trim(), customerId: customerId === '' ? null : customerId, layout, fields, designIds };
  const dirty = isNew || !saved || JSON.stringify(payload) !== JSON.stringify({ name: saved.name, customerId: saved.customerId, layout: saved.layout, fields: saved.fields, designIds: saved.designIds });
  const mustSaveFirst = isNew && !privileged;
  const tooManyDetails = layout === 'SIX_UP' && detailCount(fields) > MAX_DETAILS_SIX_UP;
  const skippedCount = designIds.filter((d) => byId.get(d)?.status !== 'PUBLISHED').length;

  if (!allowed) return <Alert type="error">Catalogues are for merchandisers, Supervisors and Admins.</Alert>;

  function toggleField(key: string) {
    setFields((cur) => (cur.includes(key) ? cur.filter((f) => f !== key) : [...cur, key]));
  }
  function move(i: number, to: number) {
    if (to < 0 || to >= designIds.length) return;
    const next = [...designIds];
    [next[i], next[to]] = [next[to], next[i]];
    setDesignIds(next);
  }

  // Saves if there is anything to save; resolves to the catalogue id (or null if it failed).
  async function ensureSaved(then: 'notice' | 'preview' | 'export'): Promise<number | null> {
    if (!payload.name) { setError('Give the catalogue a name.'); return null; }
    if (tooManyDetails) { setError(`6 per page has room for at most ${MAX_DETAILS_SIX_UP} details. Untick some, or choose 4 per page.`); return null; }
    if (!dirty && saved) return saved.id;
    setBusy(true);
    setError(null);
    try {
      if (isNew) {
        const c = await api.post<Catalogue>('/catalogues', payload);
        // A new catalogue gets its own address, which starts this page afresh - so what was asked for
        // (say, the preview) travels with it and is carried out there.
        navigate(`/catalogues/${c.id}`, { replace: true, state: { then } });
        return null;
      }
      const c = await api.put<Catalogue>(`/catalogues/${id}`, payload);
      setSaved(c);
      return c.id;
    } catch (e) {
      setError(errText(e));
      return null;
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    setNotice(null);
    if ((await ensureSaved('notice')) != null) setNotice('Saved.');
  }
  async function deleteCatalogue() {
    setBusy(true);
    try {
      await api.del(`/catalogues/${id}`);
      navigate('/catalogues');
    } catch (e) {
      setConfirmDelete(false);
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }
  async function showPreview() {
    setNotice(null);
    const cid = await ensureSaved('preview');
    if (cid == null) return;
    setBusy(true);
    try {
      setPreview(await fetchBlobUrl(`/catalogues/${cid}/pdf`));
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }
  async function exportPdf() {
    setNotice(null);
    const cid = await ensureSaved('export');
    if (cid == null) return;
    try {
      await openBinary(`/catalogues/${cid}/pdf`, `${payload.name}.pdf`);
    } catch (e) {
      setError(errText(e));
    }
  }

  const detailChips = CATALOGUE_FIELD_OPTIONS.filter((o) => o.key !== 'photo');
  const atLimit = layout === 'SIX_UP' && detailCount(fields) >= MAX_DETAILS_SIX_UP;

  return (
    <div>
      <div className="toolbar">
        <h2>{isNew ? 'New catalogue' : name || 'Catalogue'}</h2>
        <div className="tag-row">
          <Link to="/catalogues" className="btn">
            Back
          </Link>
          {mayChange && (
            <button className="btn" disabled={busy || !dirty} onClick={save}>
              {busy ? 'Saving...' : 'Save'}
            </button>
          )}
          {mayChange && !isNew && (
            <button className="btn danger-ghost" disabled={busy} onClick={() => setConfirmDelete(true)}>
              Delete
            </button>
          )}
          {/* For someone who can't change a saved catalogue, previewing must not silently save (and lock) it. */}
          <button className="btn" disabled={busy || designIds.length === 0 || mustSaveFirst} onClick={showPreview} title={mustSaveFirst ? 'Save the catalogue first' : undefined}>
            Preview PDF
          </button>
          <button className="btn primary" disabled={busy || designIds.length === 0 || mustSaveFirst} onClick={exportPdf} title={mustSaveFirst ? 'Save the catalogue first' : undefined}>
            Export PDF
          </button>
        </div>
      </div>
      {error && <Alert type="error">{error}</Alert>}
      {notice && <Alert type="success">{notice}</Alert>}
      {confirmDelete && (
        <Modal title={`Delete "${name || 'this catalogue'}"?`} onClose={() => setConfirmDelete(false)}>
          <p className="muted" style={{ marginTop: 0 }}>The catalogue is removed. The designs in it stay in the library.</p>
          <div className="modal-actions">
            <button className="btn" onClick={() => setConfirmDelete(false)}>
              Cancel
            </button>
            <button className="btn danger" onClick={deleteCatalogue} disabled={busy}>
              Delete catalogue
            </button>
          </div>
        </Modal>
      )}
      {!mayChange && saved && <Alert type="warning">You can view this catalogue and export its PDF. Only a Supervisor or Admin can change or delete a saved catalogue{saved.createdById === user?.id ? ' - including one you made' : ` (it was made by ${saved.createdByName})`}.</Alert>}
      {isNew && !privileged && <Alert type="warning">Choose the name, layout and designs carefully: once you save this catalogue, only a Supervisor or Admin can change or delete it.</Alert>}
      {skippedCount > 0 && <Alert type="warning">{skippedCount} design{skippedCount === 1 ? ' is' : 's are'} no longer published and will be left out of the PDF.</Alert>}

      <div className="design-edit-grid" style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.2fr)' }}>
        <div className="panel">
          <div className="form-grid" style={{ gridTemplateColumns: '1fr' }}>
            <Field>
              <label>Catalogue name *</label>
              <input value={name} disabled={!mayChange} onChange={(e) => setName(e.target.value)} placeholder="e.g. Spring 2027 - Hotel range" />
            </Field>
            <Field>
              <label>Prepared for (optional)</label>
              <SearchableSelect value={customerId} disabled={!mayChange} onChange={(v) => setCustomerId(v === '' ? '' : Number(v))} options={customers.map((c) => ({ value: c.id, label: c.name }))} placeholder="No customer" />
            </Field>
            <Field>
              <label>Layout</label>
              <select value={layout} disabled={!mayChange} onChange={(e) => setLayout(e.target.value as CatalogueLayout)}>
                {(Object.keys(CATALOGUE_LAYOUT_LABELS) as CatalogueLayout[]).map((l) => (
                  <option key={l} value={l}>
                    {CATALOGUE_LAYOUT_LABELS[l]}
                  </option>
                ))}
              </select>
            </Field>
          </div>

          <div style={{ marginTop: 16 }}>
            <div className="label">Show under each design</div>
            <div className="tag-row" style={{ marginTop: 6 }}>
              <button type="button" className={`chip ${fields.includes('photo') ? 'on' : ''}`} disabled={!mayChange} onClick={() => toggleField('photo')} aria-pressed={fields.includes('photo')}>
                {fields.includes('photo') ? '✓ ' : ''}Photo
              </button>
              {detailChips.map((o) => (
                <button key={o.key} type="button" className={`chip ${fields.includes(o.key) ? 'on' : ''}`} disabled={!mayChange || (atLimit && !fields.includes(o.key))} onClick={() => toggleField(o.key)} aria-pressed={fields.includes(o.key)}>
                  {fields.includes(o.key) ? '✓ ' : ''}
                  {o.label}
                </button>
              ))}
            </div>
            <p className="muted" style={{ fontSize: 12, marginBottom: 0 }}>
              Name and code always print. {layout === 'SIX_UP' ? `6 per page fits up to ${MAX_DETAILS_SIX_UP} details (${detailCount(fields)} chosen).` : 'The photo shrinks a little to make room when many details are chosen.'}
            </p>
            {tooManyDetails && <Alert type="error">Too many details for 6 per page - untick some, or choose 4 per page.</Alert>}
          </div>
          <div className="alert warning" style={{ marginTop: 14, marginBottom: 0, fontSize: 12 }}>
            Prices are <strong>never</strong> included: a catalogue shows designs, not quotes.
          </div>
        </div>

        <div className="panel">
          <div className="toolbar" style={{ marginBottom: 8 }}>
            <h4 style={{ margin: 0 }}>
              Designs in this catalogue <span className="count">{designIds.length}</span>
            </h4>
            {mayChange && (
              <button className="btn small" onClick={() => setPicker(true)}>
                + Add from library
              </button>
            )}
          </div>
          {designIds.length === 0 ? (
            <p className="muted">No designs yet. Use "Add from library", or tick designs on the product library page.</p>
          ) : (
            designIds.map((did, i) => {
              const d = byId.get(did);
              return (
                <div key={did} style={{ display: 'flex', gap: 12, alignItems: 'center', padding: '8px 0', borderTop: i ? '1px solid var(--border)' : 'none' }}>
                  <div style={{ width: 64, flexShrink: 0 }}>{d ? <DesignImage designId={d.id} photoId={d.photoIds[0]} alt={d.name} style={{ width: 64, height: 48, objectFit: 'cover', borderRadius: 4 }} /> : <div className="photo-empty" style={{ width: 64, height: 48 }}>?</div>}</div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>
                      {d?.name ?? 'Design not available'}{' '}
                      {d && d.status !== 'PUBLISHED' && <span className="badge pending" style={{ marginLeft: 6 }}>Not published, left out</span>}
                    </div>
                    <div className="muted mono" style={{ fontSize: 11 }}>
                      {d ? [d.code, d.sizes[0] ? sizeLabel2(d.sizes[0]) : null, distinctGsm(d).length > 1 ? `+${distinctGsm(d).length - 1} GSM` : null].filter(Boolean).join(', ') : `#${did}`}
                    </div>
                  </div>
                  {mayChange && (
                    <div className="tag-row" style={{ flexWrap: 'nowrap' }}>
                      <button className="btn small" disabled={i === 0} onClick={() => move(i, i - 1)} aria-label="Move up">&uarr;</button>
                      <button className="btn small" disabled={i === designIds.length - 1} onClick={() => move(i, i + 1)} aria-label="Move down">&darr;</button>
                      <button className="btn small danger-ghost" onClick={() => setDesignIds(designIds.filter((x) => x !== did))}>Remove</button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {picker && (
        <DesignPicker
          title="Add designs from the library"
          mode="multi"
          excludeIds={designIds}
          onClose={() => setPicker(false)}
          onConfirm={(chosen) => {
            setDesignIds([...designIds, ...chosen.map((d) => d.id)]);
            setLibrary((cur) => [...cur, ...chosen.filter((c) => !cur.some((x) => x.id === c.id))]);
            setPicker(false);
          }}
        />
      )}
      {preview && (
        <Modal title={`Preview - ${name}`} onClose={() => { URL.revokeObjectURL(preview); setPreview(null); }} wide>
          <iframe title="Catalogue PDF preview" src={preview} style={{ width: '100%', height: '70vh', border: '1px solid var(--border)', borderRadius: 6 }} />
          <div className="modal-actions">
            <button className="btn" onClick={exportPdf}>
              Download PDF
            </button>
            <button className="btn primary" onClick={() => { URL.revokeObjectURL(preview); setPreview(null); }}>
              Close
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
