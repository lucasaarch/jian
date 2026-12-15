import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { BookOpen } from 'lucide-react';
import { useId } from 'react';
import { agentSkillsApi } from '../../api/agent-skills';
import type { WorkspaceAgent } from '../../hooks/workspace/useWorkspaceAgents';
import { CatalogGrid } from '../customize/CatalogGrid';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { EmptyState } from '../ui/EmptyState';
import { Page } from '../ui/Page';
import { Switch } from '../ui/Switch';

interface SkillRowProps {
  name: string;
  description: string;
  enabled?: boolean;
  available?: boolean;
  pending?: boolean;
  onChange?: (enabled: boolean) => void;
}

function SkillRow({ name, description, enabled, available, pending, onChange }: SkillRowProps) {
  const id = useId();
  return (
    <Card className="flex min-w-0 items-center gap-3">
      <BookOpen size={18} aria-hidden="true" className="shrink-0 text-muted" />
      <div className="min-w-0 grow">
        <p id={`${id}-label`} className="break-words text-sm font-medium">
          {name}
        </p>
        <p id={`${id}-description`} className="break-words text-sm text-muted">
          {description}
          {available === false ? ' Disabled for the whole workspace.' : ''}
        </p>
      </div>
      {onChange && typeof enabled === 'boolean' ? (
        <Switch
          labelledBy={`${id}-label`}
          describedBy={`${id}-description`}
          checked={enabled}
          disabled={pending}
          onChange={onChange}
        />
      ) : (
        <span className="shrink-0 text-xs text-muted">Built-in</span>
      )}
    </Card>
  );
}

export function AgentSkillsPage({
  agent,
  onManage,
}: {
  agent: WorkspaceAgent;
  onManage: () => void;
}) {
  const key = ['agent-skills', agent.gatewayId, agent.id] as const;
  const queryClient = useQueryClient();
  const list = useInfiniteQuery({
    queryKey: key,
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) =>
      agentSkillsApi.list(agent.gatewayId, agent.id, pageParam, signal),
    getNextPageParam: ({ nextOffset }) => nextOffset ?? undefined,
  });
  const update = useMutation({
    mutationFn: ({ name, enabled }: { name: string; enabled: boolean }) =>
      agentSkillsApi.set(agent.gatewayId, agent.id, name, enabled),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key }),
  });
  const builtins = list.data?.pages[0]?.builtins ?? [];
  const skills = list.data?.pages.flatMap((page) => page.skills) ?? [];

  return (
    <Page
      title="Skills"
      intro={`Choose which workspace skills ${agent.name} can load in a conversation.`}
      actions={
        <Button type="button" size="sm" onClick={onManage}>
          Manage skills
        </Button>
      }
    >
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
      {update.error ? (
        <p role="alert" className="text-sm text-bad-ink">
          {update.error.message}
        </p>
      ) : null}
      {list.isSuccess ? (
        <section className="grid gap-2">
          <h2 className="text-sm font-medium">Workspace skills</h2>
          {!skills.length ? (
            <EmptyState
              placement="section"
              icon={BookOpen}
              title="No workspace skills yet"
              description="Open Manage skills to create or import a skill."
            />
          ) : null}
          <CatalogGrid>
            {skills.map((skill) => (
              <SkillRow
                key={skill.name}
                {...skill}
                pending={update.isPending}
                enabled={
                  update.isPending && update.variables.name === skill.name
                    ? update.variables.enabled
                    : skill.enabled
                }
                onChange={(enabled) => update.mutate({ name: skill.name, enabled })}
              />
            ))}
          </CatalogGrid>
          {list.hasNextPage ? (
            <Button
              type="button"
              disabled={list.isFetchingNextPage}
              onClick={() => void list.fetchNextPage()}
            >
              Load more skills
            </Button>
          ) : null}
        </section>
      ) : null}
      {builtins.length ? (
        <section className="grid gap-2">
          <h2 className="text-sm font-medium">Built-in skills</h2>
          <CatalogGrid>
            {builtins.map((skill) => (
              <SkillRow key={skill.name} {...skill} />
            ))}
          </CatalogGrid>
        </section>
      ) : null}
    </Page>
  );
}
