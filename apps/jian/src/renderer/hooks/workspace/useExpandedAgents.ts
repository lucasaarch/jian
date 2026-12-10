import { useCallback, useEffect, useState } from 'react';
import type { WorkspaceAgent } from './useWorkspaceAgents';

/** Keeps each agent's disclosure state while its gateway group is collapsed. */
export function useExpandedAgents(agents: readonly WorkspaceAgent[]) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    setExpanded((current) => {
      if (!current.size) return current;
      const remaining = new Set(agents.map(({ id }) => id).filter((id) => current.has(id)));
      return remaining.size === current.size ? current : remaining;
    });
  }, [agents]);

  const toggle = useCallback((id: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);

  return { expanded, toggle };
}
