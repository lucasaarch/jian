import type { SkillSummary } from '@jian/protocol';
import { Download, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { messageOf } from '../../hooks/threadKeys';
import { useSkill, useSkillActions, useSkills } from '../../hooks/useSkills';
import { fromGit } from '../../lib/skills';
import { Button } from '../Button';
import { ConfirmDialog } from '../ConfirmDialog';
import { Page } from '../Page';
import { ImportSkillDialog } from './ImportSkillDialog';
import { Empty, Group, Trouble } from './parts';
import { SkillDialog } from './SkillDialog';
import { SkillReader } from './SkillReader';
import { SkillRow } from './SkillRow';

/** The skills there are for agents to use. Which of them uses one is said where the agent is. */
export function SkillsPage({ gatewayUrl }: { gatewayUrl: string }) {
  const { data, error, refetch } = useSkills(gatewayUrl);
  const { create, update, bring, remove, flip } = useSkillActions(gatewayUrl);
  // The skill stays while its dialog leaves, so the words in it do too.
  const [chosen, setChosen] = useState<string | null>(null);
  const [asking, setAsking] = useState<'read' | 'write' | 'import' | 'remove' | null>(null);
  const read = useSkill(gatewayUrl, chosen);
  const ask = (name: string | null, what: 'read' | 'write' | 'remove') => {
    setChosen(name);
    setAsking(what);
  };
  const onOpenChange = (open: boolean) => {
    if (!open) setAsking(null);
  };
  const onSuccess = () => setAsking(null);
  const own = data?.items.filter(({ origin }) => origin.kind !== 'builtin') ?? [];
  const builtin = data?.items.filter(({ origin }) => origin.kind === 'builtin') ?? [];

  const row = (skill: SkillSummary) => {
    const source = fromGit(skill.origin);
    const { name, available } = skill;
    const again = source && {
      label: 'Bring in again',
      icon: RefreshCw,
      onSelect: () =>
        bring.mutate(source, {
          onSuccess: ({ version }) =>
            toast.success(
              version === skill.version
                ? `${name} has not changed.`
                : `${name} is what its repository says now.`,
            ),
        }),
    };
    return (
      <SkillRow
        key={name}
        name={name}
        on={available}
        actions={
          skill.origin.kind !== 'builtin'
            ? [
                { label: 'Edit', icon: Pencil, onSelect: () => ask(name, 'write') },
                ...(again ? [again] : []),
                {
                  label: 'Delete',
                  icon: Trash2,
                  danger: true,
                  onSelect: () => ask(name, 'remove'),
                },
              ]
            : []
        }
        onRead={() => ask(name, 'read')}
        onSwitch={(on) => flip.mutate({ name, available: on })}
      />
    );
  };

  return (
    <Page
      title="Skills"
      intro="Instructions an agent reads when a task calls for them. One that is off here is off for every agent."
      actions={
        <>
          <Button type="button" size="sm" onClick={() => setAsking('import')}>
            <Download size={14} aria-hidden="true" /> Import
          </Button>
          <Button type="button" size="sm" onClick={() => ask(null, 'write')}>
            <Plus size={14} aria-hidden="true" /> New skill
          </Button>
        </>
      }
    >
      {error ? <Trouble error={messageOf(error)} onRetry={() => void refetch()} /> : null}
      {data ? (
        own.length > 0 ? (
          <Group title="Yours" note="Each agent uses those you choose for it.">
            {own.map(row)}
          </Group>
        ) : (
          <Empty>None of your own yet. Write one, or import one from a git repository.</Empty>
        )
      ) : null}
      {builtin.length > 0 ? (
        <Group
          title="Built in"
          note="They come with Jian, and every agent uses them until it is told not to."
        >
          {builtin.map(row)}
        </Group>
      ) : null}
      <SkillReader
        open={asking === 'read'}
        skill={read.data}
        trouble={read.error ? messageOf(read.error) : undefined}
        onEdit={() => setAsking('write')}
        onOpenChange={onOpenChange}
      />
      <SkillDialog
        open={asking === 'write'}
        skill={chosen === null ? null : read.data}
        trouble={read.error ? messageOf(read.error) : undefined}
        busy={create.isPending || update.isPending}
        onCreate={(markdown) => create.mutate(markdown, { onSuccess })}
        onUpdate={(change) => update.mutate(change, { onSuccess })}
        onOpenChange={onOpenChange}
      />
      <ImportSkillDialog
        open={asking === 'import'}
        busy={bring.isPending}
        onImport={(source) =>
          bring.mutate(source, {
            onSuccess: ({ name }) => {
              setAsking(null);
              toast.success(`${name} was imported.`);
            },
          })
        }
        onOpenChange={onOpenChange}
      />
      <ConfirmDialog
        open={asking === 'remove'}
        title={`Delete ${chosen ?? ''}?`}
        text="No agent has it any more. It cannot be undone."
        action="Delete"
        busy={remove.isPending}
        onOpenChange={onOpenChange}
        onConfirm={() => {
          if (chosen) remove.mutate(chosen, { onSuccess });
        }}
      />
    </Page>
  );
}
