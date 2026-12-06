import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Platform, type PlatformAccountView } from '../api';
import { btnGhost, btnPrimary, ErrorBox, inputCls, Spinner } from '../ui';

interface PlatformCard {
  platform: Platform;
  name: string;
  /** What connecting does, or why it is not available yet. */
  note: string;
  connectable: boolean;
}

const PLATFORMS: PlatformCard[] = [
  {
    platform: 'TELEGRAM',
    name: 'Telegram',
    note: 'Your own bot posts to your own channel.',
    connectable: true,
  },
  {
    platform: 'LINKEDIN',
    name: 'LinkedIn',
    note: 'Sign in once and your posts go to your own profile. LinkedIn posts only go out from an account you connected yourself.',
    connectable: true,
  },
  { platform: 'X', name: 'X', note: 'Not connected yet.', connectable: false },
  {
    platform: 'FACEBOOK',
    name: 'Facebook',
    note: 'Sign in once and pick the Page your posts go out as.',
    connectable: true,
  },
  { platform: 'INSTAGRAM', name: 'Instagram', note: 'Not connected yet.', connectable: false },
];

/** What the LinkedIn callback reported when it sent the browser back here. */
interface ConnectResult {
  ok: boolean;
  message: string;
}

/**
 * Reads the outcome the API put in the hash after a connect redirect:
 * `#/connections?linkedin=connected`, `?facebook=choose`, or
 * `?<platform>=error&reason=…`.
 */
function readConnectResult(): ConnectResult | null {
  const query = window.location.hash.split('?')[1];
  if (!query) return null;
  const params = new URLSearchParams(query);
  const linkedin = params.get('linkedin');
  const facebook = params.get('facebook');
  const outcome = linkedin ?? facebook;
  const platform = linkedin ? 'LinkedIn' : facebook ? 'Facebook' : null;
  if (!platform || !outcome) return null;
  if (outcome === 'connected') {
    return {
      ok: true,
      message:
        platform === 'LinkedIn'
          ? 'LinkedIn connected. Your posts now go out as you.'
          : 'Facebook connected. Your posts go out as your Page.',
    };
  }
  if (outcome === 'choose') {
    return { ok: true, message: 'Facebook connected. Pick the Page to publish as below.' };
  }
  if (outcome === 'error') {
    return {
      ok: false,
      message: `${platform} was not connected: ${params.get('reason') ?? 'unknown reason'}`,
    };
  }
  return null;
}

/**
 * Connect and disconnect the accounts a user publishes with. Without an
 * account here, publishing falls back to the studio's shared account, which is
 * capped per day and marked in the post (docs/credentials.md).
 */
export function Connections() {
  const qc = useQueryClient();
  const accounts = useQuery({ queryKey: ['platform-accounts'], queryFn: api.listPlatformAccounts });
  const [result, setResult] = useState<ConnectResult | null>(readConnectResult);

  // The outcome belongs to the moment the browser came back: drop it from the
  // address bar so a reload does not repeat it, and refresh the list.
  useEffect(() => {
    if (!result) return;
    window.history.replaceState(null, '', '#/connections');
    void qc.invalidateQueries({ queryKey: ['platform-accounts'] });
  }, [result, qc]);

  const connected = (platform: Platform): PlatformAccountView | undefined =>
    accounts.data?.find((account) => account.platform === platform);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Connections</h1>
        <p className="mt-1 text-sm text-slate-600">
          Connect your own account for a platform and your posts go out as you. Without one, they
          use the studio&apos;s shared account: up to 5 posts a day, with a short line saying they
          came from the demo. LinkedIn is the exception: its posts only go out from an account you
          connected yourself.
        </p>
      </div>
      {result ? (
        <p
          role="status"
          className={`rounded-xl px-3 py-2 text-sm ${
            result.ok
              ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200'
              : 'bg-rose-50 text-rose-800 ring-1 ring-rose-200'
          }`}
        >
          {result.message}
          <button
            type="button"
            className="ms-2 underline underline-offset-2"
            onClick={() => setResult(null)}
          >
            Dismiss
          </button>
        </p>
      ) : null}
      {accounts.isPending ? (
        <Spinner label="Loading connections…" />
      ) : accounts.isError ? (
        <ErrorBox error={accounts.error} onRetry={() => void accounts.refetch()} />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {PLATFORMS.map((card) => (
            <PlatformPanel
              key={card.platform}
              card={card}
              account={connected(card.platform)}
              onChanged={() => void qc.invalidateQueries({ queryKey: ['platform-accounts'] })}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function PlatformPanel({
  card,
  account,
  onChanged,
}: {
  card: PlatformCard;
  account: PlatformAccountView | undefined;
  onChanged: () => void;
}) {
  const disconnect = useMutation({
    mutationFn: () => api.disconnectPlatformAccount(card.platform),
    onSuccess: onChanged,
  });
  const needsReconnect = account !== undefined && account.status !== 'ACTIVE';

  return (
    <section className="space-y-3 rounded-xl bg-white p-4 ring-1 ring-slate-200">
      <header className="flex items-start justify-between gap-3">
        <div>
          <h2 className="font-medium">{card.name}</h2>
          <p className="text-sm text-slate-600">{card.note}</p>
        </div>
        <span
          className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${
            account && !needsReconnect
              ? 'bg-emerald-50 text-emerald-700'
              : needsReconnect
                ? 'bg-amber-50 text-amber-700'
                : 'bg-slate-100 text-slate-600'
          }`}
        >
          {account && !needsReconnect
            ? 'Connected'
            : needsReconnect
              ? 'Reconnect'
              : card.platform === 'LINKEDIN'
                ? 'Needs connection'
                : 'Shared account'}
        </span>
      </header>

      {account ? (
        <div className="space-y-2 text-sm">
          {needsReconnect ? (
            <p className="rounded-lg bg-amber-50 px-2 py-1 text-amber-800">
              This connection stopped working. Reconnect to keep posting as yourself.
            </p>
          ) : null}
          <p>
            <span className="font-medium">{account.label ?? 'Account'}</span>
            {card.platform === 'TELEGRAM' && account.targetLabel ? (
              <span className="text-slate-600"> in {account.targetLabel}</span>
            ) : null}
          </p>
          {card.platform === 'LINKEDIN' ? (
            <p className="text-slate-500">Posts go to your LinkedIn profile as you.</p>
          ) : card.platform === 'FACEBOOK' ? (
            <p className="text-slate-500">
              {account.targetLabel
                ? `Publishes as the Page “${account.targetLabel}”.`
                : 'No Page picked yet.'}
            </p>
          ) : (
            <p className="text-slate-500">Posts to {account.targetId ?? 'the connected chat'}.</p>
          )}
          {card.platform === 'LINKEDIN' && needsReconnect ? (
            <LinkedInConnect label="Reconnect LinkedIn" />
          ) : null}
          {card.platform === 'FACEBOOK' && needsReconnect ? (
            <FacebookConnect label="Reconnect Facebook" />
          ) : null}
          {card.platform === 'FACEBOOK' && !needsReconnect ? (
            <FacebookPagePicker onChanged={onChanged} />
          ) : null}
          {disconnect.isError ? <ErrorBox error={disconnect.error} /> : null}
          <button
            type="button"
            className={btnGhost}
            disabled={disconnect.isPending}
            onClick={() => disconnect.mutate()}
          >
            {disconnect.isPending ? 'Disconnecting…' : 'Disconnect'}
          </button>
        </div>
      ) : card.connectable ? (
        card.platform === 'LINKEDIN' ? (
          <LinkedInConnect label="Connect LinkedIn" />
        ) : card.platform === 'FACEBOOK' ? (
          <FacebookConnect label="Connect Facebook" />
        ) : (
          <TelegramForm onConnected={onChanged} />
        )
      ) : (
        <p className="text-sm text-slate-500">
          Your posts use the shared account until connecting this platform is available.
        </p>
      )}
    </section>
  );
}

/**
 * Starts LinkedIn's own sign-in page. The API mints a consent URL with a
 * signed state, and the callback brings the browser back to this page.
 */
function LinkedInConnect({ label }: { label: string }) {
  const begin = useMutation({
    mutationFn: api.linkedinAuthorizeUrl,
    onSuccess: ({ url }) => {
      window.location.assign(url);
    },
  });

  return (
    <div className="space-y-3 text-sm">
      <ol className="list-decimal space-y-1 ps-5 text-slate-600">
        <li>LinkedIn asks you to sign in and approve posting for this app.</li>
        <li>You come straight back here, connected.</li>
      </ol>
      {begin.isError ? <ErrorBox error={begin.error} /> : null}
      <button
        type="button"
        className={btnPrimary}
        disabled={begin.isPending}
        onClick={() => begin.mutate()}
      >
        {begin.isPending ? 'Opening LinkedIn…' : label}
      </button>
      <p className="text-xs text-slate-500">
        The permission asked for is posting on your behalf. The token is stored encrypted and never
        shown again.
      </p>
    </div>
  );
}

function TelegramForm({ onConnected }: { onConnected: () => void }) {
  const [botToken, setBotToken] = useState('');
  const [chatId, setChatId] = useState('');
  const connect = useMutation({
    mutationFn: () =>
      api.connectTelegramAccount({ botToken: botToken.trim(), chatId: chatId.trim() }),
    onSuccess: () => {
      setBotToken('');
      setChatId('');
      onConnected();
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (botToken.trim() && chatId.trim()) connect.mutate();
  }

  return (
    <form onSubmit={submit} className="space-y-3 text-sm">
      <ol className="list-decimal space-y-1 ps-5 text-slate-600">
        <li>Message @BotFather on Telegram, send /newbot, and copy the token it gives you.</li>
        <li>Add the bot to your channel as an administrator with permission to post.</li>
        <li>Paste the token and the channel handle below.</li>
      </ol>
      <label className="block">
        Bot token
        <input
          className={`${inputCls} mt-1`}
          value={botToken}
          onChange={(e) => setBotToken(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          dir="ltr"
          placeholder="123456:ABC-DEF…"
        />
      </label>
      <label className="block">
        Channel
        <input
          className={`${inputCls} mt-1`}
          value={chatId}
          onChange={(e) => setChatId(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          dir="ltr"
          placeholder="@my_channel"
        />
      </label>
      {connect.isError ? <ErrorBox error={connect.error} /> : null}
      <button
        type="submit"
        className={btnPrimary}
        disabled={connect.isPending || !botToken.trim() || !chatId.trim()}
      >
        {connect.isPending ? 'Checking with Telegram…' : 'Connect'}
      </button>
      <p className="text-xs text-slate-500">
        The token is checked with Telegram, stored encrypted, and never shown again.
      </p>
    </form>
  );
}

/**
 * Starts Facebook's own sign-in dialog. The API mints a consent URL with a
 * signed state; the callback brings the browser back here with the Pages the
 * account administers already read.
 */
function FacebookConnect({ label }: { label: string }) {
  const begin = useMutation({
    mutationFn: api.facebookAuthorizeUrl,
    onSuccess: ({ url }) => {
      window.location.assign(url);
    },
  });

  return (
    <div className="space-y-3 text-sm">
      <ol className="list-decimal space-y-1 ps-5 text-slate-600">
        <li>Facebook asks you to sign in and approve posting for this app.</li>
        <li>You come straight back here and pick the Page your posts go out as.</li>
      </ol>
      {begin.isError ? <ErrorBox error={begin.error} /> : null}
      <button
        type="button"
        className={btnPrimary}
        disabled={begin.isPending}
        onClick={() => begin.mutate()}
      >
        {begin.isPending ? 'Opening Facebook…' : label}
      </button>
      <p className="text-xs text-slate-500">
        The permission asked for is posting as the Pages you administer. The token is stored
        encrypted and never shown again.
      </p>
    </div>
  );
}

/**
 * The Pages this Facebook account administers. Picking one is what makes the
 * Studio publish as that Page rather than to the shared demo account.
 */
function FacebookPagePicker({ onChanged }: { onChanged: () => void }) {
  const pages = useQuery({ queryKey: ['facebook-pages'], queryFn: api.facebookPages });
  const [pageId, setPageId] = useState('');
  const select = useMutation({
    mutationFn: (id: string) => api.selectFacebookPage(id),
    onSuccess: () => {
      onChanged();
      void pages.refetch();
    },
  });

  if (pages.isPending) return <p className="text-sm text-slate-500">Reading your Pages…</p>;
  if (pages.isError) return <ErrorBox error={pages.error} onRetry={() => void pages.refetch()} />;
  const list = pages.data?.pages ?? [];
  if (list.length === 0) {
    return (
      <p className="text-sm text-slate-500">
        This Facebook account administers no Page, so there is nothing to publish as yet.
      </p>
    );
  }
  const current = pageId || pages.data?.selectedPageId || list[0]?.id || '';
  return (
    <div className="space-y-2">
      <label className="block text-sm">
        Page
        <select
          className={`${inputCls} mt-1`}
          value={current}
          onChange={(e) => setPageId(e.target.value)}
        >
          {list.map((page) => (
            <option key={page.id} value={page.id}>
              {page.name}
            </option>
          ))}
        </select>
      </label>
      {select.isError ? <ErrorBox error={select.error} /> : null}
      <button
        type="button"
        className={btnGhost}
        disabled={select.isPending || current === pages.data?.selectedPageId}
        onClick={() => select.mutate(current)}
      >
        {select.isPending ? 'Saving…' : 'Publish as this Page'}
      </button>
    </div>
  );
}
