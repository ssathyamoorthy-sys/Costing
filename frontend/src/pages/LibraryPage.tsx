import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, ApiError } from '../api';
import { useAuth } from '../AuthContext';
import { Alert } from '../components/Alert';
import { DesignDetailModal, Swatches } from '../components/DesignDetailModal';
import { DesignImage } from '../components/DesignImage';
import { Modal } from '../components/Modal';
import { SearchableSelect } from '../components/SearchableSelect';
import { DEFAULT_CATALOGUE_FIELDS, canEditLibrary, canManageLibrary, canUseCatalogues, distinctGsm, sizeLabel2, type Catalogue, type Customer, type Design } from '../types';

const PAGE_SIZE = 24;

export function LibraryPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const editor = canEditLibrary(user?.role);
  const catalogueUser = canUseCatalogues(user?.role);
  // Only a Supervisor or Admin may change or delete a saved design (a Designer adds new ones).
  const canManage = canManageLibrary(user?.role);
  const [designs, setDesigns] = useState<Design[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; link?: { to: string; label: string } } | null>(null);

  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [collection, setCollection] = useState('');
  const [gsm, setGsm] = useState('');
  const [colour, setColour] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<number[]>([]);

  const [detail, setDetail] = useState<Design | null>(null);
  const [addTo, setAddTo] = useState<number[] | null>(null);
  const [quoteFor, setQuoteFor] = useState<Design | null>(null);
  const [toDelete, setToDelete] = useState<Design[] | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    api.get<Design[]>('/designs').then(setDesigns).catch((e) => setError(e instanceof ApiError ? e.message : String(e)));
  }, []);

  const options = useMemo(() => {
    const list = designs ?? [];
    const uniq = (xs: (string | null | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x))].sort((a, b) => a.localeCompare(b));
    return {
      categories: uniq(list.map((d) => d.category)),
      collections: uniq(list.map((d) => d.collection)),
      colours: uniq(list.flatMap((d) => d.colorways.map((c) => c.name))),
      gsms: [...new Set(list.flatMap(distinctGsm))].sort((a, b) => a - b),
    };
  }, [designs]);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (designs ?? []).filter((d) => {
      if (category && d.category !== category) return false;
      if (collection && d.collection !== collection) return false;
      if (gsm && !distinctGsm(d).includes(Number(gsm))) return false;
      if (colour && !d.colorways.some((c) => c.name === colour)) return false;
      if (status && d.status !== status) return false;
      if (!needle) return true;
      return [d.code, d.name, d.tags, d.collection, d.category, d.composition].some((v) => (v ?? '').toLowerCase().includes(needle));
    });
  }, [designs, search, category, collection, gsm, colour, status]);

  useEffect(() => setPage(1), [search, category, collection, gsm, colour, status]);
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const current = Math.min(page, totalPages);
  const paged = filtered.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  const anyFilter = !!(search || category || collection || gsm || colour || status);

  function toggle(id: number) {
    setSelected((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  }
  const selectedDesigns = (designs ?? []).filter((d) => selected.includes(d.id));

  async function deleteDesigns() {
    if (!toDelete) return;
    setDeleting(true);
    setError(null);
    try {
      const ids = toDelete.map((d) => d.id);
      await api.post('/designs/bulk-delete', { ids });
      setDesigns((cur) => (cur ?? []).filter((d) => !ids.includes(d.id)));
      setSelected((cur) => cur.filter((x) => !ids.includes(x)));
      setNotice({ text: ids.length === 1 ? `Deleted ${toDelete[0].code}.` : `Deleted ${ids.length} designs.` });
      setToDelete(null);
    } catch (e) {
      setToDelete(null);
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setDeleting(false);
    }
  }

  if (error && !designs) return <Alert type="error">{error}</Alert>;

  return (
    <div>
      <div className="toolbar">
        <h2>
          Product Library {designs && <span className="muted" style={{ fontSize: 13, fontWeight: 400 }}>- {designs.length} design{designs.length === 1 ? '' : 's'}</span>}
        </h2>
        {editor && (
          <div className="tag-row">
            <Link to="/library/import" className="btn">
              Import / Export Excel
            </Link>
            <Link to="/library/new" className="btn primary">
              + Add design
            </Link>
          </div>
        )}
      </div>
      {error && <Alert type="error">{error}</Alert>}
      {notice && (
        <Alert type="success">
          {notice.text}{' '}
          {notice.link && (
            <Link to={notice.link.to} style={{ marginLeft: 6 }}>
              {notice.link.label}
            </Link>
          )}
        </Alert>
      )}

      <div className="tag-row" style={{ marginBottom: 14, alignItems: 'center' }}>
        <input placeholder="Search code, name, tag..." value={search} onChange={(e) => setSearch(e.target.value)} style={{ minWidth: 240 }} aria-label="Search designs" />
        <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category">
          <option value="">All categories</option>
          {options.categories.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <select value={collection} onChange={(e) => setCollection(e.target.value)} aria-label="Collection">
          <option value="">All collections</option>
          {options.collections.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <select value={gsm} onChange={(e) => setGsm(e.target.value)} aria-label="GSM">
          <option value="">Any GSM</option>
          {options.gsms.map((g) => (
            <option key={g} value={g}>
              {g} GSM
            </option>
          ))}
        </select>
        <select value={colour} onChange={(e) => setColour(e.target.value)} aria-label="Colour">
          <option value="">Any colour</option>
          {options.colours.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        {editor && (
          <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
            <option value="">Draft and published</option>
            <option value="PUBLISHED">Published only</option>
            <option value="DRAFT">Drafts only</option>
          </select>
        )}
        {anyFilter && (
          <button className="btn small" onClick={() => { setSearch(''); setCategory(''); setCollection(''); setGsm(''); setColour(''); setStatus(''); }}>
            Clear filters
          </button>
        )}
      </div>

      {catalogueUser && selected.length > 0 && (
        <div className="panel" style={{ padding: '10px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', background: 'var(--blue-light)', borderColor: '#bfe0f5' }}>
          <div>
            <strong>
              {selected.length} design{selected.length === 1 ? '' : 's'} selected
            </strong>{' '}
            <span className="muted" style={{ marginLeft: 8 }}>
              {selectedDesigns.slice(0, 4).map((d) => d.code).join(', ')}
              {selectedDesigns.length > 4 ? ', ...' : ''}
            </span>
          </div>
          <div className="tag-row">
            <button className="btn small" onClick={() => setAddTo(selected)}>
              Add to catalogue...
            </button>
            {selected.length === 1 && (
              <button className="btn small primary" onClick={() => setQuoteFor(selectedDesigns[0])} title="Start a quote for this design">
                Quote this design...
              </button>
            )}
            {canManage && (
              <button className="btn small danger-ghost" onClick={() => setToDelete(selectedDesigns)} title="Permanently delete the selected designs">
                Delete...
              </button>
            )}
            <button className="btn small" onClick={() => setSelected([])}>
              Clear
            </button>
          </div>
        </div>
      )}

      {designs === null ? (
        <p className="muted">Loading...</p>
      ) : filtered.length === 0 ? (
        <div className="panel">
          <p className="muted" style={{ margin: 0 }}>
            {designs.length === 0 ? (editor ? 'The library is empty. Add the first design, or import a list from Excel.' : 'No designs have been published yet.') : 'No designs match these filters.'}
          </p>
        </div>
      ) : (
        <div className="design-grid">
          {paged.map((d) => (
            <div key={d.id} className={`design-card ${selected.includes(d.id) ? 'selected' : ''}`} onClick={() => setDetail(d)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setDetail(d)} aria-label={`${d.code} ${d.name}`}>
              {catalogueUser && (
                <button className="pick" aria-label={`Select ${d.code}`} aria-pressed={selected.includes(d.id)} onClick={(e) => { e.stopPropagation(); toggle(d.id); }}>
                  {selected.includes(d.id) ? '✓' : ''}
                </button>
              )}
              {editor && (
                <span className={`badge status-tag ${d.status === 'PUBLISHED' ? 'approved' : 'draft'}`}>{d.status === 'PUBLISHED' ? 'Published' : 'Draft'}</span>
              )}
              <DesignImage designId={d.id} photoId={d.photoIds[0]} alt={d.name} className="photo" />
              <div className="body">
                <div className="code">{d.code}</div>
                <h4>{d.name}</h4>
                <div className="meta">
                  {[d.category, d.sizes[0] ? sizeLabel2(d.sizes[0]) + (d.sizes.length > 1 ? ` +${d.sizes.length - 1}` : '') : null].filter(Boolean).join(' - ')}
                  {d.construction && <div>{d.construction}</div>}
                </div>
                <Swatches colorways={d.colorways} />
              </div>
            </div>
          ))}
        </div>
      )}

      {filtered.length > PAGE_SIZE && (
        <div className="tag-row" style={{ marginTop: 16, alignItems: 'center' }}>
          <span className="muted" style={{ fontSize: 13 }}>
            Showing {(current - 1) * PAGE_SIZE + 1}-{Math.min(current * PAGE_SIZE, filtered.length)} of {filtered.length}
          </span>
          <button className="btn small" disabled={current === 1} onClick={() => setPage(current - 1)}>
            &laquo; Prev
          </button>
          <span className="muted" style={{ fontSize: 13 }}>
            Page {current} of {totalPages}
          </span>
          <button className="btn small" disabled={current === totalPages} onClick={() => setPage(current + 1)}>
            Next &raquo;
          </button>
        </div>
      )}

      {detail && (
        <DesignDetailModal
          design={detail}
          showStatus={editor}
          onClose={() => setDetail(null)}
          actions={
            <>
              {canManage ? (
                <Link className="btn" to={`/library/${detail.id}`}>
                  Edit
                </Link>
              ) : (
                editor && (
                  <Link className="btn" to={`/library/${detail.id}`}>
                    {detail.status === 'DRAFT' ? 'Open / add photos' : 'Open'}
                  </Link>
                )
              )}
              {canManage && (
                <button className="btn danger-ghost" onClick={() => { setToDelete([detail]); setDetail(null); }}>
                  Delete
                </button>
              )}
              {catalogueUser && detail.status === 'PUBLISHED' && (
                <>
                  <button className="btn" onClick={() => { setAddTo([detail.id]); setDetail(null); }}>
                    Add to catalogue...
                  </button>
                  <button className="btn primary" onClick={() => { setQuoteFor(detail); setDetail(null); }}>
                    Quote this design...
                  </button>
                </>
              )}
            </>
          }
        />
      )}
      {toDelete && (
        <Modal title={toDelete.length === 1 ? `Delete ${toDelete[0].code}?` : `Delete ${toDelete.length} designs?`} onClose={() => !deleting && setToDelete(null)}>
          <p style={{ marginTop: 0 }}>
            {toDelete.slice(0, 8).map((d) => d.code).join(', ')}
            {toDelete.length > 8 ? ` and ${toDelete.length - 8} more` : ''}
          </p>
          <p className="muted">Their photos and sizes are deleted, and they are taken out of every catalogue that includes them. Quotes already started from them are not affected. This cannot be undone.</p>
          <div className="modal-actions">
            <button className="btn" onClick={() => setToDelete(null)} disabled={deleting}>
              Cancel
            </button>
            <button className="btn danger" onClick={deleteDesigns} disabled={deleting}>
              {deleting ? 'Deleting...' : toDelete.length === 1 ? 'Delete design' : `Delete ${toDelete.length} designs`}
            </button>
          </div>
        </Modal>
      )}
      {addTo && (
        <AddToCatalogueModal
          designIds={addTo}
          onClose={() => setAddTo(null)}
          onDone={(text, link) => {
            setAddTo(null);
            setSelected([]);
            setNotice({ text, link });
          }}
        />
      )}
      {quoteFor && <QuoteDesignModal design={quoteFor} onClose={() => setQuoteFor(null)} onCreated={(quoteId, sizeIndex) => navigate(`/quotes/${quoteId}`, { state: { designPrefill: { designId: quoteFor.id, sizeIndex } } })} />}
    </div>
  );
}

function AddToCatalogueModal({ designIds, onClose, onDone }: { designIds: number[]; onClose: () => void; onDone: (text: string, link: { to: string; label: string }) => void }) {
  const { user } = useAuth();
  const [catalogues, setCatalogues] = useState<Catalogue[] | null>(null);
  const [target, setTarget] = useState<number | 'new' | ''>('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get<Catalogue[]>('/catalogues').then((list) => {
      // Only a Supervisor/Admin can change a saved catalogue, so only they can add to an existing one;
      // anyone else starts a new catalogue.
      const mine = canManageLibrary(user?.role) ? list : [];
      setCatalogues(mine);
      setTarget(mine.length ? mine[0].id : 'new');
    }).catch((e) => setError(e instanceof ApiError ? e.message : String(e)));
  }, [user]);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      if (target === 'new') {
        if (!name.trim()) throw new Error('Give the new catalogue a name.');
        const c = await api.post<Catalogue>('/catalogues', { name: name.trim(), layout: 'FOUR_UP', fields: DEFAULT_CATALOGUE_FIELDS, designIds });
        onDone(`Created catalogue "${c.name}" with ${designIds.length} design${designIds.length === 1 ? '' : 's'}.`, { to: `/catalogues/${c.id}`, label: 'Open it' });
      } else if (typeof target === 'number') {
        const c = catalogues!.find((x) => x.id === target)!;
        const merged = [...c.designIds, ...designIds.filter((id) => !c.designIds.includes(id))];
        const added = merged.length - c.designIds.length;
        await api.put(`/catalogues/${c.id}`, { name: c.name, customerId: c.customerId, layout: c.layout, fields: c.fields, designIds: merged });
        onDone(added === 0 ? `Already in "${c.name}".` : `Added ${added} design${added === 1 ? '' : 's'} to "${c.name}".`, { to: `/catalogues/${c.id}`, label: 'Open it' });
      }
    } catch (e) {
      setError(e instanceof ApiError || e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <Modal title="Add to catalogue" onClose={onClose}>
      {error && <Alert type="error">{error}</Alert>}
      {catalogues === null ? (
        <p className="muted">Loading...</p>
      ) : (
        <div className="form-grid" style={{ gridTemplateColumns: '1fr' }}>
          <div className="field">
            <label>Catalogue</label>
            {catalogues.length === 0 ? (
              <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                This starts a new catalogue. Once a catalogue is saved only a Supervisor or Admin can change it, so choose the designs before you save.
              </p>
            ) : (
              <select value={target} onChange={(e) => setTarget(e.target.value === 'new' ? 'new' : Number(e.target.value))}>
                {catalogues.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.designIds.length})
                  </option>
                ))}
                <option value="new">+ New catalogue...</option>
              </select>
            )}
          </div>
          {target === 'new' && (
            <div className="field">
              <label>New catalogue name</label>
              {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Spring 2027 - Hotel range" autoFocus />
            </div>
          )}
        </div>
      )}
      <div className="modal-actions">
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
        <button className="btn primary" disabled={busy || catalogues === null} onClick={save}>
          {busy ? 'Saving...' : target === 'new' ? `Create catalogue with ${designIds.length} design${designIds.length === 1 ? '' : 's'}` : `Add ${designIds.length} design${designIds.length === 1 ? '' : 's'}`}
        </button>
      </div>
    </Modal>
  );
}

function QuoteDesignModal({ design, onClose, onCreated }: { design: Design; onClose: () => void; onCreated: (quoteId: number, sizeIndex: number) => void }) {
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [customerId, setCustomerId] = useState<number | ''>('');
  const [sizeIndex, setSizeIndex] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get<Customer[]>('/customers').then(setCustomers).catch((e) => setError(e instanceof ApiError ? e.message : String(e)));
  }, []);

  async function create() {
    if (!customerId) return;
    setBusy(true);
    try {
      const q = await api.post<{ id: number }>('/quotes', { customerId });
      onCreated(q.id, sizeIndex);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <Modal title={`Quote ${design.code}`} onClose={onClose}>
      {error && <Alert type="error">{error}</Alert>}
      <p className="muted" style={{ marginTop: 0 }}>
        Starts a new quote for this customer with {design.name} already filled in
        {design.productId ? ' (product, item type and size)' : ' (item type and size - choose the product on the quote)'}. You then add the colour, quantity and target price.
      </p>
      <div className="form-grid" style={{ gridTemplateColumns: '1fr' }}>
        <div className="field">
          <label>Customer</label>
          <SearchableSelect value={customerId} onChange={(v) => setCustomerId(v === '' ? '' : Number(v))} options={customers.map((c) => ({ value: c.id, label: c.name }))} placeholder="Pick a customer..." />
        </div>
        {design.sizes.length > 1 && (
          <div className="field">
            <label>Size</label>
            <select value={sizeIndex} onChange={(e) => setSizeIndex(Number(e.target.value))}>
              {design.sizes.map((s, i) => (
                <option key={i} value={i}>
                  {sizeLabel2(s)}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      <div className="modal-actions">
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
        <button className="btn primary" disabled={!customerId || busy} onClick={create}>
          {busy ? 'Creating...' : 'Create quote'}
        </button>
      </div>
    </Modal>
  );
}
