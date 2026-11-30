import { Menu } from '@base-ui/react/menu';
import type { AgentModelView, ModelSummary } from '@jian/protocol';
import { Check, ChevronDown, Zap } from 'lucide-react';
import { effortInUse, effortsOf } from '../../lib/efforts';
import { popupOption, popupSurface, popupTrigger } from '../popup';

/**
 * How hard the model thinks and how fast it answers. Nothing for a model that offers neither, or
 * for one no account offers any more.
 */
export function EffortPicker({
  model,
  chosen,
  onChange,
}: {
  model: ModelSummary | undefined;
  chosen: AgentModelView | undefined;
  onChange: (pace: { effort: string | null; fast: boolean }) => void;
}) {
  const efforts = effortsOf(model);
  if (!model || !chosen || (efforts.length === 0 && !model.fast)) return null;

  const current = effortInUse(model, chosen);
  const fast = model.fast && chosen.fast;
  const summary = [current?.label, fast ? 'Fast' : null].filter(Boolean).join(' · ') || 'Effort';

  return (
    <Menu.Root>
      <Menu.Trigger aria-label={`Effort: ${summary}`} className={`${popupTrigger} shrink-0`}>
        {fast ? <Zap size={13} className="shrink-0" aria-hidden="true" /> : null}
        <span className="truncate">{current?.label ?? (fast ? 'Fast' : 'Effort')}</span>
        <ChevronDown size={14} className="shrink-0 text-muted" aria-hidden="true" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="top" align="end" sideOffset={8} className="z-50">
          <Menu.Popup aria-label="Effort" className={`${popupSurface} w-64 p-1.5`}>
            {efforts.length > 0 ? (
              <Menu.RadioGroup
                value={current?.value}
                onValueChange={(effort: string) => onChange({ effort, fast: chosen.fast })}
              >
                {efforts.map(({ value, label }) => (
                  <Menu.RadioItem key={value} value={value} closeOnClick className={popupOption}>
                    <span className="min-w-0 flex-1 truncate">{label}</span>
                    <Menu.RadioItemIndicator>
                      <Check size={14} aria-hidden="true" />
                    </Menu.RadioItemIndicator>
                  </Menu.RadioItem>
                ))}
              </Menu.RadioGroup>
            ) : null}
            {efforts.length > 0 && model.fast ? (
              <Menu.Separator className="-mx-1.5 my-1.5 h-px bg-glass-edge" />
            ) : null}
            {model.fast ? (
              // A switch and not one of the levels: it stands beside whichever is chosen.
              <Menu.CheckboxItem
                checked={fast}
                onCheckedChange={(next) =>
                  onChange({ effort: current?.value ?? chosen.effort, fast: next })
                }
                className={`${popupOption} group`}
              >
                <Zap size={14} className="shrink-0 text-muted" aria-hidden="true" />
                <span className="grid min-w-0 flex-1">
                  Fast
                  <span className="text-xs text-muted">Quicker, at a higher price</span>
                </span>
                <span
                  aria-hidden="true"
                  className="flex h-4.5 w-8 shrink-0 items-center rounded-full bg-glass-press p-0.5 transition-colors group-data-checked:bg-accent"
                >
                  <span className="size-3.5 rounded-full bg-ink transition-transform group-data-checked:translate-x-3.5 group-data-checked:bg-canvas motion-reduce:transition-none" />
                </span>
              </Menu.CheckboxItem>
            ) : null}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
