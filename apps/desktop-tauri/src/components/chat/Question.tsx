import { ArrowLeft, ArrowUp, Check } from 'lucide-react';
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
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
  const go = (all: Answer[]) => {
    if (last) onAnswer(answerText(questions, all.map(answersOf)));
    else setAt(at + 1);
  };
  // One of a few is the answer by being picked.
  const pick = (label: string) => {
    const next = drafts.map((item, index) =>
      index === at ? { picked: [label], other: null } : item,
    );
    setDrafts(next);
    go(next);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (over) setAt(Math.min(at + 1, questions.length - 1));
    else if (ready) go(drafts);
  };

  return (
    <form
      aria-label="Question"
      onSubmit={submit}
      className="grid min-w-0 grid-cols-1 gap-4 rounded-3xl border border-glass-edge bg-surface p-4 shadow-glass"
    >
      <Choices
        key={at}
        asked={asked}
        draft={draft}
        over={over}
        arrives={at > 0}
        onPick={pick}
        onChange={change}
      />
      {asked.multiple || questions.length > 1 ? (
        <div className="flex min-h-9 items-center gap-2">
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
          ) : over || asked.multiple || (ready && draft.other === null) ? (
            <Button type="submit" size="sm" variant="primary" disabled={!over && !ready}>
              {last ? 'Answer' : 'Next'}
            </Button>
          ) : null}
        </div>
      ) : over ? (
        <p className="sr-only">Answered</p>
      ) : null}
    </form>
  );
}

const option =
  'relative flex min-w-0 cursor-pointer items-start gap-3 rounded-2xl px-3 py-2.5 text-left outline-none transition-colors select-none aria-pressed:bg-glass-press disabled:cursor-default disabled:not-aria-pressed:bg-transparent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent hover:bg-glass-hover has-disabled:cursor-default has-disabled:not-has-checked:bg-transparent has-checked:bg-glass-press has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-accent';
const mark =
  'mt-0.5 grid size-5 shrink-0 place-items-center border text-[11px] tabular-nums transition-colors';

function Choices({
  asked,
  draft,
  over,
  arrives,
  onPick,
  onChange,
}: {
  asked: Asked;
  draft: Answer;
  over: boolean;
  /** It comes after another: whoever answers with the keys goes on in it. */
  arrives: boolean;
  /** Picks one, where it is one of a few. */
  onPick: (label: string) => void;
  onChange: (draft: Answer) => void;
}) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const first = useRef<HTMLFieldSetElement>(null);
  const { multiple, options } = asked;
  const shape = multiple ? 'rounded-md' : 'rounded-full';
  const { picked, other } = draft;

  const pick = (label: string) => {
    if (!multiple) return onPick(label);
    const rest = picked.filter((item) => item !== label);
    onChange({ picked: rest.length < picked.length ? rest : [...picked, label], other });
  };
  useEffect(() => {
    if (arrives) first.current?.querySelector<HTMLElement>('button, input')?.focus();
  }, [arrives]);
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
      ref={first}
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
      {options.map(({ label, detail }, index) => {
        const on = picked.includes(label);
        const said = (
          <>
            <Mark on={on} shape={shape} number={index + 1} />
            <span className="grid min-w-0 flex-1 grid-cols-1 text-sm leading-relaxed [overflow-wrap:anywhere]">
              {label}
              {detail ? (
                <span id={`${id}-${index}`} className="text-[13px] text-muted">
                  {detail}
                </span>
              ) : null}
            </span>
          </>
        );
        const about = detail ? `${id}-${index}` : undefined;
        return multiple ? (
          <label key={label} className={option}>
            <input
              type="checkbox"
              className="peer sr-only"
              checked={on}
              onChange={() => pick(label)}
              aria-describedby={about}
              aria-label={label}
            />
            {said}
          </label>
        ) : (
          <button
            key={label}
            type="button"
            aria-pressed={on}
            aria-describedby={about}
            aria-label={label}
            onClick={() => pick(label)}
            className={option}
          >
            {said}
          </button>
        );
      })}
      <OwnWords
        field={field}
        value={other}
        mark={<Mark on={other !== null} shape={shape} number={options.length + 1} />}
        multiple={multiple}
        over={over}
        onOpen={write}
        onChange={(text) => onChange({ picked: multiple ? picked : [], other: text })}
      />
    </fieldset>
  );
}

/** What none of the options says. Where one is picked, it is written and sent from here. */
function OwnWords({
  field,
  value,
  mark: shown,
  multiple,
  over,
  onOpen,
  onChange,
}: {
  field: RefObject<HTMLInputElement | null>;
  value: string | null;
  mark: ReactNode;
  multiple: boolean;
  over: boolean;
  onOpen: (on: boolean) => void;
  onChange: (text: string) => void;
}) {
  const words =
    value === null ? (
      <span className="text-sm leading-relaxed text-muted">Something else…</span>
    ) : (
      <input
        ref={field}
        aria-label="Your answer"
        placeholder="Write your answer"
        value={value}
        maxLength={2000}
        onChange={(event) => onChange(event.target.value)}
        className="min-w-0 flex-1 bg-transparent text-sm leading-relaxed outline-none placeholder:text-muted"
      />
    );
  if (multiple)
    return (
      <label className={option}>
        <input
          type="checkbox"
          className="peer sr-only"
          checked={value !== null}
          onChange={(event) => onOpen(event.target.checked)}
          aria-label="Something else"
        />
        {shown}
        {words}
      </label>
    );
  if (value === null)
    return (
      <button type="button" className={option} onClick={() => onOpen(true)}>
        {shown}
        {words}
      </button>
    );
  return (
    <div className={`${option} cursor-default! bg-glass-press`}>
      {shown}
      {words}
      {over ? null : (
        <button
          type="submit"
          aria-label="Send answer"
          disabled={!value.trim()}
          className="-my-0.5 grid size-6 shrink-0 place-items-center self-center rounded-full bg-accent text-canvas transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-35"
        >
          <ArrowUp size={14} strokeWidth={2.25} aria-hidden="true" />
        </button>
      )}
    </div>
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
