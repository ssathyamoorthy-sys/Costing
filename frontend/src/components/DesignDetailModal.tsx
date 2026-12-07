import { useState, type ReactNode } from 'react';
import { distinctGsm, sizeLabel2, type Design } from '../types';
import { DesignImage } from './DesignImage';
import { Modal } from './Modal';

export function Swatches({ colorways }: { colorways: Design['colorways'] }) {
  if (colorways.length === 0) return null;
  return (
    <div className="swatch-row">
      {colorways.map((c, i) => (
        <span key={i} className={`swatch ${c.hex ? '' : 'none'}`} style={c.hex ? { background: c.hex } : undefined} title={c.name} />
      ))}
    </div>
  );
}

// Read-only view of one design: photo gallery plus the full specification. `actions` are the
// buttons the page wants to offer (Edit, Quote this design, Add to catalogue...).
export function DesignDetailModal({ design, showStatus, onClose, actions }: { design: Design; showStatus: boolean; onClose: () => void; actions?: ReactNode }) {
  const [active, setActive] = useState(0);
  const photoId = design.photoIds[Math.min(active, Math.max(0, design.photoIds.length - 1))];
  const rows: [string, ReactNode][] = [
    ['Category', design.category],
    ['Collection', design.collection],
    ['Construction', design.construction],
    ['Composition', design.composition],
    ['Finish', design.finish],
    ['Packing', design.packing],
    ['Care', design.care],
    ['Certifications', design.certifications],
    ['MOQ', design.moqPcs != null ? `${design.moqPcs.toLocaleString('en-IN')} pcs` : null],
    ['Lead time', design.leadTimeDays != null ? `${design.leadTimeDays} days` : null],
    ['GSM', distinctGsm(design).join(', ') || null],
    ['Tags', design.tags],
  ];
  return (
    <Modal title={`${design.name}`} onClose={onClose} wide>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1.1fr) minmax(0,1fr)', gap: 22 }} className="design-detail">
        <div>
          <DesignImage designId={design.id} photoId={photoId} size="full" alt={design.name} className="gallery-main" />
          {design.photoIds.length > 1 && (
            <div className="gallery-thumbs">
              {design.photoIds.map((pid, i) => (
                <button key={pid} className={i === active ? 'on' : ''} onClick={() => setActive(i)} aria-label={`Photo ${i + 1}`}>
                  <DesignImage designId={design.id} photoId={pid} alt="" />
                </button>
              ))}
            </div>
          )}
        </div>
        <div>
          <div className="muted mono" style={{ fontSize: 12 }}>
            {design.code} {showStatus && <span className={`badge ${design.status === 'PUBLISHED' ? 'approved' : 'draft'}`} style={{ marginLeft: 6 }}>{design.status === 'PUBLISHED' ? 'Published' : 'Draft'}</span>}
          </div>
          <table className="spec-table" style={{ marginTop: 6 }}>
            <tbody>
              {design.sizes.length > 0 && (
                <tr>
                  <td>Sizes</td>
                  <td>
                    {design.sizes.map((s, i) => (
                      <div key={i}>{sizeLabel2(s)}</div>
                    ))}
                  </td>
                </tr>
              )}
              {rows.filter(([, v]) => v).map(([k, v]) => (
                <tr key={k}>
                  <td>{k}</td>
                  <td>{v}</td>
                </tr>
              ))}
              {design.colorways.length > 0 && (
                <tr>
                  <td>Colourways</td>
                  <td>
                    {design.colorways.map((c) => c.name).join(', ')}
                    <Swatches colorways={design.colorways} />
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      <div className="modal-actions">
        {actions}
        <button className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}
