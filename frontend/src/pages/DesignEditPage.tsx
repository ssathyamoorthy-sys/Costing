import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError, uploadDesignPhoto, errorMessage } from '../api';
import { useAuth } from '../AuthContext';
import { Alert } from '../components/Alert';
import { DesignImage } from '../components/DesignImage';
import { Modal } from '../components/Modal';
import { SearchableSelect } from '../components/SearchableSelect';
import { canEditLibrary, canManageLibrary, isGarmentDesign, type Colorway, type Design, type DesignLookups } from '../types';
import { Field } from '../components/Field';

interface SizeRow {
  label: string; // garments (bathrobes): the size - S, M, L, XL...
  widthCm: string; // flat items (towels): width x length
  lengthCm: string;
  gsm: string;
}
interface ColourRow {
  name: string;
  hex: string; // '' = no colour code
}
interface FormState {
  code: string;
  name: string;
  category: string;
  collection: string;
  construction: string;
  composition: string;
  finish: string;
  packing: string;
  care: string;
  certifications: string;
  tags: string;
  moqPcs: string;
  leadTimeDays: string;
  productId: number | '';
  itemTypeId: number | '';
  sizes: SizeRow[];
  colorways: ColourRow[];
}

const GARMENT_SIZES = ['S', 'M', 'L', 'XL', 'XXL', 'Free size'];
const blankSize = (): SizeRow => ({ label: '', widthCm: '', lengthCm: '', gsm: '' });

const emptyForm = (): FormState => ({
  code: '', name: '', category: '', collection: '', construction: '', composition: '', finish: '', packing: '', care: '', certifications: '', tags: '',
  moqPcs: '', leadTimeDays: '', productId: '', itemTypeId: '', sizes: [blankSize()], colorways: [],
});

const fromDesign = (d: Design): FormState => ({
  code: d.code, name: d.name, category: d.category ?? '', collection: d.collection ?? '', construction: d.construction ?? '', composition: d.composition ?? '',
  finish: d.finish ?? '', packing: d.packing ?? '', care: d.care ?? '', certifications: d.certifications ?? '', tags: d.tags ?? '',
  moqPcs: d.moqPcs != null ? String(d.moqPcs) : '', leadTimeDays: d.leadTimeDays != null ? String(d.leadTimeDays) : '',
  productId: d.productId ?? '', itemTypeId: d.itemTypeId ?? '',
  sizes: d.sizes.length ? d.sizes.map((s) => ({ label: s.label ?? '', widthCm: s.widthCm != null ? String(s.widthCm) : '', lengthCm: s.lengthCm != null ? String(s.lengthCm) : '', gsm: s.gsm ? String(s.gsm) : '' })) : [blankSize()],
  colorways: d.colorways.map((c) => ({ name: c.name, hex: c.hex ?? '' })),
});

export function DesignEditPage() {
  const { id } = useParams();
  const isNew = !id;
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const allowed = canEditLibrary(user?.role);
  // A Designer adds a design and photos to a draft; changing, publishing or deleting what is saved is
  // for a Supervisor or Admin.
  const canManage = canManageLibrary(user?.role);
  const canDelete = canManage;

  const [design, setDesign] = useState<Design | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm());
  const [lookups, setLookups] = useState<DesignLookups | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [handoffDismissed, setHandoffDismissed] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const fail = (e: unknown) => setError(errorMessage(e));

  useEffect(() => {
    if (!allowed) return;
    api.get<DesignLookups>('/designs/lookups').then(setLookups).catch(fail);
  }, [allowed]);
  useEffect(() => {
    if (!allowed || isNew) return;
    api.get<Design>(`/designs/${id}`).then((d) => { setDesign(d); setForm(fromDesign(d)); }).catch(fail);
  }, [id, isNew, allowed]);

  if (!allowed) return <Alert type="error">Only the Designer, Supervisor or Admin can edit the library.</Alert>;

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((f) => ({ ...f, [key]: value }));

  // A bathrobe is sized by size + GSM - length and width don't apply to a garment. The linked Item
  // Type decides (Bathrobe is a "fabric consumption" type); with none linked, a "robe" Category does.
  // Until the item types have loaded, trust the rows the design already has.
  const linkedItemType = form.itemTypeId === '' ? undefined : lookups?.itemTypes.find((t) => t.id === form.itemTypeId);
  const garment = lookups ? isGarmentDesign(linkedItemType?.sizingMethod, form.category) : form.sizes.some((s) => s.label.trim() !== '');
  const garmentReason = linkedItemType?.sizingMethod === 'FABRIC_CONSUMPTION' ? `the item type is ${linkedItemType.name}` : `the category is "${form.category.trim()}"`;

  function buildPayload(status?: 'DRAFT' | 'PUBLISHED') {
    if (!form.code.trim()) throw new Error('Design code is required.');
    if (!form.name.trim()) throw new Error('Design name is required.');
    // Only the fields that apply to this kind of design count: a garment row is a size name + GSM, a
    // flat row is width x length + GSM. Whatever is left in the other fields (the Designer switched
    // the item type) is ignored, not saved.
    const sizes = form.sizes
      .map((s, i) => ({ s, row: i + 1 }))
      .filter(({ s }) => (garment ? s.label.trim() : s.widthCm.trim() || s.lengthCm.trim()) || s.gsm.trim())
      .map(({ s, row }) => {
        const g = s.gsm.trim() ? Number(s.gsm) : null;
        if (g != null && !(g > 0)) throw new Error(`Size row ${row}: GSM must be a positive number.`);
        if (garment) {
          if (!s.label.trim()) throw new Error(`Size row ${row}: enter the size (S, M, L, XL...).`);
          return { label: s.label.trim(), widthCm: null, lengthCm: null, gsm: g };
        }
        const w = Number(s.widthCm);
        const l = Number(s.lengthCm);
        if (!(w > 0) || !(l > 0)) throw new Error(`Size row ${row}: enter both width and length (cm).`);
        return { label: null, widthCm: w, lengthCm: l, gsm: g };
      });
    const colorways: Colorway[] = form.colorways.filter((c) => c.name.trim()).map((c) => (c.hex ? { name: c.name.trim(), hex: c.hex } : { name: c.name.trim() }));
    const int = (v: string, label: string) => {
      if (!v.trim()) return null;
      const n = Number(v);
      if (!Number.isInteger(n) || n < 0) throw new Error(`${label} must be a whole number.`);
      return n;
    };
    return {
      code: form.code.trim(), name: form.name.trim(),
      category: form.category, collection: form.collection, construction: form.construction, composition: form.composition, finish: form.finish,
      packing: form.packing, care: form.care, certifications: form.certifications, tags: form.tags,
      moqPcs: int(form.moqPcs, 'MOQ'), leadTimeDays: int(form.leadTimeDays, 'Lead time'),
      productId: form.productId === '' ? null : form.productId, itemTypeId: form.itemTypeId === '' ? null : form.itemTypeId,
      sizes, colorways,
      ...(status ? { status } : {}),
    };
  }

  // Adds a garment size. It goes into the first row that has no size name yet (a Designer who typed
  // the GSM first keeps it), else a new row; a row with no GSM takes the GSM of the last row that
  // has one - a robe's sizes normally share one fabric.
  function addGarmentSize(name: string) {
    setForm((f) => {
      const lastGsm = [...f.sizes].reverse().find((x) => x.gsm.trim())?.gsm ?? '';
      const emptyIdx = f.sizes.findIndex((x) => !x.label.trim());
      if (emptyIdx >= 0) return { ...f, sizes: f.sizes.map((x, j) => (j === emptyIdx ? { ...x, label: name, gsm: x.gsm.trim() ? x.gsm : lastGsm } : x)) };
      return { ...f, sizes: [...f.sizes, { label: name, widthCm: '', lengthCm: '', gsm: lastGsm }] };
    });
  }

  async function save(status?: 'DRAFT' | 'PUBLISHED') {
    setError(null);
    setNotice(null);
    setSaving(true);
    try {
      const payload = buildPayload(status);
      if (isNew) {
        const created = await api.post<Design>('/designs', payload);
        navigate(`/library/${created.id}`, { replace: true, state: { notice: canManage ? 'Design saved as a draft. Now add its photos below, then publish it.' : 'Design saved as a draft. Now add its photos below. A Supervisor or Admin will review and publish it. The details can no longer be changed here.' } });
        return;
      }
      const updated = await api.put<Design>(`/designs/${id}`, payload);
      setDesign(updated);
      setForm(fromDesign(updated));
      setNotice(status === 'PUBLISHED' ? 'Saved and published. Merchandisers can now see this design.' : status === 'DRAFT' ? 'Saved as a draft (hidden from merchandisers).' : 'Saved.');
    } catch (e) {
      fail(e);
    } finally {
      setSaving(false);
    }
  }

  async function addFiles(files: FileList | File[]) {
    if (!design) return;
    const list = Array.from(files);
    setError(null);
    const problems: string[] = [];
    for (let i = 0; i < list.length; i++) {
      setUploading(`Uploading ${i + 1} of ${list.length}...`);
      try {
        await uploadDesignPhoto(design.id, list[i]);
      } catch (e) {
        problems.push(`${list[i].name}: ${e instanceof Error ? e.message : String(e)}`);
        if (e instanceof ApiError && /at most/.test(e.message)) break;
      }
    }
    setUploading(null);
    if (problems.length) setError(problems.join(' | '));
    if (fileRef.current) fileRef.current.value = '';
    try {
      setDesign(await api.get<Design>(`/designs/${design.id}`));
    } catch (e) {
      fail(e);
    }
  }

  async function reorder(photoIds: number[]) {
    if (!design) return;
    try {
      await api.put(`/designs/${design.id}/photos/order`, { photoIds });
      setDesign({ ...design, photoIds });
    } catch (e) {
      fail(e);
    }
  }
  const move = (idx: number, to: number) => {
    if (!design || to < 0 || to >= design.photoIds.length) return;
    const next = [...design.photoIds];
    [next[idx], next[to]] = [next[to], next[idx]];
    reorder(next);
  };
  async function removePhoto(photoId: number) {
    if (!design) return;
    setError(null);
    try {
      await api.del(`/designs/${design.id}/photos/${photoId}`);
      setDesign({ ...design, photoIds: design.photoIds.filter((p) => p !== photoId) });
    } catch (e) {
      fail(e);
    }
  }
  async function deleteDesign() {
    try {
      await api.del(`/designs/${id}`);
      navigate('/library');
    } catch (e) {
      setConfirmDelete(false);
      fail(e);
    }
  }

  // Until the design has arrived there is nothing true to show, and an empty form could be typed into.
  if (!isNew && !design) return error ? <Alert type="error">{error}</Alert> : <p className="muted">Loading...</p>;

  const published = design?.status === 'PUBLISHED';
  const readOnly = !isNew && !canManage;
  // A message handed over by the router right after a new design was created (/library/new became
  // /library/:id, which starts the page afresh, so the message travels with the address).
  const handoffNotice = typeof (location.state as { notice?: string } | null)?.notice === 'string' ? (location.state as { notice: string }).notice : null;
  const text = (key: keyof FormState, label: string, placeholder?: string, listId?: string) => (
    <Field>
      <label>{label}</label>
      <input value={form[key] as string} onChange={(e) => set(key, e.target.value as never)} placeholder={placeholder} list={listId} />
    </Field>
  );

  return (
    <div>
      <div className="toolbar">
        <h2>
          {isNew ? 'New design' : `${design?.code}, ${design?.name}`}{' '}
          {design && <span className={`badge ${published ? 'approved' : 'draft'}`} style={{ marginLeft: 8 }}>{published ? 'Published' : 'Draft'}</span>}
        </h2>
        <div className="tag-row">
          <Link to="/library" className="btn">
            Back to library
          </Link>
          {isNew ? (
            <button className="btn primary" disabled={saving} onClick={() => save()}>
              {saving ? 'Saving...' : 'Save draft'}
            </button>
          ) : readOnly ? null : published ? (
            <>
              <button className="btn" disabled={saving} onClick={() => save('DRAFT')} title="Hide this design from merchandisers again">
                Unpublish
              </button>
              <button className="btn primary" disabled={saving} onClick={() => save()}>
                {saving ? 'Saving...' : 'Save changes'}
              </button>
            </>
          ) : (
            <>
              <button className="btn" disabled={saving} onClick={() => save()}>
                Save draft
              </button>
              <button className="btn primary" disabled={saving || !design || design.photoIds.length === 0} onClick={() => save('PUBLISHED')} title={design && design.photoIds.length === 0 ? 'Add at least one photo first' : 'Make visible to merchandisers'}>
                Save &amp; publish
              </button>
            </>
          )}
        </div>
      </div>
      {error && <Alert type="error">{error}</Alert>}
      {notice && <Alert type="success">{notice}</Alert>}
      {isNew && !canManage && <Alert type="warning">Check the details before you save: once this design is saved you can add photos to it, but only a Supervisor or Admin can change, publish or delete it.</Alert>}
      {readOnly && (
        <Alert type="warning">
          Only a Supervisor or Admin can change, publish or delete a saved design.{' '}
          {published ? 'This one is published, so it is view-only for you.' : 'While it is still a draft you can add photos below.'}
        </Alert>
      )}
      {handoffNotice && !handoffDismissed && !notice && (
        <Alert type="success">
          {handoffNotice}{' '}
          <button className="btn small" style={{ marginLeft: 8 }} onClick={() => setHandoffDismissed(true)}>
            Dismiss
          </button>
        </Alert>
      )}

      <div className="design-edit-grid">
        <div className="panel">
          <h4 style={{ marginTop: 0 }}>
            Photos <span className="count">the first one is the cover</span>
          </h4>
          {isNew || !design ? (
            <p className="muted">Save the design first, then add its photos here.</p>
          ) : (
            <>
              {design.photoIds.length > 0 && (
                <div className="photo-manager">
                  {design.photoIds.map((pid, i) => (
                    <div className="tile" key={pid}>
                      <DesignImage designId={design.id} photoId={pid} alt={`Photo ${i + 1}`} />
                      <div className="tools">
                        {i === 0 ? <span className="cover-badge">Cover</span> : canManage && <button className="btn small" onClick={() => move(i, 0)} title="Use as the cover photo">Make cover</button>}
                        {canManage && (
                          <>
                            <button className="btn small" disabled={i === 0} onClick={() => move(i, i - 1)} aria-label="Move earlier">&larr;</button>
                            <button className="btn small" disabled={i === design.photoIds.length - 1} onClick={() => move(i, i + 1)} aria-label="Move later">&rarr;</button>
                            <button className="btn small danger-ghost" onClick={() => removePhoto(pid)}>Remove</button>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {readOnly && published ? (
                <p className="muted" style={{ marginBottom: 0 }}>Only a Supervisor or Admin can add photos to a published design.</p>
              ) : design.photoIds.length < 8 ? (
                <div
                  className={`dropzone ${dragOver ? 'over' : ''}`}
                  style={{ marginTop: design.photoIds.length ? 12 : 0 }}
                  onClick={() => fileRef.current?.click()}
                  onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={(e) => { e.preventDefault(); setDragOver(false); addFiles(e.dataTransfer.files); }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => e.key === 'Enter' && fileRef.current?.click()}
                >
                  {uploading ?? 'Drop photos here, or click to choose (JPG / PNG, up to 8 per design)'}
                  <input ref={fileRef} type="file" accept="image/*" multiple style={{ display: 'none' }} onChange={(e) => e.target.files && addFiles(e.target.files)} data-testid="photo-input" />
                </div>
              ) : (
                <p className="muted" style={{ marginBottom: 0 }}>This design has the maximum of 8 photos.</p>
              )}
              <p className="muted" style={{ fontSize: 12, marginBottom: 0 }}>Pictures are shrunk automatically before upload, so phone photos are fine.</p>
            </>
          )}

          <fieldset disabled={readOnly} className="plain">
          <h4 style={{ marginTop: 22 }}>Colourways</h4>
          <div className="inline-rows">
            {form.colorways.map((c, i) => (
              <div className="row" key={i}>
                <input value={c.name} placeholder="Colour name, e.g. Teal" aria-label={`Colourway ${i + 1} name`} style={{ flex: 1 }} onChange={(e) => set('colorways', form.colorways.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                <input type="color" value={c.hex || '#cccccc'} aria-label={`Colourway ${i + 1} colour`} style={{ width: 40, height: 32, padding: 2, opacity: c.hex ? 1 : 0.4 }} onChange={(e) => set('colorways', form.colorways.map((x, j) => (j === i ? { ...x, hex: e.target.value } : x)))} />
                {c.hex ? (
                  <button className="btn small" onClick={() => set('colorways', form.colorways.map((x, j) => (j === i ? { ...x, hex: '' } : x)))} title="Show this colourway without a colour dot">No dot</button>
                ) : (
                  <span className="muted" style={{ fontSize: 11 }}>no colour dot</span>
                )}
                <button className="btn small danger-ghost" onClick={() => set('colorways', form.colorways.filter((_, j) => j !== i))} aria-label="Remove colourway">&times;</button>
              </div>
            ))}
          </div>
          <button className="btn small" onClick={() => set('colorways', [...form.colorways, { name: '', hex: '#2f6f8f' }])}>
            + Add colourway
          </button>
          </fieldset>
        </div>

        <div className="panel">
          <h4 style={{ marginTop: 0 }}>Specification</h4>
          <fieldset disabled={readOnly} className="plain">
          <datalist id="categories">{lookups?.categories.map((c) => <option key={c} value={c} />)}</datalist>
          <datalist id="collections">{lookups?.collections.map((c) => <option key={c} value={c} />)}</datalist>
          <div className="form-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))' }}>
            {text('code', 'Design code *', 'e.g. ALI-BT-0412')}
            {text('category', 'Category', 'e.g. Bath towel', 'categories')}
            <Field style={{ gridColumn: '1 / -1' }}>
              <label>Design name *</label>
              <input value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="e.g. Greenline Stripe Bath Towel" />
            </Field>
            {text('collection', 'Collection / season', 'e.g. Spring 2027', 'collections')}
            {text('construction', 'Construction / weave', 'e.g. Terry, dobby border')}
            {text('composition', 'Composition', 'e.g. 100% cotton, ring-spun')}
            {text('finish', 'Finish', 'e.g. Reactive dyed')}
            {text('packing', 'Packing', 'e.g. Bundle of 2')}
            {text('care', 'Care', 'e.g. Machine wash 40C')}
            {text('certifications', 'Certifications', 'e.g. OEKO-TEX, BCI')}
            {text('tags', 'Tags', 'comma separated')}
            <Field>
              <label>MOQ (pcs)</label>
              <input type="number" min={0} value={form.moqPcs} onChange={(e) => set('moqPcs', e.target.value)} />
            </Field>
            <Field>
              <label>Lead time (days)</label>
              <input type="number" min={0} value={form.leadTimeDays} onChange={(e) => set('leadTimeDays', e.target.value)} />
            </Field>
          </div>

          <h4 style={{ marginTop: 20 }}>Sizes</h4>
          {garment && (
            <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
              Garment ({garmentReason}): sized by <strong>size and GSM</strong>; length and width don't apply.
            </p>
          )}
          <datalist id="garment-sizes">{GARMENT_SIZES.map((g) => <option key={g} value={g} />)}</datalist>
          <div className="inline-rows">
            {form.sizes.map((s, i) => {
              const upd = (patch: Partial<SizeRow>) => set('sizes', form.sizes.map((x, j) => (j === i ? { ...x, ...patch } : x)));
              return (
                <div className="row" key={i}>
                  {garment ? (
                    <input list="garment-sizes" maxLength={24} placeholder="Size (S, M, L...)" aria-label={`Size ${i + 1} name`} style={{ width: 150 }} value={s.label} onChange={(e) => upd({ label: e.target.value })} />
                  ) : (
                    <>
                      <input type="number" min={0} placeholder="Width cm" aria-label={`Size ${i + 1} width`} style={{ width: 100 }} value={s.widthCm} onChange={(e) => upd({ widthCm: e.target.value })} />
                      <span className="muted">x</span>
                      <input type="number" min={0} placeholder="Length cm" aria-label={`Size ${i + 1} length`} style={{ width: 100 }} value={s.lengthCm} onChange={(e) => upd({ lengthCm: e.target.value })} />
                    </>
                  )}
                  <input type="number" min={0} placeholder="GSM" aria-label={`Size ${i + 1} GSM`} style={{ width: 90 }} value={s.gsm} onChange={(e) => upd({ gsm: e.target.value })} />
                  <button className="btn small danger-ghost" onClick={() => set('sizes', form.sizes.length > 1 ? form.sizes.filter((_, j) => j !== i) : [blankSize()])} aria-label="Remove size">&times;</button>
                </div>
              );
            })}
          </div>
          <div className="tag-row" style={{ alignItems: 'center' }}>
            <button className="btn small" onClick={() => set('sizes', [...form.sizes, blankSize()])}>
              + Add size
            </button>
            {garment && (
              <>
                <span className="muted" style={{ fontSize: 12, marginLeft: 6 }}>Quick add:</span>
                {GARMENT_SIZES.map((g) => (
                  <button key={g} type="button" className="btn small" onClick={() => addGarmentSize(g)} disabled={form.sizes.some((x) => x.label.trim().toLowerCase() === g.toLowerCase())} title={`Add size ${g}`}>
                    {g}
                  </button>
                ))}
              </>
            )}
          </div>

          <hr style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '20px 0 14px' }} />
          <h4 style={{ marginTop: 0 }}>Used when quoting</h4>
          <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
            Link the design to the costing product and item type it is made as, so a merchandiser can start a quote from it in one click. Costs are never shown here.
          </p>
          <div className="form-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))' }}>
            <Field>
              <label>Linked product (quality)</label>
              <SearchableSelect
                value={form.productId}
                disabled={readOnly}
                onChange={(v) => set('productId', v === '' ? '' : Number(v))}
                options={(lookups?.products ?? []).map((p) => ({ value: p.id, label: p.code, sublabel: p.name ?? undefined }))}
                placeholder="None"
              />
            </Field>
            <Field>
              <label>Item type</label>
              <SearchableSelect
                value={form.itemTypeId}
                disabled={readOnly}
                onChange={(v) => set('itemTypeId', v === '' ? '' : Number(v))}
                options={(lookups?.itemTypes ?? []).map((t) => ({ value: t.id, label: t.name }))}
                placeholder="None"
              />
            </Field>
          </div>

          </fieldset>

          {!isNew && canDelete && (
            <div style={{ marginTop: 24 }}>
              <button className="btn danger-ghost" onClick={() => setConfirmDelete(true)}>
                Delete design
              </button>
            </div>
          )}
        </div>
      </div>

      {confirmDelete && design && (
        <Modal title={`Delete ${design.code}?`} onClose={() => setConfirmDelete(false)}>
          <p className="muted" style={{ marginTop: 0 }}>
            This permanently removes the design and its photos, and takes it out of any catalogue that includes it. Quotes already made are not affected.
          </p>
          <div className="modal-actions">
            <button className="btn" onClick={() => setConfirmDelete(false)}>
              Cancel
            </button>
            <button className="btn danger" onClick={deleteDesign}>
              Delete design
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
