import { useEffect, useState } from 'react';
import { api, ApiError } from '../api';
import type { Notification } from '../types';
import { Alert } from '../components/Alert';
import { NOTIFICATIONS_CHANGED } from '../components/Layout';

export function NotificationsPage() {
  const [items, setItems] = useState<Notification[]>([]);
  const [markingAll, setMarkingAll] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function load() {
    api.get<Notification[]>('/notifications').then(setItems);
  }
  useEffect(load, []);

  // The sidebar's unread badge only polls every 30s on its own - tell it to refresh now, so the
  // count drops the moment something is marked read instead of lingering.
  function afterChange() {
    load();
    window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED));
  }

  async function markRead(id: number) {
    try {
      await api.post(`/notifications/${id}/read`);
      afterChange();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }

  async function markAllRead() {
    setMarkingAll(true);
    try {
      await api.post('/notifications/read-all');
      afterChange();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setMarkingAll(false);
    }
  }

  const unreadCount = items.filter((n) => !n.read).length;

  return (
    <div>
      <div className="toolbar">
        <h2>Notifications</h2>
        {unreadCount > 0 && (
          <button className="btn" onClick={markAllRead} disabled={markingAll}>
            {markingAll ? 'Marking...' : `Mark all as read (${unreadCount})`}
          </button>
        )}
      </div>
      {error && <Alert type="error">{error}</Alert>}
      <div className="panel">
        {items.length === 0 && <p className="muted">No notifications yet.</p>}
        {items.map((n) => (
          <div
            key={n.id}
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'flex-start',
              padding: '10px 0',
              borderBottom: '1px solid var(--border)',
              opacity: n.read ? 0.6 : 1,
            }}
          >
            <div>
              <strong>{n.type}</strong>
              <div className="muted" style={{ fontSize: 13 }}>
                {n.message}
              </div>
              <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>
                {new Date(n.createdAt).toLocaleString()} {n.emailSent && '· emailed'}
              </div>
            </div>
            {!n.read && (
              <button className="btn small" onClick={() => markRead(n.id)}>
                Mark read
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
