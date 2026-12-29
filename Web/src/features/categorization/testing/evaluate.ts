import type { CategorySuggestionEngine } from '../domain/CategorySuggestionEngine';
import type { CategorySuggestion } from '../domain/types';
import type { HeldOutCase } from './syntheticData';

export interface EvaluationReport {
  /** Cases that have a right answer. */
  decidable: number;
  top1: number;
  top3: number;
  suggested: number;
  /** Includes undecidable cases, where any automatic choice is an error. */
  autoFilled: number;
  autoFilledRight: number;
  misses: string[];
}

export function evaluate(cases: HeldOutCase[], suggest: (item: HeldOutCase) => CategorySuggestion | null): EvaluationReport {
  const report: EvaluationReport = { decidable: 0, top1: 0, top3: 0, suggested: 0, autoFilled: 0, autoFilledRight: 0, misses: [] };
  for (const item of cases) {
    const suggestion = suggest(item);
    const isRight = suggestion !== null && suggestion.categoryId === item.expected;
    if (suggestion?.shouldAutoFill) {
      report.autoFilled += 1;
      if (isRight) report.autoFilledRight += 1;
    }
    if (item.expected !== null) {
      report.decidable += 1;
      if (suggestion) report.suggested += 1;
      if (isRight) report.top1 += 1;
      if (suggestion?.topCandidates.some(({ categoryId }) => categoryId === item.expected)) report.top3 += 1;
    }
    if (!isRight && (suggestion || item.expected)) {
      const got = suggestion ? `${suggestion.categoryId} ${suggestion.confidence.toFixed(2)}${suggestion.shouldAutoFill ? ' AUTO' : ''}` : 'nothing';
      report.misses.push(`${item.description}: expected ${item.expected}, got ${got}`);
    }
  }
  return report;
}

export function evaluateRulesAndHistory(engine: CategorySuggestionEngine, cases: HeldOutCase[]): EvaluationReport {
  return evaluate(cases, ({ description, direction }) => engine.suggest({ description, direction }));
}
