import type { GenerateImage } from '../images/generate-image.js';
import {
  type CompleteChat,
  type CompleteChatCommand,
  InvalidChatRequestError,
} from '../llm/complete-chat.js';
import type { CheckpointSource, ContextCheckpoint } from '../llm/conversation-ports.js';
import type {
  ChatContentPart,
  ChatMessage,
  ChatUsage,
  LlmEvent,
  LlmToolSpec,
  NativeToolDiscovery,
  RuntimeModelLimits,
} from '../llm/ports.js';
import type { ConversationAudio } from '../media/audio.js';
import type { MediaTurnScope } from '../media/generated-media.js';
import type { AgentMemories } from '../memories/agent-memories.js';
import {
  executeMemoryTool,
  memoryCallId,
  memoryProgramCall,
  memoryProgramKey,
  memoryProgramTool,
  memoryToolSession,
  memoryTools,
} from '../memories/memory-tools.js';
import type { AgentSkills } from '../skills/agent-skills.js';
import { availableBuiltinSkills, withBuiltinSkills } from '../skills/builtin-skills.js';
import { memoryToolGuidance } from '../skills/memory-keeping.js';
import { type WorkspaceSkills, workspaceSkillsTool } from '../skills/workspace-skills.js';
import type { WebSearch } from '../web-search/web-search.js';
import { type CodingWorkspace, codingTools } from './coding-tools.js';
import { ContextBudgetError, fitAgentContext } from './context-budget.js';
import { checkpointMessage, summarizeCheckpoint } from './context-checkpoint.js';
import { type McpProgramExecutor, mcpProgramTool, readMcpProgram } from './mcp-program.js';
import { canonicalMcpToolCall, nativeMcpToolBindings } from './native-mcp-tools.js';
import { type RunJournal, type RuntimeProgress, uncertainToolResult } from './run-progress.js';
import { type RuntimeToolName, selectRuntimeTools } from './runtime-tools.js';
import { type SkillLibrary, skillSession, skillTools } from './skill-library.js';
import {
  catalogSearchName,
  catalogTools,
  executeCatalogTool,
  mcpToolId,
  type RuntimeToolCatalog,
  type ToolCatalogSession,
} from './tool-catalog.js';
import { createUltraDelegation, delegationTool, ultraGuidance } from './ultra-delegation.js';

const MAX_MODEL_STEPS = 4;
const MAX_WORKSPACE_STEPS = 12;
const MAX_CALLS_PER_STEP = 16;

interface TurnResult {
  messages: ChatMessage[];
  usage: ChatUsage;
  reason: string;
  checkpoint?: ContextCheckpoint;
}

type ToolCall = Extract<ChatContentPart, { type: 'tool-call' }>;
type ToolResult = Extract<ChatContentPart, { type: 'tool-result' }>;

function addUsage(total: ChatUsage, step: ChatUsage): ChatUsage {
  const add = (a: number | null, b: number | null) => (a === null || b === null ? null : a + b);
  return {
    inputTokens: add(total.inputTokens, step.inputTokens),
    outputTokens: add(total.outputTokens, step.outputTokens),
    totalTokens: add(total.totalTokens, step.totalTokens),
    cachedInputTokens: add(total.cachedInputTokens, step.cachedInputTokens),
    cacheWriteInputTokens: add(
      total.cacheWriteInputTokens ?? null,
      step.cacheWriteInputTokens ?? null,
    ),
    inferenceCalls: (total.inferenceCalls ?? 0) + (step.inferenceCalls ?? 0),
    costUsd: add(total.costUsd, step.costUsd),
  };
}

const unknownUsage: ChatUsage = {
  inputTokens: null,
  outputTokens: null,
  totalTokens: null,
  cachedInputTokens: null,
  cacheWriteInputTokens: null,
  costUsd: null,
};

type RuntimeContext = {
  limits: RuntimeModelLimits;
  historyRunLengths: readonly number[];
  checkpointSource?: CheckpointSource;
};

export type ObserveInference = (event: 'started' | 'text' | 'finished') => void;

export class AgentRuntime {
  constructor(
    private readonly completeChat: CompleteChat,
    private readonly toolCatalog?: RuntimeToolCatalog,
    private readonly skills?: SkillLibrary,
    private readonly mcpProgram?: McpProgramExecutor,
    private readonly webSearch?: Pick<WebSearch, 'forTenant'>,
    private readonly generateImage?: Pick<GenerateImage, 'forTurn'>,
    private readonly conversationAudio?: Pick<ConversationAudio, 'forTurn'>,
    private readonly agentMemories?: AgentMemories,
    private readonly capabilities?: {
      workspaceSkills?: WorkspaceSkills;
      agentSkills?: AgentSkills;
      coding?: {
        forConversation(scope: string, folders?: readonly string[]): CodingWorkspace | undefined;
        verifyProjectFolder?(path: string): Promise<string>;
      };
    },
  ) {}

  async verifyProjectFolder(tenantId: string, folder: string): Promise<string> {
    const coding = this.capabilities?.coding;
    if (tenantId !== 'local' || !coding?.verifyProjectFolder)
      throw new InvalidChatRequestError('Choosing a folder is unavailable on this gateway.');
    try {
      return await coding.verifyProjectFolder(folder);
    } catch {
      throw new InvalidChatRequestError('The selected folder is not available on this gateway.');
    }
  }

  async *run(
    command: CompleteChatCommand & { abortSignal?: AbortSignal },
    toolNames: readonly RuntimeToolName[] = [],
    ultra = false,
    context?: RuntimeContext,
    reportUsage?: (usage: ChatUsage) => void,
    journal?: RunJournal,
    mediaScope?: MediaTurnScope,
    observeInference?: ObserveInference,
  ): AsyncGenerator<LlmEvent, TurnResult> {
    const disabled = context?.limits.tools === false || command.tools?.length;
    const memory =
      !disabled && mediaScope && this.agentMemories
        ? memoryToolSession(this.agentMemories, mediaScope)
        : undefined;
    const [catalog, webSearch, generateImage, speech] = disabled
      ? []
      : await Promise.all([
          this.toolCatalog?.forTenant(command.tenantId, command.abortSignal),
          this.webSearch?.forTenant(command.tenantId, command.abortSignal, mediaScope?.agentId),
          mediaScope && this.generateImage?.forTurn(mediaScope, command.abortSignal),
          mediaScope && this.conversationAudio?.forTurn(mediaScope, command.abortSignal),
        ]);
    try {
      const recall =
        mediaScope && this.agentMemories
          ? await this.agentMemories.recall(mediaScope, command.messages)
          : undefined;
      const tools = selectRuntimeTools(toolNames);
      if (webSearch) tools.set(webSearch.spec.name, webSearch);
      if (generateImage) tools.set(generateImage.spec.name, generateImage);
      if (speech) tools.set(speech.spec.name, speech);
      return yield* this.runTurn(
        command,
        tools,
        ultra,
        context,
        reportUsage,
        journal,
        catalog,
        disabled ? undefined : this.skills,
        memory,
        recall,
        disabled ? undefined : mediaScope,
        observeInference,
      );
    } finally {
      await catalog?.close();
    }
  }

  private async *runTurn(
    command: CompleteChatCommand & { abortSignal?: AbortSignal },
    tools: ReturnType<typeof selectRuntimeTools>,
    ultra: boolean,
    context: RuntimeContext | undefined,
    reportUsage: ((usage: ChatUsage) => void) | undefined,
    journal: RunJournal | undefined,
    catalog: ToolCatalogSession | undefined,
    importedSkills: SkillLibrary | undefined,
    memory: ToolCatalogSession | undefined,
    recall: string | undefined,
    scope: MediaTurnScope | undefined,
    observeInference: ObserveInference | undefined,
  ): AsyncGenerator<LlmEvent, TurnResult> {
    const previous = journal?.previous;
    const delegate = ultra
      ? createUltraDelegation(this.completeChat, command, previous?.generated)
      : undefined;
    const localSpecs = Array.from(tools.values(), ({ spec }) => spec);
    if (delegate) localSpecs.push(delegationTool);
    if (catalog) {
      localSpecs.push(...catalogTools);
      if (this.mcpProgram) localSpecs.push(mcpProgramTool);
    }
    const instructions = command.messages.filter(({ role }) => role === 'system');
    const sources = scope?.sources;
    if (sources?.kind === 'repositories') {
      instructions.push({
        role: 'system',
        content: `The user selected these GitHub repositories for this chat: ${sources.repositories.join(', ')}. Use the appropriate one for each task unless the user asks otherwise; clarify if ambiguous. This selection does not clone a checkout. If GitHub tools are unavailable, say so.`,
      });
    }
    if (ultra) instructions.push({ role: 'system', content: ultraGuidance });
    const memoryInstruction = { role: 'system', content: memoryToolGuidance } as const;
    const additions = [...memoryTools, ...(this.mcpProgram ? [memoryProgramTool] : [])];
    const agentMemory =
      memory &&
      fitsToolDiscovery(
        command,
        context,
        [...instructions, memoryInstruction],
        [...localSpecs, ...additions, ...skillTools],
      )
        ? memory
        : undefined;
    if (agentMemory) {
      localSpecs.push(...additions);
      instructions.push(memoryInstruction);
    }
    const managingSkills =
      scope &&
      this.capabilities?.workspaceSkills &&
      fitsToolDiscovery(command, context, instructions, [
        ...localSpecs,
        ...skillTools,
        workspaceSkillsTool,
      ]);
    if (managingSkills) localSpecs.push(workspaceSkillsTool);

    const workspace =
      scope?.tenantId === 'local' && sources?.kind !== 'repositories'
        ? this.capabilities?.coding?.forConversation(
            JSON.stringify([scope.tenantId, scope.agentId, scope.conversationId]),
            sources?.kind === 'folders' ? sources.folders : undefined,
          )
        : undefined;
    const coding = workspace ? codingTools(workspace, command.abortSignal) : [];
    const codingAvailable =
      coding.length > 0 &&
      fitsToolDiscovery(command, context, instructions, [
        ...localSpecs,
        ...skillTools,
        ...coding.map(({ spec }) => spec),
      ]);
    if (codingAvailable) {
      for (const tool of coding) {
        tools.set(tool.spec.name, tool);
        localSpecs.push(tool.spec);
      }
    }
    const builtins = availableBuiltinSkills({
      memories: Boolean(agentMemory),
      memoryPrograms: Boolean(this.mcpProgram),
      workspaceSkills: Boolean(managingSkills),
      coding: codingAvailable,
      shell: Boolean(workspace?.processes),
    });
    const skillAccess =
      scope && this.capabilities?.agentSkills
        ? await this.capabilities.agentSkills.forRun(scope.tenantId, scope.agentId)
        : undefined;
    const workspaceManagement =
      managingSkills && scope
        ? this.capabilities?.workspaceSkills?.forAgent(scope.tenantId, scope.agentId, builtins)
        : undefined;
    const manage =
      workspaceManagement && skillAccess
        ? skillAccess.management(workspaceManagement)
        : workspaceManagement;
    const agentLibrary =
      importedSkills && skillAccess ? skillAccess.library(importedSkills) : importedSkills;
    const skillLibrary =
      importedSkills || agentMemory || managingSkills || codingAvailable
        ? withBuiltinSkills(agentLibrary, builtins)
        : undefined;
    const skills =
      skillLibrary &&
      fitsToolDiscovery(command, context, instructions, [...localSpecs, ...skillTools])
        ? await skillSession(skillLibrary, command.tenantId)
        : undefined;
    if (skills) localSpecs.push(...skillTools);
    const specs = localSpecs.length ? localSpecs : command.tools;
    const recalled: ChatMessage[] = recall ? [{ role: 'system', content: recall }] : [];
    const messages =
      ultra || agentMemory || recall || sources?.kind === 'repositories'
        ? [
            ...instructions,
            ...recalled,
            ...command.messages.filter(({ role }) => role !== 'system'),
          ]
        : command.messages;
    const history: ChatMessage[][] = [];
    let currentStart = instructions.length + recalled.length;
    if (context) {
      for (const length of context.historyRunLengths) {
        history.push(messages.slice(currentStart, currentStart + length));
        currentStart += length;
      }
    }
    let newCheckpoint = previous?.checkpoint;
    let checkpoint = newCheckpoint ?? context?.checkpointSource?.previous;
    const checkpointIndex = newCheckpoint
      ? context?.checkpointSource?.historyRunEnds.indexOf(newCheckpoint.throughMessageId)
      : undefined;
    if (checkpointIndex !== undefined && checkpointIndex >= 0)
      history.splice(0, checkpointIndex + 1);
    const generated = [...(previous?.generated ?? [])];
    const workflowTools = new Set(codingAvailable ? coding.map(({ spec }) => spec.name) : []);
    if (manage) workflowTools.add(workspaceSkillsTool.name);
    const isWorkflow = (call: ToolCall) => workflowTools.has(call.toolName);
    let stepLimit = generated.some(
      ({ content }) =>
        Array.isArray(content) &&
        content.some((part) => part.type === 'tool-call' && isWorkflow(part)),
    )
      ? MAX_WORKSPACE_STEPS
      : MAX_MODEL_STEPS;
    const uncertainTools = new Set(previous?.uncertainTools);
    let usage = previous?.usage;
    const save = async (
      nextStep: number,
      reported: ChatUsage,
      pending?: RuntimeProgress['pending'],
    ) => {
      await journal?.save({
        nextStep,
        generated: [...generated],
        usage: reported,
        checkpoint: newCheckpoint,
        pending,
        uncertainTools: [...uncertainTools],
      });
    };
    command.abortSignal?.throwIfAborted();
    if (previous?.pending) {
      const { calls, results } = previous.pending;
      const resultsById = new Map(results.map((result) => [result.toolCallId, result]));
      const recovered = calls.map((call) => {
        const result = resultsById.get(call.toolCallId);
        if (result) return result;
        for (const key of blockedToolKeys(call)) uncertainTools.add(key);
        return uncertainToolResult(call);
      });
      generated.push({ role: 'tool', content: recovered });
      await save(previous.nextStep, previous.usage);
    }
    if (previous) {
      reportUsage?.(previous.usage);
      for (const message of generated) {
        if (message.role !== 'assistant' && message.role !== 'tool') continue;
        if (typeof message.content === 'string') {
          if (message.content) yield { type: 'text-delta', text: message.content };
        } else {
          for (const part of message.content) {
            if (part.type === 'text' && part.text) yield { type: 'text-delta', text: part.text };
            if (part.type === 'tool-call' || part.type === 'tool-result') yield part;
          }
        }
      }
    }

    let nativeDiscovery: NativeToolDiscovery | undefined;
    let nativeBindings: ReturnType<typeof nativeMcpToolBindings> | undefined;
    const nativeSpecs: LlmToolSpec[] = [];
    let checkedNativeDiscovery = false;

    for (let step = previous?.nextStep ?? 1; step <= stepLimit; step += 1) {
      command.abortSignal?.throwIfAborted();
      const parts: ChatContentPart[] = [];
      const calls: ToolCall[] = [];
      const callIds = new Set<string>();
      let reason: string | undefined;
      let stepUsage: ChatUsage | undefined;
      const fitPrompt = (previous?: ContextCheckpoint) => {
        if (!context)
          return {
            messages: generated.length ? [...messages, ...generated] : messages,
            maxOutputTokens: command.maxOutputTokens,
            droppedHistoryRuns: 0,
          };
        const input = {
          instructions: [...instructions, ...recalled],
          history,
          current: [...messages.slice(currentStart), ...generated],
          tools: specs ?? [],
          limits: context.limits,
          requestedOutputTokens: command.maxOutputTokens,
        };
        if (previous) {
          try {
            return fitAgentContext({
              ...input,
              instructions: [...input.instructions, checkpointMessage(previous.text)],
            });
          } catch (error) {
            if (!(error instanceof ContextBudgetError)) throw error;
          }
        }
        try {
          return fitAgentContext(input);
        } catch (error) {
          if (!(error instanceof ContextBudgetError) || !recall) throw error;
          return fitAgentContext({ ...input, instructions });
        }
      };
      let prompt = fitPrompt(checkpoint);
      const source = context?.checkpointSource;
      const window = context?.limits.contextWindow;
      const throughMessageId = source?.historyRunEnds[prompt.droppedHistoryRuns - 1];
      if (step === 1 && source?.historyComplete && throughMessageId && window) {
        const compacted = await summarizeCheckpoint(this.completeChat, command, {
          previous: checkpoint,
          messages: history.slice(0, prompt.droppedHistoryRuns).flat(),
          throughMessageId,
          contextWindow: window,
          modelOutputLimit: context?.limits.maxOutputTokens,
        });
        if (compacted) {
          usage = { ...(compacted.usage ?? unknownUsage), inferenceCalls: 1 };
          reportUsage?.(usage);
          if (compacted.checkpoint) {
            newCheckpoint = compacted.checkpoint;
            checkpoint = newCheckpoint;
            history.splice(0, prompt.droppedHistoryRuns);
            prompt = fitPrompt(checkpoint);
          }
        }
      }
      const request = {
        ...command,
        messages: prompt.messages,
        maxOutputTokens: prompt.maxOutputTokens,
        tools: specs,
      };
      observeInference?.('started');
      const stream =
        nativeDiscovery && nativeSpecs.length
          ? nativeDiscovery.stream(request, nativeSpecs)
          : this.completeChat.stream(request);
      for await (const received of stream) {
        command.abortSignal?.throwIfAborted();
        const event =
          received.type === 'tool-call' ? canonicalMcpToolCall(nativeBindings, received) : received;
        switch (event.type) {
          case 'text-delta': {
            if (event.text) observeInference?.('text');
            const previous = parts.at(-1);
            if (previous?.type === 'text') previous.text += event.text;
            else parts.push({ type: 'text', text: event.text });
            break;
          }
          case 'tool-call':
            if (calls.length >= MAX_CALLS_PER_STEP || callIds.has(event.toolCallId)) {
              throw new Error('The model exceeded the tool call limit or reused a call ID.');
            }
            callIds.add(event.toolCallId);
            calls.push(event);
            parts.push(event);
            break;
          case 'tool-result':
            parts.push(event);
            break;
          case 'usage':
            stepUsage = event.usage;
            continue;
          case 'finish':
            reason = event.reason;
            continue;
          default:
            continue;
        }
        yield event;
      }
      observeInference?.('finished');
      if (!reason) throw new Error('The provider ended without a finish event.');
      const measuredStep = { ...(stepUsage ?? unknownUsage), inferenceCalls: 1 };
      usage = usage ? addUsage(usage, measuredStep) : measuredStep;
      usage.contextInputTokens = stepUsage?.inputTokens ?? null;
      reportUsage?.(usage);
      generated.push({ role: 'assistant', content: parts.length ? parts : '' });
      if (reason !== 'tool-calls' || calls.length === 0 || localSpecs.length === 0) {
        return { messages: generated, usage, reason, checkpoint: newCheckpoint };
      }
      if (calls.some(isWorkflow)) stepLimit = MAX_WORKSPACE_STEPS;
      if (step === stepLimit) {
        // Save matching results so the next user turn can replay this conversation.
        const results = calls.map((call) =>
          resultFor(call, { error: 'The run reached its model step limit.' }, true),
        );
        generated.push({ role: 'tool', content: results });
        yield* results;
        return { messages: generated, usage, reason: 'step-limit', checkpoint: newCheckpoint };
      }
      const results: ToolResult[] = [];
      const saveResults = async () => {
        if (journal && usage) await save(step + 1, usage, { calls, results: [...results] });
      };
      await saveResults();
      for (const call of calls) {
        command.abortSignal?.throwIfAborted();
        if (
          blockedToolKeys(call).some((key) => uncertainTools.has(key)) ||
          uncertainTools.has(call.toolName)
        ) {
          const result = uncertainToolResult(call);
          results.push(result);
          await saveResults();
          yield result;
          continue;
        }
        if (delegate && call.toolName === delegationTool.name) {
          const delegated = await delegate(call.input);
          for (const workerUsage of delegated.usage) {
            usage = {
              ...addUsage(usage, { ...(workerUsage ?? unknownUsage), inferenceCalls: 1 }),
              contextInputTokens: usage.contextInputTokens,
            };
          }
          reportUsage?.(usage);
          const result = resultFor(call, delegated.output, 'error' in delegated.output);
          results.push(result);
          await saveResults();
          yield result;
          continue;
        }
        const memoryProgram = memoryProgramCall(call);
        const programCatalog = memoryProgram
          ? agentMemory
          : call.toolName === mcpProgramTool.name
            ? catalog
            : undefined;
        if (programCatalog && this.mcpProgram) {
          const program = readMcpProgram(memoryProgram ?? call);
          const executed = program
            ? await this.mcpProgram.execute(program, programCatalog, command.abortSignal)
            : {
                output: { error: 'Provide JavaScript and the exact tool IDs it may call.' },
                isError: true,
              };
          for (const id of executed.affectedTools ?? [])
            uncertainTools.add(memoryProgram ? memoryProgramKey(id) : `mcp:${id}`);
          const result = resultFor(call, executed.output, executed.isError === true);
          results.push(result);
          await saveResults();
          yield result;
          continue;
        }
        if (manage && call.toolName === workspaceSkillsTool.name) {
          let output: Awaited<ReturnType<typeof manage>>;
          try {
            output = await manage(call, command.abortSignal);
          } catch {
            command.abortSignal?.throwIfAborted();
            uncertainTools.add(call.toolName);
            output = {
              error:
                'The skill operation could not be confirmed. Check the library before retrying.',
            };
          }
          const result = resultFor(call, output, Boolean(output && 'error' in output));
          results.push(result);
          await saveResults();
          yield result;
          continue;
        }
        const remote =
          (catalog && (await executeCatalogTool(catalog, call))) ??
          (agentMemory && (await executeMemoryTool(agentMemory, call))) ??
          (await skills?.(call));
        if (remote) {
          if (
            catalog &&
            !remote.isError &&
            call.toolName === catalogSearchName &&
            !checkedNativeDiscovery &&
            step < stepLimit - 1
          ) {
            checkedNativeDiscovery = true;
            nativeDiscovery = await this.completeChat.nativeToolDiscovery(command).catch(() => {
              command.abortSignal?.throwIfAborted();
              return undefined;
            });
            if (nativeDiscovery) {
              nativeBindings = new Map();
              let bytes = 0;
              for (const [name, binding] of nativeMcpToolBindings(await catalog.list())) {
                bytes += Buffer.byteLength(JSON.stringify(binding.spec));
                if (bytes > 256_000) break;
                nativeBindings.set(name, binding);
                nativeSpecs.push(binding.spec);
              }
            }
          }

          if ('uncertain' in remote && remote.uncertain) {
            for (const key of blockedToolKeys(call)) uncertainTools.add(key);
          }
          const result = resultFor(call, remote.output, remote.isError === true);
          results.push(result);
          await saveResults();
          yield result;
          continue;
        }
        const output = (await tools.get(call.toolName)?.execute(call.input)) ?? {
          error: 'Tool not available.',
        };
        const result = resultFor(call, output, 'error' in output);
        results.push(result);
        await saveResults();
        yield result;
      }
      generated.push({ role: 'tool', content: results });
      if (journal) await save(step + 1, usage);
    }
    throw new Error('The run ended before a model step completed.');
  }
}

function fitsToolDiscovery(
  command: CompleteChatCommand,
  context: RuntimeContext | undefined,
  instructions: ChatMessage[],
  tools: LlmToolSpec[],
) {
  if (!context?.limits.contextWindow) return true;
  const historyLength = context.historyRunLengths.reduce((count, length) => count + length, 0);
  const current = command.messages.filter(({ role }) => role !== 'system').slice(historyLength);
  try {
    fitAgentContext({
      instructions,
      tools,
      history: [],
      current,
      limits: context.limits,
      requestedOutputTokens: command.maxOutputTokens,
    });
    return true;
  } catch (error) {
    if (!(error instanceof ContextBudgetError)) throw error;
    return false;
  }
}

function blockedToolKeys(call: ToolCall): string[] {
  const id = mcpToolId(call);
  if (id) return [`mcp:${id}`];
  const memoryId = memoryCallId(call);
  if (memoryId) return [memoryProgramKey(memoryId)];
  const memoryProgram = memoryProgramCall(call);
  if (memoryProgram)
    return readMcpProgram(memoryProgram)?.tools.map(memoryProgramKey) ?? [call.toolName];
  const program = readMcpProgram(call);
  return program ? program.tools.map((tool) => `mcp:${tool}`) : [call.toolName];
}

function resultFor(call: ToolCall, output: unknown, isError: boolean): ToolResult {
  return {
    type: 'tool-result',
    toolCallId: call.toolCallId,
    toolName: call.toolName,
    output,
    isError,
  };
}
