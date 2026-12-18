const maxObjectiveLength = 280;
const maxContinuationSummaryLength = 160;
const noisyLine =
  /^(Last login:|Password:|\$ |% |>>> |npm ERR!|pnpm ERR!|yarn error|Error:|TypeError|ERR_[A-Z0-9_]+|Traceback |Caused by:|Exception:|node:internal\/|HTTP\/\d|at\s+\S+\s*\()/i;

function looksLikeDump(text: string) {
  return (
    (text.match(/\n/g) ?? []).length >= 4 ||
    /Last login:|Traceback \(most recent call last\)|node:internal\//i.test(text) ||
    (/\bError\b/.test(text) && /^\s*at\s+\S+/m.test(text)) ||
    (/\bcurl\b/i.test(text) && /\|\s*bash\b/i.test(text))
  );
}

/** Keep persistent objectives short and prevent terminal output from becoming future prompt text. */
export function sanitizeObjectiveText(raw: string, max = maxObjectiveLength) {
  const text = raw.trim().replace(/\r\n/g, '\n');
  if (!text) return '';

  let candidate = text;
  if (looksLikeDump(text) || noisyLine.test(text)) {
    candidate =
      text
        .split('\n')
        .map((line) => line.trim())
        .find((line) => line.length >= 12 && !noisyLine.test(line) && !looksLikeDump(line)) ?? '';
  }

  const compact = candidate.replace(/\s+/g, ' ').trim();
  if (compact.length <= max) return compact;
  const prefix = compact.slice(0, max);
  const lastSpace = prefix.lastIndexOf(' ');
  return (lastSpace > max * 0.6 ? prefix.slice(0, lastSpace) : prefix).trimEnd();
}

export function objectiveContinuationSummary(text: string) {
  return sanitizeObjectiveText(text, maxContinuationSummaryLength);
}
