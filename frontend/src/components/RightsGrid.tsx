import { Fragment, useEffect, useState } from 'react';
import { api, errorMessage } from '../api';
import { useAction } from '../hooks/useAction';
import { count } from '../lib/format';
import { difference, setRight, withChanges, type Changes, type RightsGridData } from '../lib/rightsGrid';
import { ROLE_LABELS, type Action, type Level, type Right, type Rights, type Role } from '../types';
import { Alert } from './Alert';

const ACTIONS: { key: Action; label: string }[] = [
  { key: 'view', label: 'View' },
  { key: 'add', label: 'Add' },
  { key: 'edit', label: 'Edit' },
  { key: 'delete', label: 'Delete' },
];
const WHOSE: [Level, string][] = [
  ['no', 'None'],
  ['own', 'Own'],
  ['team', 'Own and team'],
  ['all', 'All'],
];

// Everything that was changed on this page and is not saved yet, on top of what the server sent.
interface Draft {
  roles: Partial<Record<Role, Changes>>;
  people: Record<number, Changes>;
}
const NO_DRAFT: Draft = { roles: {}, people: {} };

/** What each role may do, and where somebody differs from their role. Only an Admin gets here. */
export function RightsGrid({ onUnsaved }: { onUnsaved: (unsaved: boolean) => void }) {
  const [data, setData] = useState<RightsGridData | null>(null);
  const [draft, setDraft] = useState<Draft>(NO_DRAFT);
  const [chosen, setChosen] = useState<{ role: Role; person?: number }>({ role: 'MERCHANDISER' });
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const saving = useAction();

  useEffect(() => {
    api
      .get<RightsGridData>('/rights')
      .then(setData)
      .catch((e) => setError(errorMessage(e)));
  }, []);

  // --- Where each role and person stands, with the changes made here ---
  const roleOf = (role: Role) => data!.roles.find((r) => r.role === role)!;
  const roleChanges = (role: Role) => draft.roles[role] ?? difference(roleOf(role).builtIn, roleOf(role).rights);
  const roleRights = (role: Role) => withChanges(roleOf(role).builtIn, roleChanges(role), data!.needs);
  const personOf = (id: number) => data!.people.find((p) => p.id === id)!;
  const ownOnFile = (id: number) => difference(roleOf(personOf(id).role).rights, personOf(id).rights);
  const personRights = (id: number, own = draft.people[id] ?? ownOnFile(id)) => withChanges(roleRights(personOf(id).role), own, data!.needs);
  const hasOwn = (id: number) => Object.keys(difference(roleRights(personOf(id).role), personRights(id))).length > 0;

  const cellsChanged = !data
    ? 0
    : [
        ...(Object.keys(draft.roles) as Role[]).map((role) => difference(roleOf(role).rights, roleRights(role))),
        ...Object.keys(draft.people).map((id) => difference(personRights(Number(id), ownOnFile(Number(id))), personRights(Number(id)))),
      ].reduce((n, d) => n + Object.keys(d).length, 0);
  const unsaved = cellsChanged > 0;

  useEffect(() => onUnsaved(unsaved), [unsaved, onUnsaved]);

  if (error) return <Alert type="error">{error}</Alert>;
  if (!data) return <p className="muted">Loading...</p>;

  // --- Whoever is chosen on the left ---
  const { role, person } = chosen;
  const admin = role === 'ADMIN';
  const startsFrom: Rights | null = admin ? null : person ? roleRights(role) : roleOf(role).builtIn;
  const rights: Rights | null = admin ? null : person ? personRights(person) : roleRights(role);
  const level = (right: Right): Level => (rights ? rights[right] : right === 'quotes.view' ? 'all' : 'yes');
  const marked = (right: Right) => (startsFrom && rights && startsFrom[right] !== rights[right] ? 'marked' : undefined);

  function keep(changes: Changes) {
    setSaved(false);
    saving.setError(null);
    setDraft((d) => (person ? { ...d, people: { ...d.people, [person]: changes } } : { ...d, roles: { ...d.roles, [role]: changes } }));
  }
  const set = (right: Right, to: Level) => keep(setRight(startsFrom!, difference(startsFrom!, rights!), data.needs, right, to));

  function choose(value: { role: Role; person?: number }) {
    setSaved(false);
    setChosen(value);
  }

  function save() {
    setSaved(false);
    saving.run(async () => {
      // All rights of each role and person that was touched: the server keeps only what differs.
      const roles = Object.fromEntries((Object.keys(draft.roles) as Role[]).map((r) => [r, roleRights(r)]));
      const people = Object.fromEntries(Object.keys(draft.people).map((id) => [id, personRights(Number(id))]));
      setData(await api.put<RightsGridData>('/rights', { roles, people }));
      setDraft(NO_DRAFT);
      setSaved(true);
    });
  }

  const roles: Role[] = [...data.roles.map((r) => r.role), 'ADMIN'];
  const name = person ? personOf(person).name : '';
  const withRole = data.people.filter((p) => p.role === role).length;
  const groups = [...new Set(data.modules.map((m) => m.group))];

  return (
    <>
      {saved && <Alert type="success">Rights saved. They apply from now on; an open page follows within half a minute.</Alert>}
      <div className="rights">
        <nav className="panel rights-who" aria-label="Whose rights">
          {roles.map((r) => (
            <Fragment key={r}>
              <button type="button" className="role" aria-pressed={!person && role === r} onClick={() => choose({ role: r })}>
                {ROLE_LABELS[r]}
              </button>
              {data.people
                .filter((p) => p.role === r)
                .map((p) => (
                  <button key={p.id} type="button" className="person" aria-pressed={person === p.id} onClick={() => choose({ role: r, person: p.id })}>
                    {p.name} {hasOwn(p.id) && <span className="own">own rights</span>}
                  </button>
                ))}
            </Fragment>
          ))}
        </nav>
        <select className="rights-pick" aria-label="Whose rights" value={person ?? role} onChange={(e) => choose(roles.includes(e.target.value as Role) ? { role: e.target.value as Role } : { role: personOf(Number(e.target.value)).role, person: Number(e.target.value) })}>
          {roles.map((r) => (
            <optgroup key={r} label={ROLE_LABELS[r]}>
              <option value={r}>{ROLE_LABELS[r]} (the role)</option>
              {data.people
                .filter((p) => p.role === r)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {hasOwn(p.id) ? ' (own rights)' : ''}
                  </option>
                ))}
            </optgroup>
          ))}
        </select>

        <div>
          <div className="panel">
            <div className="panel-head">
              <h3>{person ? `${name}, ${ROLE_LABELS[role]}` : `${ROLE_LABELS[role]}: rights of the role`}</h3>
              {!admin && Object.keys(difference(startsFrom!, rights!)).length > 0 && (
                <button type="button" className="btn small" onClick={() => keep({})}>
                  {person ? "Back to the role's rights" : 'Back to the standard rights'}
                </button>
              )}
            </div>
            <p className="hint" style={{ margin: '0 0 12px' }}>
              {admin
                ? 'An Administrator always has every right, so that nobody can be locked out.'
                : person
                  ? `${name} has the rights of the role ${ROLE_LABELS[role]}. A tick changed here applies to ${name} only.`
                  : `Applies to everyone with this role (${count(withRole, 'person', 'people')}), except where somebody has been given something different.`}
            </p>
            <table className="rights-table">
              <thead>
                <tr>
                  <th>Module</th>
                  {ACTIONS.map((a) => (
                    <th key={a.key} className="tick">
                      {a.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {groups.map((group) => (
                  <Fragment key={group}>
                    <tr className="group">
                      <th colSpan={5} scope="colgroup">
                        {group}
                      </th>
                    </tr>
                    {data.modules
                      .filter((m) => m.group === group)
                      .map((m) => (
                        <tr key={m.key}>
                          <td>
                            {m.label}
                            {m.hint && <div className="hint">{m.hint}</div>}
                          </td>
                          {ACTIONS.map((a) => {
                            const right = `${m.key}.${a.key}` as Right;
                            if (!m.actions.includes(a.key))
                              return (
                                <td key={a.key} className="tick muted">
                                  -
                                </td>
                              );
                            return (
                              <td key={a.key} className="tick">
                                <label className={marked(right)}>
                                  {right === 'quotes.view' ? (
                                    <select aria-label="Quotes: whose they can view" value={level(right)} disabled={admin} onChange={(e) => set(right, e.target.value as Level)}>
                                      {WHOSE.map(([value, label]) => (
                                        <option key={value} value={value}>
                                          {label}
                                        </option>
                                      ))}
                                    </select>
                                  ) : (
                                    <input type="checkbox" aria-label={`${m.label}: ${a.label.toLowerCase()}`} checked={level(right) !== 'no'} disabled={admin} onChange={(e) => set(right, e.target.checked ? 'yes' : 'no')} />
                                  )}
                                </label>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                  </Fragment>
                ))}
                <tr className="group">
                  <th colSpan={5} scope="colgroup">
                    Administration
                  </th>
                </tr>
                <tr>
                  <td>
                    Users and rights
                    <div className="hint">Always for an Administrator only.</div>
                  </td>
                  {ACTIONS.map((a) => (
                    <td key={a.key} className="tick">
                      <label>
                        <input type="checkbox" aria-label={`Users and rights: ${a.label.toLowerCase()}`} checked={admin} disabled readOnly />
                      </label>
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
            <p className="hint" style={{ margin: '12px 0 0' }}>
              {!admin && (
                <>
                  <span className="marked-key">Marked</span> is different from {person ? "the role's rights" : 'the standard rights of this role'}.{' '}
                </>
              )}
              Deleting from a master removes only what was never used; anything in use is hidden, and quotes made with it stay as they are.
            </p>
          </div>

          <div className="panel">
            <h3>Special rights</h3>
            <p className="hint" style={{ marginTop: 0 }}>
              Actions that are not simply view, add, edit or delete.
            </p>
            <div className="special-rights">
              {data.special.map((s) => (
                <label key={s.key} className={marked(s.key)}>
                  <input type="checkbox" checked={level(s.key) !== 'no'} disabled={admin} onChange={(e) => set(s.key, e.target.checked ? 'yes' : 'no')} />
                  <span>
                    {s.label}
                    {s.hint && <small>{s.hint}</small>}
                  </span>
                </label>
              ))}
            </div>
          </div>

          {(unsaved || saving.error) && (
            <div className="save-bar">
              {saving.error ? <span role="alert">{saving.error}</span> : <span>{count(cellsChanged, 'change')}, not saved</span>}
              <span className="tag-row">
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    saving.setError(null);
                    setDraft(NO_DRAFT);
                  }}
                  disabled={saving.busy}
                >
                  Discard
                </button>
                <button type="button" className="btn primary" onClick={save} disabled={saving.busy || !unsaved}>
                  {saving.busy ? 'Saving...' : 'Save rights'}
                </button>
              </span>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
