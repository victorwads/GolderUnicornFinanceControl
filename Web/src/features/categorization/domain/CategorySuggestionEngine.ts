import { CategoryResolver, categoryPath, selectableCategories, type ResolvedCategory } from './categoryResolver';
import { ConceptMatcher } from './conceptMatcher';
import { HistoryIndex, type MerchantHistory } from './HistoryIndex';
import { MERCHANT_CONCEPTS, type MerchantConcept } from './merchantConcepts';
import { isBankTransfer, merchantTokens } from './normalizeDescription';
import type {
  CategorizedEntry, CategoryInfo, CategoryProfile, CategorySuggestion, ReasonCode, SemanticCategoryScorer, SuggestionInput,
} from './types';

export interface CategorySuggestionEngineOptions {
  categories: CategoryInfo[];
  history: CategorizedEntry[];
  semanticScorer?: SemanticCategoryScorer;
  /** Minimum confidence to fill the field without asking. */
  autoFillConfidence?: number;
  /** Minimum distance to the second candidate to fill the field without asking. */
  autoFillMargin?: number;
  /** Below this confidence nothing is suggested. */
  minConfidence?: number;
}

interface Evidence {
  categoryId: string;
  strength: number;
  reason: ReasonCode;
}

const RULE_STRENGTH = 0.88;
const WEAK_RULE_STRENGTH = 0.55;
/** A salary keyword on an expense, or a shop on an income, is only a hint. */
const WRONG_DIRECTION_FACTOR = 0.5;
/** Keeps rules under the auto-fill threshold when the words may be a person's name. */
const BANK_TRANSFER_FACTOR = 0.8;
const MIN_LEARNED_MERCHANTS = 2;
const MIN_LEARNED_SHARE = 0.6;
/** Stays under the auto-fill threshold: the similarity scale depends on the model and is not calibrated. */
const MAX_SEMANTIC_STRENGTH = 0.65;
const MAX_CANDIDATES = 3;
const EXAMPLES_PER_PROFILE = 5;

/** Suggests one of the user's categories from their history, merchant rules and, optionally, a semantic scorer. */
export class CategorySuggestionEngine {
  private readonly categories: CategoryInfo[];
  private readonly categoryIds: Set<string>;
  private readonly resolver: CategoryResolver;
  private readonly matcher = new ConceptMatcher(MERCHANT_CONCEPTS);
  private readonly history: HistoryIndex;
  /** Concept id -> merchant words -> category the user files that merchant under. */
  private readonly learnedConcepts = new Map<string, Map<string, string>>();
  private readonly semanticScorer?: SemanticCategoryScorer;
  private readonly autoFillConfidence: number;
  private readonly autoFillMargin: number;
  private readonly minConfidence: number;
  private profiles: CategoryProfile[] | null = null;

  constructor(options: CategorySuggestionEngineOptions) {
    this.categories = selectableCategories(options.categories);
    this.categoryIds = new Set(this.categories.map(({ id }) => id));
    this.resolver = new CategoryResolver(this.categories);
    this.semanticScorer = options.semanticScorer;
    this.autoFillConfidence = options.autoFillConfidence ?? 0.75;
    this.autoFillMargin = options.autoFillMargin ?? 0.2;
    this.minConfidence = options.minConfidence ?? 0.3;
    this.history = new HistoryIndex(options.history.filter(({ categoryId }) => this.categoryIds.has(categoryId)));
    for (const merchant of this.history.all()) this.learnConcepts(merchant);
  }

  get hasSemanticScorer(): boolean {
    return !!this.semanticScorer;
  }

  /** Rules and history only. Synchronous and offline. */
  suggest(input: SuggestionInput): CategorySuggestion | null {
    const { evidence, isNewRecipient } = this.collectEvidence(input);
    return this.decide(evidence, isNewRecipient);
  }

  /** Adds the semantic scorer. Rejects when the scorer fails; suggest() is the fallback. */
  async suggestWithSemantics(input: SuggestionInput, signal?: AbortSignal): Promise<CategorySuggestion | null> {
    const { evidence, tokens, certainty, isNewRecipient } = this.collectEvidence(input);
    if (!this.semanticScorer || !tokens.length) return this.decide(evidence, isNewRecipient);

    const scores = await this.semanticScorer.score(tokens.join(' '), this.getProfiles(), signal);
    for (const [categoryId, score] of scores) {
      if (!this.categoryIds.has(categoryId)) continue;
      evidence.push({
        categoryId,
        strength: Math.min(1, Math.max(0, score)) * MAX_SEMANTIC_STRENGTH * (1 - certainty),
        reason: 'semantic_match',
      });
    }
    return this.decide(evidence, isNewRecipient);
  }

  /** Uses a decision right away, without rebuilding the engine. */
  learn(entry: CategorizedEntry): void {
    if (!this.categoryIds.has(entry.categoryId)) return;
    const merchant = this.history.add(entry);
    if (merchant) this.learnConcepts(merchant);
    this.profiles = null;
  }

  private collectEvidence(input: SuggestionInput) {
    const tokens = merchantTokens(input.description);
    if (!tokens.length) return { evidence: [] as Evidence[], tokens, certainty: 0, isNewRecipient: false };

    const { scores, certainty, kind } = this.history.find(tokens, input);
    const evidence = [...scores].map(([categoryId, strength]): Evidence =>
      ({ categoryId, strength, reason: kind === 'exact' ? 'user_history' : 'similar_history' }));

    const isTransferToSomeone = isBankTransfer(input.description);
    const transferFactor = isTransferToSomeone ? BANK_TRANSFER_FACTOR : 1;
    for (const concept of this.matcher.match(tokens)) {
      const learned = this.learnedCategory(concept);
      const targets = learned ? [learned] : this.resolver.resolve(concept);
      const base = concept.strength === 'weak' ? WEAK_RULE_STRENGTH : RULE_STRENGTH;
      const wrongDirection = !!input.direction && (concept.direction ?? 'expense') !== input.direction;
      for (const { categoryId, fit } of targets) {
        evidence.push({
          categoryId,
          strength: base * fit * (wrongDirection ? WRONG_DIRECTION_FACTOR : 1) * transferFactor * (1 - certainty),
          reason: learned ? 'learned_rule' : 'merchant_rule',
        });
      }
    }
    return { evidence, tokens, certainty, isNewRecipient: isTransferToSomeone && kind !== 'exact' };
  }

  private learnConcepts(merchant: MerchantHistory): void {
    const [concept, ...others] = this.matcher.match(merchant.tokens);
    if (!concept || others.length) return;
    const merchants = this.learnedConcepts.get(concept.id) ?? new Map<string, string>();
    merchants.set(merchant.tokens.join(' '), merchant.entries[0].categoryId);
    this.learnedConcepts.set(concept.id, merchants);
  }

  /** Where the user files this kind of merchant, which may differ from what the category names suggest. */
  private learnedCategory(concept: MerchantConcept): ResolvedCategory | undefined {
    const chosen = [...(this.learnedConcepts.get(concept.id)?.values() ?? [])];
    if (chosen.length < MIN_LEARNED_MERCHANTS) return undefined;
    const counts = new Map<string, number>();
    for (const categoryId of chosen) counts.set(categoryId, (counts.get(categoryId) ?? 0) + 1);
    const [categoryId, count] = [...counts].sort((a, b) => b[1] - a[1])[0];
    const share = count / chosen.length;
    if (share < MIN_LEARNED_SHARE) return undefined;
    return { categoryId, fit: share * (chosen.length / (chosen.length + 0.25)) };
  }

  /** Independent evidence for the same category adds up without ever reaching 1. */
  private decide(evidence: Evidence[], onlyHint: boolean): CategorySuggestion | null {
    const doubts = new Map<string, { doubt: number; reasons: Set<ReasonCode> }>();
    for (const { categoryId, strength, reason } of evidence) {
      const current = doubts.get(categoryId) ?? { doubt: 1, reasons: new Set<ReasonCode>() };
      current.doubt *= 1 - strength;
      if (strength >= 0.1) current.reasons.add(reason);
      doubts.set(categoryId, current);
    }
    const ranked = [...doubts]
      .map(([categoryId, { doubt, reasons }]) => ({ categoryId, confidence: 1 - doubt, reasonCodes: [...reasons] }))
      .sort((a, b) => b.confidence - a.confidence || a.categoryId.localeCompare(b.categoryId));

    const [best, second] = ranked;
    if (!best || best.confidence < this.minConfidence) return null;
    const margin = best.confidence - (second?.confidence ?? 0);
    return {
      ...best,
      shouldAutoFill: !onlyHint && best.confidence >= this.autoFillConfidence && margin >= this.autoFillMargin,
      topCandidates: ranked.slice(0, MAX_CANDIDATES),
    };
  }

  private getProfiles(): CategoryProfile[] {
    if (this.profiles) return this.profiles;
    const examples = new Map<string, string[]>();
    for (const { tokens, entries } of this.history.all()) {
      const list = examples.get(entries[0].categoryId) ?? [];
      if (list.length < EXAMPLES_PER_PROFILE) list.push(tokens.join(' '));
      examples.set(entries[0].categoryId, list);
    }
    const byId = new Map(this.categories.map((category) => [category.id, category]));
    this.profiles = this.categories.map((category) => ({
      id: category.id,
      text: [categoryPath(category, byId), ...(examples.get(category.id) ?? [])].join(', '),
    }));
    return this.profiles;
  }
}
