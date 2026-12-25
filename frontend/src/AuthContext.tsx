import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, getToken, REFUSED, SESSION_ENDED, setToken } from './api';
import type { Right, User } from './types';

interface AuthState {
  user: User | null;
  loading: boolean;
  // Set when the server couldn't be reached to check who is signed in - they still are, so offer a
  // retry rather than sending them to the sign-in page every time the server restarts.
  offline: string | null;
  retry: () => void;
  // Why there is no user: the session ran out, they signed out themselves, or they never signed in.
  signedOut: 'ended' | 'self' | null;
  login: (username: string, password: string) => Promise<void>;
  logout: () => void;
  /** Asks the server again who this is and what they may do, so a change of rights shows without signing in again. */
  refresh: () => void;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [offline, setOffline] = useState<string | null>(null);
  const [signedOut, setSignedOut] = useState<AuthState['signedOut']>(null);

  const retry = useCallback(() => {
    setOffline(null);
    if (!getToken()) {
      setLoading(false);
      return;
    }
    setLoading(true);
    api
      .get<User>('/auth/me')
      .then(setUser)
      .catch((e) => {
        if (e instanceof ApiError && (e.status === 401 || e.status === 404)) setToken(null);
        else setOffline(e.message);
      })
      .finally(() => setLoading(false));
  }, []);
  useEffect(retry, [retry]);

  useEffect(() => {
    function onEnded() {
      setUser(null);
      setSignedOut('ended');
    }
    window.addEventListener(SESSION_ENDED, onEnded);
    return () => window.removeEventListener(SESSION_ENDED, onEnded);
  }, []);

  const refresh = useCallback(() => {
    if (!getToken()) return;
    api
      .get<User>('/auth/me')
      // The same object while nothing changed, so an open page isn't redrawn.
      .then((now) => setUser((was) => (was && JSON.stringify(was) !== JSON.stringify({ ...was, ...now }) ? now : was)))
      .catch(() => {}); // still signed in as they were; a session that ended is handled above
  }, []);
  useEffect(() => {
    window.addEventListener(REFUSED, refresh);
    return () => window.removeEventListener(REFUSED, refresh);
  }, [refresh]);

  async function login(username: string, password: string) {
    const res = await api.post<{ token: string; user: User }>('/auth/login', { username, password });
    setToken(res.token);
    setUser(res.user);
  }

  function logout() {
    setToken(null);
    setSignedOut('self');
    setUser(null);
  }

  return <AuthContext.Provider value={{ user, loading, offline, retry, signedOut, login, logout, refresh }}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}

/** What the signed-in person may do: `const can = useCan(); can('products.edit')`. */
export function useCan() {
  const rights = useAuth().user?.rights;
  return useCallback((right: Right) => !!rights && rights[right] !== 'no', [rights]);
}
