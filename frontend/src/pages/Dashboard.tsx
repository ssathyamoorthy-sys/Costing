import { useEffect, useState, type CSSProperties } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth, useCan } from '../AuthContext';
import { api, errorMessage } from '../api';
import { Alert } from '../components/Alert';
import { StatusBadge } from '../components/StatusBadge';
import { count, daysAgo, money } from '../lib/format';
import { quoteValue, shortQuoteNo } from '../lib/quoteStatus';
import type { Design, Quote, RawMaterial, User } from '../types';

const STAGES: { label: string; status: string; tone: string }[] = [
  { label: 'Draft', status: 'DRAFT', tone: '#8a94a6' },
  { label: 'Pending approval', status: 'PENDING_APPROVAL', tone: '#d59412' },
  { label: 'Approved', status: 'APPROVED', tone: '#2c9a50' },
  { label: 'Sent to customer', status: 'SENT', tone: '#2f86cf' },
  { label: 'Order received', status: 'CONVERTED_TO_ORDER', tone: '#1b2560' },
];

type Can = ReturnType<typeof useCan>;

// What this person has to act on, most pressing first. Everything else is a click away in the list.
function waitingFor(user: User, can: Can, quotes: Quote[]): { title: string; empty: string; quotes: Quote[] } {
  const mine = quotes.filter((q) => q.owner.id === user.id);
  const by = (list: Quote[], ...statuses: string[]) => statuses.flatMap((s) => list.filter((q) => q.status === s).sort((a, b) => (a.submittedAt ?? a.createdAt).localeCompare(b.submittedAt ?? b.createdAt)));
  if (can('quotes.approve')) return { title: 'Waiting for approval', empty: 'No quotes are waiting for approval.', quotes: by(quotes, 'PENDING_APPROVAL') };

  const toLock = can('quotes.lock') ? quotes.filter((q) => q.purchaseOrders.length > 0 && !q.locked) : [];
  const toDo = by(mine, 'RETURNED', 'APPROVED', 'DRAFT');
  if (can('quotes.return')) {
    const team = by(quotes.filter((q) => q.owner.id !== user.id), 'PENDING_APPROVAL');
    return { title: 'Yours to act on, and your team waiting for approval', empty: 'Nothing is waiting on you or your team.', quotes: [...new Set([...toDo, ...team, ...toLock])] };
  }
  if (can('quotes.edit')) return { title: 'Yours to act on', empty: 'Nothing is waiting on you.', quotes: [...new Set([...toDo, ...toLock])] };
  if (can('quotes.lock')) {
    return {
      title: 'Purchase order on file, not yet locked',
      empty: 'No quote is ready to lock. One appears here when its purchase order has been uploaded.',
      quotes: toLock,
    };
  }
  return { title: 'Latest quotes', empty: 'No quotes yet.', quotes: [...quotes].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) };
}

const SHOWN = 8;

/** Yarn rates to approve and products that can't be costed, for whoever deals with them. */
function MastersToCheck() {
  const can = useCan();
  const [todo, setTodo] = useState<{ rates: number; products: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const approves = can('rawMaterials.approveRates');
  const completes = can('products.edit');

  useEffect(() => {
    if (!approves && !completes) return;
    Promise.all([approves ? api.get<unknown[]>('/raw-materials/rates/pending') : [], completes ? api.get<{ count: number }>('/products/incomplete-count') : { count: 0 }])
      .then(([rates, products]) => setTodo({ rates: rates.length, products: products.count }))
      .catch((e) => setError(errorMessage(e)));
  }, [approves, completes]);

  if (error) return <Alert type="error">{error}</Alert>;
  if (!todo || (!approves && !completes)) return null;
  return (
    <section className="panel">
      <div className="panel-head">
        <h3>Masters to check</h3>
      </div>
      {todo.rates + todo.products === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          Every rate is approved and every product can be costed.
        </p>
      ) : (
        <ul className="todo">
          {todo.rates > 0 && (
            <li>
              <Link to="/raw-materials">
                <span className="t">Raw material rates to approve</span>
                <span className="n">{todo.rates}</span>
              </Link>
            </li>
          )}
          {todo.products > 0 && (
            <li>
              <Link to="/products">
                <span className="t">Products missing cost inputs</span>
                <span className="n">{todo.products}</span>
              </Link>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}

function QuotesDashboard({ user }: { user: User }) {
  const can = useCan();
  const navigate = useNavigate();
  const [quotes, setQuotes] = useState<Quote[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canReview = can('quotes.approve');

  useEffect(() => {
    api
      .get<Quote[]>('/quotes')
      .then(setQuotes)
      .catch((e) => setError(errorMessage(e)));
  }, []);

  if (error) return <Alert type="error">{error}</Alert>;
  if (!quotes) return <p className="muted">Loading...</p>;

  const waiting = waitingFor(user, can, quotes);
  return (
    <>
      <nav className="stages" style={{ '--n': STAGES.length } as CSSProperties} aria-label="Quotes by stage">
        {STAGES.map((s) => {
          const n = quotes.filter((q) => q.status === s.status).length;
          return (
            <Link key={s.status} to={`/quotes?status=${s.status}`} className={n === 0 ? 'zero' : undefined} style={{ '--tone': s.tone } as CSSProperties}>
              <div className="n">{n}</div>
              <div className="what">{s.label}</div>
            </Link>
          );
        })}
      </nav>

      <div className="dash-grid">
        <section className="panel">
          <div className="panel-head">
            <h3>{waiting.title}</h3>
            {waiting.quotes.length > SHOWN && (
              <Link to={canReview ? '/quotes?status=PENDING_APPROVAL' : '/quotes'}>
                {canReview ? `All ${waiting.quotes.length}` : 'See all'}
              </Link>
            )}
          </div>
          {waiting.quotes.length === 0 ? (
            <p className="muted" style={{ margin: 0 }}>
              {waiting.empty}
            </p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Quote</th>
                  <th>Customer</th>
                  {canReview ? <th>From</th> : <th>Status</th>}
                  <th className="right">Value</th>
                  <th className="right">{canReview ? 'Submitted' : 'Since'}</th>
                </tr>
              </thead>
              <tbody>
                {waiting.quotes.slice(0, SHOWN).map((q) => (
                  <tr key={q.id} className="clickable" onClick={() => navigate(`/quotes/${q.id}`)}>
                    <td>
                      <Link to={`/quotes/${q.id}`} title={q.quoteNo} onClick={(e) => e.stopPropagation()}>
                        {shortQuoteNo(q.quoteNo)}
                      </Link>
                    </td>
                    <td>{q.customer?.name}</td>
                    <td>{canReview ? q.owner.name : <StatusBadge status={q.status} />}</td>
                    <td className="right mono">{quoteValue(q) ? money(quoteValue(q), q.currency) : 'Not priced'}</td>
                    <td className="right muted">{daysAgo(q.submittedAt ?? q.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <MastersToCheck />
      </div>
    </>
  );
}

function RatesToRenew() {
  const [materials, setMaterials] = useState<RawMaterial[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api
      .get<RawMaterial[]>('/raw-materials')
      .then(setMaterials)
      .catch((e) => setError(errorMessage(e)));
  }, []);
  if (error) return <Alert type="error">{error}</Alert>;
  if (!materials) return <p className="muted">Loading...</p>;

  const overdue = materials.filter((m) => !m.currentRate || m.currentRate.isStale);
  return (
    <section className="panel">
      <div className="panel-head">
        <h3>Rates to renew</h3>
      </div>
      {overdue.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          All {count(materials.length, 'raw material')} have a rate that is valid today. A new rate has to be approved before quotes use it.
        </p>
      ) : (
        <ul className="todo">
          {overdue.map((m) => (
            <li key={m.id}>
              <Link to="/raw-materials">
                <span className="t">{m.description ? `${m.code}, ${m.description}` : m.code}</span>
                <span className="muted">{m.currentRate ? `${money(m.currentRate.pricePerKg, 'INR')}/kg has expired` : 'No rate yet'}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function DraftDesigns() {
  const publishes = useCan()('library.edit');
  const [designs, setDesigns] = useState<Design[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api
      .get<Design[]>('/designs')
      .then(setDesigns)
      .catch((e) => setError(errorMessage(e)));
  }, []);
  if (error) return <Alert type="error">{error}</Alert>;
  if (!designs) return <p className="muted">Loading...</p>;

  const drafts = designs.filter((d) => d.status !== 'PUBLISHED');
  return (
    <section className="panel">
      <div className="panel-head">
        <h3>Drafts</h3>
        <span className="muted">
          {count(designs.length, 'design')} in the library, {designs.length - drafts.length} published
        </span>
      </div>
      {drafts.length === 0 ? (
        <p className="muted" style={{ margin: 0 }}>
          Every design is published. Merchandisers can use them in catalogues and quotes.
        </p>
      ) : (
        <ul className="todo">
          {drafts.slice(0, 12).map((d) => (
            <li key={d.id}>
              <Link to={`/library/${d.id}`}>
                <span className="t">
                  {d.code}, {d.name}
                </span>
                <span className="muted">{d.photoIds.length === 0 ? 'Needs photos' : publishes ? 'Ready to publish' : 'Waiting to be published'}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function Dashboard() {
  const { user } = useAuth();
  const can = useCan();
  if (!user) return null;

  // Somebody who approves rates, or publishes designs, has those among a day's quotes already.
  const quotes = can('quotes.view');
  const rates = can('rawMaterials.enterRates') && !(quotes && can('rawMaterials.approveRates'));
  const drafts = (can('library.add') || can('library.edit')) && !(quotes && can('library.edit'));
  const links = [
    quotes && { to: '/quotes', label: { all: 'All quotes', team: "My and my team's quotes", own: 'My quotes', yes: '', no: '' }[user.rights['quotes.view']] },
    rates && { to: '/raw-materials', label: 'Raw material rates' },
    drafts && can('library.add') && { to: '/library/new', label: 'Add a design' },
    drafts && { to: '/library/import', label: 'Import from Excel' },
    drafts && { to: '/library', label: 'Open the library' },
  ].filter((l) => !!l);

  return (
    <div>
      <div className="toolbar">
        <h2>Welcome, {user.name}</h2>
        <div className="tag-row">
          {links.map((l, i) => (
            <Link key={l.to} to={l.to} className={`btn${i === 0 ? ' primary' : ''}`}>
              {l.label}
            </Link>
          ))}
        </div>
      </div>
      {quotes ? <QuotesDashboard user={user} /> : <MastersToCheck />}
      {rates && <RatesToRenew />}
      {drafts && <DraftDesigns />}
      {!quotes && !rates && !drafts && <p className="muted">Open a page from the menu.</p>}
    </div>
  );
}
