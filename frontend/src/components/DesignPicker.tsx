import { useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../api';
import { sizeLabel2, type Design } from '../types';
import { Alert } from './Alert';
import { DesignImage } from './DesignImage';
import { Modal } from './Modal';

// Pick published designs from the library - several at once (building a catalogue) or exactly one
// plus which of its sizes (pre-filling a quote). Only PUBLISHED designs are offered: a draft isn't
// ready to show a customer or to quote.
export function DesignPicker({
  title,
  mode,
  excludeIds = [],
  confirmLabel,
  onClose,
  onConfirm,
}: {
  title: string;
  mode: 'multi' | 'single';
  excludeIds?: number[];
  confirmLabel?: string;
  onClose: () => void;
  onConfirm: (designs: Design[], sizeIndex: number) => void;
}) {
  const [designs, setDesigns] = useState<Design[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [selected, setSelected] = useState<number[]>([]);
  const [sizeIndex, setSizeIndex] = useState(0);

  useEffect(() => {
    api
      .get<Design[]>('/designs')
      .then((list) => setDesigns(list.filter((d) => d.status === 'PUBLISHED' && !excludeIds.includes(d.id))))
      .catch((e) => setError(e instanceof ApiError ? e.message : String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const categories = useMemo(() => [...new Set((designs ?? []).map((d) => d.category).filter((c): c is string => !!c))].sort(), [designs]);
  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (designs ?? []).filter((d) => {
      if (category && d.category !== category) return false;
      if (!needle) return true;
      return [d.code, d.name, d.tags, d.collection, d.composition].some((v) => (v ?? '').toLowerCase().includes(needle));
    });
  }, [designs, search, category]);

  function toggle(id: number) {
    setSizeIndex(0);
    setSelected((cur) => (mode === 'single' ? (cur[0] === id ? [] : [id]) : cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  }
  const chosen = (designs ?? []).filter((d) => selected.includes(d.id));
  const single = mode === 'single' ? chosen[0] : undefined;

  return (
    <Modal title={title} onClose={onClose} wide>
      {error && <Alert type="error">{error}</Alert>}
      <div className="tag-row" style={{ marginBottom: 12 }}>
        <input placeholder="Search code, name, tag..." value={search} onChange={(e) => setSearch(e.target.value)} style={{ minWidth: 240 }} aria-label="Search designs" />
        <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category">
          <option value="">All categories</option>
          {categories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </div>

      {designs === null && !error && <p className="muted">Loading...</p>}
      {designs && shown.length === 0 && <p className="muted">{designs.length === 0 ? 'There are no published designs to pick from yet.' : 'No designs match.'}</p>}
      <div className="design-grid" style={{ maxHeight: '48vh', overflow: 'auto', padding: 2 }}>
        {shown.map((d) => (
          <div key={d.id} className={`design-card ${selected.includes(d.id) ? 'selected' : ''}`} onClick={() => toggle(d.id)} role="button" tabIndex={0} aria-pressed={selected.includes(d.id)} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), toggle(d.id))}>
            <span className="pick" aria-hidden>{selected.includes(d.id) ? '✓' : ''}</span>
            <DesignImage designId={d.id} photoId={d.photoIds[0]} alt={d.name} className="photo" />
            <div className="body">
              <div className="code">{d.code}</div>
              <h4>{d.name}</h4>
              <div className="meta">{d.sizes[0] ? sizeLabel2(d.sizes[0]) : d.category}</div>
            </div>
          </div>
        ))}
      </div>

      {single && single.sizes.length > 1 && (
        <div style={{ marginTop: 12 }}>
          <span className="muted" style={{ fontSize: 12, fontWeight: 600 }}>Which size?</span>
          <div className="tag-row" style={{ marginTop: 4 }}>
            {single.sizes.map((s, i) => (
              <button key={i} type="button" className={`chip ${sizeIndex === i ? 'on' : ''}`} onClick={() => setSizeIndex(i)}>
                {sizeLabel2(s)}
              </button>
            ))}
          </div>
        </div>
      )}
      {single && !single.productId && (
        <Alert type="warning">
          <span style={{ fontSize: 12 }}>This design isn't linked to a costing product yet, so you'll choose the product yourself on the quote.</span>
        </Alert>
      )}

      <div className="modal-actions">
        <span className="muted" style={{ marginRight: 'auto', alignSelf: 'center' }}>{selected.length > 0 ? `${selected.length} selected` : mode === 'single' ? 'Pick a design' : 'Tick the designs to add'}</span>
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
        <button className="btn primary" disabled={selected.length === 0} onClick={() => onConfirm(chosen, sizeIndex)}>
          {confirmLabel ?? (mode === 'single' ? 'Use this design' : `Add ${selected.length || ''} design${selected.length === 1 ? '' : 's'}`)}
        </button>
      </div>
    </Modal>
  );
}
