import { describe, expect, it } from 'vitest';
import { CategorySuggestionEngine } from '../domain/CategorySuggestionEngine';
import { evaluateRulesAndHistory } from './evaluate';
import { heldOutCases, syntheticCategories as categories, syntheticHistory as history } from './syntheticData';

/** Regression floors on synthetic data. They say nothing certain about real statements. */
describe('synthetic held-out set', () => {
  const engine = new CategorySuggestionEngine({ categories, history });
  const of = (group: string) => evaluateRulesAndHistory(engine, heldOutCases.filter((item) => item.group === group));

  it('recognizes every merchant the user already categorized', () => {
    const report = of('known merchant');
    expect(report.misses).toEqual([]);
    expect(report.autoFilled).toBe(report.decidable);
  });

  it('keeps its accuracy on unseen descriptions', () => {
    const report = evaluateRulesAndHistory(engine, heldOutCases);
    expect(report.top1 / report.decidable).toBeGreaterThanOrEqual(0.88);
    expect(report.autoFilledRight / report.autoFilled).toBeGreaterThanOrEqual(0.98);
  });

  it('never fills the field when nobody could tell the category', () => {
    expect(of('undecidable').autoFilled).toBe(0);
  });
});
