import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Download, Plus } from 'lucide-react';
import { type FormEvent, type ReactNode, useState } from 'react';
import { type SkillAction, workspaceSkillsApi } from '../../api/workspace-skills';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Page } from '../ui/Page';
import { SearchField } from '../ui/SearchField';
import { CatalogGrid } from './CatalogGrid';
import { SkillDetail } from './SkillDetail';

export function SkillsPage({
  gatewayId,
  onImport,
  gatewayPicker,
}: {
  gatewayId: string;
  onImport?: () => void;
  gatewayPicker?: ReactNode;
}) {
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<{ name: string; builtin: boolean }>();
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState('');
  const qc = useQueryClient();
  const listKey = ['workspace-skills', gatewayId] as const;
  const list = useInfiniteQuery({
    queryKey: listKey,
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => workspaceSkillsApi.list(gatewayId, pageParam, signal),
    getNextPageParam: (last) => last.nextOffset ?? undefined,
  });
  const write = useMutation({
    mutationFn: (body: SkillAction) => workspaceSkillsApi.manage(gatewayId, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: listKey }),
  });

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      await write.mutateAsync({ action: 'create', markdown: draft });
      setCreating(false);
    } catch {
      // The form keeps the draft and shows the actionable gateway error.
    }
  }

  if (selected) {
    return (
      <SkillDetail
        gatewayId={gatewayId}
        name={selected.name}
        builtin={selected.builtin}
        onBack={() => setSelected(undefined)}
      />
    );
  }

  const needle = search.toLowerCase().trim();
  const match = ({ name, description }: { name: string; description: string }) =>
    `${name} ${description}`.toLowerCase().includes(needle);
  const groups = [
    {
      label: 'Workspace skills',
      builtin: false,
      items: list.data?.pages.flatMap((p) => p.skills) ?? [],
    },
    { label: 'Built-in skills', builtin: true, items: list.data?.pages[0]?.builtins ?? [] },
  ];
  return (
    <Page
      title="Skills"
      intro="Skills give agents instructions they can load when they need them."
      actions={
        <>
          {onImport ? (
            <Button type="button" size="field" onClick={onImport}>
              <Download size={14} aria-hidden="true" /> Import
            </Button>
          ) : null}
          <Button
            type="button"
            size="field"
            variant="primary"
            onClick={() => {
              write.reset();
              setDraft('---\nname: \ndescription: \n---\n\n');
              setCreating(true);
            }}
          >
            <Plus size={14} aria-hidden="true" /> New skill
          </Button>
        </>
      }
      toolbar={
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-40 flex-1">
            <SearchField label="Search skills" value={search} onChange={setSearch} />
          </div>
          {gatewayPicker}
        </div>
      }
    >
      {creating ? (
        <Card>
          <form onSubmit={save} className="grid gap-3">
            <label className="grid gap-2 text-sm font-medium">
              SKILL.md
              <textarea
                className="min-h-40 rounded-control bg-glass-hover p-3 font-mono text-sm"
                required
                maxLength={16000}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
              />
            </label>
            {write.error ? (
              <p role="alert" className="text-sm text-bad-ink">
                {write.error.message}
              </p>
            ) : null}
            <div className="flex gap-2">
              <Button type="submit" variant="primary" disabled={write.isPending}>
                Save skill
              </Button>
              <Button type="button" disabled={write.isPending} onClick={() => setCreating(false)}>
                Cancel
              </Button>
            </div>
          </form>
        </Card>
      ) : null}
      {list.isPending ? (
        <p role="status" className="text-sm text-muted">
          Loading skills…
        </p>
      ) : null}
      {list.error ? (
        <Card role="alert">
          <p>{list.error.message}</p>
          <Button type="button" onClick={() => void list.refetch()}>
            Retry
          </Button>
        </Card>
      ) : null}
      {list.isSuccess
        ? groups.map(({ label, builtin, items }) => (
            <section key={label} className="grid gap-2">
              <h2 className="text-sm font-medium">{label}</h2>
              <CatalogGrid>
                {items.filter(match).map((skill) => (
                  <Card key={skill.name} padding="none">
                    <button
                      type="button"
                      className="flex h-full w-full min-w-0 items-start gap-3 rounded-control p-3 text-left hover:bg-glass-hover focus-visible:outline-2 focus-visible:outline-accent"
                      onClick={() => setSelected({ name: skill.name, builtin })}
                    >
                      <BookOpen size={18} className="shrink-0 text-muted" aria-hidden="true" />
                      <span className="min-w-0 grow">
                        <span className="block font-medium">{skill.name}</span>
                        <span className="block break-words text-sm text-muted">
                          {skill.description}
                        </span>
                      </span>
                      {!skill.available ? (
                        <span className="shrink-0 text-xs text-muted">Disabled</span>
                      ) : null}
                    </button>
                  </Card>
                ))}
              </CatalogGrid>
              {!items.some(match) ? (
                <p className="text-sm text-muted">
                  {search ? 'No matching skills.' : 'No skills yet.'}
                </p>
              ) : null}
            </section>
          ))
        : null}
      {list.hasNextPage ? (
        <Button
          type="button"
          disabled={list.isFetchingNextPage}
          onClick={() => void list.fetchNextPage()}
        >
          Load more skills
        </Button>
      ) : null}
    </Page>
  );
}
