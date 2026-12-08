import { useEffect, useState } from 'react';
import { AuthGate, useSession, type SessionMode } from './auth';
import { parseRoute } from './lib';
import { onGuestWriteAttempt } from './api';
import { Analytics } from './pages/Analytics';
import { Calendar } from './pages/Calendar';
import { Templates } from './pages/Templates';
import { Campaigns } from './pages/Campaigns';
import { Connections } from './pages/Connections';
import { Guide } from './pages/Guide';
import { Posts } from './pages/Posts';
import { Workspace } from './pages/Workspace';
import { OnboardingTour } from './tour';
import { btnGhost, btnPrimary } from './ui';

const NAV = [
  { href: '#/posts', name: 'posts', label: 'Posts' },
  { href: '#/calendar', name: 'calendar', label: 'Calendar' },
  { href: '#/templates', name: 'templates', label: 'Templates' },
  { href: '#/campaigns', name: 'campaigns', label: 'Campaigns' },
  { href: '#/analytics', name: 'analytics', label: 'Analytics' },
  { href: '#/connections', name: 'connections', label: 'Connections' },
  { href: '#/guide', name: 'guide', label: 'Guide' },
];

function useHashRoute() {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const onChange = () => setHash(window.location.hash);
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return parseRoute(hash);
}

/** The demo / guest notice that sits above the dashboard. */
function ModeBanner({
  mode,
  onExitDemo,
  onSignUp,
}: {
  mode: SessionMode;
  onExitDemo: () => Promise<void>;
  onSignUp: () => Promise<void>;
}) {
  if (mode === 'demo') {
    return (
      <div className="border-b border-indigo-200 bg-indigo-50 text-indigo-900">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-2 text-sm">
          <p>
            <span className="font-semibold">Demo data</span> — a sample workspace. Everything you
            add here is yours alone and disappears when you exit the demo.
          </p>
          <button type="button" className={btnGhost} onClick={() => void onExitDemo()}>
            Exit demo
          </button>
        </div>
      </div>
    );
  }

  if (mode === 'guest') {
    return (
      <div className="border-b border-slate-300 bg-slate-100 text-slate-700">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-2 text-sm">
          <p>
            <span className="font-semibold">Guest mode — read only</span>. You are browsing a sample
            workspace. Create an account to write, schedule and publish.
          </p>
          <button type="button" className={btnGhost} onClick={() => void onSignUp()}>
            Create an account
          </button>
        </div>
      </div>
    );
  }

  return null;
}

/**
 * Answers a refused write in guest mode. The refusal comes from the API (a
 * guest token cannot write, whatever the screen shows), so this is only the
 * human-readable side of it.
 */
function GuestWritePrompt() {
  const { logout } = useSession();
  const [open, setOpen] = useState(false);

  useEffect(() => onGuestWriteAttempt(() => setOpen(true)), []);

  if (!open) return null;

  return (
    <div
      role="alertdialog"
      aria-label="Guest mode is read-only"
      className="fixed inset-x-4 bottom-4 z-50 mx-auto max-w-md rounded-2xl bg-white p-4 shadow-lg ring-1 ring-slate-200"
    >
      <p className="font-medium">Guest mode is read-only</p>
      <p className="mt-1 text-sm text-slate-600">
        Create a free account to write posts, use the assistant and publish. Your guest session stays
        open until you do.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className={btnPrimary} onClick={() => void logout()}>
          Create an account
        </button>
        <button type="button" className={btnGhost} onClick={() => setOpen(false)}>
          Keep browsing
        </button>
      </div>
    </div>
  );
}

function Shell() {
  const { user, mode, logout, exitDemo } = useSession();
  const route = useHashRoute();
  const active =
    route.name === 'workspace' ? 'posts' : route.name === 'home' ? 'posts' : route.name;

  const accountLabel =
    mode === 'demo' ? 'Demo visitor' : mode === 'guest' ? 'Guest' : (user.name ?? user.email);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
          <a href="#/posts" className="font-semibold">
            Social Media Studio
          </a>
          {/* Seven links plus the account block: on a phone they wrap onto
              their own rows instead of pushing the page sideways. */}
          <nav aria-label="Main" className="flex w-full flex-wrap gap-1 text-sm sm:w-auto">
            {NAV.map((item) => (
              <a
                key={item.name}
                href={item.href}
                aria-current={active === item.name ? 'page' : undefined}
                className={`whitespace-nowrap rounded-lg px-3 py-1.5 ${
                  active === item.name
                    ? 'bg-indigo-50 font-medium text-indigo-700'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {item.label}
              </a>
            ))}
          </nav>
          <div className="ms-auto flex items-center gap-3 text-sm text-slate-500">
            <span className="hidden sm:inline">{accountLabel}</span>
            {/* In demo mode the banner's "Exit demo" is the way out, so there
                is one clear control rather than two. */}
            {mode !== 'demo' && (
              <button type="button" className={btnGhost} onClick={() => void logout()}>
                {mode === 'guest' ? 'Sign in' : 'Sign out'}
              </button>
            )}
          </div>
        </div>
      </header>
      <ModeBanner mode={mode} onExitDemo={exitDemo} onSignUp={logout} />
      <main className="mx-auto max-w-6xl px-4 py-6">
        {route.name === 'workspace' && route.id ? (
          <Workspace postId={route.id} />
        ) : route.name === 'campaigns' ? (
          <Campaigns />
        ) : route.name === 'calendar' ? (
          <Calendar />
        ) : route.name === 'templates' ? (
          <Templates />
        ) : route.name === 'analytics' ? (
          <Analytics />
        ) : route.name === 'connections' ? (
          <Connections />
        ) : route.name === 'guide' ? (
          <Guide />
        ) : (
          <Posts />
        )}
      </main>
      <footer className="mx-auto max-w-6xl px-4 pb-10 text-sm text-slate-500">
        <a className="hover:text-slate-700 hover:underline" href="/privacy">
          Privacy
        </a>
      </footer>
      {mode === 'guest' && <GuestWritePrompt />}
      <OnboardingTour />
    </div>
  );
}

export function App() {
  return (
    <AuthGate>
      <Shell />
    </AuthGate>
  );
}
