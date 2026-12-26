import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, errorMessage } from '../api';
import type { Customer, ExtractionResult, Quote } from '../types';
import { useAuth, useCan } from '../AuthContext';
import { Alert } from '../components/Alert';
import { Modal } from '../components/Modal';
import { AiExtractModal } from '../components/AiExtractModal';
import { SearchableSelect } from '../components/SearchableSelect';
import { SortableTh } from '../components/SortableTh';
import { StatusBadge } from '../components/StatusBadge';
import { date, dateTime, money } from '../lib/format';
import { QUOTE_STATUSES, quoteValue, shortQuoteNo, statusLabel } from '../lib/quoteStatus';
import { useRecentItems } from '../hooks/useRecentItems';
import { offered } from '../lib/offered';
import { useSortableTable, type SortDir } from '../hooks/useSortableTable';
import { Field } from '../components/Field';
import { AssigneeField } from '../components/AssignQuote';

const PAGE_SIZE = 20;

// A compact page-number bar: always shows the first and last page, a sliding window around the
// current page, and "…" where pages are skipped - rather than one button per page, which would
// get unwieldy once there are a few hundred quotes.
function pageWindow(current: number, total: number): (number | 'ellipsis')[] {
  const pages = new Set<number>([1, total, current, current - 1, current + 1]);
  const sorted = [...pages].filter((p) => p >= 1 && p <= total).sort((a, b) => a - b);
  const result: (number | 'ellipsis')[] = [];
  for (let i = 0; i < sorted.length; i++) {
    if (i > 0 && sorted[i] - sorted[i - 1] > 1) result.push('ellipsis');
    result.push(sorted[i]);
  }
  return result;
}

export function QuotesListPage() {
  const { user } = useAuth();
  const can = useCan();
  const navigate = useNavigate();
  const [quotes, setQuotes] = useState<Quote[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [customerId, setCustomerId] = useState<number | ''>('');
  const [customerEnquiryNo, setCustomerEnquiryNo] = useState('');
  const [assignToId, setAssignToId] = useState<number | ''>('');
  const [showAiExtract, setShowAiExtract] = useState(false);
  const [pendingAiExtraction, setPendingAiExtraction] = useState<ExtractionResult | null>(null);
  const [recentCustomers, pushRecentCustomer] = useRecentItems('customer');
  const [creating, setCreating] = useState(false);
  const [newError, setNewError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // Filters, sorting and page live in the address, so coming back from a quote finds the list as it was left, and
  // the dashboard can link straight to "pending approval".
  const [params, setParams] = useSearchParams();
  const filterText = params.get('q') ?? '';
  const filterStatus = params.get('status') ?? '';
  const filterOwner = params.get('by') ?? '';
  const [sortParam, dirParam] = (params.get('sort') || 'created.desc').split('.');
  const page = Math.max(1, Number(params.get('page')) || 1);
  function setParam(changes: Record<string, string>) {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (!('page' in changes)) next.delete('page'); // a changed filter starts again from the first page
        for (const [k, v] of Object.entries(changes)) {
          if (v) next.set(k, v);
          else next.delete(k);
        }
        return next;
      },
      { replace: true },
    );
  }

  function load() {
    api
      .get<Quote[]>('/quotes')
      .then(setQuotes)
      .catch((e) => setError(errorMessage(e)))
      .finally(() => setLoading(false));
  }
  useEffect(load, []);

  function loadCustomers() {
    setNewError(null);
    api
      .get<Customer[]>('/customers')
      .then(setCustomers)
      .catch((e) => setNewError(errorMessage(e)));
  }

  function openNew() {
    loadCustomers();
    setCustomerEnquiryNo('');
    setPendingAiExtraction(null);
    setCustomerId('');
    setAssignToId('');
    setShowNew(true);
  }

  function handleAiExtracted(result: ExtractionResult) {
    setShowAiExtract(false);
    setPendingAiExtraction(result);
    loadCustomers();
    setCustomerEnquiryNo('');
    setCustomerId(result.customer?.matchedId ?? '');
    setAssignToId('');
    setShowNew(true);
  }

  async function createQuote() {
    if (!customerId || creating) return;
    setCreating(true);
    setNewError(null);
    try {
      const q = await api.post<Quote>('/quotes', { customerId, customerEnquiryNo: customerEnquiryNo || undefined, assignToId: assignToId || undefined });
      pushRecentCustomer(customerId);
      navigate(`/quotes/${q.id}`, { state: pendingAiExtraction ? { aiExtraction: pendingAiExtraction } : undefined });
    } catch (e) {
      setNewError(errorMessage(e));
      setCreating(false);
    }
  }

  const canAssign = can('quotes.assign');
  const canCreate = can('quotes.add');

  // Whoever sees more than their own quotes - their team's, or everyone's - is offered a "whose"
  // filter built from the quotes actually loaded.
  const owners = Array.from(new Map(quotes.map((q) => [q.owner.id, q.owner.name])).entries()).sort((a, b) => a[1].localeCompare(b[1]));
  const showOwnerFilter = user?.rights['quotes.view'] !== 'own' && owners.length > 1;
  // Quotes sent back to this user for correction - surfaced as a banner so they aren't missed.
  const myReturnedCount = quotes.filter((q) => q.status === 'RETURNED' && q.owner.id === user?.id).length;

  const filteredQuotes = quotes.filter((q) => {
    if (filterStatus && q.status !== filterStatus) return false;
    if (filterOwner && String(q.owner.id) !== filterOwner) return false;
    if (!filterText.trim()) return true;
    const needle = filterText.trim().toLowerCase();
    return (
      q.quoteNo.toLowerCase().includes(needle) ||
      (q.customerEnquiryNo ?? '').toLowerCase().includes(needle) ||
      shortQuoteNo(q.quoteNo).toLowerCase().includes(needle) ||
      (q.finalReferenceNo ?? '').toLowerCase().includes(needle) ||
      (q.customer?.name ?? '').toLowerCase().includes(needle)
    );
  });
  const { sorted: sortedQuotes, sortKey, sortDir, toggleSort } = useSortableTable(
    filteredQuotes,
    {
      quoteNo: (q) => q.quoteNo,
      customerEnquiryNo: (q) => q.customerEnquiryNo ?? '',
      customer: (q) => q.customer?.name ?? '',
      value: (q) => quoteValue(q),
      status: (q) => QUOTE_STATUSES.indexOf(q.status),
      cvn: (q) => q.finalReferenceNo ?? '',
      lines: (q) => q.lines.length,
      owner: (q) => q.owner.name,
      created: (q) => q.createdAt,
      edited: (q) => q.updatedAt,
    },
    sortParam,
    dirParam === 'asc' ? 'asc' : 'desc',
  );
  function sortBy(key: string, first: SortDir = 'asc') {
    setParam({ sort: `${key}.${toggleSort(key, first)}` });
  }
  const newestFirst = (key: string) => sortBy(key, 'desc');
  const totalPages = Math.max(1, Math.ceil(sortedQuotes.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pagedQuotes = sortedQuotes.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  return (
    <div>
      <div className="toolbar">
        <h2>Quotes</h2>
        {canCreate && (
          <div className="tag-row">
            <button className="btn" onClick={() => setShowAiExtract(true)}>
              Create from file / email
            </button>
            <button className="btn primary" onClick={openNew}>
              + New quote
            </button>
          </div>
        )}
      </div>
      {error && <Alert type="error">{error}</Alert>}
      {myReturnedCount > 0 && (
        <Alert type="warning">
          {myReturnedCount} of your quote{myReturnedCount === 1 ? ' was' : 's were'} sent back for correction.{' '}
          <button className="btn small" onClick={() => setParam({ status: 'RETURNED', by: String(user?.id ?? '') })}>
            Show {myReturnedCount === 1 ? 'it' : 'them'}
          </button>
        </Alert>
      )}
      {loading ? (
        <p className="muted">Loading...</p>
      ) : (
        <>
      <div className="filters">
        <input type="search" placeholder="Quote no., enquiry no. or customer" aria-label="Search quotes" value={filterText} onChange={(e) => setParam({ q: e.target.value })} style={{ width: 300 }} />
        <select value={filterStatus} onChange={(e) => setParam({ status: e.target.value })} aria-label="Status">
          <option value="">All statuses</option>
          {QUOTE_STATUSES.map((s) => (
            <option key={s} value={s}>
              {statusLabel(s)}
            </option>
          ))}
        </select>
        {showOwnerFilter && (
          <select value={filterOwner} onChange={(e) => setParam({ by: e.target.value })} aria-label="Assigned to">
            <option value="">{user?.rights['quotes.view'] === 'team' ? 'Me and my team' : 'Everyone'}</option>
            {owners.map(([id, name]) => (
              <option key={id} value={String(id)}>
                {name}
                {id === user?.id ? ' (me)' : ''}
              </option>
            ))}
          </select>
        )}
        {(filterText || filterStatus || filterOwner) && (
          <button className="btn quiet" onClick={() => setParam({ q: '', status: '', by: '' })}>
            Clear filters
          </button>
        )}
      </div>
      <div className="panel">
        <table>
          <thead>
            <tr>
              <SortableTh label="Quote" sortKey="quoteNo" activeKey={sortKey} dir={sortDir} onSort={sortBy} />
              <SortableTh label="Customer" sortKey="customer" activeKey={sortKey} dir={sortDir} onSort={sortBy} />
              <SortableTh label="Enquiry no." sortKey="customerEnquiryNo" activeKey={sortKey} dir={sortDir} onSort={sortBy} />
              <SortableTh label="Status" sortKey="status" activeKey={sortKey} dir={sortDir} onSort={sortBy} />
              <SortableTh label="Sets" sortKey="lines" activeKey={sortKey} dir={sortDir} onSort={sortBy} className="right" />
              <SortableTh label="Value" sortKey="value" activeKey={sortKey} dir={sortDir} onSort={sortBy} className="right" />
              <SortableTh label="CVN" sortKey="cvn" activeKey={sortKey} dir={sortDir} onSort={sortBy} />
              <SortableTh label="Assigned to" sortKey="owner" activeKey={sortKey} dir={sortDir} onSort={sortBy} />
              <SortableTh label="Created" sortKey="created" activeKey={sortKey} dir={sortDir} onSort={newestFirst} />
              <SortableTh label="Last edited" sortKey="edited" activeKey={sortKey} dir={sortDir} onSort={newestFirst} />
            </tr>
          </thead>
          <tbody>
            {pagedQuotes.map((q) => (
              <tr key={q.id} className="clickable" onClick={() => navigate(`/quotes/${q.id}`)}>
                <td style={{ whiteSpace: 'nowrap' }}>
                  <Link to={`/quotes/${q.id}`} title={q.quoteNo} onClick={(e) => e.stopPropagation()}>
                    {shortQuoteNo(q.quoteNo)}
                  </Link>
                </td>
                <td>{q.customer?.name}</td>
                <td className="muted">{q.customerEnquiryNo || '-'}</td>
                <td>
                  <StatusBadge status={q.status} />
                </td>
                <td className="right">{q.lines.length}</td>
                <td className="right mono">{quoteValue(q) ? money(quoteValue(q), q.currency) : '-'}</td>
                <td className="mono muted">{q.finalReferenceNo || '-'}</td>
                <td className="muted">{q.owner.name}</td>
                <td className="muted mono">{date(q.createdAt)}</td>
                <td className="muted mono">{dateTime(q.updatedAt)}</td>
              </tr>
            ))}
            {pagedQuotes.length === 0 && (
              <tr>
                <td className="empty" colSpan={10}>
                  {quotes.length > 0
                    ? 'No quotes match these filters.'
                    : canCreate
                      ? 'No quotes yet. Start with "+ New quote", or create one from a customer\'s file or e-mail.'
                      : 'No quotes yet. They appear here once a merchandiser creates one.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {sortedQuotes.length > 0 && (
        <div className="tag-row" style={{ marginTop: 10, alignItems: 'center' }}>
          <span className="muted" style={{ fontSize: 13 }}>
            Showing {(currentPage - 1) * PAGE_SIZE + 1}-{Math.min(currentPage * PAGE_SIZE, sortedQuotes.length)} of{' '}
            {sortedQuotes.length}
          </span>
          {totalPages > 1 && (
            <>
              <button className="btn small" disabled={currentPage === 1} onClick={() => setParam({ page: String(currentPage - 1) })}>
                Previous
              </button>
              {pageWindow(currentPage, totalPages).map((p, i) =>
                p === 'ellipsis' ? (
                  <span key={`e${i}`} className="muted">
                    …
                  </span>
                ) : (
                  <button key={p} className={`btn small ${p === currentPage ? 'primary' : ''}`} onClick={() => setParam({ page: String(p) })}>
                    {p}
                  </button>
                ),
              )}
              <button className="btn small" disabled={currentPage === totalPages} onClick={() => setParam({ page: String(currentPage + 1) })}>
                Next
              </button>
            </>
          )}
        </div>
      )}
        </>
      )}

      {showNew && (
        <Modal title="New quote" onClose={() => setShowNew(false)} error={newError}>
          <div className="form-grid">
            <Field style={{ gridColumn: '1 / -1' }}>
              <label>Customer</label>
              <SearchableSelect
                value={customerId}
                onChange={(v) => setCustomerId(v === '' ? '' : Number(v))}
                options={offered(customers, customerId).map((c) => ({ value: c.id, label: c.name }))}
                recentValues={recentCustomers}
              />
            </Field>
            <Field style={{ gridColumn: '1 / -1' }}>
              <label>Customer enquiry no. (optional)</label>
              <input
                data-first-focus={customerId !== '' || undefined} // the AI found the customer: the list must not open over the name and the buttons
                value={customerEnquiryNo}
                onChange={(e) => setCustomerEnquiryNo(e.target.value)}
                placeholder="their RFQ / reference number"
              />
            </Field>
            {canAssign && <AssigneeField value={assignToId} onChange={setAssignToId} none="Me" onError={setNewError} />}
            {customerId && (
              <p className="muted" style={{ gridColumn: '1 / -1', margin: 0 }}>
                This quote will be priced in{' '}
                <strong>{customers.find((c) => c.id === customerId)?.currency}</strong> - the customer's currency
                (set in the Customer Master).
              </p>
            )}
            {pendingAiExtraction && !customerId && (
              <p className="muted" style={{ gridColumn: '1 / -1', margin: 0 }}>
                AI read customer: "{pendingAiExtraction.customer?.guessedText || 'unknown'}" - no match found, please
                pick the closest one above.
              </p>
            )}
          </div>
          <div className="modal-actions">
            <button
              className="btn"
              onClick={() => {
                setShowNew(false);
                setPendingAiExtraction(null);
              }}
            >
              Cancel
            </button>
            <button className="btn primary" onClick={createQuote} disabled={!customerId || creating}>
              {creating ? 'Creating...' : 'Create draft'}
            </button>
          </div>
        </Modal>
      )}

      {showAiExtract && <AiExtractModal onClose={() => setShowAiExtract(false)} onExtracted={handleAiExtracted} />}
    </div>
  );
}
