import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import logo from '../assets/logo.png';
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
      { to: '/templates', label: 'Quote templates', roles: ['ADMIN', 'SUPERVISOR', 'MERCHANDISER', 'SENIOR_MERCHANDISER'] },
      { to: '/reports', label: 'Reports', roles: ['ADMIN', 'SUPERVISOR'] },
    ],
  },
  {
    title: 'Library',
    items: [
      { to: '/library', label: 'Product library', roles: ['ADMIN', 'SUPERVISOR', 'MERCHANDISER', 'SENIOR_MERCHANDISER', 'DESIGNER'] },
      { to: '/catalogues', label: 'Catalogues', roles: ['ADMIN', 'SUPERVISOR', 'MERCHANDISER', 'SENIOR_MERCHANDISER'] },
    ],
  },
  {
    title: 'Masters',
    items: [
      { to: '/raw-materials', label: 'Raw materials', roles: ['ADMIN', 'SUPERVISOR', 'PURCHASE'] },
      { to: '/products', label: 'Products', roles: ['ADMIN', 'SUPERVISOR'] },
      { to: '/customers', label: 'Customers', roles: ['ADMIN', 'SUPERVISOR'] },
      { to: '/item-types', label: 'Item types', roles: ['ADMIN', 'SUPERVISOR'] },
      { to: '/processing-charges', label: 'Processing charges', roles: ['ADMIN', 'SUPERVISOR'] },
      { to: '/scenario-rules', label: 'Scenario rules', roles: ['ADMIN', 'SUPERVISOR'] },
      { to: '/accessory-types', label: 'Accessory types', roles: ['ADMIN', 'SUPERVISOR'] },
      { to: '/hsn-codes', label: 'HSN codes', roles: ['ADMIN', 'SUPERVISOR'] },
      { to: '/exchange-rates', label: 'Exchange rates', roles: ['ADMIN', 'SUPERVISOR'] },
      { to: '/general-settings', label: 'General settings', roles: ['ADMIN', 'SUPERVISOR'] },
    ],
  },
  {
    title: 'Administration',
    items: [{ to: '/users', label: 'Users and rights', roles: ['ADMIN'] }],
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

  // Names the browser tab after the page, so several open tabs can be told apart. A page about one record
  // (a quote) then puts its own number there - see useDocumentTitle.
  const { pathname } = useLocation();
  useEffect(() => {
    const page = NAV_SECTIONS.flatMap((s) => s.items).find((i) => (i.to === '/' ? pathname === '/' : pathname.startsWith(i.to)));
    document.title = `${page?.label ?? 'Terry Towel Costing'}${page ? ' - Terry Towel Costing' : ''}`;
  }, [pathname]);

  // The menu covers the page on a phone, so Escape closes it like any other overlay.
  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMobileNavOpen(false);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [mobileNavOpen]);

  if (!user) return null;

  return (
    <div className="app-shell">
      <div className={`sidebar-backdrop ${mobileNavOpen ? 'open' : ''}`} onClick={() => setMobileNavOpen(false)} />
      <aside className={`sidebar ${mobileNavOpen ? 'open' : ''}`}>
        <div className="brand">
          <img src={logo} alt="Adwaith Lakshmi Industries" className="brand-logo" />
          Terry Towel Costing
        </div>
        <div className="dobby slim" aria-hidden="true" />
        <nav aria-label="Main">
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
          <strong>{user.name}</strong>
          <span className="role">{ROLE_LABELS[user.role]}</span>
          <div className="account">
            <Link to="/change-password" onClick={() => setMobileNavOpen(false)}>
              Change password
            </Link>
            <button onClick={logout}>Log out</button>
          </div>
        </div>
      </aside>
      <div className="main">
        <div className="topbar">
          <button className="hamburger-btn" aria-label={unread > 0 ? `Menu, ${unread} unread notifications` : 'Menu'} aria-expanded={mobileNavOpen} onClick={() => setMobileNavOpen((o) => !o)}>
            <svg width="18" height="14" viewBox="0 0 18 14" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M0 1h18M0 7h18M0 13h18" />
            </svg>
            {unread > 0 && <span className="notif-dot" />}
          </button>
          <span className="app-name">Terry Towel Costing</span>
          <span className="user-chip">{user.name}</span>
        </div>
        <div className="content">
          <Outlet />
        </div>
      </div>
    </div>
  );
}
