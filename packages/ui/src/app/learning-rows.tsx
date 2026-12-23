'use client';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { Action } from '../kit';
import type { Message } from '../lib/api';
import { agentItemsPath, agentPath, agentSkillPath } from '../lib/navigation';
import { keys } from '../lib/query/keys';
import { useActions } from '../lib/workspace';
import { useRouter } from '../platform/navigation';
import { LearningReview } from './learning-review';

export function useLearningRows(p: string, session?: string | null) {
  const { api, mutate, busy } = useActions();
  const client = useQueryClient();
  const router = useRouter();
  const reviews = useInfiniteQuery({
    queryKey: ['profile', p, 'learning-reviews', session],
    enabled: Boolean(session && api.learningReviews),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => api.learningReviews(p, pageParam),
    getNextPageParam: (page) => (page.length === 50 ? page.at(-1)?.id : undefined),
    refetchInterval: 15000,
  });
  const pages = reviews.data?.pages.flat() ?? [];
  const byId = new Map(pages.map((r) => [r.id, r]));
  return (message: Message) => {
    if (
      message.role !== 'user' ||
      !message.content.startsWith('[Learning] Review pending experiences') ||
      !message.runId
    )
      return undefined;
    const review = byId.get(message.runId);
    if (!review)
      return (
        <div key={message.id} className="text-xs text-muted">
          {reviews.hasNextPage ? (
            <Action
              tone="quiet"
              disabled={reviews.isFetchingNextPage}
              onClick={() => void reviews.fetchNextPage()}
            >
              Load earlier review details
            </Action>
          ) : reviews.error ? (
            'Could not load review details.'
          ) : (
            'Learning review'
          )}
        </div>
      );
    return (
      <LearningReview
        key={message.id}
        review={review}
        openSession={(id) => router.push(agentPath(p, `sessions/${id}`))}
      >
        {review.memoryConflicts > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-glass-edge px-4 py-3">
            <span>
              {review.memoryConflicts === 1
                ? 'One memory conflict needs your decision.'
                : `${review.memoryConflicts} memory conflicts need your decision.`}
            </span>
            <Action
              size="small"
              tone="outline"
              onClick={() => router.push(`${agentItemsPath(p, 'memories')}?view=review`)}
            >
              Review in Memories
            </Action>
          </div>
        )}
        {review.proposals.map((proposal) => (
          <div className="grid gap-2 border-t border-glass-edge px-4 py-3" key={proposal.id}>
            <p>Archive {proposal.name}?</p>
            <p className="text-xs text-muted">{proposal.reason}</p>
            <div className="flex gap-2">
              {[false, true].map((archive) => (
                <Action
                  key={String(archive)}
                  size="small"
                  tone="outline"
                  disabled={busy}
                  onClick={() =>
                    void mutate(
                      async () => {
                        await api.archiveSkill(p, proposal.name, {
                          archive,
                          expectedVersion: proposal.version,
                          proposal: proposal.id,
                        });
                        await Promise.all([
                          reviews.refetch(),
                          client.invalidateQueries({ queryKey: keys.skills(p) }),
                        ]);
                      },
                      archive ? 'Skill archived.' : 'Skill kept.',
                    )
                  }
                >
                  {archive ? 'Archive' : 'Keep'}
                </Action>
              ))}
            </div>
          </div>
        ))}
        {review.changes.map((change) => (
          <div
            className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-glass-edge px-4 py-3"
            key={`${change.kind}-${change.name}-${change.version}`}
          >
            <div className="min-w-0 flex-1 wrap-anywhere">
              <p className="break-words">
                {change.name} · v{change.version}
              </p>
              <p className="text-xs text-muted">{change.reason}</p>
            </div>
            <Action
              size="small"
              tone="outline"
              onClick={() =>
                router.push(
                  change.kind === 'skill'
                    ? agentSkillPath(p, change.name)
                    : `${agentItemsPath(p, 'memories')}?memory=${encodeURIComponent(change.name)}`,
                )
              }
            >
              {change.kind === 'skill' ? 'View versions' : 'View memory'}
            </Action>
          </div>
        ))}
      </LearningReview>
    );
  };
}
