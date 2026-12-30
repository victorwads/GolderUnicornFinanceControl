import { act, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CategorySuggestionEngine } from '../domain/CategorySuggestionEngine';
import type { CategorizedEntry, SemanticCategoryScorer } from '../domain/types';
import { useCategorySuggestion } from './useCategorySuggestion';

vi.mock('@repositories', () => ({ default: vi.fn(), waitUntilReady: vi.fn() }));

const categories = [{ id: 'market', name: 'Mercado' }, { id: 'ride', name: 'Transporte' }, { id: 'other', name: 'Outros' }];

interface Setup {
  description?: string;
  category?: string;
  history?: CategorizedEntry[];
  semanticScorer?: SemanticCategoryScorer;
  loadEngine?: () => Promise<CategorySuggestionEngine>;
}

/** Behaves like a form model: the hook reads and writes the same category field as the user. */
function renderForm(setup: Setup = {}) {
  const engine = new CategorySuggestionEngine({ categories, history: setup.history ?? [], semanticScorer: setup.semanticScorer });
  const loadEngine = vi.fn(setup.loadEngine ?? (async () => engine));
  const view = renderHook(() => {
    const [description, setDescription] = useState(setup.description ?? '');
    const [category, setCategory] = useState(setup.category ?? '');
    const [transactionId, setTransactionId] = useState<string>();
    const suggestion = useCategorySuggestion({ description, categoryId: category, transactionId, onAutoFill: setCategory, loadEngine });
    /** A form reset: every field changes at once, without a choice of the user. */
    const load = (next: { id: string; description: string; category: string }) => {
      setTransactionId(next.id);
      setDescription(next.description);
      setCategory(next.category);
    };
    const pick = (id: string) => {
      suggestion.onCategorySelected(id);
      setCategory(id);
    };
    return { ...suggestion, category, setDescription, pick, load };
  });
  const form = () => view.result.current;
  const wait = (ms = 300) => act(() => vi.advanceTimersByTimeAsync(ms));
  const type = async (text: string) => {
    act(() => form().setDescription(text));
    await wait();
  };
  const open = (next: Parameters<ReturnType<typeof form>['load']>[0]) => act(() => form().load(next));
  return { form, wait, type, open, loadEngine, unmount: view.unmount };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it('fills the category only after the user stops typing', async () => {
  const { form, wait, loadEngine } = renderForm();
  act(() => form().setDescription('Ub'));
  await wait(200);
  act(() => form().setDescription('Uber'));
  await wait(200);
  expect(loadEngine).not.toHaveBeenCalled();
  expect(form()).toMatchObject({ mode: 'none', category: '', isSuggesting: true });
  await wait(100);
  expect(form()).toMatchObject({ mode: 'suggested', category: 'ride', isSuggesting: false });
});

it('updates and withdraws its own choice as the description changes', async () => {
  const { form, type } = renderForm();
  await type('Uber');
  await type('Carrefour');
  expect(form()).toMatchObject({ mode: 'suggested', category: 'market' });
  await type('algo desconhecido');
  expect(form()).toMatchObject({ mode: 'none', category: '', suggestion: null });
  await type('Uber');
  await type('');
  expect(form()).toMatchObject({ mode: 'none', category: '' });
});

it('never overwrites a manual choice, even one equal to the suggestion', async () => {
  const { form, type } = renderForm();
  await type('Uber');
  act(() => form().pick('ride'));
  expect(form()).toMatchObject({ mode: 'manual', suggestion: null });
  await type('Carrefour');
  expect(form()).toMatchObject({ mode: 'manual', category: 'ride' });
});

it('drops a pending answer when the user picks a category', async () => {
  const { form, wait } = renderForm();
  act(() => form().setDescription('Uber'));
  await wait(299);
  act(() => form().pick('other'));
  await wait();
  expect(form()).toMatchObject({ mode: 'manual', category: 'other', isSuggesting: false });
});

it('leaves the field empty after a manual choice is cleared, and offers the suggestion', async () => {
  const { form, wait, type } = renderForm();
  act(() => form().pick('other'));
  await type('Uber');
  expect(form().category).toBe('other');
  act(() => form().pick(''));
  await wait();
  expect(form()).toMatchObject({ mode: 'none', category: '' });
  expect(form().suggestion?.categoryId).toBe('ride');
});

it('forgets what happened with a transaction when another one is opened in the same form', async () => {
  const { form, wait, type, open } = renderForm();
  await type('Uber');
  open({ id: 'saved', description: 'Carrefour', category: 'ride' });
  await wait();
  expect(form()).toMatchObject({ mode: 'manual', category: 'ride' });
});

it('offers a removed suggestion without filling it again until the description changes', async () => {
  const { form, wait, type } = renderForm();
  await type('Uber');
  act(() => form().pick(''));
  await wait();
  expect(form()).toMatchObject({ mode: 'none', category: '' });
  expect(form().suggestion?.categoryId).toBe('ride');
  await type('Uber 12/03');
  expect(form().category).toBe('');
  await type('Uber viagem');
  expect(form().category).toBe('ride');
});

it('leaves a categorized transaction alone and suggests for an uncategorized one', async () => {
  const saved = renderForm({ description: 'Uber', category: 'other' });
  await saved.wait();
  expect(saved.form()).toMatchObject({ mode: 'manual', category: 'other' });
  expect(saved.loadEngine).not.toHaveBeenCalled();

  const empty = renderForm({ description: 'Uber' });
  await empty.wait();
  expect(empty.form()).toMatchObject({ mode: 'suggested', category: 'ride' });
});

it('ignores a semantic answer that belongs to an older description', async () => {
  const answers: ((scores: Map<string, number>) => void)[] = [];
  const semanticScorer = { score: () => new Promise<Map<string, number>>((resolve) => { answers.push(resolve); }) };
  const { form, type } = renderForm({ semanticScorer });
  await type('primeira coisa');
  await type('segunda coisa');
  await act(async () => answers[1](new Map([['market', 1]])));
  await act(async () => answers[0](new Map([['ride', 1]])));
  expect(form().suggestion?.categoryId).toBe('market');
  expect(form()).toMatchObject({ category: '', isSuggesting: false });
});

it('keeps the rule suggestion when the semantic scorer fails', async () => {
  const { form, type } = renderForm({ semanticScorer: { score: () => Promise.reject(new Error('model not loaded')) } });
  await type('PIX uber');
  expect(form()).toMatchObject({ category: '', isSuggesting: false });
  expect(form().suggestion?.categoryId).toBe('ride');
});

it('tries again after the engine fails to load', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const working = new CategorySuggestionEngine({ categories, history: [] });
  const loadEngine = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(working);
  const { form, type } = renderForm({ loadEngine });
  await type('Uber');
  expect(form()).toMatchObject({ category: '', isSuggesting: false });
  await type('Uber centro');
  expect(form().category).toBe('ride');
  expect(warn).toHaveBeenCalledOnce();
});
