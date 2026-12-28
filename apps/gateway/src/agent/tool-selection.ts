/** Offer at most one likely first operation. This never grants access or executes a tool. */
export function initialTool(input: string, gated: ReadonlySet<string>): string | undefined {
  const text = input.slice(0, 512).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const named = text.match(/^(?:use |call |chame )?([a-z]+(?:_[a-z]+)+)\b/)?.[1];
  if (named && gated.has(named)) return named;
  for (const [pattern, name] of starters) {
    if (gated.has(name) && pattern.test(text)) return name;
  }
  return undefined;
}

const starters: [RegExp, string][] = [
  [/\b(?:read|open|leia|le|abra|abre)\s+(?:(?:the|o|a)\s+)?https?:\/\//, 'fetch_url'],
  [
    /\b(?:search|look up|pesquise|pesquisa|busque|busca)\b.{0,60}\b(?:web|internet|online)\b/,
    'web_search',
  ],
  [/\b(?:read|leia|le)\s+(?:(?:the|o)\s+)?(?:file\b|arquivo\b|[./~]|\S+\.\w+\b)/, 'read_file'],
  [/\b(?:list|liste|lista)\b.{0,30}\b(?:directory|folder|pasta|diretorio)\b/, 'list_directory'],
  [
    /\b(?:run|execute|roda|rode|executa)\s+(?:(?:the|o)\s+)?(?:command|comando|pnpm|npm|git|cargo|make)\b/,
    'run_command',
  ],
  [/\b(?:create|make|crie|cria)\b.{0,25}\b(?:artifact|artefato)\b/, 'create_artifact'],
];
