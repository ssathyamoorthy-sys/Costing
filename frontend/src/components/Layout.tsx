import { Link, NavLink, Outlet } from 'react-router-dom';
import { Fragment, useEffect, useState } from 'react';
import { useAuth } from '../AuthContext';
import { api } from '../api';
import { ROLE_LABELS, type Notification, type Role } from '../types';

// Fired on window by anything that changes read state, so the unread badge below refreshes
// immediately instead of waiting for its next 30s poll.
export const NOTIFICATIONS_CHANGED = 'notifications-changed';

const ALL_ROLES: Role[] = ['ADMIN', 'SUPERVISOR', 'PURCHASE', 'MERCHANDISER', 'SENIOR_MERCHANDISER', 'DESIGNER', 'FINANCE_MANAGER'];

// Grouped by what each page is for, so the ten master-data pages stop burying Quotes and
// Reports in one flat list. A section's heading only renders if the role can see at least one
// page in it.
const NAV_SECTIONS: { title: string | null; items: { to: string; label: string; roles: Role[] }[] }[] = [
  {
    title: null,
    items: [
      { to: '/', label: 'Dashboard', roles: ALL_ROLES },
      { to: '/notifications', label: 'Notifications', roles: ALL_ROLES },
    ],
  },
  {
    title: 'Quoting',
    items: [
      { to: '/quotes', label: 'Quotes', roles: ['ADMIN', 'SUPERVISOR', 'MERCHANDISER', 'SENIOR_MERCHANDISER', 'FINANCE_MANAGER'] },
      { to: '/templates', label: 'Quote Templates', roles: ['ADMIN', 'SUPERVISOR', 'MERCHANDISER', 'SENIOR_MERCHANDISER'] },
      { to: '/reports', label: 'Reports', roles: ['ADMIN', 'SUPERVISOR'] },
    ],
  },
  {
    title: 'Library',
    items: [
      { to: '/library', label: 'Product Library', roles: ['ADMIN', 'SUPERVISOR', 'MERCHANDISER', 'SENIOR_MERCHANDISER', 'DESIGNER'] },
      { to: '/catalogues', label: 'Catalogues', roles: ['ADMIN', 'SUPERVISOR', 'MERCHANDISER', 'SENIOR_MERCHANDISER'] },
    ],
  },
  {
    title: 'Masters',
    items: [
      { to: '/raw-materials', label: 'Raw Material Master', roles: ['ADMIN', 'SUPERVISOR', 'PURCHASE'] },
      { to: '/products', label: 'Product Master', roles: ['ADMIN', 'SUPERVISOR'] },
      { to: '/customers', label: 'Customer Master', roles: ['ADMIN', 'SUPERVISOR'] },
      { to: '/item-types', label: 'Item Types (Stitching/Packing)', roles: ['ADMIN', 'SUPERVISOR'] },
      { to: '/processing-charges', label: 'Processing Charges', roles: ['ADMIN', 'SUPERVISOR'] },
      { to: '/scenario-rules', label: 'Scenario Rules', roles: ['ADMIN', 'SUPERVISOR'] },
      { to: '/accessory-types', label: 'Accessory Types', roles: ['ADMIN', 'SUPERVISOR'] },
      { to: '/hsn-codes', label: 'HSN Master (DBK/ROSCTL)', roles: ['ADMIN', 'SUPERVISOR'] },
      { to: '/exchange-rates', label: 'Exchange Rates', roles: ['ADMIN', 'SUPERVISOR'] },
      { to: '/general-settings', label: 'General Mapping', roles: ['ADMIN', 'SUPERVISOR'] },
    ],
  },
  {
    title: 'Administration',
    items: [{ to: '/users', label: 'User Rights', roles: ['ADMIN'] }],
  },
];

export function Layout() {
  const { user, logout } = useAuth();
  const [unread, setUnread] = useState(0);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  useEffect(() => {
    let mounted = true;
    function poll() {
      api
        .get<Notification[]>('/notifications')
        .then((list) => {
          if (mounted) setUnread(list.filter((n) => !n.read).length);
        })
        .catch(() => {});
    }
    poll();
    const id = setInterval(poll, 30000);
    window.addEventListener(NOTIFICATIONS_CHANGED, poll);
    return () => {
      mounted = false;
      clearInterval(id);
      window.removeEventListener(NOTIFICATIONS_CHANGED, poll);
    };
  }, []);

  if (!user) return null;

  return (
    <div className="app-shell">
      <div className={`sidebar-backdrop ${mobileNavOpen ? 'open' : ''}`} onClick={() => setMobileNavOpen(false)} />
      <aside className={`sidebar ${mobileNavOpen ? 'open' : ''}`}>
        <div className="brand">
          <img src="/logo.jpg" alt="Adwaith Lakshmi Industries" className="brand-logo" />
          Terry Towel Costing
          <small>Adwaith Lakshmi Industries</small>
        </div>
        <nav>
          {NAV_SECTIONS.map((section) => {
            const items = section.items.filter((item) => item.roles.includes(user.role));
            if (items.length === 0) return null;
            return (
              <Fragment key={section.title ?? 'top'}>
                {section.title && <div className="nav-section">{section.title}</div>}
                {items.map((item) => (
                  <NavLink key={item.to} to={item.to} end={item.to === '/'} onClick={() => setMobileNavOpen(false)}>
                    {item.label}
                    {item.to === '/notifications' && unread > 0 && <span className="nav-count">{unread}</span>}
                  </NavLink>
                ))}
              </Fragment>
            );
          })}
        </nav>
        <div className="footer">
          {user.name}
          <br />
          {ROLE_LABELS[user.role]}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6, alignItems: 'flex-start' }}>
            <Link className="btn small" to="/change-password" style={{ whiteSpace: 'nowrap' }} onClick={() => setMobileNavOpen(false)}>
              Change password
            </Link>
            <button className="btn small" onClick={logout}>
              Log out
            </button>
          </div>
        </div>
      </aside>
      <div className="main">
        <div className="topbar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <button className="hamburger-btn" aria-label="Toggle menu" onClick={() => setMobileNavOpen((o) => !o)}>
              ☰
            </button>
            <h1>Terry Towel Costing</h1>
          </div>
          <div className="user-chip">
            {unread > 0 && <span className="notif-dot" title={`${unread} unread notifications`} />}
            <strong>{user.name}</strong>
            <span className="user-role">{ROLE_LABELS[user.role]}</span>
          </div>
        </div>
        <div className="content">
          <Outlet />
        </div>
      </div>
    </div>
  );
}
