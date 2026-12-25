import { useState, type ReactNode } from 'react';
import { api } from '../api';
import { useCan } from '../AuthContext';
import { useAction } from '../hooks/useAction';
import type { Right } from '../types';
import { Alert } from './Alert';
import { Modal } from './Modal';

interface Row {
  id: number;
  active: boolean;
}

/**
 * Delete, hide and restore for a master's list. Deleting something that quotes, products or designs use
 * only hides it (the server decides), and "Show hidden" brings it back into view to restore.
 */
export function useRemoval<T extends Row>({ path, right, rows, nameOf, reload }: { path: string; right: Right; rows: T[]; nameOf: (row: T) => string; reload: () => void }) {
  const mayDelete = useCan()(right);
  const [showHidden, setShowHidden] = useState(false);
  const [asking, setAsking] = useState<T | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const removing = useAction();
  const restoring = useAction();
  const hidden = rows.filter((r) => !r.active).length;

  async function remove(row: T) {
    setNotice(null);
    const done = await removing.run(async () => {
      const { message } = await api.del<{ message: string }>(`${path}/${row.id}`);
      setNotice(message);
      reload();
    });
    if (done) setAsking(null);
  }
  function restore(row: T) {
    setNotice(null);
    restoring.run(async () => {
      const { message } = await api.post<{ message: string }>(`${path}/${row.id}/restore`);
      setNotice(message);
      reload();
    });
  }

  return {
    mayDelete,
    /** The rows to list. */
    shown: mayDelete && showHidden ? rows : rows.filter((r) => r.active),
    /** What the last delete or restore did, for the top of the page. */
    notice: restoring.error ? <Alert type="error">{restoring.error}</Alert> : notice && <Alert type="success">{notice}</Alert>,
    clearNotice: () => {
      setNotice(null);
      restoring.setError(null);
    },
    toggle: mayDelete && (hidden > 0 || showHidden) && (
      <label className="tick">
        <input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} />
        Show hidden ({hidden})
      </label>
    ),
    /** The buttons at the end of a row, after the page's own (such as Edit). */
    actions: (row: T, own?: ReactNode) => (
      <div className="row-actions">
        {own}
        {mayDelete &&
          (row.active ? (
            <button
              className="btn small danger-ghost"
              onClick={() => {
                removing.setError(null);
                setAsking(row);
              }}
            >
              Delete
            </button>
          ) : (
            <button className="btn small" onClick={() => restore(row)} disabled={restoring.busy}>
              Restore
            </button>
          ))}
      </div>
    ),
    badge: (row: T) => !row.active && <span className="badge">Hidden</span>,
    dialog: asking && (
      <Modal title={`Delete "${nameOf(asking)}"?`} onClose={() => setAsking(null)} error={removing.error}>
        <p style={{ marginTop: 0 }}>If nothing uses it, it is deleted for good. If something does, it is only hidden: existing quotes stay as they are, and it can be restored.</p>
        <div className="modal-actions">
          <button className="btn" onClick={() => setAsking(null)}>
            Cancel
          </button>
          <button className="btn danger" onClick={() => remove(asking)} disabled={removing.busy}>
            {removing.busy ? 'Deleting...' : 'Delete'}
          </button>
        </div>
      </Modal>
    ),
  };
}
