import { useState, type FormEvent } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { errorMessage } from '../api';
import logo from '../assets/logo.png';
import { useAuth } from '../AuthContext';
import { Alert } from '../components/Alert';

export function Login() {
  const { user, loading, signedOut, login } = useAuth();
  const from = (useLocation().state as { from?: string } | null)?.from;
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (loading) return null;
  // Back to the page they were on, unless they signed out on purpose - the next person starts at the top.
  if (user) return <Navigate to={signedOut === 'self' ? '/' : (from ?? '/')} replace />;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await login(username.trim(), password);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <div className="login-page">
      <div className="login-towel">
        <div className="name">
          <h1>Terry Towel Costing</h1>
          <p>Yarn to quoted price, for every towel and bathrobe we make.</p>
        </div>
        <div className="dobby" aria-hidden="true" />
        <div className="hem" aria-hidden="true" />
      </div>
      <main className="login-form">
        <img src={logo} alt="Adwaith Lakshmi Industries" />
        <h2>Sign in</h2>
        {error ? <Alert type="error">{error}</Alert> : signedOut === 'ended' && <Alert type="warning">Your session has ended. Sign in again to carry on.</Alert>}
        <form onSubmit={onSubmit}>
          <div className="field">
            <label htmlFor="username">Username</label>
            <input id="username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} autoFocus required />
          </div>
          <div className="field">
            <label htmlFor="password">Password</label>
            <input id="password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
          </div>
          <button className="btn primary" type="submit" disabled={busy}>
            {busy ? 'Signing in...' : 'Sign in'}
          </button>
        </form>
      </main>
    </div>
  );
}
