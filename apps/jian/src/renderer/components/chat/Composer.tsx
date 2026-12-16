import { useQuery } from '@tanstack/react-query';
import { Paperclip } from 'lucide-react';
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { workspaceSkillsApi } from '../../api/workspace-skills';
import type { MessageModelControls } from '../../hooks/chat/useAgentConversation';
import { attachmentAccept, type DraftAttachment } from '../../lib/chat/attachments';
import { effortLabels } from '../../lib/chat/effort';
import { listBreak } from '../../lib/chat/listBreak';
import { type ComposerSuggestion, ComposerSuggestions } from './ComposerSuggestions';
import { ComposerTool } from './ComposerTool';
import { PendingFiles } from './PendingFiles';
import { SendButton } from './SendButton';

export function Composer({
  gatewayId,
  agentId,
  workspaceFolders,
  commandControls,
  canCompact = true,
  agentName,
  focusRequest = 0,
  value,
  canSend,
  working,
  canStop,
  submitWhileWorking = false,
  steering = false,
  onChange,
  onSend,
  onStop,
  files = [],
  sources,
  notice,
  microphone,
  onAttach,
  onRemoveFile,
  children,
}: {
  gatewayId?: string;
  agentId?: string;
  workspaceFolders?: string[];
  commandControls?: Pick<
    MessageModelControls,
    | 'models'
    | 'model'
    | 'efforts'
    | 'reasoningEffort'
    | 'selectModel'
    | 'selectEffort'
    | 'fast'
    | 'setFast'
  >;
  canCompact?: boolean;
  agentName: string;
  focusRequest?: number;
  value: string;
  canSend: boolean;
  working: boolean;
  canStop: boolean;
  submitWhileWorking?: boolean;
  steering?: boolean;
  onChange: (value: string) => void;
  onSend: (text: string, command?: 'compact') => void;
  onStop: () => void;
  files?: DraftAttachment[];
  sources?: ReactNode;
  notice?: string;
  microphone?: ReactNode;
  onAttach?: (files: File[]) => void;
  onRemoveFile?: (id: string) => void;
  children?: ReactNode;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const suggestionsId = useId();
  const [activeSuggestion, setActiveSuggestion] = useState(0);
  const [paletteMode, setPaletteMode] = useState<'models' | 'efforts' | null>(null);
  const [confirmedCommand, setConfirmedCommand] = useState<'compact' | null>(null);
  const [confirmedSkill, setConfirmedSkill] = useState<{ id: string; start: number } | null>(null);
  const [suggestionsSuppressed, setSuggestionsSuppressed] = useState(false);
  const text = value.trim();
  const token = composerToken(value.slice(0, field.current?.selectionStart ?? value.length));
  const skills = useQuery({
    queryKey: ['composer-skills', gatewayId, agentId, workspaceFolders],
    queryFn: ({ signal }) =>
      workspaceSkillsApi.listForComposer(gatewayId ?? '', agentId ?? '', workspaceFolders, signal),
    enabled: Boolean(gatewayId && agentId && token?.trigger === '$' && !suggestionsSuppressed),
    staleTime: 60_000,
  });
  const suggestions = useMemo(() => {
    if (suggestionsSuppressed) return [];
    if (paletteMode === 'models') {
      return (commandControls?.models ?? [])
        .map((model) => ({
          id: `model:${model.key}`,
          title: model.label,
          description: model.accountLabel,
          kind: 'model' as const,
          action: { type: 'select-model' as const, modelKey: model.key },
        }))
        .filter((model) =>
          `${model.title} ${model.description}`.toLowerCase().includes(value.trim().toLowerCase()),
        );
    }
    if (paletteMode === 'efforts') {
      return (commandControls?.efforts ?? [])
        .map((effort) => ({
          id: `effort:${effort}`,
          title: effortLabels[effort],
          description: 'Reasoning effort',
          kind: 'effort' as const,
          action: { type: 'select-effort' as const, effort },
        }))
        .filter((effort) =>
          `${effort.title} ${effort.id}`.toLowerCase().includes(value.trim().toLowerCase()),
        );
    }
    if (token?.trigger === '/' && token.start === 0) {
      const commands: ComposerSuggestion[] = [
        {
          id: '/compact',
          title: 'Compact',
          description: 'Summarize older context and keep recent conversation available.',
          kind: 'command',
          action: { type: 'compact' },
        },
        {
          id: '/model',
          title: 'Model',
          description: 'Choose a model for this conversation.',
          kind: 'command',
          action: { type: 'choose-models' },
        },
        {
          id: '/effort',
          title: 'Effort',
          description: 'Set the reasoning effort.',
          kind: 'command',
          action: { type: 'choose-efforts' },
        },
        {
          id: '/fast',
          title: 'Fast mode',
          description: 'Toggle Fast mode for this model.',
          kind: 'command',
          action: { type: 'toggle-fast' },
        },
      ];
      return commands
        .filter((item) => item.action.type !== 'compact' || canCompact)
        .filter((item) => item.id.slice(1).startsWith((token.query ?? '').toLowerCase()))
        .filter((item) => {
          if (item.action.type === 'choose-models') return Boolean(commandControls?.models.length);
          if (item.action.type === 'choose-efforts')
            return Boolean(commandControls?.efforts.length);
          if (item.action.type === 'toggle-fast') return Boolean(commandControls?.model?.fast);
          return true;
        });
    }
    if (token?.trigger !== '$') return [];
    const available = [
      ...(skills.data?.builtins ?? []),
      ...(skills.data?.skills ?? []).filter((skill) => skill.available && skill.enabled),
      ...(skills.data?.repositorySkills ?? []),
    ];
    const needle = (token.query ?? '').toLowerCase();
    const unique = new Map<string, (typeof available)[number]>();
    for (const skill of available) {
      if (!unique.has(skill.name)) unique.set(skill.name, skill);
    }
    return [...unique.values()]
      .filter((skill) => `${skill.name} ${skill.description}`.toLowerCase().includes(needle))
      .map((skill) => ({
        id: `$${skill.name}`,
        title: skill.name,
        description: skill.description,
        kind: 'skill' as const,
        action: { type: 'select-skill' as const },
      }));
  }, [canCompact, commandControls, paletteMode, skills.data, suggestionsSuppressed, token, value]);
  const suggestionNotice =
    token?.trigger !== '$' || suggestionsSuppressed
      ? undefined
      : skills.isLoading
        ? 'Loading skills...'
        : skills.isError
          ? 'Could not load skills. Check the gateway connection and try again.'
          : skills.data?.repositorySkillsTruncated
            ? 'Workspace skill search reached its limit. Select a narrower folder to find more.'
            : skills.data && suggestions.length === 0
              ? 'No matching skills.'
              : undefined;
  const stops = working && canStop && !text;
  const compactAttachmentNotice =
    confirmedCommand === 'compact' && files.length
      ? 'Remove attachments before compacting this conversation.'
      : undefined;
  const compactToken =
    confirmedCommand === 'compact' && value.startsWith('/compact')
      ? { id: '/compact', start: 0 }
      : null;
  const selectedSkillToken =
    confirmedSkill && isConfirmedComposerToken(value, confirmedSkill) ? confirmedSkill : null;
  const highlightedToken = compactToken ?? selectedSkillToken;
  const canSubmit =
    canSend &&
    (working
      ? submitWhileWorking && Boolean(text) && confirmedCommand !== 'compact'
      : Boolean(text || files.length) && !compactAttachmentNotice);

  useEffect(() => {
    if (focusRequest || window.matchMedia('(pointer: fine)').matches) {
      field.current?.focus({ preventScroll: true });
    }
  }, [focusRequest]);

  function send() {
    if (!canSubmit) return;
    if (confirmedCommand === 'compact' && text.startsWith('/compact')) {
      onSend(text, 'compact');
      setConfirmedCommand(null);
      setConfirmedSkill(null);
      return;
    }
    onSend(text);
    setConfirmedCommand(null);
    setConfirmedSkill(null);
  }

  function clearComposer() {
    onChange('');
    setConfirmedCommand(null);
    setConfirmedSkill(null);
    setSuggestionsSuppressed(false);
    setPaletteMode(null);
    setActiveSuggestion(0);
  }

  function chooseSuggestion(item: ComposerSuggestion) {
    switch (item.action.type) {
      case 'compact':
        completeCommand(item);
        return;
      case 'choose-models':
        clearComposer();
        setPaletteMode('models');
        return;
      case 'choose-efforts':
        clearComposer();
        setPaletteMode('efforts');
        return;
      case 'toggle-fast':
        commandControls?.setFast(!commandControls.fast);
        clearComposer();
        return;
      case 'select-model':
        commandControls?.selectModel(item.action.modelKey);
        clearComposer();
        return;
      case 'select-effort':
        commandControls?.selectEffort(item.action.effort);
        clearComposer();
        return;
      case 'select-skill':
        completeSkill(item);
        return;
    }
  }

  function highlightSuggestion(index: number) {
    setActiveSuggestion(index);
    field.current?.focus({ preventScroll: true });
  }

  function completeSkill(item: ComposerSuggestion) {
    if (!token) return;
    const replacement = `${item.id} `;
    const cursor = field.current?.selectionStart ?? value.length;
    const next = `${value.slice(0, token.start)}${replacement}${value.slice(cursor)}`;
    onChange(next);
    setConfirmedCommand(null);
    setConfirmedSkill({ id: item.id, start: token.start });
    setSuggestionsSuppressed(true);
    setActiveSuggestion(0);
    requestAnimationFrame(() => {
      const caret = token.start + replacement.length;
      field.current?.focus({ preventScroll: true });
      field.current?.setSelectionRange(caret, caret);
    });
  }

  function completeCommand(item: ComposerSuggestion) {
    if (!token) return;
    const cursor = field.current?.selectionStart ?? value.length;
    const next = `${value.slice(0, token.start)}${item.id} ${value.slice(cursor)}`;
    setConfirmedCommand('compact');
    setConfirmedSkill(null);
    setSuggestionsSuppressed(true);
    setPaletteMode(null);
    onChange(next);
    requestAnimationFrame(() => {
      field.current?.focus({ preventScroll: true });
      field.current?.setSelectionRange(next.length, next.length);
    });
  }

  const form = (
    <form
      className="relative grid min-w-0 grid-cols-1 gap-2 rounded-composer border border-glass-edge bg-floating p-3 shadow-composer transition-colors focus-within:border-ink/18"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <ComposerSuggestions
        id={suggestionsId}
        items={suggestions}
        activeIndex={activeSuggestion}
        notice={suggestionNotice}
        onHighlight={highlightSuggestion}
        onSelect={chooseSuggestion}
      />
      {onRemoveFile ? (
        <PendingFiles files={files} onRemove={onRemoveFile} disabled={working} />
      ) : null}
      {notice || compactAttachmentNotice ? (
        <p role="status" className="px-2 text-xs text-muted">
          {notice ?? compactAttachmentNotice}
        </p>
      ) : null}
      {highlightedToken ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 overflow-hidden whitespace-pre-wrap break-words px-5 pt-[18px] text-[15px] leading-relaxed"
        >
          <span>{value.slice(0, highlightedToken.start)}</span>
          <span className="text-info">{highlightedToken.id}</span>
          <span>{value.slice(highlightedToken.start + highlightedToken.id.length)}</span>
        </div>
      ) : null}
      <textarea
        ref={field}
        rows={1}
        aria-label={`Message ${agentName}`}
        placeholder={
          paletteMode === 'models'
            ? 'Search models'
            : paletteMode === 'efforts'
              ? 'Search effort'
              : `Message ${agentName}`
        }
        value={value}
        aria-autocomplete="list"
        aria-controls={suggestions.length || suggestionNotice ? suggestionsId : undefined}
        onChange={(event) => {
          const next = event.target.value;
          if (!next.startsWith('/compact ')) setConfirmedCommand(null);
          if (confirmedSkill && !isConfirmedComposerToken(next, confirmedSkill))
            setConfirmedSkill(null);
          if (next !== value) setSuggestionsSuppressed(false);
          if (paletteMode) setActiveSuggestion(0);
          onChange(next);
        }}
        onPaste={(event) => {
          const pasted = [...event.clipboardData.files];
          if (!onAttach || !pasted.length) return;
          event.preventDefault();
          if (!working) onAttach(pasted);
        }}
        onKeyDown={(event) => {
          if (
            suggestions.length &&
            event.key === 'Tab' &&
            !event.shiftKey &&
            (paletteMode || token?.trigger === '/' || token?.trigger === '$')
          ) {
            const selected = suggestions[activeSuggestion] ?? suggestions[0];
            if (selected) {
              event.preventDefault();
              chooseSuggestion(selected);
              return;
            }
          }
          if (suggestions.length && event.key === 'ArrowDown') {
            event.preventDefault();
            setActiveSuggestion((index) => (index + 1) % suggestions.length);
            return;
          }
          if (suggestions.length && event.key === 'ArrowUp') {
            event.preventDefault();
            setActiveSuggestion((index) => (index + suggestions.length - 1) % suggestions.length);
            return;
          }
          if (event.key === 'Escape' && (suggestions.length > 0 || paletteMode || token)) {
            event.preventDefault();
            if (paletteMode) {
              clearComposer();
              return;
            }
            onChange(
              token
                ? `${value.slice(0, token.start)}${value.slice(field.current?.selectionStart ?? value.length)}`
                : value,
            );
            return;
          }
          if (
            paletteMode &&
            event.key === 'Enter' &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            return;
          }
          if (
            suggestions.length &&
            event.key === 'Enter' &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing
          ) {
            if (token?.trigger === '$') {
              const selected = suggestions[activeSuggestion] ?? suggestions[0];
              if (!selected) return;
              event.preventDefault();
              chooseSuggestion(selected);
              return;
            }
            if (paletteMode) {
              event.preventDefault();
              return;
            }
          }
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
          if (event.shiftKey) {
            const box = event.currentTarget;
            const next = listBreak(value, box.selectionStart, box.selectionEnd);
            if (!next) return;
            event.preventDefault();
            onChange(next.text);
            requestAnimationFrame(() => box.setSelectionRange(next.caret, next.caret));
            return;
          }
          if (window.matchMedia('(pointer: coarse)').matches) return;
          event.preventDefault();
          send();
        }}
        className={`field-sizing-content max-h-48 min-h-10 w-full resize-none rounded-control bg-transparent px-2 py-1.5 text-[15px] leading-relaxed outline-none placeholder:text-muted ${highlightedToken ? 'text-transparent caret-ink selection:bg-accent/25' : ''}`}
      />
      <div className="flex min-h-9 min-w-0 items-center justify-end gap-2">
        {onAttach ? (
          <>
            <ComposerTool
              icon={Paperclip}
              label="Attach files"
              disabled={working}
              onClick={() => picker.current?.click()}
            />
            <input
              ref={picker}
              type="file"
              accept={attachmentAccept}
              multiple
              hidden
              aria-label="Files to attach"
              onChange={(event) => {
                onAttach([...(event.currentTarget.files ?? [])]);
                event.currentTarget.value = '';
              }}
            />
          </>
        ) : null}
        {microphone}
        <span className="min-w-0 flex-1" />
        {children}
        <SendButton
          agentName={agentName}
          stops={stops}
          steering={steering}
          disabled={!stops && !canSubmit}
          onStop={stops ? onStop : undefined}
        />
      </div>
    </form>
  );
  return (
    <div className="relative min-w-0">
      {sources ? (
        <div className="mx-3 -mb-2 flex min-w-0 items-center rounded-t-composer border border-b-0 border-glass-edge bg-surface px-2 pt-1 pb-3">
          {sources}
        </div>
      ) : null}
      {form}
    </div>
  );
}

function composerToken(beforeCursor: string) {
  const match = /(?:^|\s)([/$])([\w-]*)$/.exec(beforeCursor);
  if (!match) return null;
  const trigger = match[1];
  if (!trigger) return null;
  return {
    trigger: trigger as '/' | '$',
    query: match[2] ?? '',
    start: beforeCursor.length - match[0].length + match[0].indexOf(trigger),
  };
}

function isConfirmedComposerToken(value: string, token: { id: string; start: number }) {
  const end = token.start + token.id.length;
  const followingCharacter = value[end];
  return (
    value.slice(token.start, end) === token.id &&
    (!followingCharacter || /\s/.test(followingCharacter))
  );
}
