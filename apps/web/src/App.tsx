import { useEffect, useState } from 'react';
import { AuthGate, useSession } from './auth';
import { parseRoute } from './lib';
import { Analytics } from './pages/Analytics';
import { Calendar } from './pages/Calendar';
import { Templates } from './pages/Templates';
import { Campaigns } from './pages/Campaigns';
import { Connections } from './pages/Connections';
import { Guide } from './pages/Guide';
import { Posts } from './pages/Posts';
import { Workspace } from './pages/Workspace';
import { OnboardingTour } from './tour';
import { btnGhost } from './ui';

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

function Shell() {
  const { user, logout } = useSession();
  const route = useHashRoute();
  const active =
    route.name === 'workspace' ? 'posts' : route.name === 'home' ? 'posts' : route.name;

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
            <span className="hidden sm:inline">{user.name ?? user.email}</span>
            <button type="button" className={btnGhost} onClick={() => void logout()}>
              Sign out
            </button>
          </div>
        </div>
      </header>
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
