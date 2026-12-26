import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, errorMessage } from '../api';
import { useAuth } from '../AuthContext';
import { ROLE_LABELS, type Role } from '../types';
import { Alert } from '../components/Alert';
import { Modal } from '../components/Modal';
import { RightsGrid } from '../components/RightsGrid';
import { SortableTh } from '../components/SortableTh';
import { useSortableTable } from '../hooks/useSortableTable';
import { useAction } from '../hooks/useAction';
import { Field } from '../components/Field';

interface ManagedUser {
  id: number;
  username: string;
  name: string;
  email: string | null;
  role: Role;
  active: boolean;
  managerId: number | null;
  manager?: { name: string } | null;
  createdAt: string;
}

// A manager handles at most this many merchandisers (mirrors MAX_TEAM_SIZE in the backend).
const MAX_TEAM_SIZE = 3;

const ROLES: Role[] = ['MERCHANDISER', 'SENIOR_MERCHANDISER', 'DESIGNER', 'PURCHASE', 'SUPERVISOR', 'FINANCE_MANAGER', 'ADMIN'];

/** Who can sign in, and what each may do. Only an Admin gets here (see Layout). */
export function UsersPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const tab = params.get('tab') === 'rights' ? 'rights' : 'users';
  const [unsaved, setUnsaved] = useState(false);
  // Where to go once the unsaved changes to the rights may be dropped.
  const [leavingFor, setLeavingFor] = useState<string | null>(null);

  // Ticks that aren't saved are lost with the page, so every way out of it asks first.
  useEffect(() => {
    if (!unsaved) return;
    const onClose = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    const onLink = (e: MouseEvent) => {
      const link = e.target instanceof Element ? e.target.closest('a[href]') : null;
      if (!link || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
      e.preventDefault();
      e.stopPropagation();
      setLeavingFor(link.getAttribute('href'));
    };
    window.addEventListener('beforeunload', onClose);
    document.addEventListener('click', onLink, true);
    return () => {
      window.removeEventListener('beforeunload', onClose);
      document.removeEventListener('click', onLink, true);
    };
  }, [unsaved]);

  return (
    <div>
      <div className="toolbar">
        <h2>Users and rights</h2>
        <div className="segmented">
          <button type="button" aria-pressed={tab === 'users'} onClick={() => (unsaved ? setLeavingFor('/users') : navigate('/users'))}>
            Users
          </button>
          <button type="button" aria-pressed={tab === 'rights'} onClick={() => navigate('/users?tab=rights')}>
            Rights
          </button>
        </div>
      </div>
      {tab === 'rights' ? <RightsGrid onUnsaved={setUnsaved} /> : <Users />}
      {leavingFor && (
        <Modal title="Leave without saving?" onClose={() => setLeavingFor(null)}>
          <p style={{ marginTop: 0 }}>The changes you made to the rights are not saved.</p>
          <div className="modal-actions">
            <button className="btn" onClick={() => setLeavingFor(null)}>
              Keep editing
            </button>
            <button
              className="btn danger"
              onClick={() => {
                setLeavingFor(null);
                setUnsaved(false);
                navigate(leavingFor);
              }}
            >
              Discard changes
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Users() {
  const { user: me } = useAuth();
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [newForm, setNewForm] = useState(false);
  const [newUsername, setNewUsername] = useState('');
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newRole, setNewRole] = useState<Role>('MERCHANDISER');
  const [newManagerId, setNewManagerId] = useState<number | ''>('');
  const [newPassword, setNewPassword] = useState('');

  const [resetFor, setResetFor] = useState<ManagedUser | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [emailFor, setEmailFor] = useState<ManagedUser | null>(null);
  const [email, setEmail] = useState('');
  const [deactivating, setDeactivating] = useState<ManagedUser | null>(null);
  const saving = useAction();

  function load() {
    api.get<ManagedUser[]>('/users').then(setUsers).catch((e) => setError(errorMessage(e)));
  }
  useEffect(load, []);

  const { sorted, sortKey, sortDir, toggleSort } = useSortableTable(users, {
    username: (u) => u.username,
    name: (u) => u.name,
    email: (u) => u.email ?? '',
    role: (u) => ROLE_LABELS[u.role],
    active: (u) => (u.active ? 1 : 0),
  });

  function begin() {
    setError(null);
    setSuccess(null);
    saving.setError(null);
  }

  function createUser() {
    saving.run(async () => {
      await api.post('/users', {
        username: newUsername,
        name: newName,
        email: newEmail || undefined,
        role: newRole,
        managerId: newRole === 'MERCHANDISER' && newManagerId !== '' ? newManagerId : undefined,
        password: newPassword,
      });
      setSuccess(`${newName} can now sign in as ${newUsername}.`);
      setNewForm(false);
      setNewUsername('');
      setNewName('');
      setNewEmail('');
      setNewRole('MERCHANDISER');
      setNewManagerId('');
      setNewPassword('');
      load();
    });
  }

  async function updateRole(u: ManagedUser, role: Role) {
    begin();
    try {
      const { ownRightsRemoved } = await api.put<{ ownRightsRemoved: boolean }>(`/users/${u.id}`, { role });
      setSuccess(`${u.name} is now ${ROLE_LABELS[role]}, with the rights of that role.${ownRightsRemoved ? ' The rights set for them alone were removed.' : ''}`);
      load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function updateManager(u: ManagedUser, managerId: number | null) {
    begin();
    try {
      await api.put(`/users/${u.id}`, { managerId });
      load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  // Active managers, with how many active merchandisers each already has (for the "2/3" hint
  // and to grey out a full team).
  const managers = users.filter((u) => u.role === 'SENIOR_MERCHANDISER' && u.active);
  const teamSize = (managerId: number) => users.filter((u) => u.managerId === managerId && u.active).length;

  async function toggleActive(u: ManagedUser) {
    begin();
    try {
      await api.put(`/users/${u.id}`, { active: !u.active });
      setSuccess(u.active ? `${u.name} can no longer sign in.` : `${u.name} can sign in again.`);
      load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  function saveEmail() {
    if (!emailFor) return;
    saving.run(async () => {
      await api.put(`/users/${emailFor.id}`, { email: email.trim() });
      setSuccess(email.trim() ? `Alerts for ${emailFor.name} go to ${email.trim()}.` : `${emailFor.name} sees alerts in the app only.`);
      setEmailFor(null);
      load();
    });
  }

  function doResetPassword() {
    if (!resetFor) return;
    saving.run(async () => {
      await api.post(`/users/${resetFor.id}/reset-password`, { newPassword: resetPassword });
      setSuccess(`Password reset for ${resetFor.username}. Tell them the new one in person.`);
      setResetFor(null);
      setResetPassword('');
    });
  }

  return (
    <>
      <div className="filters">
        <span className="muted">Who can sign in, and in which role. What a role may do is under Rights.</span>
        <span className="gap" />
        <button
          className="btn primary"
          onClick={() => {
            begin();
            setNewForm(true);
          }}
        >
          + Add user
        </button>
      </div>
      {error && <Alert type="error">{error}</Alert>}
      {success && <Alert type="success">{success}</Alert>}

      <div className="panel">
        <table>
          <thead>
            <tr>
              <SortableTh label="Username" sortKey="username" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              <SortableTh label="Name" sortKey="name" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              <SortableTh label="Email ID" sortKey="email" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              <SortableTh label="Role" sortKey="role" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              <th>Reports to</th>
              <SortableTh label="Status" sortKey="active" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
              <th />
            </tr>
          </thead>
          <tbody>
            {sorted.map((u) => (
              <tr key={u.id}>
                <td>{u.username}</td>
                <td>{u.name}</td>
                <td>
                  <span className="muted">{u.email || 'None'}</span>{' '}
                  <button
                    className="link"
                    aria-label={`Change the email ID of ${u.name}`}
                    onClick={() => {
                      begin();
                      setEmail(u.email ?? '');
                      setEmailFor(u);
                    }}
                  >
                    {u.email ? 'Change' : 'Add'}
                  </button>
                </td>
                <td>
                  <select aria-label={`Role of ${u.username}`} value={u.role} onChange={(e) => updateRole(u, e.target.value as Role)} disabled={u.id === me?.id}>
                    {ROLES.map((r) => (
                      <option key={r} value={r}>
                        {ROLE_LABELS[r]}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  {u.role === 'MERCHANDISER' ? (
                    <select
                      aria-label={`Manager of ${u.username}`}
                      value={u.managerId ?? ''}
                      onChange={(e) => updateManager(u, e.target.value === '' ? null : Number(e.target.value))}
                    >
                      <option value="">No manager</option>
                      {managers.map((m) => (
                        <option key={m.id} value={m.id} disabled={m.id !== u.managerId && teamSize(m.id) >= MAX_TEAM_SIZE}>
                          {m.name} ({teamSize(m.id)}/{MAX_TEAM_SIZE})
                        </option>
                      ))}
                    </select>
                  ) : u.role === 'SENIOR_MERCHANDISER' ? (
                    <span className="muted">Team: {teamSize(u.id)}/{MAX_TEAM_SIZE}</span>
                  ) : (
                    <span className="muted">-</span>
                  )}
                </td>
                <td>
                  <span className={`badge ${u.active ? 'approved' : 'rejected'}`}>{u.active ? 'Active' : 'Inactive'}</span>
                </td>
                <td className="right">
                  <button className="btn small" style={{ marginRight: 6 }} onClick={() => {
                      begin();
                      setResetPassword('');
                      setResetFor(u);
                    }}
                  >
                    Reset password
                  </button>
                  <button className="btn small" disabled={u.id === me?.id} onClick={() => (u.active ? setDeactivating(u) : toggleActive(u))}>
                    {u.active ? 'Deactivate' : 'Activate'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {newForm && (
        <Modal title="New user" onClose={() => setNewForm(false)} error={saving.error}>
          <div className="form-grid">
            <Field>
              <label>Username</label>
              <input value={newUsername} onChange={(e) => setNewUsername(e.target.value)} placeholder="e.g. kavitha" autoCapitalize="none" autoComplete="off" />
            </Field>
            <Field>
              <label>Full name</label>
              <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="e.g. Kavitha R" />
            </Field>
            <Field>
              <label>Email ID (optional)</label>
              <input value={newEmail} onChange={(e) => setNewEmail(e.target.value)} type="email" placeholder="For alerts" />
            </Field>
            <Field>
              <label>Role</label>
              <select value={newRole} onChange={(e) => setNewRole(e.target.value as Role)}>
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABELS[r]}
                  </option>
                ))}
              </select>
            </Field>
            {newRole === 'MERCHANDISER' && (
              <Field>
                <label>Reports to (optional)</label>
                <select value={newManagerId} onChange={(e) => setNewManagerId(e.target.value === '' ? '' : Number(e.target.value))}>
                  <option value="">No manager</option>
                  {managers.map((m) => (
                    <option key={m.id} value={m.id} disabled={teamSize(m.id) >= MAX_TEAM_SIZE}>
                      {m.name} ({teamSize(m.id)}/{MAX_TEAM_SIZE})
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <Field>
              <label>Temporary password</label>
              <input type="password" autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="At least 8 characters" />
            </Field>
          </div>
          <div className="modal-actions">
            <button className="btn" onClick={() => setNewForm(false)}>
              Cancel
            </button>
            <button className="btn primary" onClick={createUser} disabled={saving.busy || !newUsername.trim() || !newName.trim() || newPassword.length < 8}>
              Create user
            </button>
          </div>
        </Modal>
      )}

      {resetFor && (
        <Modal title={`Reset password for ${resetFor.username}`} onClose={() => setResetFor(null)} error={saving.error}>
          <div className="form-grid">
            <Field>
              <label>New password</label>
              <input type="password" autoComplete="new-password" value={resetPassword} onChange={(e) => setResetPassword(e.target.value)} placeholder="At least 8 characters" />
            </Field>
          </div>
          <div className="modal-actions">
            <button className="btn" onClick={() => setResetFor(null)}>
              Cancel
            </button>
            <button className="btn primary" onClick={doResetPassword} disabled={saving.busy || resetPassword.length < 8}>
              Reset password
            </button>
          </div>
        </Modal>
      )}

      {emailFor && (
        <Modal title={`Email ID of ${emailFor.name}`} onClose={() => setEmailFor(null)} error={saving.error}>
          <Field>
            <label>Email ID</label>
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && saveEmail()} placeholder="None" autoComplete="off" />
          </Field>
          <p className="hint">Alerts are emailed here. Leave it empty to show them in the app only.</p>
          <div className="modal-actions">
            <button className="btn" onClick={() => setEmailFor(null)}>
              Cancel
            </button>
            <button className="btn primary" onClick={saveEmail} disabled={saving.busy || email.trim() === (emailFor.email ?? '')}>
              Save
            </button>
          </div>
        </Modal>
      )}

      {deactivating && (
        <Modal title={`Deactivate ${deactivating.name}?`} onClose={() => setDeactivating(null)}>
          <p style={{ marginTop: 0 }}>They are signed out at once and can't sign in again until you activate them. Their quotes stay as they are.</p>
          <div className="modal-actions">
            <button className="btn" onClick={() => setDeactivating(null)}>
              Cancel
            </button>
            <button
              className="btn danger"
              onClick={() => {
                toggleActive(deactivating);
                setDeactivating(null);
              }}
            >
              Deactivate
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
