import type { McpServer, Run, Skill } from '@jian/contracts';
import type { Said } from './survivors.js';

export interface ContextSource {
  /** `servers` are the MCP servers the run reaches; the skills it is offered follow them. */
  context(
    run: Run,
    servers: readonly McpServer[],
    /** What the conversation's workspaces say: project instructions and skills. */
    project?: {
      sections: string[];
      skills: Skill[];
      knowledge?: { names: string[]; technologies: string[] };
      /**
       * The run has worktree tools; `create` when it can also make one, `signals` when its turns
       * say who else works in its folders.
       */
      /**
       * The conversation targets a machine; `files` when this run's file tools work on it. A
       * worker's are the gateway's, so it is told apart by `files: false` and its own run.
       */
      machine?: { files: boolean };
      worktrees?: { create: boolean; machine: boolean; signals: boolean; files?: boolean };
      /** The gateway's estimate of the tool definitions the turn sends, unscaled. */
      toolTokens?: number;
      /** The run has spawn_subagent, so it is told when delegating is worth it. */
      delegates?: boolean;
    },
  ): Promise<{
    system: string;
    messages: Array<{ role: 'user' | 'assistant'; content: string }>;
    currentStartIndex?: number;
    historyCursor?: { id: string; createdAt: string };
    /** The turn was judged plainly light, so it may be answered with less reasoning. */
    light?: true;
    /**
     * What people wrote in the history this context carries, oldest first, as stored, with who
     * wrote each: what a compaction keeps word for word (context/survivors.ts). Empty where only
     * agents write.
     */
    words?: Said[];
    /** Who writes what arrives while the turn runs, when people write here. */
    speaker?: string;
  }>;
}
