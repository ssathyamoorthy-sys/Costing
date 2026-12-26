import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import logo from '../assets/logo.png';
import { Fragment, useEffect, useState } from 'react';
import { useAuth, useCan } from '../AuthContext';
import { api } from '../api';
import { APP_NAME } from '../lib/appName';
import { ROLE_LABELS, type Notification, type Right } from '../types';
import { NoAccess } from './Needs';

// Fired on window by anything that changes read state, so the unread badge below refreshes
// immediately instead of waiting for its next 30s poll.
export const NOTIFICATIONS_CHANGED = 'notifications-changed';

interface NavItem {
  to: string;
  label: string;
  // The right that opens it. Without one it is for everybody, except where only an Admin may.
  right?: Right;
  adminOnly?: boolean;
}

// Grouped by what each page is for, so the ten master-data pages stop burying Quotes and
// Reports in one flat list. A section's heading only renders if the person can open at least one
// page in it. The same right guards the page itself, and any page under its address.
const NAV_SECTIONS: { title: string | null; items: NavItem[] }[] = [
  {
    title: null,
    items: [
      { to: '/', label: 'Dashboard' },
      { to: '/notifications', label: 'Notifications' },
    ],
  },
  {
    title: 'Quoting',
    items: [
      { to: '/quotes', label: 'Quotes', right: 'quotes.view' },
      { to: '/templates', label: 'Quote templates', right: 'templates.view' },
      { to: '/reports', label: 'Reports', right: 'reports.view' },
    ],
  },
  {
    title: 'Library',
    items: [
      { to: '/library', label: 'Product library', right: 'library.view' },
      { to: '/catalogues', label: 'Catalogues', right: 'catalogues.view' },
    ],
  },
  {
    title: 'Masters',
    items: [
      { to: '/raw-materials', label: 'Raw materials', right: 'rawMaterials.view' },
      { to: '/products', label: 'Products', right: 'products.view' },
      { to: '/customers', label: 'Customers', right: 'customers.view' },
      { to: '/item-types', label: 'Item types', right: 'itemTypes.view' },
      { to: '/processing-charges', label: 'Processing charges', right: 'processingCharges.view' },
      { to: '/scenario-rules', label: 'Scenario rules', right: 'scenarioRules.view' },
      { to: '/accessory-types', label: 'Accessory types', right: 'accessoryTypes.view' },
      { to: '/hsn-codes', label: 'HSN codes', right: 'hsnCodes.view' },
      { to: '/exchange-rates', label: 'Exchange rates', right: 'exchangeRates.view' },
      { to: '/general-settings', label: 'General settings', right: 'generalSettings.view' },
    ],
  },
  {
    title: 'Administration',
    items: [
      { to: '/users', label: 'Users and rights', adminOnly: true },
      { to: '/email-alerts', label: 'Email alerts', adminOnly: true },
    ],
  },
];

export function Layout() {
  const { user, logout, refresh } = useAuth();
  const can = useCan();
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
    const id = setInterval(() => {
      poll();
      refresh(); // an Admin may have changed this person's rights meanwhile
    }, 30000);
    window.addEventListener(NOTIFICATIONS_CHANGED, poll);
    return () => {
      mounted = false;
      clearInterval(id);
      window.removeEventListener(NOTIFICATIONS_CHANGED, poll);
    };
  }, [refresh]);

  // Names the browser tab after the page, so several open tabs can be told apart. A page about one record
  // (a quote) then puts its own number there - see useDocumentTitle.
  const { pathname } = useLocation();
  const page = NAV_SECTIONS.flatMap((s) => s.items).find((i) => (i.to === '/' ? pathname === '/' : pathname.startsWith(i.to)));
  useEffect(() => {
    document.title = page ? `${page.label} - ${APP_NAME}` : APP_NAME;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  // The menu covers the page on a phone, so Escape closes it like any other overlay.
  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMobileNavOpen(false);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [mobileNavOpen]);

  if (!user) return null;
  const opens = (item: NavItem) => (item.adminOnly ? user.role === 'ADMIN' : !item.right || can(item.right));

  return (
    <div className="app-shell">
      <div className={`sidebar-backdrop ${mobileNavOpen ? 'open' : ''}`} onClick={() => setMobileNavOpen(false)} />
      <aside className={`sidebar ${mobileNavOpen ? 'open' : ''}`}>
        <div className="brand">
          <img src={logo} alt="Adwaith Lakshmi Industries" className="brand-logo" />
          {APP_NAME}
        </div>
        <div className="dobby slim" aria-hidden="true" />
        <nav aria-label="Main">
          {NAV_SECTIONS.map((section) => {
            const items = section.items.filter(opens);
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
          <span className="app-name">{APP_NAME}</span>
          <span className="user-chip">{user.name}</span>
        </div>
        <div className="content">
          {page && !opens(page) ? <NoAccess /> : <Outlet />}
        </div>
      </div>
    </div>
  );
}
