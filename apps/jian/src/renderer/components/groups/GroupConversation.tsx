import type { SendGroupMessageData } from '@jian/protocol';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { type Group, groupsApi } from '../../api/groups';
import type { WorkspaceAgent } from '../../hooks/workspace/useWorkspaceAgents';
import { groupQuery, groupsKey } from '../../queries/groups';
import { Composer } from '../chat/Composer';
import { Markdown } from '../chat/Markdown';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { DeleteConfirmationDialog } from '../ui/DeleteConfirmationDialog';
import { Page } from '../ui/Page';
import { Select } from '../ui/Select';
import { GroupSettings } from './GroupSettings';

export function GroupConversation({
  gatewayId,
  groupId,
  agents,
  onBack,
}: {
  gatewayId: string;
  groupId: string;
  agents: readonly WorkspaceAgent[];
  onBack: () => void;
}) {
  const client = useQueryClient();
  const [draft, setDraft] = useState('');
  const [responders, setResponders] = useState<string[]>([]);
  const [edit, setEdit] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const sent = useRef<SendGroupMessageData['body'] | undefined>(undefined);
  const queryKey = groupQuery(gatewayId, groupId, false).queryKey;
  const send = useMutation({
    mutationFn: (body: SendGroupMessageData['body']) => groupsApi.send(gatewayId, groupId, body),
    onSuccess: async (data, { text }) => {
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, data);
      setDraft((current) => (current.trim() === text ? '' : current));
      sent.current = undefined;
      void client.invalidateQueries({ queryKey: groupsKey(gatewayId) });
    },
    onError: () => void client.invalidateQueries({ queryKey }),
  });
  const conversation = useQuery(groupQuery(gatewayId, groupId, send.isPending));
  const group = conversation.data?.group;
  const members = agents.filter(({ id }) => group?.agentIds.includes(id));
  const update = useMutation({
    mutationFn: (body: { name: string; agentIds: string[] }) =>
      groupsApi.update(gatewayId, groupId, body),
    onSuccess: (next: Group) => {
      if (conversation.data) client.setQueryData(queryKey, { ...conversation.data, group: next });
      setEdit(false);
      void client.invalidateQueries({ queryKey: groupsKey(gatewayId) });
    },
  });
  const remove = useMutation({
    mutationFn: () => groupsApi.remove(gatewayId, groupId),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: groupsKey(gatewayId) });
      onBack();
    },
  });
  const submit = (text: string) => {
    const membersToAsk = responders.filter((id) => members.some((agent) => agent.id === id));
    const chosen = membersToAsk.length ? membersToAsk : undefined;
    const prior = sent.current;
    const requestId =
      prior?.text === text && JSON.stringify(prior.agentIds) === JSON.stringify(chosen)
        ? prior.requestId
        : crypto.randomUUID();
    const body = { text, requestId, agentIds: chosen };
    sent.current = body;
    send.mutate(body);
  };

  return (
    <Page
      title={group?.name ?? 'Group'}
      outer={{ label: 'Groups', onGo: onBack }}
      byline={members.map(({ name }) => name).join(', ')}
      actions={
        group ? (
          <>
            <Button size="field" type="button" onClick={() => setEdit(true)}>
              Edit group
            </Button>
            <Button
              size="field"
              type="button"
              variant="danger"
              onClick={() => {
                setDeleting(true);
                setConfirmOpen(true);
              }}
            >
              Delete group
            </Button>
          </>
        ) : null
      }
    >
      {conversation.isPending ? <Card role="status">Loading conversation…</Card> : null}
      {conversation.error ? (
        <Card role="alert">
          <p>{conversation.error.message}</p>
          <Button type="button" size="sm" onClick={() => void conversation.refetch()}>
            Try again
          </Button>
        </Card>
      ) : null}
      {group ? (
        <>
          <div role="log" aria-label="Group conversation" className="grid min-w-0 gap-3">
            {conversation.data?.messages.map((message) => {
              const name = message.agentId
                ? (agents.find(({ id }) => id === message.agentId)?.name ?? 'Agent')
                : 'You';
              return (
                <Card key={message.id} padding="sm">
                  <p className="mb-1 text-sm font-medium">{name}</p>
                  {message.status === 'pending' ? <p role="status">Waiting for a reply…</p> : null}
                  {message.status === 'failed' ? (
                    <p role="status" className="text-bad">
                      Reply failed.
                    </p>
                  ) : null}
                  {message.text ? <Markdown text={message.text} /> : null}
                </Card>
              );
            })}
          </div>
          {send.error ? (
            <p role="alert" className="text-sm text-bad">
              {send.error.message}
            </p>
          ) : null}
          <Composer
            agentName={group.name}
            value={draft}
            canSend={members.length > 0}
            working={send.isPending}
            canStop={false}
            onChange={setDraft}
            onSend={submit}
            onStop={() => {}}
          >
            <Select
              label="Responding agents"
              options={members.map(({ id, name }) => ({ value: id, label: name }))}
              value={responders.filter((id) => members.some((agent) => agent.id === id))}
              onChange={setResponders}
              multiple
              side="top"
              disabled={send.isPending}
              placeholder="All agents or @mentions"
              searchLabel="Search group members"
            />
          </Composer>
          {edit ? (
            <GroupSettings
              group={group}
              agents={agents}
              busy={update.isPending}
              error={update.error?.message}
              onSave={(name, agentIds) => update.mutate({ name, agentIds })}
              onClose={() => setEdit(false)}
            />
          ) : null}
          {deleting ? (
            <DeleteConfirmationDialog
              open={confirmOpen}
              onOpenChange={setConfirmOpen}
              onExitComplete={() => setDeleting(false)}
              name={group.name}
              title="Delete group?"
              action="Delete group"
              busy={remove.isPending}
              error={remove.error?.message}
              onConfirm={() => remove.mutate()}
            >
              This permanently deletes the group and its conversation.
            </DeleteConfirmationDialog>
          ) : null}
        </>
      ) : null}
    </Page>
  );
}
