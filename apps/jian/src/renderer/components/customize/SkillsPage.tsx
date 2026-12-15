import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Download, Plus } from 'lucide-react';
import { type FormEvent, type ReactNode, useState } from 'react';
import { type SkillAction, workspaceSkillsApi } from '../../api/workspace-skills';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { EmptyState, NoMatches } from '../ui/EmptyState';
import { Page } from '../ui/Page';
import { SearchField } from '../ui/SearchField';
import { CatalogGrid } from './CatalogGrid';
import { PluginCatalogRow } from './PluginCatalogRow';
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
  ]
    .map((group) => ({ ...group, items: group.items.filter(match) }))
    .filter(({ items }) => items.length > 0);
  return (
    <Page
      title="Skills"
      intro="Skills give agents instructions they can load when they need them."
      toolbar={
        <div className="flex w-full min-w-0 flex-wrap items-center gap-2">
          <div className="min-w-36 flex-1">
            <SearchField label="Search skills" value={search} onChange={setSearch} />
          </div>
          {gatewayPicker}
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
      {groups.map(({ label, builtin, items }) => (
        <section key={label} aria-label={label} className="grid gap-2">
          <h2 className="text-sm font-medium">{label}</h2>
          <CatalogGrid catalog>
            {items.map((skill) => (
              <PluginCatalogRow
                key={skill.name}
                icon={<BookOpen size={20} className="text-muted" aria-hidden="true" />}
                name={skill.name}
                description={skill.description}
                byline={
                  builtin
                    ? 'Read only'
                    : 'version' in skill && skill.version
                      ? `Version ${skill.version}`
                      : 'Workspace skill'
                }
                badge={
                  !skill.available ? (
                    <span className="shrink-0 rounded-full bg-glass-press px-2 text-xs text-muted">
                      Disabled
                    </span>
                  ) : undefined
                }
                onOpen={() => setSelected({ name: skill.name, builtin })}
              />
            ))}
          </CatalogGrid>
        </section>
      ))}
      {list.isSuccess && groups.length === 0 ? (
        needle ? (
          <NoMatches
            searchOnly
            title="No matching skills"
            description={
              list.hasNextPage
                ? 'Load more skills to search beyond the current results.'
                : undefined
            }
            onClear={() => setSearch('')}
          />
        ) : (
          <EmptyState
            placement="page"
            icon={BookOpen}
            title="No skills yet"
            description="Create a skill to give agents reusable instructions."
          />
        )
      ) : null}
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
