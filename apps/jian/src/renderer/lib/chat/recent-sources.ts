import type { StreamConversationData } from '@jian/protocol';

export type ChatSources = NonNullable<StreamConversationData['body']['sources']>;
export type SourceChoice = { kind: ChatSources['kind']; value: string };

export function sourceChoices(sources?: ChatSources): SourceChoice[] {
  if (sources?.kind === 'folders')
    return sources.folders.map((value) => ({ kind: 'folders', value }));
  return sources?.repositories.map((value) => ({ kind: 'repositories', value })) ?? [];
}

export function sourceChoiceKey({ kind, value }: SourceChoice) {
  return `${kind}:${kind === 'repositories' ? value.toLowerCase() : value}`;
}

export function latestSourceChoices(choices: readonly SourceChoice[]) {
  const latest = new Map<string, SourceChoice>();
  for (const choice of choices) {
    const key = sourceChoiceKey(choice);
    if (!latest.has(key)) latest.set(key, choice);
    if (latest.size === 10) break;
  }
  return [...latest.values()];
}
