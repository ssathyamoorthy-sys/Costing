import { useEffect, useRef, useState, type DragEvent } from 'react';
import { api, openBinary, uploadFiles } from '../api';
import { useAction } from '../hooks/useAction';
import { date } from '../lib/format';
import type { PurchaseOrder } from '../types';
import { Alert } from './Alert';
import { Modal } from './Modal';

// Both are the server's limits as well (routes/quotes.ts).
const MAX_FILES = 3;
const MAX_BYTES = 10 * 1024 * 1024;

function problemWith(files: File[], room: number): string | null {
  if (files.length > room) return `A quote can have up to ${MAX_FILES} purchase order files, so ${room === 1 ? 'only one more fits' : `only ${room} more fit`}. You chose ${files.length}.`;
  for (const f of files) {
    if (!/\.(pdf|jpe?g|png)$/i.test(f.name)) return `"${f.name}" can't be used. A purchase order has to be a PDF, JPG or PNG file.`;
    if (f.size > MAX_BYTES) return `"${f.name}" is larger than 10 MB. Save it smaller and try again.`;
    if (f.size === 0) return `"${f.name}" is empty.`;
  }
  return null;
}

/** The customer's purchase order on a quote: up to three files, dropped in or chosen. */
export function PurchaseOrders({ quoteId, files, canChange, needed, onChanged }: { quoteId: number; files: PurchaseOrder[]; canChange: boolean; needed: boolean; onChanged: () => Promise<unknown> }) {
  const picker = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [removing, setRemoving] = useState<PurchaseOrder | null>(null);
  const { busy, error, setError, run } = useAction();
  const room = MAX_FILES - files.length;

  // A file let go just beside the box would otherwise open in place of the quote.
  useEffect(() => {
    if (!canChange) return;
    const stay = (e: Event) => e.preventDefault();
    window.addEventListener('dragover', stay);
    window.addEventListener('drop', stay);
    return () => {
      window.removeEventListener('dragover', stay);
      window.removeEventListener('drop', stay);
    };
  }, [canChange]);

  function add(chosen: File[]) {
    if (!chosen.length || busy) return;
    const problem = problemWith(chosen, room);
    if (problem) return setError(problem);
    run(async () => {
      await uploadFiles(`/quotes/${quoteId}/purchase-orders`, chosen);
      await onChanged();
    });
  }

  function remove(file: PurchaseOrder) {
    run(async () => {
      await api.del(`/quotes/${quoteId}/purchase-orders/${file.id}`);
      setRemoving(null);
      await onChanged();
    });
  }

  const dropping = {
    onDragOver: (e: DragEvent) => {
      e.preventDefault();
      setOver(true);
    },
    onDragLeave: () => setOver(false),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      setOver(false);
      add([...e.dataTransfer.files]);
    },
  };

  return (
    <div className="purchase-orders">
      <h4>
        Purchase order{files.length > 0 && <span className="hint"> {files.length} of {MAX_FILES} files</span>}
      </h4>
      {error && !removing && <Alert type="error">{error}</Alert>}
      <div className="po-files">
        {files.map((f) => (
          <div className="po-file" key={f.id}>
            <button className="link" onClick={() => run(() => openBinary(`/quotes/${quoteId}/purchase-orders/${f.id}`, f.fileName))}>
              {f.fileName}
            </button>
            <span className="hint">
              {f.uploadedBy ? `${f.uploadedBy.name}, ` : ''}
              {date(f.uploadedAt)}
            </span>
            {canChange && (
              <button className="btn small" aria-label={`Remove ${f.fileName}`} onClick={() => { setError(null); setRemoving(f); }} disabled={busy}>
                Remove
              </button>
            )}
          </div>
        ))}
        {canChange && room > 0 && (
          <button type="button" className={`dropzone${over ? ' over' : ''}`} onClick={() => picker.current?.click()} disabled={busy} {...dropping}>
            {busy ? 'One moment...' : files.length ? 'Drop another file here, or click to choose' : `Drop up to ${MAX_FILES} files here, or click to choose`}
            <span className="hint">{needed && !files.length ? 'Needed before "Lock & finalize". ' : ''}PDF, JPG or PNG, up to 10 MB each</span>
          </button>
        )}
        {!canChange && !files.length && <span className="muted">{needed ? 'None yet, needed before "Lock & finalize"' : 'None yet'}</span>}
      </div>
      {canChange && (
        <input
          ref={picker}
          type="file"
          hidden
          multiple
          accept=".pdf,.jpg,.jpeg,.png"
          aria-label="Upload the purchase order"
          onChange={(e) => {
            const chosen = [...(e.target.files ?? [])];
            e.target.value = '';
            add(chosen);
          }}
        />
      )}
      {removing && (
        <Modal title="Remove this purchase order file?" onClose={() => setRemoving(null)} error={error}>
          <p style={{ marginTop: 0 }}>
            <strong>{removing.fileName}</strong> is taken off this quote and is not kept.
          </p>
          <div className="modal-actions">
            <button className="btn" onClick={() => setRemoving(null)}>
              Keep it
            </button>
            <button className="btn danger" onClick={() => remove(removing)} disabled={busy}>
              Remove
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
