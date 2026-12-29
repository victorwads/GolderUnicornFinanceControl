import type { MerchantConcept } from './merchantConcepts';
import { splitWords } from './normalizeDescription';
import type { CategoryInfo } from './types';

export interface ResolvedCategory {
  categoryId: string;
  /** How well the category represents the concept, 0..1. */
  fit: number;
}

interface NamedCategory {
  id: string;
  own: string[];
  withParent: string[];
}

const LINKING_WORDS = new Set(['a', 'o', 'e', 'de', 'do', 'da', 'dos', 'das', 'com', 'em', 'para']);
const BROADER_TIER_PENALTY = 0.05;
const MAX_TIER_PENALTY = 0.1;
const TRANSFER_NAME = /^transferencias?(?: (?:entre contas|enviadas?|recebidas?))?$/;

function singular(word: string): string {
  if (word.length <= 3) return word;
  if (word.endsWith('oes')) return word.slice(0, -3) + 'ao';
  if (word.endsWith('ais')) return word.slice(0, -2) + 'l';
  if (word.endsWith('gens')) return word.slice(0, -2) + 'm';
  if (/[rz]es$/.test(word)) return word.slice(0, -2);
  return word.endsWith('s') ? word.slice(0, -1) : word;
}

function nameWords(name: string): string[] {
  return splitWords(name).filter((word) => !LINKING_WORDS.has(word)).map(singular);
}

/** Categories the user can pick: not deleted, not under a deleted parent, and not a transfer. */
export function selectableCategories(categories: CategoryInfo[]): CategoryInfo[] {
  const active = new Map(categories.filter((category) => !category._deletedAt).map((category) => [category.id, category]));
  return [...active.values()].filter((category) =>
    (!category.parentId || active.has(category.parentId))
    && !TRANSFER_NAME.test(splitWords(category.name ?? '').join(' ')));
}

export function categoryPath(category: CategoryInfo, byId: Map<string, CategoryInfo>): string {
  const parent = category.parentId ? byId.get(category.parentId) : undefined;
  return parent ? parent.name + ' > ' + category.name : category.name;
}

/** Finds, by name, which of the user's categories stands for a concept. */
export class CategoryResolver {
  private readonly categories: NamedCategory[];
  private readonly cache = new Map<string, ResolvedCategory[]>();

  constructor(selectable: CategoryInfo[]) {
    const byId = new Map(selectable.map((category) => [category.id, category]));
    this.categories = selectable.map((category) => {
      const own = nameWords(category.name);
      const parent = category.parentId ? byId.get(category.parentId) : undefined;
      return { id: category.id, own, withParent: parent ? [...own, ...nameWords(parent.name)] : own };
    });
  }

  /** Returns more than one category when the names do not tell them apart. */
  resolve(concept: MerchantConcept): ResolvedCategory[] {
    let resolved = this.cache.get(concept.id);
    if (!resolved) {
      resolved = this.findByName(concept);
      this.cache.set(concept.id, resolved);
    }
    return resolved;
  }

  private findByName(concept: MerchantConcept): ResolvedCategory[] {
    for (const [index, tier] of concept.categoryNames.entries()) {
      const names = tier.split('|').map(nameWords);
      const scored = this.categories
        .map((category) => ({ categoryId: category.id, fit: Math.max(...names.map((name) => this.fitOf(name, category))) }))
        .filter(({ fit }) => fit > 0);
      if (!scored.length) continue;

      const best = Math.max(...scored.map(({ fit }) => fit));
      const penalty = Math.min(MAX_TIER_PENALTY, index * BROADER_TIER_PENALTY);
      return scored.filter(({ fit }) => fit === best).map((item) => ({ ...item, fit: item.fit - penalty }));
    }
    return [];
  }

  private fitOf(name: string[], category: NamedCategory): number {
    if (name.every((word) => category.own.includes(word))) {
      const extraWords = category.own.length - name.length;
      return extraWords === 0 ? 1 : Math.max(0.7, 0.98 - extraWords * 0.04);
    }
    // "Manutenção" under "Carro" means car maintenance.
    const combines = name.every((word) => category.withParent.includes(word)) && name.some((word) => category.own.includes(word));
    return combines ? 0.95 : 0;
  }
}
