import type { SkillSummary } from '@jian/protocol';
import { Download, Eye, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { messageOf } from '../../hooks/threadKeys';
import { useSkill, useSkillActions, useSkills } from '../../hooks/useSkills';
import { fromGithub } from '../../lib/skills';
import { ActionMenu } from '../ActionMenu';
import { Button } from '../Button';
import { ConfirmDialog } from '../ConfirmDialog';
import { Page } from '../Page';
import { ImportSkillDialog } from './ImportSkillDialog';
import { Empty, Group, Row, RowTitle, Trouble } from './parts';
import { SkillDialog } from './SkillDialog';

/** The skills there are for agents to use. Which of them uses one is said where the agent is. */
export function SkillsPage({ gatewayUrl }: { gatewayUrl: string }) {
  const { data, error, refetch } = useSkills(gatewayUrl);
  const { create, update, bring, remove } = useSkillActions(gatewayUrl);
  // The skill stays while its dialog leaves, so the words in it do too.
  const [chosen, setChosen] = useState<string | null>(null);
  const [asking, setAsking] = useState<'write' | 'import' | 'remove' | null>(null);
  const read = useSkill(gatewayUrl, chosen);
  const ask = (name: string | null, what: 'write' | 'remove') => {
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
    const source = fromGithub(skill.origin);
    const { name, canManage } = skill;
    return (
      <Row
        key={name}
        title={<RowTitle onOpen={() => ask(name, 'write')}>{name}</RowTitle>}
        note={
          <>
            <p className="line-clamp-2">{skill.description}</p>
            {source ? <p className="text-xs">From {source.repo} on GitHub</p> : null}
          </>
        }
      >
        <div className="-mr-2">
          <ActionMenu
            label={`More about ${name}`}
            actions={[
              canManage
                ? { label: 'Edit', icon: Pencil, onSelect: () => ask(name, 'write') }
                : { label: 'Read', icon: Eye, onSelect: () => ask(name, 'write') },
              ...(canManage && source
                ? [
                    {
                      label: 'Bring in again',
                      icon: RefreshCw,
                      onSelect: () =>
                        bring.mutate(source, {
                          onSuccess: ({ version }) =>
                            toast.success(
                              version === skill.version
                                ? `${name} has not changed.`
                                : `${name} is what it says on GitHub now.`,
                            ),
                        }),
                    },
                  ]
                : []),
              ...(canManage
                ? [
                    {
                      label: 'Delete',
                      icon: Trash2,
                      danger: true,
                      onSelect: () => ask(name, 'remove'),
                    },
                  ]
                : []),
            ]}
          />
        </div>
      </Row>
    );
  };

  return (
    <Page
      title="Skills"
      intro="Instructions an agent reads when a task calls for them. Each agent uses those you choose for it."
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
          <Group title="Yours">{own.map(row)}</Group>
        ) : (
          <Empty>None of your own yet. Write one, or import one from GitHub.</Empty>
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
            // What it says is shown at once: it is somebody else's, and has to be read.
            onSuccess: ({ name }) => ask(name, 'write'),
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
