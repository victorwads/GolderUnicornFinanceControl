import { OpenAI } from "openai";
import {
  ChatCompletionAssistantMessageParam,
  ChatCompletionFunctionTool,
  ChatCompletionMessage,
  ChatCompletionMessageFunctionToolCall,
  ChatCompletionMessageParam,
  ChatCompletionMessageToolCall,
  ChatCompletionToolMessageParam,
} from "openai/resources/index";

import { ProjectStorage } from '@utils/ProjectStorage';
import getRepositories, { Repositories } from "@repositories";
import { AiCallContext, type AiModel, type AIHistoryMessage, type AIMessageProcessing } from "@models";
import { addResourceUse } from "@resourceUse";

import { clearOpenRouterSessionCache, createOpenAIClient } from "./createOpenAIClient";
import { AssistantTools } from "./tools/AssistantToolsDefinition";
import type {
  AssistantRunResult,
  AssistantLimitResult,
  AssistantToolCallLog,
} from "./tools/types";

import {
  ensureMonthlyLimit,
  MONTHLY_LIMIT_REACHED_MESSAGE,
} from "./costControl";
import type { Result } from "@models";
import { AppNavigationTool } from "./tools/routesDefinition";
import AssistantGeneralPrompt from "./AssistantGeneral.prompt";
import AssistantOnboardingPrompt from "./AssistantOnboarding.prompt";
import { ToUserTool } from "./tools/AssistantToolsBase";
import { getAssistantMessages } from "./assistantMessages";
import { isExplicitAcceptance, needsConfirmation } from "./confirmation";
import { describeCurrentDateTime } from "./utils/dateHelpers";
import { createLogger } from "@utils/logger";

const logger = createLogger("assistant");

export const DEFAULT_ASSISTANT_MODEL: AiModel = "gpt-5.4-mini";
const DEFAULT_ONBOARDING_MODEL: AiModel = "gpt-5.4-mini";

const AIModelStorageKey = "assistant_model";

export const getAssistantModel = (): AiModel => {
  const savedModel = ProjectStorage.get(AIModelStorageKey);
  if (savedModel && AiCallContext.PriceModels.includes(savedModel)) {
    return savedModel as AiModel;
  }
  return DEFAULT_ASSISTANT_MODEL;
}

export function setAssistantModel(model: AiModel) {
  ProjectStorage.set(AIModelStorageKey, model);
  window.location.reload();
}

export type ToolEventListener = (event: AssistantToolCallLog, context: AiCallContext) => void;
/** "confirm" questions are written by the app, so the UI must show the message itself. */
export type QuestionKind = "ask" | "confirm";
export type AskAnditionalInfoCallback = (message: string, kind: QuestionKind) => Promise<string>;
export type OnboardingModeListener = (isOnboarding: boolean) => void;

type PendingToolCall = {
  id: string;
  name: string;
};

/** Model calls in a row without hearing from the user. Longer than any legitimate request seen so far. */
export const MAX_STEPS_WITHOUT_USER = 25;
/** The same call failing this many times will not start working. */
const MAX_REPEATED_FAILURES = 3;

type Session = {
  context: AiCallContext;
  cancelled: boolean;
  /** Resolves to null when the user leaves the conversation. */
  whenCancelled: Promise<null>;
  cancel: () => void;
  abort: AbortController;
  steps: number;
  failures: Map<string, number>;
};

export default class AssistantController {
  private openai: OpenAI | null = null;
 
  private readonly toolRegistry: AssistantTools = new AssistantTools(
    this.repositories,
  );

  /** The conversation on screen. It stays here between messages until it is finished or replaced. */
  private session: Session | null = null;
  /** Conversations the user left: they may still save, but no longer change the screen. */
  private detached = new WeakSet<AiCallContext>();
  private pendingNotices: string[] = [];
  private ready: Promise<void>;

  constructor(
    public onAskAnditionalInfo?: AskAnditionalInfoCallback,
    public onToolCalled?: ToolEventListener,
    public onNavigate?: (route: string, queryParams?: Record<string, string>) => void,
    public onContextChanged?: (context: AiCallContext) => void,
    public onOnboardingModeChanged?: OnboardingModeListener,
    public model: string = getAssistantModel(),
    private readonly repositories: Repositories = getRepositories(),
  ) {

    this.toolRegistry.onWriteRejected = () => this.reportWriteRejected();
    this.ready = this.repositories.user.getUserData()
      .then(user => this.setPrompt(!user.onboardingDone))
      .catch(error => logger.error("loadUserData:error", { error }));
  }

  /** Stops the conversation on screen. Actions waiting for a confirmation are not executed. */
  cancelSession() {
    const { session } = this;
    if (!session) return;

    this.session = null;
    this.detached.add(session.context);
    session.cancel();
  }

  startNewConversation() {
    pendingContext.context = null;
    this.cancelSession();
  }

  openConversation(context: AiCallContext) {
    this.cancelSession();
    this.detached.delete(context);
    setPendingAiContext(context);
  }

  private createSession(context: AiCallContext): Session {
    let resolveCancelled: (value: null) => void = () => {};
    const abort = new AbortController();
    const session: Session = {
      context,
      cancelled: false,
      whenCancelled: new Promise<null>((resolve) => { resolveCancelled = resolve; }),
      cancel: () => {
        session.cancelled = true;
        abort.abort();
        resolveCancelled(null);
      },
      abort,
      steps: 0,
      failures: new Map(),
    };
    return session;
  }

  private notifyContext(context: AiCallContext) {
    if (this.detached?.has(context)) return;
    this.onContextChanged?.(context);
  }

  private notifyToolCall(event: AssistantToolCallLog, context: AiCallContext) {
    if (this.detached?.has(context)) return;
    this.onToolCalled?.(event, context);
  }

  /** Shows a message from the app itself. Only valid when no tool call is waiting for its result. */
  private say(context: AiCallContext, content: string) {
    context.history.push(this.enrichHistoryMessage({ role: "assistant", content }, context.model || this.model));
    this.notifyContext(context);
  }

  private reportWriteRejected() {
    this.pendingNotices.push(getAssistantMessages().writeRejected);
    // While running, the loop shows it at a point where the history accepts a message
    if (this.session && this.session.steps === 0) {
      this.flushNotices(this.session.context);
      this.persistAiCall(this.session.context).catch(error => logger.error("persistAiCall:error", { error }));
    }
  }

  private flushNotices(context: AiCallContext) {
    this.pendingNotices.splice(0).forEach((notice) => this.say(context, notice));
  }

  private setPrompt(onboarding: boolean) {
    this.model = onboarding ? DEFAULT_ONBOARDING_MODEL : getAssistantModel();
    this.toolRegistry.setOnboarding(onboarding);
    this.onOnboardingModeChanged?.(onboarding);
  }

  private buildMessageProcessing(model: string, usage?: { input?: number; cachedInput?: number | null; output?: number }): AIMessageProcessing {
    const resolvedModel = (model || this.model) as AiModel;
    const inputTokens = usage?.input ?? 0;
    const outputTokens = usage?.output ?? 0;
    const pricing = AiCallContext.getModelPricing(resolvedModel);
    const cachedInputTokens = Math.min(inputTokens, Math.max(0, usage?.cachedInput ?? 0));
    const inputPrice = pricing
      ? ((inputTokens - cachedInputTokens) * pricing.input +
        cachedInputTokens * (pricing.cachedInput ?? pricing.input)) / 1000000
      : 0;
    const outputPrice = pricing ? (outputTokens * (pricing.output / 1000000)) : 0;

    return {
      model: resolvedModel,
      inputTokens,
      cachedInputTokens,
      outputTokens,
      inputPrice,
      outputPrice,
      processedAt: new Date().toISOString(),
    };
  }

  private enrichHistoryMessage<T extends ChatCompletionMessageParam>(
    message: T,
    model: string,
    usage?: { input?: number; cachedInput?: number | null; output?: number }
  ): AIHistoryMessage {
    return {
      ...message,
      processing: this.buildMessageProcessing(model, usage),
    };
  }

  private async getOpenAIClient(): Promise<OpenAI> {
    if (!this.openai) {
      this.openai = await createOpenAIClient();
    }
    return this.openai;
  }

  async run(text: string, userLanguage: string): Promise<AssistantRunResult> {
    await this.ready;
    const context = this.createRunContext(text, userLanguage);
    const session = this.createSession(context);
    this.session = session;
    this.toolRegistry.useDomains(context.sharedDomains ?? []);
    logger.debug("run:start", { contextId: context.id, text, userLanguage, model: this.model });

    this.notifyToolCall({
      id: "user-message",
      name: "user_message",
      arguments: { text },
      result: null,
      executedAt: Date.now(),
    }, context);

    let run = true;
    let limitResult: AssistantLimitResult | undefined;
    try {
      while (run) {
        logger.debug("run:loop", {
          contextId: context.id,
          historyLength: context.history.length,
          currentModel: this.model,
        });
        if (session.cancelled) { context.finishReason = "interrupted_by_user"; break; }
        this.flushNotices(context);
        if (++session.steps > MAX_STEPS_WITHOUT_USER || this.isRepeatingFailure(session)) {
          context.finishReason = "stopped_without_progress";
          context.warnings.push("stopped_without_progress");
          this.say(context, getAssistantMessages().stepLimit);
          break;
        }
        const { allowed } = await ensureMonthlyLimit(this.repositories);
        if (!allowed) {
          limitResult = { success: false, result: MONTHLY_LIMIT_REACHED_MESSAGE };
          context.finishReason = "blocked_by_monthly_limit";
          context.warnings.push(MONTHLY_LIMIT_REACHED_MESSAGE);
          this.say(context, MONTHLY_LIMIT_REACHED_MESSAGE);
          break;
        }

        const toolSchema = this.toolRegistry.buildToolSchema();
        const completion = await this.requestCompletion(context.history, toolSchema, session.abort.signal);
        const choice = completion.choices[0];
        logger.debug("run:completion", {
          contextId: context.id,
          choiceCount: completion.choices?.length ?? 0,
          completionModel: completion.model,
        });
        const usage = this.recordUsage(completion, context);
        if (session.cancelled) { context.finishReason = "interrupted_by_user"; break; }
        context.model = completion.model || context.model || this.model;
        context.provider = (completion as any).provider || "OpenRouter";

        if (!choice) { context.finishReason = "no_choice_returned"; break; }

        const toolCalls = this.appendAssistantResponse(
          choice.message,
          context,
          toolSchema.map(t => t.function.name),
          usage
        )
          .filter(call => call?.type === "function")
        logger.debug("run:toolCalls", {
          contextId: context.id,
          toolCalls: toolCalls.map(call => call.function.name),
          hasAssistantContent: Boolean(choice.message?.content),
        });

        if (!toolCalls.length) {context.finishReason = "assistant_no_tool_calls"; break; }
        const onlyStateToUser = toolCalls.every((call) => call.function.name === ToUserTool.STATE);

        // Finishing comes last, whatever the order received, so it can depend on what really happened
        const finishCalls = toolCalls.filter((call) => isFinishTool(call.function.name));
        const failed: string[] = [];
        for (const call of toolCalls) {
          if (isFinishTool(call.function.name)) continue;
          if (session.cancelled) break;
          const result = await this.executeToolCall(call, session);
          if (result && !result.success) failed.push(call.function.name);
        }

        for (const call of finishCalls) {
          if (session.cancelled) break;
          if (await this.finishConversation(call, failed, session)) run = false;
        }

        if (run && onlyStateToUser) {
          context.finishReason = "assistant_waiting_next_message";
          break;
        }
      }
    } catch (error) {
      if (session.cancelled) {
        context.finishReason = "interrupted_by_user";
      } else {
        logger.error("run:error", { contextId: context.id, error });
        context.finishReason = "internal_error";
        context.warnings.push(`internal_error: ${error}`);
        if (!this.getPendingToolCalls(context).length) this.say(context, getAssistantMessages().requestFailed);
      }
    } finally {
      context.finishedAt = new Date();
      logger.debug("run:finally", {
        contextId: context.id,
        finishReason: context.finishReason,
        warnings: context.warnings,
        historyLength: context.history.length,
      });
      session.steps = 0;
      await this.persistAiCall(context).catch(error => logger.error("persistAiCall:error", { error }));
    }

    return { warnings: context.warnings, limitResult };
  }

  private createRunContext(text: string, userLanguage: string): AiCallContext {
    const pending = pendingContext.context;
    if (pending) {
      pendingContext.context = null;
      if (this.session?.context !== pending) this.cancelSession();
      this.detached.delete(pending);
      return this.initFromPendingContext(pending, text);
    }

    const current = this.session?.context;
    if (current && !current.finishReason?.startsWith("finished_by_assistant")) {
      return this.initFromPendingContext(current, text);
    }
    this.cancelSession();

    const context = new AiCallContext(
      new Date().toISOString().replace("T", " ").substring(0, 19),
      this.model,
      this.model,
      "OpenRouter",
      [
        this.enrichHistoryMessage(
          { role: "system", content: this.toolRegistry.isOnboarding ? AssistantOnboardingPrompt : AssistantGeneralPrompt },
          this.model
        ),
        this.enrichHistoryMessage({
          role: "user",
          content: `User native language: ${userLanguage}\n${describeCurrentDateTime()}`,
        }, this.model),
        this.enrichHistoryMessage({ role: "user", content: text }, this.model)
      ],
    );
    this.persistAiCall(context).catch(error => logger.error("persistAiCall:error", { error }));
    return context;
  }

  private initFromPendingContext(context: AiCallContext, text: string): AiCallContext {
    const pendingToolCalls = this.getPendingToolCalls(context);
    pendingToolCalls.forEach((call) => {
      const result: Result<unknown> = isBlockingAskTool(call.name)
        ? { success: true, result: text, notice: describeCurrentDateTime() }
        : { success: false, errors: "The conversation was interrupted and this call has no confirmed result. Check the current data before calling it again." };

      context.history.push(
        this.enrichHistoryMessage(
          {
            role: "tool",
            tool_call_id: call.id,
            content: JSON.stringify(result),
          },
          context.model || this.model
        )
      );
    });

    if (!pendingToolCalls.some((call) => isBlockingAskTool(call.name))) {
      // The conversation may continue on another day, so relative dates need the current one
      context.history.push(
        this.enrichHistoryMessage({ role: "user", content: describeCurrentDateTime() }, this.model),
        this.enrichHistoryMessage({ role: "user", content: text }, this.model)
      );
    }

    context.finishReason = null;
    context.finishedAt = null;
    this.notifyContext(context);
    return context;
  }

  private getPendingToolCalls(context: AiCallContext): PendingToolCall[] {
    const pending = new Map<string, PendingToolCall>();
    const history = context.history as (
      ChatCompletionAssistantMessageParam|ChatCompletionToolMessageParam
    )[];

    history.forEach((entry) => {
      if (entry.role === "assistant" && Array.isArray(entry.tool_calls)) {
        entry.tool_calls.forEach((toolCall) => {
          if (toolCall?.type !== "function" || !toolCall.id || !toolCall.function?.name) return;

          const { id, function: { name } } = toolCall;
          pending.set(id, { id, name});
        });
      } else if (entry.role === "tool") {
        pending.delete(entry.tool_call_id);
      }
    });

    return Array.from(pending.values());
  }

  private async requestCompletion(
    messages: AIHistoryMessage[],
    tools: ChatCompletionFunctionTool[],
    signal?: AbortSignal
  ) {
    addResourceUse({ ai: { [this.model]: { requests: 1 } } });
    const openai = await this.getOpenAIClient();
    try {
      return await openai.chat.completions.create({
        model: this.model,
        messages: messages.map(toRequestMessage),
        tools,
        tool_choice: "required",
        parallel_tool_calls: true,
        ...(this.model.includes("gpt-5")
          ? { reasoning_effort: "none" }
          : { temperature: 0.1 }),
      }, { signal });
    } catch (error) {
      this.handleCompletionError(error);
      throw error;
    }
  }

  private handleCompletionError(error: unknown) {
    logger.error("requestCompletion:error", { error });
    const { status } = (error ?? {}) as { status?: number };
    if (status !== 401 && status !== 403) return;

    // The key was refused: get another one next time. Nothing else in the session is related to it.
    this.openai = null;
    clearOpenRouterSessionCache();
  }

  private appendAssistantResponse(
    message: ChatCompletionMessage,
    context: AiCallContext,
    toolNames: string[],
    usage?: { model: string; input?: number; cachedInput?: number | null; output?: number }
  ): ChatCompletionMessageToolCall[] {
    const assistantMessage: ChatCompletionAssistantMessageParam & {available_tools: string[]} = {
      role: "assistant",
      content: message.content,
      available_tools: toolNames,
      tool_calls: message.tool_calls,
    };
    context.history.push(
      this.enrichHistoryMessage(
        assistantMessage,
        usage?.model || context.model || this.model,
        { input: usage?.input, cachedInput: usage?.cachedInput, output: usage?.output }
      )
    );
    if (message.content && message.content.trim().length > 0) {
      context.warnings.push("model_return_plain_text");
    }

    const { id, history, warnings, sharedDomains, tokens, model } = context;
    Promise.resolve(this.repositories.aiCalls.set({ id, history, warnings, sharedDomains, tokens, model }, true))
      .catch(error => logger.error("saveHistory:error", { error }));
    this.notifyContext(context);
    return message.tool_calls || [];
  }

  private recordUsage(completion: {
    model?: string;
    usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number | null } | null };
  }, context: AiCallContext) {
    const { prompt_tokens: input, completion_tokens: output } =
      completion.usage ?? {};
    if (!input && !output) return;

    const cachedInput = completion.usage?.prompt_tokens_details?.cached_tokens ?? 0;
    context.tokens.cachedInput = (context.tokens.cachedInput ?? 0) + cachedInput;
    context.tokens.input += input ?? 0;
    context.tokens.output += output ?? 0;
    addResourceUse({
      ai: {
        [completion.model || this.model]: {
          input,
          cachedInput,
          output,
        },
      },
    });

    return {
      model: completion.model || this.model,
      input,
      cachedInput,
      output,
    };
  }

  private async persistAiCall(context: AiCallContext): Promise<void> {
    logger.debug("persistAiCall", {
      contextId: context.id,
      finishReason: context.finishReason,
      historyLength: context.history.length,
    });
    await this.repositories.aiCalls.set(context);
    this.notifyContext(context);
  }

  private appendToolResult(toolCallId: string, result: Result<unknown>, context: AiCallContext) {
    // A conversation reopened during a slow write already answered this call
    if (context.history.some((entry) => entry.role === "tool" && entry.tool_call_id === toolCallId)) return;

    const toolMessage: ChatCompletionMessageParam = {
      role: "tool",
      tool_call_id: toolCallId,
      content: JSON.stringify(result ?? null),
    };

    context.history.push(this.enrichHistoryMessage(toolMessage, context.model || this.model));
    this.notifyContext(context);
  }

  /** Returns whether the conversation is over. */
  private async finishConversation(
    call: ChatCompletionMessageFunctionToolCall,
    failed: string[],
    { context }: Session
  ): Promise<boolean> {
    const { name } = call.function;
    const parsed = parseArguments(call.function.arguments);
    const refusal = failed.length
      ? `Not finished: ${failed.join(", ")} failed or was not confirmed in this same response. Handle it, or tell the user it was not done, and then finish with a truthful summary.`
      : parsed.success ? undefined : parsed.errors;

    if (refusal || !parsed.success) {
      this.appendToolResult(call.id, { success: false, errors: refusal }, context);
      return false;
    }

    const args = parsed.result;
    const title = typeof args.title === "string" ? args.title.trim() : "";
    const summary = typeof args.summary === "string" ? args.summary.trim() : "";
    if (title) context.title = title;
    if (summary) context.summary = summary;

    this.notifyToolCall({ id: call.id, name, arguments: args, result: null, executedAt: Date.now() }, context);

    const isOnboarding = name === ToUserTool.FINISH_ONBOARDING;
    context.finishReason = "finished_by_assistant";
    if (isOnboarding) {
      this.toolRegistry.setOnboarding(false);
      await this.repositories.user.updateUserData({ onboardingDone: true });
      context.finishReason += "_onboarding";
    }

    const result: Result<string> = {
      success: true,
      result: summary || (isOnboarding ? "Onboarding finished." : "Conversation finished."),
    };
    this.notifyToolCall({ id: call.id, name, arguments: args, result, executedAt: Date.now() }, context);
    this.appendToolResult(call.id, result, context);
    return true;
  }

  /** Returns null when the user left the conversation before the call had a result. */
  private async executeToolCall(
    call: ChatCompletionMessageFunctionToolCall,
    session: Session
  ): Promise<Result<unknown> | null> {
    const { context } = session;
    const { name } = call.function;
    const parsed = parseArguments(call.function.arguments);
    const args = parsed.success ? parsed.result : {};
    logger.debug("executeToolCall:start", { contextId: context.id, tool: name, callId: call.id, args });

    this.notifyToolCall({
      id: call.id,
      name,
      arguments: args,
      result: null,
      userInfo: this.describeCall(name, args),
      executedAt: Date.now(),
    }, context);

    let result: Result<unknown> | null;
    try {
      result = parsed.success ? await this.runTool(name, args, session) : parsed;
    } catch (error) {
      // The model can correct the call or explain the problem, so one failure must not end the conversation
      logger.error("executeToolCall:error", { contextId: context.id, tool: name, error });
      result = { success: false, errors: `Unexpected error in ${name}: ${error instanceof Error ? error.message : error}` };
    }
    if (!result) return null;

    const signature = `${name}:${call.function.arguments}`;
    if (result.success) session.failures.delete(signature);
    else session.failures.set(signature, (session.failures.get(signature) ?? 0) + 1);

    this.notifyToolCall({
      id: call.id,
      name,
      arguments: args,
      result,
      userInfo: result.success ? this.describeCall(name, args, result.result) : undefined,
      executedAt: Date.now(),
    }, context);
    this.appendToolResult(call.id, result, context);
    logger.debug("executeToolCall:done", { contextId: context.id, tool: name, callId: call.id, resultSuccess: result.success });

    return result;
  }

  private describeCall(name: string, args: Record<string, unknown>, result?: unknown): string | undefined {
    try {
      return this.toolRegistry.getToolUserInfo(name, args, result);
    } catch (error) {
      logger.error("describeCall:error", { name, error });
      return undefined;
    }
  }

  private async runTool(name: string, args: Record<string, unknown>, session: Session): Promise<Result<unknown> | null> {
    if (isBlockingAskTool(name)) {
      const answer = await this.askUser(String(args.message ?? ""), "ask", session);
      return answer === null ? null : { success: true, result: answer, notice: describeCurrentDateTime() };
    }
    if (name === ToUserTool.STATE) return { success: true, result: args.message };

    const plan = await this.toolRegistry.prepare(name, args);
    if (plan) {
      if (!plan.success) return plan;
      const { effect, question, commit } = plan.result;
      if (needsConfirmation(effect)) {
        const answer = await this.askUser(question, "confirm", session);
        if (answer === null) return null;
        if (!isExplicitAcceptance(answer)) {
          return { success: false, errors: `Not executed: the user did not confirm and replied "${answer}". Follow this reply. Only call the tool again if the user asks for it.` };
        }
      }
      return session.cancelled ? null : commit();
    }

    const result = await this.toolRegistry.execute(name, args);
    if (session.cancelled) return result;

    session.context.sharedDomains = Array.from(this.toolRegistry.sharedDomains);
    if (name === AppNavigationTool.NAVIGATE && result.success) {
      this.onNavigate?.(typeof result.result === "string" ? result.result : String(args.url));
    }
    return result;
  }

  /** Every question to the user goes through here. Returns null when the user leaves the conversation. */
  private async askUser(message: string, kind: QuestionKind, session: Session): Promise<string | null> {
    if (session.cancelled) return null;
    if (!this.onAskAnditionalInfo) throw new Error("No onAskAnditionalInfo handler provided.");

    const answer = await Promise.race([this.onAskAnditionalInfo(message, kind), session.whenCancelled]);
    if (session.cancelled) return null;
    session.steps = 1;
    session.failures.clear();
    return answer;
  }

  private isRepeatingFailure({ failures }: Session): boolean {
    return Array.from(failures.values()).some((count) => count >= MAX_REPEATED_FAILURES);
  }
}

const pendingContext: {
  context: AiCallContext | null;
} = {
  context: null,
}

export const hasPendingAiContext = () => pendingContext.context !== null;

export const setPendingAiContext = (context: AiCallContext) => {
  pendingContext.context = context;
}

function isBlockingAskTool(toolName: string) {
  return toolName === ToUserTool.ASK || toolName === ToUserTool.LEGACY_SAY;
}

function isFinishTool(toolName: string) {
  return toolName === ToUserTool.FINISH || toolName === ToUserTool.FINISH_ONBOARDING;
}

function parseArguments(raw?: string): Result<Record<string, unknown>> {
  try {
    const args = raw?.trim() ? JSON.parse(raw) : {};
    if (args && typeof args === "object" && !Array.isArray(args)) return { success: true, result: args };
  } catch {
    // Reported below, together with JSON that is not an object
  }
  return { success: false, errors: "The arguments are not a valid JSON object. Send the call again." };
}

/** Fields we keep in the history for the app must not be sent, and paid for, in every request. */
function toRequestMessage(message: AIHistoryMessage): ChatCompletionMessageParam {
  const { processing, available_tools, ...request } = message as AIHistoryMessage & { available_tools?: string[] };
  return request as ChatCompletionMessageParam;
}
