export interface Question {
  question: string;
  multiple: boolean;
  options: { label: string; detail: string | null }[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

/** What an agent asked, or nothing for what is not a question a person could answer. */
export function questionsOf(input: string): Question[] | null {
  let read: unknown;
  try {
    read = JSON.parse(input);
  } catch {
    return null;
  }
  const asked = isRecord(read) ? read.questions : null;
  if (!Array.isArray(asked) || asked.length === 0) return null;
  const questions: Question[] = [];
  for (const item of asked) {
    if (!isRecord(item) || !isText(item.question) || !Array.isArray(item.options)) return null;
    const options = item.options.flatMap((option: unknown) =>
      isRecord(option) && isText(option.label)
        ? [{ label: option.label, detail: isText(option.detail) ? option.detail : null }]
        : [],
    );
    if (options.length < 2) return null;
    questions.push({ question: item.question, multiple: item.multiple === true, options });
  }
  return questions;
}

const ANSWER = 'answer:';

/**
 * The key of a message that a card answered. The gateway keeps it with the message, so on any
 * device it is told from the same words written by hand.
 */
export const answerKey = () => `${ANSWER}${crypto.randomUUID()}`;

export const isAnswerKey = (clientKey: string | null) => clientKey?.startsWith(ANSWER) ?? false;

const BETWEEN = '; ';

/** The answers as the person's own message: alone, or each after what it answers. */
export const answerText = (questions: Question[], answers: string[][]) =>
  questions.length === 1
    ? (answers[0] ?? []).join(BETWEEN)
    : questions
        .map(({ question }, at) => `${question}\n${(answers[at] ?? []).join(BETWEEN)}`)
        .join('\n\n');

/** What was answered to one question: which of its options, and what else was written. */
export interface Answer {
  picked: string[];
  /** Null when there is nothing but options. */
  other: string | null;
}

/** What a message answers to each question, as far as it can be told. */
export function answersIn(questions: Question[], text: string): Answer[] {
  const lines = text.split('\n');
  return questions.map(({ question, multiple, options }) => {
    const said =
      questions.length === 1 ? text : (lines[lines.indexOf(question) + 1 || lines.length] ?? '');
    const isOption = (part: string) => options.some(({ label }) => label === part);
    const parts = multiple && !isOption(said) ? said.split(BETWEEN) : [said];
    const picked = parts.filter(isOption);
    const other = picked.length > 0 ? parts.filter((part) => !isOption(part)).join(BETWEEN) : said;
    return { picked, other: other || null };
  });
}
