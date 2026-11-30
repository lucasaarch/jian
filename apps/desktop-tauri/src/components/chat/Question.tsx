import { ArrowLeft, Check } from 'lucide-react';
import { type FormEvent, type KeyboardEvent, useId, useRef, useState } from 'react';
import { type Answer, type Question as Asked, answersIn, answerText } from '../../lib/questions';
import { Button } from '../Button';

const answersOf = ({ picked, other }: Answer) => [
  ...picked,
  ...(other?.trim() ? [other.trim()] : []),
];

/** What an agent asks, one question at a time. Answered, it stays as it was, and only shows. */
export function Question({
  questions,
  answer,
  onAnswer,
}: {
  questions: Asked[];
  /** The person's message that answers it; null while it waits for them. */
  answer: string | null;
  onAnswer: (text: string) => void;
}) {
  const [at, setAt] = useState(0);
  const [drafts, setDrafts] = useState<Answer[]>(() =>
    questions.map(() => ({ picked: [], other: null })),
  );
  const over = answer !== null;
  const asked = questions[at];
  const draft = (over ? answersIn(questions, answer) : drafts)[at];
  if (!asked || !draft) return null;

  const last = at === questions.length - 1;
  const ready = answersOf(draft).length > 0;
  const change = (next: Answer) =>
    setDrafts((all) => all.map((item, index) => (index === at ? next : item)));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!last && (over || ready)) setAt(at + 1);
    else if (!over && ready) onAnswer(answerText(questions, drafts.map(answersOf)));
  };

  return (
    <form
      aria-label="Question"
      onSubmit={submit}
      className="grid min-w-0 grid-cols-1 gap-4 rounded-3xl border border-glass-edge bg-surface p-4 shadow-glass"
    >
      <Choices key={at} asked={asked} draft={draft} over={over} onChange={change} />
      <div className="flex items-center gap-2">
        {questions.length > 1 ? (
          <p className="pl-1 text-xs text-muted tabular-nums">
            {at + 1} of {questions.length}
          </p>
        ) : null}
        <span className="flex-1" />
        {at > 0 ? (
          <Button type="button" size="sm" variant="ghost" onClick={() => setAt(at - 1)}>
            <ArrowLeft size={13} aria-hidden="true" /> Back
          </Button>
        ) : null}
        {over && last ? (
          // As tall as the button it stands for.
          <p className="flex h-9 items-center gap-1.5 px-1 text-xs text-muted">
            <Check size={13} aria-hidden="true" /> Answered
          </p>
        ) : (
          <Button type="submit" size="sm" variant="primary" disabled={!over && !ready}>
            {last ? 'Answer' : 'Next'}
          </Button>
        )}
      </div>
    </form>
  );
}

const option =
  'relative flex min-w-0 cursor-pointer items-start gap-3 rounded-2xl px-3 py-2.5 transition-colors select-none hover:bg-glass-hover has-disabled:cursor-default has-disabled:not-has-checked:bg-transparent has-checked:bg-glass-press has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-accent';
const mark =
  'mt-0.5 grid size-5 shrink-0 place-items-center border text-[11px] tabular-nums transition-colors';

function Choices({
  asked,
  draft,
  over,
  onChange,
}: {
  asked: Asked;
  draft: Answer;
  over: boolean;
  onChange: (draft: Answer) => void;
}) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const { multiple, options } = asked;
  const type = multiple ? 'checkbox' : 'radio';
  const shape = multiple ? 'rounded-md' : 'rounded-full';
  const { picked, other } = draft;

  const pick = (label: string) => {
    if (!multiple) return onChange({ picked: [label], other: null });
    const rest = picked.filter((item) => item !== label);
    onChange({ picked: rest.length < picked.length ? rest : [...picked, label], other });
  };
  const write = (on: boolean) => {
    onChange({ picked: multiple ? picked : [], other: on ? (other ?? '') : null });
    if (on) requestAnimationFrame(() => field.current?.focus());
  };
  // The numbers in front of the options are keys, but not while something is being written.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.target === field.current || event.metaKey || event.ctrlKey || event.altKey) return;
    const label = options[Number(event.key) - 1]?.label;
    if (label) pick(label);
    else if (event.key === String(options.length + 1)) write(other === null);
    else return;
    event.preventDefault();
  };

  return (
    <fieldset
      disabled={over}
      className="m-0 grid min-w-0 grid-cols-1 gap-1 border-0 p-0"
      onKeyDown={onKeyDown}
    >
      <legend className="mb-2 px-1 text-[15px] leading-relaxed font-medium [overflow-wrap:anywhere]">
        {asked.question}
      </legend>
      {multiple ? (
        <p className="-mt-1 mb-1 px-1 text-xs text-muted">Pick as many as you want.</p>
      ) : null}
      {options.map(({ label, detail }, index) => (
        <label key={label} className={option}>
          <input
            type={type}
            name={id}
            className="peer sr-only"
            checked={picked.includes(label)}
            onChange={() => pick(label)}
            aria-describedby={detail ? `${id}-${index}` : undefined}
            aria-label={label}
          />
          <Mark on={picked.includes(label)} shape={shape} number={index + 1} />
          <span className="grid min-w-0 flex-1 grid-cols-1 text-sm leading-relaxed [overflow-wrap:anywhere]">
            {label}
            {detail ? (
              <span id={`${id}-${index}`} className="text-[13px] text-muted">
                {detail}
              </span>
            ) : null}
          </span>
        </label>
      ))}
      <label className={option}>
        <input
          type={type}
          name={id}
          className="peer sr-only"
          checked={other !== null}
          onChange={(event) => write(event.target.checked)}
          aria-label="Something else"
        />
        <Mark on={other !== null} shape={shape} number={options.length + 1} />
        {other === null ? (
          <span className="text-sm leading-relaxed text-muted">Something else…</span>
        ) : (
          <input
            ref={field}
            aria-label="Your answer"
            placeholder="Write your answer"
            value={other}
            maxLength={2000}
            onChange={(event) =>
              onChange({ picked: multiple ? picked : [], other: event.target.value })
            }
            className="min-w-0 flex-1 bg-transparent text-sm leading-relaxed outline-none placeholder:text-muted"
          />
        )}
      </label>
    </fieldset>
  );
}

function Mark({ on, shape, number }: { on: boolean; shape: string; number: number }) {
  return (
    <span
      aria-hidden="true"
      className={`${mark} ${shape} ${on ? 'border-transparent bg-accent text-canvas' : 'border-ink/20 text-muted'}`}
    >
      {on ? <Check size={12} strokeWidth={3} /> : number}
    </span>
  );
}
