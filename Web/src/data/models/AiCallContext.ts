import type { ChatCompletionMessageParam } from "openai/resources/index";
import type { ResourceUseNode } from "@resourceUse";

import { DocumentModel } from "./DocumentModel";
import { type Dolar, USD_TO_BRL } from "../constants/currency";

const MILION = 1000000;

export class AiCallContext extends DocumentModel {
  private static TOKEN_PRICES: AIUses<Dolar, AiModel> = {
    "gpt-6.1-sol": { input: 2.00, cachedInput: 0.10, output: 10.00 },
    "gpt-6-luna": { input: 0.10, cachedInput: 0.01, output: 0.50 },
    "gpt-5.4": { input: 2.50, output: 22.5 },
    "gpt-5.4-mini": { input: 0.75, output: 4.5 },
    "gpt-5.4-nano": { input: 0.20, output: 1.25 },
    "gpt-5.2": { input: 1.75, output: 14.0 },
    "gpt-5.1": { input: 1.25, output: 10.0 },
    "gpt-5": { input: 1.25, output: 10.0 },
    "gpt-4.1": { input: 2.0, output: 8.0 },
    "gpt-5-nano": { input: 0.05, output: 0.4 },
    "gpt-5-mini": { input: 0.25, output: 2.0 },
    "gpt-4.1-nano": { input: 0.1, output: 0.4 },
    "gpt-4.1-mini": { input: 0.4, output: 1.6 },
  };

  constructor(
    public id: string,
    public model: string,
    public preset: string = model,
    public provider: string = "openai",
    public history: AIHistoryMessage[] = [],
    public sharedDomains: string[] = [],
    public warnings: string[] = [],
    public title: string | null = null,
    public summary: string | null = null,
    public finishReason?: string | null,
    public finishedAt: Date | null = null,
    public tokens = {
      input: 0,
      cachedInput: 0 as number | null,
      output: 0,
    },
    public version = 2
  ) {
    super(id);
  }

  public static get PriceModels() {
    return Object.keys(AiCallContext.TOKEN_PRICES);
  }

  public getCostBRL(): number {
    const tokens = this.tokens ?? { input: 0, output: 0 };
    const model = (this.model || "gpt-5.4-nano") as AiModel;
    let historyCost = 0, accountedInput = 0, accountedOutput = 0, accountedCachedInput = 0;
    for (const entry of Array.isArray(this.history) ? this.history : []) {
      const processing = entry.processing;
      if (!processing) continue;
      const input = processing.inputTokens ?? 0;
      const output = processing.outputTokens ?? 0;
      const cachedInput = processing.cachedInputTokens ?? 0;
      const fallback = AiCallContext.getByModelCosts(processing.model || model, { input, output, cachedInput });
      // Preserve recorded prices; otherwise calculate using the model of this request.
      const fallbackInput = AiCallContext.getByModelCosts(processing.model || model, { input, cachedInput }).dolars;
      const fallbackOutput = fallback.dolars - fallbackInput;
      historyCost += (processing.inputPrice ?? fallbackInput) + (processing.outputPrice ?? fallbackOutput);
      accountedInput += input;
      accountedOutput += output;
      accountedCachedInput += cachedInput;
    }
    // Legacy or partially annotated conversations may have usage absent from history.
    const remaining = AiCallContext.getByModelCosts(model, {
      input: Math.max(0, (tokens.input ?? 0) - accountedInput),
      output: Math.max(0, (tokens.output ?? 0) - accountedOutput),
      cachedInput: Math.max(0, (tokens.cachedInput ?? 0) - accountedCachedInput),
    });
    return (historyCost + remaining.dolars) * USD_TO_BRL;
  }

  public static getModelPricing(model: AiModel): Required<AIUse<Dolar>> | null {
    const pricesNames: string[] = AiCallContext.PriceModels;
    const modelPriceName: string | undefined =
      pricesNames.find(name => name === model) ||
      [...pricesNames]
        .sort((a, b) => b.length - a.length)
        .find(name => model.includes(name));

    if (!modelPriceName) {
      return null;
    }

    return AiCallContext.TOKEN_PRICES[modelPriceName] as Required<AIUse<Dolar>>;
  }

  public static getByModelCosts(model: AiModel, use: AIUse): {
    tokens: number;
    dolars: number;
  } {
    let totalTokens = 0, totalDolar = 0, input = use.input || 0, output = use.output || 0;
    const cachedInput = Math.min(input, Math.max(0, use.cachedInput ?? 0));
    const uncachedInput = Math.max(0, input - cachedInput);
    totalTokens += input + output;

    const prices = AiCallContext.getModelPricing(model);
    if (!prices) {
      return { tokens: totalTokens, dolars: 0 };
    }
    totalDolar +=
      (uncachedInput * (prices.input / MILION)) +
      (cachedInput * ((prices.cachedInput ?? prices.input) / MILION)) +
      (output * (prices.output / MILION));
  
    return { tokens: totalTokens, dolars: totalDolar };
  }

  public static getCurrentCosts(uses?: AIUses): {
    tokens: number;
    dolars: number;
  } {
    let totalTokens = 0,
      totalDolar = 0;

    const modelsUse = Object
      .entries(uses || {});
    for (const [model, use] of modelsUse) {
      const costs = AiCallContext.getByModelCosts(model as AiModel, use || {});
      totalTokens += costs.tokens;
      totalDolar += costs.dolars;
    }
    return { tokens: totalTokens, dolars: totalDolar };
  }
}

export type AiModel = string;

export interface AIMessageProcessing {
  model?: AiModel;
  inputTokens?: number;
  cachedInputTokens?: number | null;
  outputTokens?: number;
  inputPrice?: number;
  outputPrice?: number;
  price?: number;
  processedAt?: Date | string;
}

export type AIHistoryMessage = ChatCompletionMessageParam & {
  processing?: AIMessageProcessing;
};

export type AIUses<T = number, Model extends string = AiModel> = {
  [model in Model]?: AIUse<T>;
};

export interface AIUse<T = number> extends ResourceUseNode<T> {
  input?: T;
  cachedInput?: T | null;
  output?: T;
  requests?: T;
}
