import { FunctionDefinition } from "openai/resources/shared";
import { Result } from "src/data/models/metadata";

export type AssistantToolStatus = 'acknowledged' | 'failed';

export type AssistantToolExecution = (...args: any[]) => Promise<Result<unknown>>;

export type MutationEffect = "create" | "update" | "delete";

/** A validated write that has not happened yet, so the user can review it first. */
export interface MutationPlan {
  effect: MutationEffect;
  /** Question showing exactly what will change. */
  question: string;
  commit: () => Promise<Result<unknown>>;
}

export type AssistantToolDefinition = FunctionDefinition & {
  execute: AssistantToolExecution;
  /** Present on tools that write user data: validates the call without writing. */
  prepare?: (args: Record<string, unknown>) => Promise<Result<MutationPlan>>;
  userInfo?: (args: Record<string, unknown>, result?: unknown) => string | undefined;
}

export interface AssistantToolCallLog {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  result?: unknown;
  userInfo?: string;
  executedAt: number;
}

export interface AskUserOption {
  id: string;
  label: string;
}

export interface AskUserPayload {
  message: string;
  options?: AskUserOption[];
}

export type AssistantLimitResult = {
  success: false;
  result: string;
};

export interface AssistantRunResult {
  warnings: string[];
  limitResult?: AssistantLimitResult;
}
