import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import type { SelectListOption } from "@components/ui/select-list";
import {
  advanceReview, learnChoice, resolveDecision, startReview, toSuggestionInput, userCategories,
  type CategorySuggestion, type CategorySuggestionEngine, type ReviewAction, type ReviewedTransaction, type ReviewState,
} from "@features/categorization";
import { CategoryReviewViewModel, ToTimelineRoute } from "@layouts/transactions/CategoryReview";
import { AccountsRegistry, CreditCardRegistry, toSignedValue } from "@models";
import { buildHierarchicalCategoryOptions } from "@pages/categories/categorySelectOptions";
import { buildTimelineReturnPath } from "@pages/core/timelineDetailNavigation";
import getRepositories, { waitUntilReady } from "@repositories";
import { getServices } from "@services";

function getSourceName(transaction: ReviewedTransaction): string {
  const { accounts, creditCards } = getRepositories();
  const { cardId } = transaction as Partial<CreditCardRegistry>;
  const source = cardId ? creditCards.getLocalById(cardId) : accounts.getLocalById((transaction as AccountsRegistry).accountId);
  return source?.name ?? "";
}

export function useCategoryReviewModel(): CategoryReviewViewModel {
  const navigate = useNavigate();
  const location = useLocation();

  const [review, setReview] = useState<ReviewState<ReviewedTransaction[]> | null>(null);
  const [engine, setEngine] = useState<CategorySuggestionEngine | null>(null);
  const [categories, setCategories] = useState<SelectListOption[]>([]);
  const [hasLoadError, setHasLoadError] = useState(false);
  const [isPartial, setIsPartial] = useState(false);
  const [refined, setRefined] = useState<{ item: ReviewedTransaction; suggestion: CategorySuggestion | null } | null>(null);
  const [chosenId, setChosenId] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [hasSaveError, setHasSaveError] = useState(false);
  const saving = useRef(false);
  const mounted = useRef(true);

  const load = useCallback(async () => {
    setHasLoadError(false);
    try {
      await waitUntilReady();
      const { categorization } = getServices();
      const [{ groups, isPartial: isMissingHistory }, loadedEngine] = await Promise.all([
        categorization.loadUncategorizedTransactions(), categorization.loadCategorySuggestionEngine(), waitUntilReady("accounts", "creditCards"),
      ]);
      if (!mounted.current) return;
      setCategories(buildHierarchicalCategoryOptions(userCategories(getRepositories().categories.getCache())));
      setEngine(loadedEngine);
      setIsPartial(isMissingHistory);
      setReview(startReview(groups));
    } catch (error) {
      console.error("Could not load the category review", error);
      if (mounted.current) setHasLoadError(true);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    load();
    return () => { mounted.current = false; };
  }, [load]);

  /** An installment purchase is reviewed once, by its first entry. */
  const group = review?.pending[0];
  const item = group?.[0];
  const base = useMemo(() => (engine && item ? engine.suggest(toSuggestionInput(item)) : null), [engine, item]);
  const suggestion = refined && refined.item === item ? refined.suggestion : base;

  useEffect(() => {
    if (!engine || !item || base?.shouldAutoFill) return;
    const request = new AbortController();
    engine.suggestWithSemantics(toSuggestionInput(item), request.signal)
      .then((next) => { if (!request.signal.aborted) setRefined({ item, suggestion: next }); })
      .catch(() => undefined); // Rules and history already answered.
    return () => request.abort();
  }, [base, engine, item]);

  async function decide(action: ReviewAction) {
    if (saving.current || !review || !engine) return;
    const decision = resolveDecision(review, action, suggestion);
    setHasSaveError(false);
    if (decision.categoryId) {
      saving.current = true;
      setIsSaving(true);
      try {
        await getServices().categorization.saveReviewedCategory(decision.item, decision.categoryId);
        learnChoice(engine, decision.item[0], decision.categoryId);
      } catch (error) {
        console.error("Could not save the reviewed category", error);
        if (mounted.current) setHasSaveError(true);
        return;
      } finally {
        saving.current = false;
        if (mounted.current) setIsSaving(false);
      }
    }
    if (!mounted.current) return;
    setChosenId("");
    setReview((current) => current && advanceReview(current, decision));
  }

  const decisions = review?.decisions ?? [];
  const skipped = decisions.filter(({ categoryId }) => !categoryId).length;
  const total = decisions.length + (review?.pending.length ?? 0);
  const status = hasLoadError ? "error" : !review ? "loading" : item ? "reviewing" : total > 0 ? "finished" : "empty";

  return {
    navigate: (route) => {
      if (route instanceof ToTimelineRoute) navigate(buildTimelineReturnPath(location.search));
      else console.warn("Unknown route type", route);
    },
    status,
    isPartial,
    item: item && group && {
      description: item.description,
      amount: group.reduce((total, entry) => total + toSignedValue(entry), 0),
      installments: group.length,
      date: item.date?.getTime() ? item.date : undefined,
      source: getSourceName(item),
    },
    progress: { current: decisions.length + 1, total },
    summary: { categorized: decisions.length - skipped, skipped },
    categories,
    selectedCategoryId: chosenId || suggestion?.categoryId || "",
    isSuggested: !chosenId && !!suggestion,
    isSaving,
    hasSaveError,
    selectCategory: setChosenId,
    confirm: () => decide(chosenId ? { type: "change", categoryId: chosenId } : { type: "confirm" }),
    skip: () => decide({ type: "skip" }),
    retry: load,
  };
}
