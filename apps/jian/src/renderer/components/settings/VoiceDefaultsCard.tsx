import { type ReactNode, useId } from 'react';
import { Card } from '../ui/Card';
import { Select, type SelectOption } from '../ui/Select';
import { DefaultFieldLabel } from './DefaultFieldLabel';

type Field = {
  options: readonly SelectOption[];
  value: string;
  loading?: boolean;
  disabled?: boolean;
  onChange: (value: string) => void;
};

export function VoiceDefaultsCard({
  account,
  action,
  choices,
  children,
}: {
  account: Field & { label: string; description: string };
  action?: ReactNode;
  choices?: { language: Field; voice: Field; retryVoices?: () => void };
  children?: ReactNode;
}) {
  const id = useId();
  const { label, description, ...accountField } = account;
  return (
    <Card as="section" aria-label={label} className="@container grid gap-4">
      <div className="grid min-w-0 gap-2">
        <DefaultFieldLabel fieldId={id} action={action}>
          {label}
        </DefaultFieldLabel>
        <p className="text-sm text-muted">{description}</p>
        <Select id={id} label={label} look="field" {...accountField} />
      </div>
      {choices ? (
        <div className="grid grid-cols-1 gap-3 @sm:grid-cols-2">
          <div className="grid min-w-0 gap-2">
            <DefaultFieldLabel fieldId={`${id}-language`}>Spoken language</DefaultFieldLabel>
            <Select
              id={`${id}-language`}
              label="Spoken language"
              look="field"
              {...choices.language}
            />
          </div>
          <div className="grid min-w-0 gap-2">
            <DefaultFieldLabel fieldId={`${id}-voice`}>Voice</DefaultFieldLabel>
            <Select id={`${id}-voice`} label="Voice" look="field" {...choices.voice} />
            {choices.retryVoices ? (
              <button
                type="button"
                className="justify-self-start text-sm text-bad underline"
                onClick={choices.retryVoices}
              >
                Could not load voices. Retry
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      {children}
    </Card>
  );
}
