import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Campaign } from '../api';
import { btnGhost, btnPrimary, Empty, ErrorBox, inputCls, Pager, Spinner } from '../ui';

const PAGE_SIZE = 20;

export function Campaigns() {
  const qc = useQueryClient();
  const [page, setPage] = useState(1);
  const campaigns = useQuery({
    queryKey: ['campaigns', { page }],
    queryFn: () => api.listCampaigns({ page, pageSize: PAGE_SIZE }),
  });
  const [name, setName] = useState('');
  const [goal, setGoal] = useState('');

  const create = useMutation({
    mutationFn: () =>
      api.createCampaign({ name: name.trim(), ...(goal.trim() ? { goal: goal.trim() } : {}) }),
    onSuccess: () => {
      setName('');
      setGoal('');
      void qc.invalidateQueries({ queryKey: ['campaigns'] });
    },
  });
  const toggle = useMutation({
    mutationFn: (c: Campaign) =>
      api.updateCampaign(c.id, { status: c.status === 'ACTIVE' ? 'ARCHIVED' : 'ACTIVE' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['campaigns'] }),
  });
  const remove = useMutation({
    mutationFn: (c: Campaign) => api.deleteCampaign(c.id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['campaigns'] });
      void qc.invalidateQueries({ queryKey: ['posts'] });
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (name.trim()) create.mutate();
  }

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-semibold">Campaigns</h1>
      <form
        onSubmit={submit}
        className="grid gap-3 rounded-xl bg-white p-4 ring-1 ring-slate-200 sm:grid-cols-[1fr_1fr_auto]"
      >
        <label className="text-sm">
          Name
          <input
            className={`${inputCls} mt-1`}
            value={name}
            maxLength={120}
            onChange={(e) => setName(e.target.value)}
            dir="auto"
          />
        </label>
        <label className="text-sm">
          Goal (optional)
          <input
            className={`${inputCls} mt-1`}
            value={goal}
            maxLength={500}
            onChange={(e) => setGoal(e.target.value)}
            dir="auto"
          />
        </label>
        <button
          type="submit"
          disabled={!name.trim() || create.isPending}
          className={`${btnPrimary} self-end`}
        >
          {create.isPending ? 'Adding…' : 'Add campaign'}
        </button>
        {create.isError && (
          <div className="sm:col-span-3">
            <ErrorBox error={create.error} />
          </div>
        )}
      </form>

      {campaigns.isPending && <Spinner />}
      {campaigns.isError && (
        <ErrorBox error={campaigns.error} onRetry={() => void campaigns.refetch()} />
      )}
      {campaigns.isSuccess && campaigns.data.items.length === 0 && (
        <Empty
          title="No campaigns yet"
          hint="A campaign groups related posts. Add your first one above."
        />
      )}
      {(toggle.isError || remove.isError) && <ErrorBox error={toggle.error ?? remove.error} />}
      {campaigns.isSuccess && campaigns.data.items.length > 0 && (
        <ul className="divide-y divide-slate-200 rounded-xl bg-white ring-1 ring-slate-200">
          {campaigns.data.items.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-3 p-4">
              <div className="min-w-0 flex-1">
                <p className="font-medium" dir="auto">
                  {c.name}
                  {c.status === 'ARCHIVED' && (
                    <span className="ms-2 rounded-full bg-stone-200 px-2 py-0.5 text-xs text-stone-600">
                      archived
                    </span>
                  )}
                </p>
                {c.goal && (
                  <p className="text-sm text-slate-500" dir="auto">
                    {c.goal}
                  </p>
                )}
              </div>
              <a href={`#/posts?campaign=${c.id}`} className={btnGhost}>
                Posts
              </a>
              <button
                type="button"
                className={btnGhost}
                onClick={() => toggle.mutate(c)}
                disabled={toggle.isPending}
              >
                {c.status === 'ACTIVE' ? 'Archive' : 'Restore'}
              </button>
              <button
                type="button"
                className={btnGhost}
                disabled={remove.isPending}
                onClick={() => {
                  if (window.confirm(`Delete "${c.name}"? Its posts stay, without a campaign.`))
                    remove.mutate(c);
                }}
              >
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
      {campaigns.isSuccess && (
        <Pager page={page} pageSize={PAGE_SIZE} total={campaigns.data.total} onPage={setPage} />
      )}
    </div>
  );
}
