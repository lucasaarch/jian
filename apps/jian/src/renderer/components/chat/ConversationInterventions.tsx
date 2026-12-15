import { useState } from 'react';
import type {
  ConversationControl,
  ConversationControlAction,
} from '../../api/conversation-control';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { InputField } from '../ui/InputField';

type ControlRequest = ConversationControl['requests'][number];
type UpdateControl = (action: ConversationControlAction) => Promise<boolean>;

export function PendingConversationRequests(
  props: Omit<Parameters<typeof ConversationInterventions>[0], 'requestsOnly'>,
) {
  if (!props.control?.requests.length) return null;
  return (
    <div className="mx-auto mb-3 max-h-[35dvh] w-full max-w-3xl shrink-0 overflow-y-auto px-5">
      <p className="sr-only" role="status">
        The agent is waiting for your response.
      </p>
      <ConversationInterventions {...props} requestsOnly />
    </div>
  );
}

export function ConversationInterventions({
  control,
  pending,
  error,
  onUpdate,
  requestsOnly = false,
}: {
  control: ConversationControl | undefined;
  pending: boolean;
  error: Error | null;
  onUpdate: UpdateControl;
  requestsOnly?: boolean;
}) {
  const requests = control?.requests ?? [];
  const steering = requestsOnly ? [] : (control?.steering ?? []);
  if (!requests.length && !steering.length && !error) return null;
  return (
    <section aria-label="Conversation interventions" className="grid gap-2">
      {error ? (
        <p role="alert" className="text-sm text-bad">
          {error.message}
        </p>
      ) : null}
      {requests.map((request) => (
        <ControlRequestCard
          key={request.id}
          request={request}
          worker={control?.workers.find(({ id }) => id === request.workerId)?.brief}
          pending={pending}
          onUpdate={onUpdate}
        />
      ))}
      {steering.map(({ id, text }) => (
        <Card key={id} padding="sm">
          <span className="text-muted">Message queued</span>
          <p className="whitespace-pre-wrap wrap-anywhere">{text}</p>
        </Card>
      ))}
    </section>
  );
}

function ControlRequestCard({
  request,
  worker,
  pending,
  onUpdate,
}: {
  request: ControlRequest;
  worker?: string;
  pending: boolean;
  onUpdate: UpdateControl;
}) {
  const [answer, setAnswer] = useState('');
  const title = request.kind === 'approval' ? 'Approval requested' : 'Question from the agent';
  const sendAnswer = (answer: string) =>
    void onUpdate({ action: 'answer', id: request.id, answer });
  return (
    <Card as="section" aria-label={title} padding="sm" className="grid gap-2">
      <p className="font-medium">{title}</p>
      {worker ? <p className="wrap-anywhere text-sm text-muted">{worker}</p> : null}
      <p className="whitespace-pre-wrap wrap-anywhere">{request.prompt}</p>
      {request.kind === 'approval' ? (
        <div className="flex flex-wrap gap-2">
          <Button
            size="field"
            type="button"
            disabled={pending}
            onClick={() => void onUpdate({ action: 'approve', id: request.id, approved: true })}
          >
            Approve
          </Button>
          <Button
            size="field"
            type="button"
            disabled={pending}
            onClick={() => void onUpdate({ action: 'approve', id: request.id, approved: false })}
          >
            Deny
          </Button>
        </div>
      ) : (
        <>
          {request.options.length ? (
            <div className="flex flex-wrap gap-2">
              {request.options.map((option) => (
                <Button
                  key={option}
                  size="field"
                  type="button"
                  disabled={pending}
                  className="max-w-full whitespace-normal"
                  onClick={() => sendAnswer(option)}
                >
                  {option}
                </Button>
              ))}
            </div>
          ) : null}
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (answer.trim() && !pending) sendAnswer(answer.trim());
            }}
          >
            <div className="min-w-32 flex-1">
              <InputField
                label="Your answer"
                value={answer}
                disabled={pending}
                onChange={(event) => setAnswer(event.target.value)}
              />
            </div>
            <Button size="field" type="submit" disabled={pending || !answer.trim()}>
              Answer
            </Button>
          </form>
        </>
      )}
    </Card>
  );
}
