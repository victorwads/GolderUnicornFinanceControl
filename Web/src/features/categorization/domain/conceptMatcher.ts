import type { MerchantConcept } from './merchantConcepts';
import { splitWords } from './normalizeDescription';

interface Pattern {
  concept: MerchantConcept;
  words: string[];
  /** The last word also matches longer words. */
  isPrefix: boolean;
}

// Must match the words removed by merchantTokens() that may appear inside a pattern.
const LINKING_WORDS = new Set(['de', 'do', 'da', 'e']);

function toPattern(concept: MerchantConcept, source: string): Pattern {
  return {
    concept,
    words: splitWords(source).filter((word) => !LINKING_WORDS.has(word)),
    isPrefix: source.endsWith('*'),
  };
}

/** Finds which kinds of merchant a description mentions. */
export class ConceptMatcher {
  private readonly patterns: Pattern[];

  constructor(concepts: MerchantConcept[]) {
    this.patterns = concepts.flatMap((concept) =>
      concept.merchants.split(',').map((source) => toPattern(concept, source.trim())));
  }

  /** Longer phrases hide the shorter ones inside them: "mercado livre" is not a "mercado". */
  match(tokens: string[]): MerchantConcept[] {
    const found: { concept: MerchantConcept; start: number; end: number }[] = [];
    for (const pattern of this.patterns) {
      const start = this.findPattern(tokens, pattern);
      if (start >= 0) found.push({ concept: pattern.concept, start, end: start + pattern.words.length });
    }
    const visible = found.filter((item) => !found.some((other) =>
      other.start <= item.start && other.end >= item.end && other.end - other.start > item.end - item.start));
    return [...new Set(visible.map((item) => item.concept))];
  }

  private findPattern(tokens: string[], { words, isPrefix }: Pattern): number {
    const last = words.length - 1;
    for (let start = 0; start + words.length <= tokens.length; start += 1) {
      const matches = words.every((word, index) => {
        const token = tokens[start + index];
        return index === last && isPrefix ? token.startsWith(word) : token === word;
      });
      if (matches) return start;
    }
    return -1;
  }
}
