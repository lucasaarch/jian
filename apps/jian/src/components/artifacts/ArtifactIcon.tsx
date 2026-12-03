import {
  AppWindow,
  Component,
  File,
  FileText,
  type LucideIcon,
  Presentation,
  Sheet,
  Waypoints,
  Workflow,
} from 'lucide-react';
import type { ArtifactKind } from '../../lib/artifacts';

const icons: Record<ArtifactKind, LucideIcon> = {
  html: AppWindow,
  react: Component,
  markdown: FileText,
  mermaid: Workflow,
  deck: Presentation,
  sheet: Sheet,
  diagram: Waypoints,
};

/** What an artifact is, at a glance. */
export function ArtifactIcon({ kind, size = 17 }: { kind: string; size?: number }) {
  const Icon = icons[kind as ArtifactKind] ?? File;
  return <Icon size={size} strokeWidth={1.6} aria-hidden="true" className="shrink-0" />;
}
