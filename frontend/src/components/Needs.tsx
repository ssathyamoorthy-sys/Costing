import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useCan } from '../AuthContext';
import type { Right } from '../types';

/** Shows a page only to somebody with one of these rights. The menu and buttons already leave out what a
 * person can't open, so this is for a typed address, an old link, or rights changed while the page is open. */
export function Needs({ any, children }: { any: Right[]; children: ReactNode }) {
  const can = useCan();
  return any.some(can) ? <>{children}</> : <NoAccess />;
}

export function NoAccess() {
  return (
    <div className="panel empty">
      <h2>You don't have access to this page</h2>
      <p>An administrator decides what each person can open. Ask them if you need it.</p>
      <Link to="/" className="btn primary">
        Go to the dashboard
      </Link>
    </div>
  );
}
