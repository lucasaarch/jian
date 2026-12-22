export function RevealedText({ text, writing }: { text: string; writing: boolean }) {
  if (!writing) return text;
  return Array.from(text.matchAll(/\S+|\s+/g), ({ 0: word, index }) =>
    /^\s/.test(word) ? (
      word
    ) : (
      <span key={index} className="chat-word-in">
        {word}
      </span>
    ),
  );
}
