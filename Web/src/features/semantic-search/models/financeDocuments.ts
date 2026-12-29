import { ConceptMatcher } from '../../categorization/domain/conceptMatcher';
import { MERCHANT_CONCEPTS } from '../../categorization/domain/merchantConcepts';
import { merchantTokens } from '../../categorization/domain/normalizeDescription';
import type { RankableDocument } from './types';

const MAX_LENGTH = 1000;
const concepts = new ConceptMatcher(MERCHANT_CONCEPTS);

/** What known merchants sell, because the model does not know that "ENEL" is the electricity bill. */
function merchantKind(description: string): string {
  return concepts.match(merchantTokens(description))
    .map(({ categoryNames: [mostSpecific] }) => mostSpecific.replaceAll('|', ', '))
    .join(', ');
}

/**
 * Store numbers, dates, installments and amounts say nothing about meaning and make equal
 * purchases look different. Two digits stay because of names such as "99".
 */
function withoutNumbers(text: string): string {
  return text
    .split(/\s+/)
    .filter((word) => /^\d{2}$/.test(word) || !/^[\d.,/:-]*\d[\d.,/:-]*$/.test(word))
    .join(' ');
}

function toText(parts: (string | null | undefined)[]): string {
  return parts.map((part) => withoutNumbers(part ?? '').trim()).filter(Boolean).join(' | ').slice(0, MAX_LENGTH);
}

export interface EntrySource {
  id: string;
  description: string;
  observation?: string;
}

/** Amount, date and ids stay out: exact filters handle them better. */
export function entryDocument(entry: EntrySource, categoryPath?: string): RankableDocument {
  return { id: entry.id, text: toText([entry.description, categoryPath, merchantKind(entry.description), entry.observation]) };
}

export interface CategorySource {
  id: string;
  name: string;
  parentId?: string;
}

/** "Parent > Name" of every category. */
export function categoryPaths(categories: CategorySource[]): Map<string, string> {
  const names = new Map(categories.map(({ id, name }) => [id, name]));
  return new Map(categories.map(({ id, name, parentId }) => {
    const parent = parentId ? names.get(parentId) : undefined;
    return [id, parent ? `${parent} > ${name}` : name];
  }));
}
