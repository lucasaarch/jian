import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { WorkspaceAgent } from '../workspace/useWorkspaceAgents';

export type AgentOrderAction = 'pin' | 'up' | 'down';

interface AgentOrder {
  ids: string[];
  pinned: string[];
}

const empty: AgentOrder = { ids: [], pinned: [] };

const useAgentOrderStore = create<{ byGateway: Record<string, AgentOrder> }>()(
  persist(() => ({ byGateway: {} }), { name: 'jian-agent-order' }),
);

function orderedAgents(agents: WorkspaceAgent[], order: AgentOrder) {
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  const pinned = new Set(order.pinned);
  const ids = new Set([...order.pinned, ...order.ids, ...byId.keys()]);
  return [...ids].flatMap((id) => {
    const agent = byId.get(id);
    return agent ? [{ agent, pinned: pinned.has(id) }] : [];
  });
}

export function useAgentOrder(gatewayId: string, agents: WorkspaceAgent[]) {
  const order = useAgentOrderStore((state) => state.byGateway[gatewayId] ?? empty);

  function move(id: string, action: AgentOrderAction) {
    useAgentOrderStore.setState(({ byGateway }) => {
      const previous = byGateway[gatewayId] ?? empty;
      const rows = orderedAgents(agents, previous);
      const index = rows.findIndex(({ agent }) => agent.id === id);
      const row = rows[index];
      if (!row) return { byGateway };

      const ids = [...new Set([...previous.ids, ...agents.map((agent) => agent.id)])];
      const pinned = [...previous.pinned];
      if (action === 'pin') {
        if (row.pinned) pinned.splice(pinned.indexOf(id), 1);
        else pinned.unshift(id);
      } else {
        const other = rows[index + (action === 'up' ? -1 : 1)];
        if (!other || other.pinned !== row.pinned) return { byGateway };
        const section = row.pinned ? pinned : ids;
        const from = section.indexOf(id);
        const to = section.indexOf(other.agent.id);
        section[from] = other.agent.id;
        section[to] = id;
      }
      return {
        byGateway: { ...byGateway, [gatewayId]: { ids, pinned } },
      };
    });
  }

  const rows = orderedAgents(agents, order);
  return rows.map(({ agent, pinned }, index) => ({
    agent,
    order: {
      pinned,
      canMoveUp: rows[index - 1]?.pinned === pinned,
      canMoveDown: rows[index + 1]?.pinned === pinned,
      move: (action: AgentOrderAction) => move(agent.id, action),
    },
  }));
}
