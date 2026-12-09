import type { SkillSummary } from '@jian/protocol';
import { Download, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { messageOf } from '../../hooks/threadKeys';
import { usePlugins } from '../../hooks/usePlugins';
import { usePluginSkill, useSkill, useSkillActions, useSkills } from '../../hooks/useSkills';
import {
  officialPluginSkillFromPlace,
  officialPluginSkillPlace,
  pluginSkillFromPlace,
  pluginSkillPlace,
} from '../../lib/places';
import { fromGit } from '../../lib/skills';
import { ActionMenu } from '../ActionMenu';
import { CatalogRow, CatalogRows, CatalogSkeleton } from '../CatalogRows';
import { ConfirmDialog } from '../ConfirmDialog';
import { Page } from '../Page';
import { SearchField } from '../SearchField';
import { Switch } from '../Switch';
import { ImportSkillDialog } from './ImportSkillDialog';
import { Empty, Trouble } from './parts';
import { SkillDetailPage, SkillMark } from './SkillDetailPage';
import { SkillDialog } from './SkillDialog';

/** The skills there are for agents to use. Which of them uses one is said where the agent is. */
export function SkillsPage({
  gatewayUrl,
  skillName,
  onOpenSkill,
}: {
  gatewayUrl: string;
  skillName?: string;
  onOpenSkill: (name: string | null) => void;
}) {
  const { data, error, isPending, refetch } = useSkills(gatewayUrl);
  const { plugins, accounts } = usePlugins(gatewayUrl);
  const { create, update, bring, remove, flip } = useSkillActions(gatewayUrl);
  const [query, setQuery] = useState('');
  // The skill stays while its dialog leaves, so the words in it do too.
  const [chosen, setChosen] = useState<string | null>(null);
  const [asking, setAsking] = useState<'write' | 'import' | 'remove' | null>(null);
  const pluginSkill = pluginSkillFromPlace(skillName);
  const officialPlace = officialPluginSkillFromPlace(skillName);
  const officialPlugin = officialPlace
    ? plugins.data?.items.find(({ id }) => id === officialPlace.pluginId)
    : undefined;
  const officialSkill = officialPlugin?.skills.find(({ name }) => name === officialPlace?.name);
  const read = useSkill(gatewayUrl, pluginSkill || officialPlace ? null : (skillName ?? chosen));
  const plugin = usePluginSkill(gatewayUrl, pluginSkill);
  const detail = pluginSkill ? plugin : read;
  const ask = (name: string | null, what: 'write' | 'remove') => {
    setChosen(name);
    setAsking(what);
  };
  const onOpenChange = (open: boolean) => {
    if (!open) setAsking(null);
  };
  const onSuccess = () => setAsking(null);
  const needle = query.trim().toLowerCase();
  const matches = (...words: string[]) => words.some((text) => text.toLowerCase().includes(needle));
  const shown = (data?.items ?? []).filter(({ name, description }) => matches(name, description));
  const own = shown.filter(({ origin }) => origin.kind !== 'builtin');
  const builtin = shown.filter(({ origin }) => origin.kind === 'builtin');
  type ListedPluginSkill = {
    key: string;
    name: string;
    openLabel: string;
    description: string;
    byline: string;
    place: string;
  };
  const installed = new Map<string, ListedPluginSkill[]>();
  for (const skill of data?.pluginSkills ?? []) {
    if (!matches(skill.name, skill.description, skill.plugin)) continue;
    const group = installed.get(skill.plugin);
    const listed: ListedPluginSkill = {
      key: pluginSkillPlace(skill.installId, skill.name),
      name: skill.name,
      openLabel: `${skill.name} from ${skill.plugin}`,
      description: skill.description || 'No description',
      byline: 'Plugin skill',
      place: pluginSkillPlace(skill.installId, skill.name),
    };
    if (group) group.push(listed);
    else installed.set(skill.plugin, [listed]);
  }
  for (const pluginView of plugins.data?.items ?? []) {
    if (!accounts.data?.some((account) => account.plugin === pluginView.id)) continue;
    for (const skill of pluginView.skills) {
      if (!matches(skill.name, skill.displayName, skill.description, pluginView.name)) continue;
      const group = installed.get(pluginView.name) ?? [];
      group.push({
        key: officialPluginSkillPlace(pluginView.id, skill.name),
        name: skill.displayName,
        openLabel: `${skill.displayName} from ${pluginView.name}`,
        description: skill.description,
        byline: 'Official plugin skill',
        place: officialPluginSkillPlace(pluginView.id, skill.name),
      });
      installed.set(pluginView.name, group);
    }
  }

  const row = (skill: SkillSummary) => {
    const source = fromGit(skill.origin);
    const { name, available } = skill;
    const author = skill.origin.kind === 'builtin' ? 'Jian' : skill.createdBy;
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
      <CatalogRow
        key={name}
        name={name}
        openLabel={name}
        icon={<SkillMark />}
        description={skill.description}
        byline={author ? `Skill · By ${author}` : 'Skill'}
        onOpen={() => onOpenSkill(name)}
        controls={
          skill.origin.kind !== 'builtin' ? (
            <>
              <ActionMenu
                small
                label={`More about ${name}`}
                actions={[
                  { label: 'Edit', icon: Pencil, onSelect: () => ask(name, 'write') },
                  ...(again ? [again] : []),
                  {
                    label: 'Delete',
                    icon: Trash2,
                    danger: true,
                    onSelect: () => ask(name, 'remove'),
                  },
                ]}
              />
              <Switch
                label={name}
                checked={available}
                onChange={(on) => flip.mutate({ name, available: on })}
              />
            </>
          ) : null
        }
      />
    );
  };

  const catalog = (
    <Page
      title="Skills"
      intro="Instructions an agent reads when a task calls for them. Built-in skills are always enabled."
      toolbar={
        <>
          <SearchField label="Search skills" value={query} onChange={setQuery} />
          <ActionMenu
            prominent
            label="New Skill"
            actions={[
              { label: 'Create skill', icon: Plus, onSelect: () => ask(null, 'write') },
              { label: 'Import', icon: Download, onSelect: () => setAsking('import') },
            ]}
          />
        </>
      }
    >
      {error ? <Trouble error={messageOf(error)} onRetry={() => void refetch()} /> : null}
      {isPending ? <CatalogSkeleton label="Loading skills" /> : null}
      {data ? (
        <div className="grid gap-8 animate-[preview-in_180ms_ease-out] motion-reduce:animate-none">
          {own.length > 0 ? <CatalogRows label="Yours">{own.map(row)}</CatalogRows> : null}
          {builtin.length > 0 ? (
            <CatalogRows label="Built in">{builtin.map(row)}</CatalogRows>
          ) : null}
          {Array.from(installed, ([name, skills]) => (
            <CatalogRows key={name} label={name}>
              {skills.map((skill) => (
                <CatalogRow
                  key={skill.key}
                  name={skill.name}
                  openLabel={skill.openLabel}
                  icon={<SkillMark />}
                  description={skill.description}
                  byline={skill.byline}
                  onOpen={() => onOpenSkill(skill.place)}
                />
              ))}
            </CatalogRows>
          ))}
          {shown.length === 0 && installed.size === 0 && !plugins.isPending ? (
            <Empty>{needle ? 'No skill matches.' : 'There are no skills yet.'}</Empty>
          ) : null}
        </div>
      ) : null}
    </Page>
  );

  return (
    <>
      {skillName ? (
        <SkillDetailPage
          key={skillName}
          name={officialSkill?.displayName ?? pluginSkill?.name ?? skillName}
          skill={
            officialPlugin && officialSkill
              ? {
                  plugin: officialPlugin.name,
                  name: officialSkill.name,
                  description: officialSkill.description,
                  instructions: officialSkill.instructions,
                }
              : detail.data
          }
          trouble={
            officialPlace
              ? plugins.error
                ? messageOf(plugins.error)
                : plugins.data && !officialSkill
                  ? 'This plugin skill is no longer available.'
                  : undefined
              : detail.error
                ? messageOf(detail.error)
                : undefined
          }
          onRetry={() => void (officialPlace ? plugins.refetch() : detail.refetch())}
          onEdit={pluginSkill || officialPlace ? undefined : () => ask(skillName, 'write')}
          onBack={() => onOpenSkill(null)}
        />
      ) : (
        catalog
      )}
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
    </>
  );
}
