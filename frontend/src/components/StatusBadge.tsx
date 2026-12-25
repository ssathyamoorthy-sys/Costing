import { statusLabel, statusTone } from '../lib/quoteStatus';

export function StatusBadge({ status }: { status: string }) {
  return <span className={`badge ${statusTone(status)}`}>{statusLabel(status)}</span>;
}
