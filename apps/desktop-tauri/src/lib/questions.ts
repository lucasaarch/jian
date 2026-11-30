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

const BETWEEN = '; ';

/** The answers as the person's own message: alone, or each after what it answers. */
export const answerText = (questions: Question[], answers: string[][]) =>
  questions.length === 1
    ? (answers[0] ?? []).join(BETWEEN)
    : questions
        .map(({ question }, at) => `${question}\n${(answers[at] ?? []).join(BETWEEN)}`)
        .join('\n\n');

/** What a message answers to each question, as far as it can be told. */
export function answersIn(questions: Question[], text: string): string[] {
  if (questions.length === 1) return [text];
  const lines = text.split('\n');
  return questions.map(({ question }) => lines[lines.indexOf(question) + 1 || lines.length] ?? '');
}

export const wasPicked = (answer: string, label: string) =>
  answer === label || answer.split(BETWEEN).includes(label);
