import { useState, type FormEvent } from 'react';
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
    note: 'Connecting your own Page comes next.',
    connectable: false,
  },
  { platform: 'X', name: 'X', note: 'Not connected yet.', connectable: false },
  { platform: 'FACEBOOK', name: 'Facebook', note: 'Not connected yet.', connectable: false },
  { platform: 'INSTAGRAM', name: 'Instagram', note: 'Not connected yet.', connectable: false },
];

/**
 * Connect and disconnect the accounts a user publishes with. Without an
 * account here, publishing falls back to the studio's shared account, which is
 * capped per day and marked in the post (docs/credentials.md).
 */
export function Connections() {
  const qc = useQueryClient();
  const accounts = useQuery({ queryKey: ['platform-accounts'], queryFn: api.listPlatformAccounts });

  const connected = (platform: Platform): PlatformAccountView | undefined =>
    accounts.data?.find((account) => account.platform === platform);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Connections</h1>
        <p className="mt-1 text-sm text-slate-600">
          Connect your own account for a platform and your posts go out as you. Without one, they
          use the studio&apos;s shared account: up to 5 posts a day, with a short line saying they
          came from the demo.
        </p>
      </div>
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

  return (
    <section className="space-y-3 rounded-xl bg-white p-4 ring-1 ring-slate-200">
      <header className="flex items-start justify-between gap-3">
        <div>
          <h2 className="font-medium">{card.name}</h2>
          <p className="text-sm text-slate-600">{card.note}</p>
        </div>
        <span
          className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${
            account ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'
          }`}
        >
          {account ? 'Connected' : 'Shared account'}
        </span>
      </header>

      {account ? (
        <div className="space-y-2 text-sm">
          <p>
            <span className="font-medium">{account.label ?? 'Account'}</span>
            {account.targetLabel ? (
              <span className="text-slate-600"> in {account.targetLabel}</span>
            ) : null}
          </p>
          <p className="text-slate-500">Posts to {account.targetId ?? 'the connected chat'}.</p>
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
        <TelegramForm onConnected={onChanged} />
      ) : (
        <p className="text-sm text-slate-500">
          Your posts use the shared account until connecting this platform is available.
        </p>
      )}
    </section>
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
