'use client';
import { useQuery } from '@tanstack/react-query';
import { Brain } from 'lucide-react';
import { useState } from 'react';
import { Action, HoverTip, Overlay, OverlayActions, surfaceCard } from '../../kit';
import { agentItemsPath, agentPath } from '../../lib/navigation';
import { panelApi } from '../../lib/query/client';
import { keys } from '../../lib/query/keys';
import { useRouter } from '../../platform/navigation';

export function RecallAction({ profileId, runId }: { profileId: string; runId: string }) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const query = useQuery({
    queryKey: [...keys.memories(profileId), 'run', runId],
    queryFn: () => panelApi().runMemories(profileId, runId),
    enabled: open,
  });
  return (
    <>
      <HoverTip tip="Memories">
        <button
          type="button"
          className="message-tool"
          aria-label="Memories"
          onClick={() => setOpen(true)}
        >
          <Brain size={14} />
        </button>
      </HoverTip>
      <Overlay open={open} onOpenChange={setOpen} title="Memories in this turn" size="form">
        <div className="grid gap-3 overlay-body text-sm">
          {query.isPending && <p>Loading memories…</p>}
          {query.error && <p role="alert">Could not load memories.</p>}
          {query.data?.length === 0 && <p>These memories are no longer available.</p>}
          {query.data?.map((m) => (
            <article
              className={`${surfaceCard} grid gap-2 p-4 [overflow-wrap:anywhere]`}
              key={m.key + m.version}
            >
              <h3 className="font-medium">
                {m.key} · v{m.version}
              </h3>
              <p>{m.content}</p>
              <p className="text-xs text-muted">{m.reason}</p>
              {m.path.map((link) => (
                <p className="text-xs" key={link.id}>
                  {link.source} → {link.relation.replaceAll('_', ' ')} → {link.target}
                </p>
              ))}
              {m.sources.map((session, index) => (
                <button
                  type="button"
                  key={session}
                  className="text-left text-xs text-muted hover:underline"
                  onClick={() => {
                    setOpen(false);
                    router.push(agentPath(profileId, `sessions/${session}`));
                  }}
                >
                  Source conversation {index + 1} ↗
                </button>
              ))}
              <Action
                size="small"
                onClick={() => {
                  setOpen(false);
                  router.push(
                    `${agentItemsPath(profileId, 'memories')}?memory=${encodeURIComponent(m.key)}`,
                  );
                }}
              >
                Open in graph
              </Action>
            </article>
          ))}
        </div>
        <OverlayActions>
          <Action onClick={() => setOpen(false)}>OK</Action>
        </OverlayActions>
      </Overlay>
    </>
  );
}
