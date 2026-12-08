import {
  createContext,
  useContext,
  useEffect,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, loadTokens, onSessionEnded } from './api';
import { btnGhost, btnPrimary, ErrorBox, inputCls, Spinner } from './ui';

export type SessionMode = 'user' | 'demo' | 'guest';

interface Session {
  user: { id: string; email: string | null; name: string | null };
  /** How this session was started: a real account, a demo, or read-only guest. */
  mode: SessionMode;
  logout: () => Promise<void>;
  exitDemo: () => Promise<void>;
}

const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error('useSession must be used inside <AuthGate>');
  return s;
}

export function AuthGate({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [signedIn, setSignedIn] = useState(() => loadTokens() !== null);

  useEffect(
    () =>
      onSessionEnded(() => {
        queryClient.clear();
        setSignedIn(false);
      }),
    [queryClient],
  );

  const me = useQuery({ queryKey: ['me'], queryFn: api.me, enabled: signedIn, retry: false });

  if (!signedIn) {
    return (
      <AuthScreen
        onDone={() => {
          queryClient.clear();
          setSignedIn(true);
        }}
      />
    );
  }
  if (me.isPending) return <Spinner label="Signing you in…" />;
  if (me.isError) {
    return (
      <div className="mx-auto max-w-md p-6">
        <ErrorBox error={me.error} onRetry={() => void me.refetch()} />
      </div>
    );
  }
  const mode: SessionMode =
    me.data.role === 'DEMO' ? 'demo' : me.data.role === 'GUEST' ? 'guest' : 'user';
  return (
    <SessionContext.Provider
      value={{
        user: me.data,
        mode,
        logout: async () => {
          await api.logout();
          queryClient.clear();
          setSignedIn(false);
        },
        exitDemo: async () => {
          await api.exitDemo();
          queryClient.clear();
          setSignedIn(false);
        },
      }}
    >
      {children}
    </SessionContext.Provider>
  );
}

function AuthScreen({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'login') await api.login(email, password);
      else await api.register(email, password, name.trim() || undefined);
      onDone();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  // Both entry points end in the same place as a login: tokens in storage,
  // then the dashboard loads and reads the mode from /auth/me.
  async function start(entry: 'demo' | 'guest') {
    setBusy(true);
    setError(null);
    try {
      if (entry === 'demo') await api.startDemo();
      else await api.startGuest();
      onDone();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-10">
      <div className="w-full max-w-sm">
        <form
          onSubmit={submit}
          className="w-full rounded-2xl bg-white p-6 shadow-sm ring-1 ring-slate-200"
        >
          <h1 className="text-xl font-semibold">Social Media Studio</h1>
          <p className="mt-1 text-sm text-slate-500">
            {mode === 'login' ? 'Sign in to your workspace.' : 'Create your account.'}
          </p>
          <div className="mt-5 space-y-3">
            {mode === 'register' && (
              <label className="block text-sm">
                Name (optional)
                <input
                  className={`${inputCls} mt-1`}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
            )}
            <label className="block text-sm">
              Email
              <input
                className={`${inputCls} mt-1`}
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
            <label className="block text-sm">
              Password
              <input
                className={`${inputCls} mt-1`}
                type="password"
                required
                minLength={mode === 'register' ? 8 : 1}
                maxLength={72}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              {mode === 'register' && (
                <span className="text-xs text-slate-500">At least 8 characters.</span>
              )}
            </label>
          </div>
          {error !== null && (
            <div className="mt-3">
              <ErrorBox error={error} />
            </div>
          )}
          <button type="submit" disabled={busy} className={`${btnPrimary} mt-5 w-full`}>
            {busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}
          </button>
          <button
            type="button"
            className="mt-3 w-full text-center text-sm text-indigo-700 hover:underline"
            onClick={() => {
              setMode(mode === 'login' ? 'register' : 'login');
              setError(null);
            }}
          >
            {mode === 'login' ? 'New here? Create an account' : 'Have an account? Sign in'}
          </button>
        </form>

        <div className="mt-5 space-y-3">
          <div className="flex items-center gap-3 text-xs uppercase tracking-wide text-slate-400">
            <span className="h-px flex-1 bg-slate-200" />
            or look around first
            <span className="h-px flex-1 bg-slate-200" />
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => void start('demo')}
            className={`${btnGhost} w-full`}
          >
            Try the demo
          </button>
          <p className="text-center text-xs text-slate-500">
            A sample workspace with campaigns and posts already in it. Nothing you do there touches
            a real account.
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => void start('guest')}
            className={`${btnGhost} w-full`}
          >
            Continue as guest
          </button>
          <p className="text-center text-xs text-slate-500">
            Read only. Create an account when you want to write.
          </p>
        </div>
      </div>
    </main>
  );
}
