import { ArrowRight } from 'lucide-react';
import background from '../../assets/plugin-examples-background.jpg';
import { PluginMark } from './PluginMark';

/** Up to three prompts that show what an agent can do with one plugin. */
export function PluginExamples({
  pluginId,
  pluginName,
  iconUrl,
  category,
  examples,
  onChoose,
}: {
  pluginId: string;
  pluginName: string;
  iconUrl?: string | null;
  category?: string | null;
  examples: string[];
  onChoose: (prompt: string) => void;
}) {
  const shown = examples.slice(0, 3);
  if (shown.length === 0) return null;

  return (
    <section aria-label="Example requests" className="grid min-w-0 gap-2">
      <h2 className="text-sm font-medium">Try asking</h2>
      <div className="relative isolate overflow-hidden rounded-3xl border border-glass-edge bg-surface">
        <img
          src={background}
          alt=""
          aria-hidden="true"
          className="absolute inset-0 size-full object-cover"
        />
        <div className="absolute inset-0 bg-gradient-to-br from-surface/70 via-surface/50 to-indigo-950/60" />
        <ul className="relative mx-auto grid w-full max-w-3xl gap-3 p-4 sm:p-6">
          {shown.map((prompt) => (
            <li key={prompt}>
              <button
                type="button"
                onClick={() => onChoose(prompt)}
                aria-label={`Use example for ${pluginName}: ${prompt}`}
                className="group flex min-h-16 w-full items-center gap-3 rounded-2xl border border-glass-edge/70 bg-canvas/75 px-4 py-3 text-left text-sm leading-relaxed text-ink shadow-glass backdrop-blur-md transition-colors hover:bg-canvas/90 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
              >
                <PluginMark id={pluginId} size={16} compact iconUrl={iconUrl} category={category} />
                <span className="min-w-0 flex-1">{prompt}</span>
                <span className="grid size-8 shrink-0 place-items-center rounded-full bg-glass-press text-ink transition-colors group-hover:bg-glass-hover">
                  <ArrowRight size={16} aria-hidden="true" />
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
