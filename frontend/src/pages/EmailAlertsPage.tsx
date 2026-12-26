import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../api';
import { useAuth } from '../AuthContext';
import { Alert } from '../components/Alert';
import { Field } from '../components/Field';
import { NumberInput } from '../components/NumberInput';
import { useAction } from '../hooks/useAction';
import { APP_NAME } from '../lib/appName';
import { count, dateTime } from '../lib/format';
import { ROLE_LABELS, type Role } from '../types';

interface Mailbox {
  active: boolean;
  host: string;
  port: number;
  email: string;
  username: string;
  senderName: string;
  hasPassword: boolean;
}
interface AlertRow {
  key: string;
  label: string;
  goesTo: string;
  email: boolean;
  alsoTo: string;
}
interface Settings {
  mailbox: Mailbox;
  source: 'page' | 'file' | null;
  status: { sentAt: string | null; problem: { message: string; at: string } | null };
  alerts: AlertRow[];
}
interface Person {
  id: number;
  name: string;
  role: Role;
  email: string | null;
  active: boolean;
}

const SERVICES = [
  { key: 'google', label: 'Google (Gmail or Workspace)', host: 'smtp.gmail.com', port: 587 },
  { key: 'microsoft', label: 'Microsoft 365 (Outlook)', host: 'smtp.office365.com', port: 587 },
] as const;
type Service = (typeof SERVICES)[number]['key'] | 'other';

/** The mailbox alerts are sent from, everybody's email ID, and which alerts go out. Only an Admin gets here (see Layout). */
export function EmailAlertsPage() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [people, setPeople] = useState<Person[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => api.get<Settings>('/email-alerts').then(setSettings);
  const loadPeople = () => api.get<Person[]>('/users').then((all) => setPeople(all.filter((p) => p.active)));
  useEffect(() => {
    Promise.all([load(), loadPeople()]).catch((e) => setError(errorMessage(e)));
  }, []);

  return (
    <div>
      <div className="toolbar">
        <h2>Email alerts</h2>
      </div>
      <p className="muted">Alerts always show in the app, under Notifications. Here you set up a mailbox to send them by email as well.</p>
      {error && <Alert type="error">{error}</Alert>}
      {!error && (!settings || !people) && <p className="muted">Loading...</p>}
      {settings && people && (
        <>
          <Status settings={settings} />
          <MailboxPanel settings={settings} onSaved={load} />
          <PeoplePanel people={people} onSaved={loadPeople} />
          <AlertsPanel alerts={settings.alerts} onSaved={load} />
        </>
      )}
    </div>
  );
}

function Status({ settings: { mailbox, source, status } }: { settings: Settings }) {
  if (!source) return <Alert type="warning">No mailbox is set up yet, so alerts only show in the app.</Alert>;
  if (!mailbox.active) return <Alert type="warning">Email is switched off. Alerts only show in the app.</Alert>;
  if (!mailbox.hasPassword) return <Alert type="error">The password of the mailbox is missing or can't be read any more, so no emails are sent. Enter it again below.</Alert>;
  if (status.problem) {
    return (
      <Alert type="error">
        An email did not get through on {dateTime(status.problem.at)}. {status.problem.message}
      </Alert>
    );
  }
  return (
    <Alert type="success">
      Alerts are sent from {mailbox.email}.{status.sentAt && ` The last one went out on ${dateTime(status.sentAt)}.`}
      {source === 'file' && ' This mailbox was set up in the .env file on the server. Once you save one here, that one is used instead.'}
    </Alert>
  );
}

const serviceOf = (host: string): Service => SERVICES.find((s) => s.host === host)?.key ?? (host ? 'other' : 'google');

function MailboxPanel({ settings, onSaved }: { settings: Settings; onSaved: () => Promise<unknown> }) {
  const { user } = useAuth();
  const stored = settings.mailbox;
  const [service, setService] = useState<Service>(serviceOf(stored.host));
  const [box, setBox] = useState({
    ...stored,
    active: stored.active || !settings.source,
    host: stored.host || SERVICES[0].host,
    username: stored.username === stored.email ? '' : stored.username,
    senderName: stored.senderName || APP_NAME,
  });
  const [password, setPassword] = useState('');
  const [testTo, setTestTo] = useState(user?.email ?? '');
  const [done, setDone] = useState<string | null>(null);
  const { busy, error, run } = useAction();

  function choose(key: Service) {
    setService(key);
    const known = SERVICES.find((s) => s.key === key);
    setBox({ ...box, host: known?.host ?? '', port: known?.port ?? 587, username: known ? '' : box.username });
  }

  function act(action: () => Promise<unknown>, message: string) {
    setDone(null);
    run(async () => {
      await action();
      setDone(message);
    });
  }
  const typed = { ...box, password };
  const save = () =>
    act(
      async () => {
        await api.put('/email-alerts/mailbox', typed);
        setPassword('');
        await onSaved();
      },
      box.active ? `Saved. Alerts are sent from ${box.email.trim()} from now on. Send a test email to make sure it works.` : 'Saved. No alerts are sent by email.',
    );
  const test = () => act(() => api.post('/email-alerts/test', { ...typed, to: testTo }), `Test email sent to ${testTo.trim()}. If it isn't in the inbox in a few minutes, look under spam.`);

  return (
    <div className="panel">
      <h3>Mailbox the alerts are sent from</h3>
      <div className="form-grid mailbox">
        <Field>
          <label>Mail service</label>
          <select value={service} onChange={(e) => choose(e.target.value as Service)}>
            {SERVICES.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
            <option value="other">Another mail server</option>
          </select>
        </Field>
        {service === 'other' && (
          <>
            <Field>
              <label>Mail server (SMTP)</label>
              <input value={box.host} onChange={(e) => setBox({ ...box, host: e.target.value })} placeholder="smtp.example.com" autoCapitalize="none" spellCheck={false} />
            </Field>
            <Field>
              <label>Port</label>
              <NumberInput value={box.port} onChange={(port) => setBox({ ...box, port })} min={1} step={1} />
            </Field>
          </>
        )}
        <Field>
          <label>Email ID</label>
          <input type="email" value={box.email} onChange={(e) => setBox({ ...box, email: e.target.value })} placeholder="alerts@company.com" autoComplete="off" />
        </Field>
        {(service === 'other' || box.username) && (
          <Field>
            <label>Sign-in name, if not the email ID</label>
            <input value={box.username} onChange={(e) => setBox({ ...box, username: e.target.value })} autoComplete="off" autoCapitalize="none" spellCheck={false} />
          </Field>
        )}
        <Field>
          <label>{service === 'google' ? 'App password' : 'Password'}</label>
          <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={stored.hasPassword ? 'Saved. Type here to change it' : ''} />
        </Field>
        <Field>
          <label>Sender name</label>
          <input value={box.senderName} onChange={(e) => setBox({ ...box, senderName: e.target.value })} />
        </Field>
      </div>
      {service === 'google' && (
        <p className="hint">
          Google needs an app password here, not the normal one. Turn on 2-Step Verification for this Google account, then create the app password at{' '}
          <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noreferrer">
            myaccount.google.com/apppasswords
          </a>
          .
        </p>
      )}
      {service === 'microsoft' && <p className="hint">Microsoft 365 accepts this only if "Authenticated SMTP" is allowed for the mailbox. Whoever manages your Microsoft 365 finds it in the admin center: the user, Mail, Manage email apps.</p>}
      <label className="tick">
        <input type="checkbox" checked={box.active} onChange={(e) => setBox({ ...box, active: e.target.checked })} />
        Send alerts by email
      </label>
      {error && <Alert type="error">{error}</Alert>}
      {done && <Alert type="success">{done}</Alert>}
      <div className="mailbox-actions">
        <button className="btn primary" onClick={save} disabled={busy || !box.email.trim() || !box.host.trim()}>
          Save mailbox
        </button>
        <span className="test">
          <input type="email" aria-label="Send the test email to" value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="Your email ID" />
          <button className="btn" onClick={test} disabled={busy || !testTo.trim() || !box.email.trim() || !box.host.trim()}>
            Send a test email
          </button>
        </span>
      </div>
    </div>
  );
}

function PeoplePanel({ people, onSaved }: { people: Person[]; onSaved: () => Promise<unknown> }) {
  const [typed, setTyped] = useState<Record<number, string>>({});
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  const changed = people.filter((p) => typed[p.id] !== undefined && typed[p.id].trim() !== (p.email ?? ''));
  const missing = people.filter((p) => !p.email).length;

  function save() {
    setSaved(false);
    run(async () => {
      try {
        for (const p of changed) {
          await api.put(`/users/${p.id}`, { email: typed[p.id].trim() }).catch((e) => {
            throw new Error(`${p.name}: ${errorMessage(e)}`);
          });
        }
        setTyped({});
        setSaved(true);
      } finally {
        await onSaved();
      }
    });
  }

  return (
    <div className="panel">
      <h3>Email ID of each user</h3>
      <p className="muted">Everyone gets the alerts that concern them at this email ID. {missing ? `${count(missing, 'user')} without one ${missing === 1 ? 'sees' : 'see'} them in the app only.` : 'Every user has one.'}</p>
      <div className="people-emails">
        {people.map((p) => (
          <Field key={p.id}>
            <label>
              {p.name} <span className="muted">({ROLE_LABELS[p.role]})</span>
            </label>
            <input type="email" value={typed[p.id] ?? p.email ?? ''} onChange={(e) => setTyped({ ...typed, [p.id]: e.target.value })} placeholder="None" autoComplete="off" />
          </Field>
        ))}
      </div>
      {error && <Alert type="error">{error}</Alert>}
      {saved && !changed.length && <Alert type="success">Email IDs saved.</Alert>}
      <button className="btn primary" onClick={save} disabled={busy || !changed.length}>
        Save email IDs
      </button>{' '}
      <span className="hint">
        To add or deactivate a user, go to <Link to="/users">Users and rights</Link>.
      </span>
    </div>
  );
}

function AlertsPanel({ alerts, onSaved }: { alerts: AlertRow[]; onSaved: () => Promise<unknown> }) {
  const [typed, setTyped] = useState<Record<string, { email: boolean; alsoTo: string }>>({});
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  const current = (a: AlertRow) => typed[a.key] ?? { email: a.email, alsoTo: a.alsoTo };
  const changed = alerts.filter((a) => current(a).email !== a.email || current(a).alsoTo.trim() !== a.alsoTo);

  function save() {
    setSaved(false);
    run(async () => {
      await api.put('/email-alerts/alerts', { alerts: Object.fromEntries(changed.map((a) => [a.key, current(a)])) });
      await onSaved();
      setTyped({});
      setSaved(true);
    });
  }

  return (
    <div className="panel">
      <h3>Which alerts go out by email</h3>
      <div className="table-scroll">
        <table className="alerts-table">
          <thead>
            <tr>
              <th>Alert</th>
              <th>By email</th>
              <th>Also send to</th>
            </tr>
          </thead>
          <tbody>
            {alerts.map((a) => (
              <tr key={a.key}>
                <td>
                  {a.label}
                  <div className="hint">{a.goesTo}</div>
                </td>
                <td>
                  <input type="checkbox" aria-label={`Email: ${a.label}`} checked={current(a).email} onChange={(e) => setTyped({ ...typed, [a.key]: { ...current(a), email: e.target.checked } })} />
                </td>
                <td>
                  <input
                    aria-label={`Also send to: ${a.label}`}
                    value={current(a).alsoTo}
                    disabled={!current(a).email}
                    onChange={(e) => setTyped({ ...typed, [a.key]: { ...current(a), alsoTo: e.target.value } })}
                    placeholder="More email IDs, separated by commas"
                    autoCapitalize="none"
                    spellCheck={false}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {error && <Alert type="error">{error}</Alert>}
      {saved && !changed.length && <Alert type="success">Alerts saved.</Alert>}
      <button className="btn primary" onClick={save} disabled={busy || !changed.length}>
        Save alerts
      </button>
    </div>
  );
}
