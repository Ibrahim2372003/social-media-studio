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
import { btnPrimary, ErrorBox, inputCls, Spinner } from './ui';

interface Session {
  user: { id: string; email: string; name: string | null };
  logout: () => Promise<void>;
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
  return (
    <SessionContext.Provider
      value={{
        user: me.data,
        logout: async () => {
          await api.logout();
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

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
      <form
        onSubmit={submit}
        className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-sm ring-1 ring-slate-200"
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
    </main>
  );
}
