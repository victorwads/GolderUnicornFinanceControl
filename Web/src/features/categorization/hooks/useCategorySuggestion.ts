import { useEffect, useRef, useState } from 'react';

import { waitUntilReady } from '@repositories';
import { getServices } from '@services';
import type { CategorySuggestionEngine } from '../domain/CategorySuggestionEngine';
import { merchantTokens } from '../domain/normalizeDescription';
import type { CategorySuggestion, TransactionDirection } from '../domain/types';

export type CategorySelectionMode = 'none' | 'suggested' | 'manual';

export interface UseCategorySuggestionOptions {
  description: string;
  amount?: number;
  direction?: TransactionDirection;
  /** Current value of the category field; empty when nothing is selected. */
  categoryId: string;
  /** Writes the category field. Receives '' when an earlier automatic choice no longer applies. */
  onAutoFill: (categoryId: string) => void;
  /** Transaction being edited, so that it is not used as evidence for itself. */
  transactionId?: string;
  /** Turn off for transfers and while the form is loading. */
  enabled?: boolean;
  debounceMs?: number;
  /** Called once, when the first suggestion is needed. */
  loadEngine?: () => Promise<CategorySuggestionEngine>;
}

export interface UseCategorySuggestionResult {
  mode: CategorySelectionMode;
  /** Null in manual mode and when there is nothing worth suggesting. */
  suggestion: CategorySuggestion | null;
  isSuggesting: boolean;
  /** Must be called when the user picks or clears the category, before writing the field. */
  onCategorySelected: (categoryId: string) => void;
}

const DEFAULT_DEBOUNCE_MS = 300;

/** The services need the repositories, which may not be there yet. */
const loadSharedEngine = async () => {
  await waitUntilReady();
  return getServices().categorization.loadCategorySuggestionEngine();
};

export function useCategorySuggestion(options: UseCategorySuggestionOptions): UseCategorySuggestionResult {
  const { description, amount, direction, categoryId, transactionId, enabled = true, debounceMs = DEFAULT_DEBOUNCE_MS } = options;

  /** Category written by this hook and not touched since. */
  const [autoFilledId, setAutoFilledId] = useState('');
  const [suggestion, setSuggestion] = useState<CategorySuggestion | null>(null);
  const [isSuggesting, setIsSuggesting] = useState(false);

  const latest = useRef(options);
  latest.current = options;
  const engine = useRef<Promise<CategorySuggestionEngine> | null>(null);
  const activeRequest = useRef<AbortController | null>(null);
  const previousCategoryId = useRef(categoryId);
  /** Description from which the user removed the category: suggestions are offered for it, not filled. */
  const clearedMerchant = useRef<string | null>(null);

  // A form may stay mounted while another transaction is opened: nothing done for the previous one applies.
  const [owner, setOwner] = useState(transactionId);
  if (owner !== transactionId) {
    setOwner(transactionId);
    setAutoFilledId('');
    setSuggestion(null);
    clearedMerchant.current = null;
  }

  const mode: CategorySelectionMode = !categoryId ? 'none' : categoryId === autoFilledId ? 'suggested' : 'manual';
  const merchant = merchantTokens(description).join(' ');
  const isActive = enabled && mode !== 'manual' && merchant !== '';

  useEffect(() => {
    const previous = previousCategoryId.current;
    previousCategoryId.current = categoryId;
    if (previous === categoryId) return;
    if (categoryId && categoryId !== autoFilledId) setAutoFilledId('');
  }, [categoryId, autoFilledId]);

  useEffect(() => {
    const fill = (nextId: string) => {
      if (nextId === latest.current.categoryId) return;
      setAutoFilledId(nextId);
      latest.current.onAutoFill(nextId);
    };
    /** Shows a partial answer. The field only changes if it holds a category this answer already rules out. */
    const preview = (next: CategorySuggestion | null) => {
      setSuggestion(next);
      if (latest.current.categoryId !== next?.categoryId) fill('');
    };
    const publish = (next: CategorySuggestion | null) => {
      setSuggestion(next);
      fill(next?.shouldAutoFill && clearedMerchant.current !== merchant ? next.categoryId : '');
    };

    if (!isActive) {
      setSuggestion(null);
      setIsSuggesting(false);
      if (mode === 'suggested') fill('');
      return;
    }

    const request = new AbortController();
    activeRequest.current = request;
    const { signal } = request;
    const run = async () => {
      engine.current ??= (latest.current.loadEngine ?? loadSharedEngine)();
      const ready = await engine.current.catch((error) => {
        engine.current = null;
        throw error;
      });
      if (signal.aborted) return;

      const input = { description, amount, direction, transactionId };
      const base = ready.suggest(input);
      if (base?.shouldAutoFill || !ready.hasSemanticScorer) {
        publish(base);
        return;
      }

      preview(base);
      const refined = await ready.suggestWithSemantics(input, signal).catch((error) => {
        if (!signal.aborted) console.debug('Semantic category evidence unavailable', error);
        return base;
      });
      if (!signal.aborted) publish(refined);
    };

    setIsSuggesting(true);
    const timer = setTimeout(() => {
      run()
        .catch((error) => {
          if (!signal.aborted) console.warn('Category suggestion failed', error);
        })
        .finally(() => {
          if (!signal.aborted) setIsSuggesting(false);
        });
    }, debounceMs);

    return () => {
      clearTimeout(timer);
      request.abort();
    };
    // The mode changes from 'none' to 'suggested' by this effect itself, and that must not start another request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive, description, amount, direction, transactionId, debounceMs]);

  const onCategorySelected = (nextId: string) => {
    // A pending answer must not land on top of this choice before React runs the effects again.
    if (nextId) activeRequest.current?.abort();
    else if (categoryId) clearedMerchant.current = merchant;
    setAutoFilledId('');
  };

  return { mode, suggestion: isActive ? suggestion : null, isSuggesting: isActive && isSuggesting, onCategorySelected };
}
