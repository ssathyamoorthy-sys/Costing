import { useEffect, useState } from 'react';
import { api, errorMessage } from '../api';
import type { Notification } from '../types';
import { Alert } from '../components/Alert';
import { NOTIFICATIONS_CHANGED } from '../components/Layout';
import { count, dateTime } from '../lib/format';

export function NotificationsPage() {
  const [items, setItems] = useState<Notification[] | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function load() {
    api
      .get<Notification[]>('/notifications')
      .then(setItems)
      .catch((e) => setError(errorMessage(e)));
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
      setError(errorMessage(e));
    }
  }

  async function markAllRead() {
    setMarkingAll(true);
    try {
      await api.post('/notifications/read-all');
      afterChange();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setMarkingAll(false);
    }
  }

  const unreadCount = (items ?? []).filter((n) => !n.read).length;

  return (
    <div>
      <div className="toolbar">
        <h2>Notifications</h2>
        {unreadCount > 0 && (
          <button className="btn" onClick={markAllRead} disabled={markingAll}>
            {markingAll ? 'Marking...' : `Mark all ${count(unreadCount, 'notification')} as read`}
          </button>
        )}
      </div>
      {error && <Alert type="error">{error}</Alert>}
      {!items && !error && <p className="muted">Loading...</p>}
      {items?.length === 0 && (
        <div className="panel">
          <p className="empty" style={{ margin: 0 }}>
            Nothing yet. You'll hear here when a quote of yours is approved, returned or sent, or needs you.
          </p>
        </div>
      )}
      {items && items.length > 0 && (
        <ul className="panel notices">
          {items.map((n) => (
            <li key={n.id} className={n.read ? undefined : 'unread'}>
              <div>
                <div className="what">{n.type}</div>
                <div>{n.message}</div>
                <div className="muted when">
                  {dateTime(n.createdAt)}
                  {n.emailSent && ', also sent by e-mail'}
                </div>
              </div>
              {!n.read && (
                <button className="btn small" onClick={() => markRead(n.id)}>
                  Mark read
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
