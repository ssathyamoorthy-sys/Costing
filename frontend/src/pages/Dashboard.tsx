import { useEffect, useState } from 'react';
import { useAuth } from '../AuthContext';
import { Link } from 'react-router-dom';
import { api } from '../api';

const BLURBS: Record<string, { title: string; desc: string; links: { to: string; label: string }[] }> = {
  ADMIN: {
    title: 'Administrator',
    desc: 'Full access to all masters, quotes, and users.',
    links: [
      { to: '/quotes', label: 'View all quotes' },
      { to: '/raw-materials', label: 'Raw material master' },
      { to: '/products', label: 'Product master' },
    ],
  },
  SUPERVISOR: {
    title: 'Supervisor',
    desc: 'Maintain the product, customer, and general mapping masters, approve raw material rates, and approve or reject quotes submitted by merchandisers.',
    links: [
      { to: '/quotes', label: 'Review pending quotes' },
      { to: '/raw-materials', label: 'Approve raw material rates' },
      { to: '/products', label: 'Product master' },
    ],
  },
  PURCHASE: {
    title: 'Purchase',
    desc: 'Submit and update raw material (yarn) rates with a validity window. New rates need supervisor approval before quotes use them.',
    links: [{ to: '/raw-materials', label: 'Manage raw material rates' }],
  },
  MERCHANDISER: {
    title: 'Merchandiser',
    desc: 'Build customer quotes: pick a product and customer, enter size/GSM/qty, and get a live costed price in the customer’s own currency.',
    links: [{ to: '/quotes', label: 'Create a new quote' }],
  },
  DESIGNER: {
    title: 'Designer',
    desc: 'Maintain the Product Library: add designs with their photos and specification, import or export the list in Excel, and publish designs so merchandisers can use them in catalogues and quotes.',
    links: [
      { to: '/library', label: 'Open the Product Library' },
      { to: '/library/new', label: 'Add a design' },
      { to: '/library/import', label: 'Import / export Excel' },
    ],
  },
  SENIOR_MERCHANDISER: {
    title: 'Senior Merchandiser',
    desc: 'Build your own customer quotes, and follow the quotes your team of merchandisers creates (view only). You can send a team member’s pending quote back for correction with remarks.',
    links: [{ to: '/quotes', label: 'View my and my team’s quotes' }],
  },
  FINANCE_MANAGER: {
    title: 'Finance Manager',
    desc: 'Review approved quotes (full cost and margin visibility), and lock & finalize a quote to generate its CVN once the Purchase Order is on file.',
    links: [{ to: '/quotes', label: 'View quotes' }],
  },
};

interface Counts {
  pendingQuotes: number;
  pendingRates: number;
  incompleteProducts: number;
}

export function Dashboard() {
  const { user } = useAuth();
  const [counts, setCounts] = useState<Counts | null>(null);
  const canReview = user?.role === 'SUPERVISOR' || user?.role === 'ADMIN';

  useEffect(() => {
    if (!canReview) return;
    Promise.all([
      api.get<{ pendingApproval: number }>('/quotes/counts'),
      api.get<unknown[]>('/raw-materials/rates/pending'),
      api.get<{ count: number }>('/products/incomplete-count'),
    ])
      .then(([quoteCounts, pendingRates, productCounts]) => {
        setCounts({ pendingQuotes: quoteCounts.pendingApproval, pendingRates: pendingRates.length, incompleteProducts: productCounts.count });
      })
      .catch(() => {});
  }, [canReview]);

  if (!user) return null;
  const blurb = BLURBS[user.role];

  return (
    <div>
      <div className="panel">
        <h2 style={{ marginTop: 0 }}>Welcome, {user.name}</h2>
        <p className="muted">{blurb.desc}</p>
        <div className="tag-row" style={{ marginTop: 16 }}>
          {blurb.links.map((l, i) => (
            <Link key={l.to} to={l.to} className={`btn${i === 0 ? ' primary' : ''}`}>
              {l.label}
            </Link>
          ))}
        </div>
      </div>

      {canReview && counts && (
        <div className="panel">
          <h3 style={{ marginTop: 0 }}>Needs your attention</h3>
          <div className="highlight-stats">
            <Link to="/quotes" className={`stat-tile${counts.pendingQuotes === 0 ? ' is-zero' : ''}`} style={{ textDecoration: 'none' }}>
              <div className="stat-label">Quotes pending approval</div>
              <div className="stat-value">{counts.pendingQuotes}</div>
            </Link>
            <Link to="/raw-materials" className={`stat-tile${counts.pendingRates === 0 ? ' is-zero' : ''}`} style={{ textDecoration: 'none' }}>
              <div className="stat-label">Raw material rates to approve</div>
              <div className="stat-value">{counts.pendingRates}</div>
            </Link>
            <Link to="/products" className={`stat-tile${counts.incompleteProducts === 0 ? ' is-zero' : ''}`} style={{ textDecoration: 'none' }}>
              <div className="stat-label">Products missing cost inputs</div>
              <div className="stat-value">{counts.incompleteProducts}</div>
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
