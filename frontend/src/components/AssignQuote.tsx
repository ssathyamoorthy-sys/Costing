import { useEffect, useState } from 'react';
import { api, errorMessage } from '../api';
import { useAction } from '../hooks/useAction';
import { shortQuoteNo } from '../lib/quoteStatus';
import { ROLE_LABELS, type Quote, type Role } from '../types';
import { Field } from './Field';
import { Modal } from './Modal';

interface Assignee {
  id: number;
  name: string;
  role: Role;
}

/** "Assign to", offering everyone a quote can be given to: the active Merchandisers and Senior Merchandisers. `none` is the
 * choice that stands for nobody in particular; `also` adds someone outside that list; `without` leaves out
 * whoever has the quote now. */
export function AssigneeField({
  value,
  onChange,
  none,
  also,
  without,
  onError,
}: {
  value: number | '';
  onChange: (id: number | '') => void;
  none: string;
  also?: { id: number; label: string };
  without?: number;
  onError: (message: string) => void;
}) {
  const [people, setPeople] = useState<Assignee[]>([]);
  useEffect(() => {
    api
      .get<Assignee[]>('/quotes/assignees')
      .then(setPeople)
      .catch((e) => onError(errorMessage(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <Field style={{ gridColumn: '1 / -1' }}>
      <label>Assign to</label>
      <select value={value} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : '')}>
        <option value="">{none}</option>
        {also && also.id !== without && !people.some((p) => p.id === also.id) && <option value={also.id}>{also.label}</option>}
        {people
          .filter((p) => p.id !== without)
          .map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} ({ROLE_LABELS[p.role]})
            </option>
          ))}
      </select>
    </Field>
  );
}

/** Supervisor/Admin: hands a quote over to another merchandiser. */
export function AssignQuoteModal({ quote, onClose, onAssigned }: { quote: Quote; onClose: () => void; onAssigned: () => Promise<unknown> | void }) {
  const [userId, setUserId] = useState<number | ''>('');
  const [loadError, setLoadError] = useState<string | null>(null);
  const saving = useAction();

  async function assign() {
    const done = await saving.run(async () => {
      await api.post(`/quotes/${quote.id}/assign`, { userId });
      await onAssigned();
    });
    if (done) onClose();
  }

  return (
    <Modal title={`Assign ${shortQuoteNo(quote.quoteNo)}`} onClose={onClose} error={saving.error ?? loadError}>
      <p style={{ marginTop: 0 }}>
        This quote is with <strong>{quote.owner.name}</strong> now. The person you choose takes it over and gets a notification. A merchandiser who hands a
        quote over no longer sees it. Its prices and status don't change.
      </p>
      <AssigneeField
        value={userId}
        onChange={setUserId}
        none="Choose a person"
        without={quote.owner.id}
        also={quote.createdBy && { id: quote.createdById, label: `${quote.createdBy.name} (created it)` }}
        onError={setLoadError}
      />
      <div className="modal-actions">
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
        <button className="btn primary" onClick={assign} disabled={!userId || saving.busy}>
          {saving.busy ? 'Assigning...' : 'Assign quote'}
        </button>
      </div>
    </Modal>
  );
}
