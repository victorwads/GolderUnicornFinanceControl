import { ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";

import getRepositories, { waitUntilReady } from "@repositories";
import { AccountsRegistry, CreditCard, CreditCardRegistry, RegistryType } from "@models";
import { parseOfx } from "@features/tabs/timeline/ofxParser";
import { analyzeOfxDuplicates, DuplicateAnalysisItem } from "./TimelineImportDuplicates.helper";
import { findImported, ImportEntry, toImportEntries } from "./timelineImportIdentity";

import { useSingleSubmit } from "./useSingleSubmit";
import { TimelineImportViewModel } from "@layouts/core/TimelineImport";

type ImportType = "account" | "credit";

interface TimelineImportState {
  importType: ImportType;
  selectedAccountId: string;
  selectedCardId: string;
  transactions: ImportEntry[];
  selectedPreviewIds: string[];
  fileName: string;
  isLoadingFile: boolean;
  /** Reading what already exists in the period of the file. */
  isComparing: boolean;
  isImporting: boolean;
  error: string | null;
  duplicateHints: Record<string, DuplicateAnalysisItem>;
}

let timelineImportScreenStateMemory: TimelineImportState | null = null;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The analysis compares entries up to one day apart. */
function getFileRange(entries: ImportEntry[]) {
  const times = entries.map(({ transaction }) => transaction.date.getTime());
  return {
    start: new Date(times.reduce((a, b) => Math.min(a, b)) - DAY_MS),
    end: new Date(times.reduce((a, b) => Math.max(a, b)) + 2 * DAY_MS),
  };
}

/**
 * What the account or card already has in the period of the file, whether or not it is in memory.
 * Null when part of the period could not be read: without it, importing could repeat entries.
 */
async function readExisting(
  type: ImportType, targetId: string, entries: ImportEntry[]
): Promise<Array<AccountsRegistry | CreditCardRegistry> | null> {
  const { accountTransactions, creditCardsTransactions } = getRepositories();
  const range = getFileRange(entries);
  const found: Array<AccountsRegistry | CreditCardRegistry> = [];
  const { complete } = type === "account"
    ? await accountTransactions.walk({ range }, (items) => { found.push(...items.filter(({ accountId }) => accountId === targetId)); })
    : await creditCardsTransactions.walk({ range }, (items) => { found.push(...items.filter(({ cardId }) => cardId === targetId)); });
  return complete ? found : null;
}

function resolveInvoiceReference(purchaseDate: Date, card: CreditCard) {
  const month = { month: purchaseDate.getMonth() + 1, year: purchaseDate.getFullYear() };
  return CreditCardRegistry.addInvoiceMonths(month, purchaseDate.getDate() > card.closingDay ? 1 : 0);
}

function formatDateLabel(date: Date, hasTime: boolean, hasSeconds: boolean): string {
  const datePart = date.toLocaleDateString(CurrentLangInfo.short);
  if (!hasTime) return datePart;

  const timePart = date.toLocaleTimeString(CurrentLangInfo.short, {
    hour: "2-digit",
    minute: "2-digit",
    second: hasSeconds ? "2-digit" : undefined,
  });

  return `${datePart} ${timePart}`;
}

export function useTimelineImportModel(): TimelineImportViewModel {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const repositories = getRepositories();

  const [cards, setCards] = useState<Array<{ id: string; name: string; iconUrl?: string; backgroundColor?: string }>>([]);
  const [accountOptions, setAccountOptions] = useState<Array<{ id: string; name: string; iconUrl?: string; backgroundColor?: string }>>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const defaultAccountId = searchParams.get("account") ?? "";
  const defaultCardId = searchParams.get("card") ?? "";

  const createEmptyState = useCallback((): TimelineImportState => ({
    importType: defaultCardId && !defaultAccountId ? "credit" : "account",
    selectedAccountId: defaultAccountId,
    selectedCardId: defaultCardId,
    transactions: [],
    selectedPreviewIds: [],
    fileName: "",
    isLoadingFile: false,
    isComparing: false,
    isImporting: false,
    error: null,
    duplicateHints: {},
  }), [defaultAccountId, defaultCardId]);

  const [state, setState] = useState<TimelineImportState>(() => {
    const kept = timelineImportScreenStateMemory;
    return kept ? { ...kept, isLoadingFile: false, isComparing: false, isImporting: false } : createEmptyState();
  });

  /** The same entry keeps its id when a failed import is tried again. */
  const importIds = useRef(new Map<string, string>());
  const [comparison, setComparison] = useState(0);

  const clearPersistedState = useCallback(() => {
    timelineImportScreenStateMemory = null;
    setState(createEmptyState());
  }, [createEmptyState]);

  useEffect(() => {
    // Without a file there is nothing to keep, and it would hide the account or card asked in the address
    timelineImportScreenStateMemory = state.transactions.length > 0 ? state : null;
  }, [state]);

  useEffect(() => {
    let active = true;
    let unsubscribers: Array<() => void> = [];

    const sync = () => {
      if (!active) return;

      // An import creates entries, and archived accounts do not take new ones
      const nextAccounts = repositories.accounts.getCacheWithBank(false).map((account) => ({
        id: account.id,
        name: account.name,
        iconUrl: account.bank.logoUrl,
        backgroundColor: account.color,
      }));
      const nextCards = repositories.creditCards.getCacheWithBank().map((card) => ({
        id: card.id,
        name: card.name,
        iconUrl: card.bank.logoUrl,
        backgroundColor: card.color,
      }));

      setCards(nextCards);
      setAccountOptions(nextAccounts);

      setState((prev) => ({
        ...prev,
        selectedAccountId: nextAccounts.some(({ id }) => id === prev.selectedAccountId) ? prev.selectedAccountId : nextAccounts[0]?.id || "",
        selectedCardId: prev.selectedCardId || nextCards[0]?.id || "",
      }));
    };

    const load = async () => {
      await waitUntilReady("accounts", "banks", "creditCards", "categories");
      if (!active) return;

      sync();

      unsubscribers = [
        repositories.accounts.addUpdatedEventListenner(sync),
        repositories.creditCards.addUpdatedEventListenner(sync),
      ];
    };

    load();

    return () => {
      active = false;
      unsubscribers.forEach((unsubscribe) => unsubscribe());
    };
  }, [repositories]);

  const setImportType = useCallback((type: ImportType) => {
    setState((prev) => ({ ...prev, importType: type, error: null }));
  }, []);

  const setSelectedAccountId = useCallback((id: string) => {
    setState((prev) => ({ ...prev, selectedAccountId: id, error: null }));
  }, []);

  const setSelectedCardId = useCallback((id: string) => {
    setState((prev) => ({ ...prev, selectedCardId: id, error: null }));
  }, []);

  const openFilePicker = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const onFileInputChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setState((prev) => ({ ...prev, isLoadingFile: true, error: null }));

    const reader = new FileReader();

    reader.onload = async () => {
      try {
        await new Promise((resolve) => setTimeout(resolve, 0));
        const raw = typeof reader.result === "string"
          ? reader.result
          : new TextDecoder().decode(reader.result as ArrayBuffer);

        const parsed = toImportEntries(parseOfx(raw));
        const selectedPreviewIds = parsed.map(({ previewId }) => previewId);
        importIds.current.clear();

        setState((prev) => ({
          ...prev,
          transactions: parsed,
          selectedPreviewIds,
          fileName: file.name,
          isLoadingFile: false,
          error: parsed.length === 0 ? Lang.timeline.importOfxNoTransactions : null,
          duplicateHints: {},
        }));
      } catch (error) {
        console.error("Error parsing OFX file", error);
        setState((prev) => ({
          ...prev,
          transactions: [],
          selectedPreviewIds: [],
          fileName: file.name,
          isLoadingFile: false,
          error: Lang.timeline.importOfxError,
          duplicateHints: {},
        }));
      }
    };

    reader.onerror = () => {
      setState((prev) => ({
        ...prev,
        transactions: [],
        selectedPreviewIds: [],
        fileName: file.name,
        isLoadingFile: false,
        error: Lang.timeline.importOfxError,
        duplicateHints: {},
      }));
    };

    reader.readAsText(file);
    event.target.value = "";
  }, []);

  const togglePreviewItem = useCallback((previewId: string) => {
    setState((prev) => {
      const isSelected = prev.selectedPreviewIds.includes(previewId);
      return {
        ...prev,
        selectedPreviewIds: isSelected
          ? prev.selectedPreviewIds.filter((id) => id !== previewId)
          : [...prev.selectedPreviewIds, previewId],
      };
    });
  }, []);

  const formatAmount = useCallback((value: number) => {
    return value.toLocaleString(CurrentLangInfo.short, {
      style: "currency",
      currency: "BRL",
      minimumFractionDigits: 2,
    });
  }, []);

  const categoriesById = useMemo(() => {
    return new Map(
      repositories.categories.getCache().map((category) => [category.id, category.name])
    );
  }, [repositories.categories]);

  const previewItems = useMemo(() => {
    const selectedSourceName = state.importType === "credit"
      ? cards.find((item) => item.id === state.selectedCardId)?.name
      : accountOptions.find((item) => item.id === state.selectedAccountId)?.name;

    return state.transactions.map(({ previewId, transaction }) => {
      const normalizedAmount = state.importType === "credit"
        ? Math.abs(transaction.amount)
        : transaction.amount;
      const duplicate = state.duplicateHints[previewId];
      const matched = duplicate?.matched;

      return {
        id: previewId,
        title: transaction.description,
        category: Lang.timeline.importOfx,
        account: selectedSourceName,
        amount: normalizedAmount,
        dateLabel: formatDateLabel(transaction.date, transaction.hasTime, transaction.hasSeconds),
        type: state.importType === "account" && transaction.amount >= 0 ? "income" as const : "expense" as const,
        transactionType: state.importType === "credit" ? "credit" as const : "debit" as const,
        selected: state.selectedPreviewIds.includes(previewId),
        duplicateState: duplicate?.state ?? "none",
        duplicateReason: duplicate?.reason,
        duplicateMatched: matched
          ? {
              ...matched,
              category: categoriesById.get(matched.categoryId || "") || "Sem categoria",
              dateLabel: matched.date.toLocaleString(CurrentLangInfo.short),
              type: matched.value >= 0 ? "income" as const : "expense" as const,
            }
          : undefined,
      };
    });
  }, [accountOptions, cards, state.transactions, state.importType, state.selectedAccountId, state.selectedCardId, state.selectedPreviewIds, state.duplicateHints, categoriesById]);

  const selectedAmounts = useMemo(() => {
    const selected = new Set(state.selectedPreviewIds);
    return state.transactions.filter(({ previewId }) => selected.has(previewId)).map(({ transaction }) => transaction.amount);
  }, [state.selectedPreviewIds, state.transactions]);
  const sumOf = (amounts: number[]) => amounts.reduce((total, amount) => total + Math.abs(amount), 0);
  const isCredit = state.importType === "credit";
  const previewIncome = isCredit ? 0 : sumOf(selectedAmounts.filter((amount) => amount > 0));
  const previewExpense = sumOf(isCredit ? selectedAmounts : selectedAmounts.filter((amount) => amount < 0));

  const selectedCount = state.selectedPreviewIds.length;
  const totalCount = state.transactions.length;
  const selectedWarningCount = useMemo(() => {
    return previewItems.filter((item) => item.selected && item.duplicateState === "warning").length;
  }, [previewItems]);

  const targetId = isCredit ? state.selectedCardId : state.selectedAccountId;

  useEffect(() => {
    const { importType, transactions } = state;
    if (!transactions.length || !targetId) return;
    let active = true;

    const compare = async () => {
      setState((prev) => ({ ...prev, isComparing: true }));
      const existing = await readExisting(importType, targetId, transactions).catch((error) => {
        console.error("Could not read the entries of the period", error);
        return null;
      });
      if (!active) return;
      if (!existing) {
        setState((prev) => ({ ...prev, isComparing: false, duplicateHints: {}, error: Lang.timeline.importOfxCannotCompare }));
        return;
      }

      const imported = findImported(transactions, existing);
      const importedIds = new Set([...imported.values()].map(({ id }) => id));
      // An entry already recognized cannot also be the duplicate of another one of the file
      const analysis = analyzeOfxDuplicates(
        transactions.filter(({ previewId }) => !imported.has(previewId)).map(({ transaction }) => transaction),
        existing.filter(({ id }) => !importedIds.has(id)),
      );
      const autoDeselected = new Set(analysis.autoDeselectedIds);
      const hints: TimelineImportState["duplicateHints"] = {};
      const deselected = new Set<string>();
      for (const { previewId, analysisId } of transactions) {
        const matched = imported.get(previewId);
        hints[previewId] = matched
          ? { state: "blocked", reason: Lang.timeline.importOfxAlreadyImported, matched }
          : analysis.byPreviewId[analysisId];
        if (matched || autoDeselected.has(analysisId)) deselected.add(previewId);
      }

      setState((prev) => ({
        ...prev,
        isComparing: false,
        selectedPreviewIds: prev.selectedPreviewIds.filter((id) => !deselected.has(id)),
        duplicateHints: hints,
      }));
    };

    void compare();
    return () => { active = false; };
  }, [state.importType, targetId, state.transactions, comparison]);

  const createRegistry = (entry: ImportEntry, importType: ImportType): AccountsRegistry | CreditCardRegistry => {
    const { identity, previewId, transaction: { amount, date, description, fitId } } = entry;
    const key = `${importType} ${targetId} ${previewId}`;
    const id = importIds.current.get(key) ?? crypto.randomUUID();
    importIds.current.set(key, id);
    const info = { source: "ofx", fileName: state.fileName, fitId: fitId ?? null, identity };

    if (importType === "account") {
      return new AccountsRegistry(
        id, RegistryType.ACCOUNT, targetId, Math.round(amount * 100) / 100, description, date, true, [],
        undefined, undefined, JSON.stringify(info),
      );
    }

    const card = repositories.creditCards.getLocalById(targetId);
    if (!card) throw new Error("Credit card not found");
    const { month, year } = resolveInvoiceReference(date, card);
    return new CreditCardRegistry(
      id, targetId, month, year, date, description, Math.round(Math.abs(amount) * 100) / 100, [],
      undefined, undefined, info,
    );
  };

  const importTransactions = useSingleSubmit(async () => {
    const { importType } = state;
    const fail = (error: string) => {
      setState((prev) => ({ ...prev, isImporting: false, error }));
      return false as const;
    };
    const selected = state.transactions.filter(({ previewId }) => state.selectedPreviewIds.includes(previewId));
    if (!selected.length) return fail(Lang.timeline.importOfxNoTransactions);
    if (!targetId) return fail(Lang.commons.fillAllFields);

    setState((prev) => ({ ...prev, isImporting: true, error: null }));
    const repository = importType === "account" ? repositories.accountTransactions : repositories.creditCardsTransactions;
    let registries: Array<AccountsRegistry | CreditCardRegistry> = [];
    try {
      // Read again: something may have been saved since the preview, here or in another device
      const existing = await readExisting(importType, targetId, state.transactions);
      if (!existing) return fail(Lang.timeline.importOfxCannotCompare);

      const imported = findImported(state.transactions, existing);
      registries = selected.filter(({ previewId }) => !imported.has(previewId)).map((entry) => createRegistry(entry, importType));
      await (repository.saveAll as (items: typeof registries) => Promise<unknown>).call(repository, registries);

      alert(Lang.timeline.importOfxDone(registries.length, selected.length - registries.length));
      clearPersistedState();
      navigate("/timeline");
    } catch (error) {
      console.error("OFX import failed", error);
      // It is saved in parts, and the first refused one ends the import
      const saved = registries.filter(({ id }) => repository.getLocalById(id)).length;
      if (!saved) return fail(Lang.timeline.importOfxError);
      setComparison((count) => count + 1);
      return fail(Lang.timeline.importOfxPartial(saved, registries.length - saved));
    }
  });

  const status = useMemo(() => {
    if (state.isLoadingFile || state.isComparing) return Lang.commons.loading;
    if (state.error) return state.error;
    if (state.transactions.length > 0) {
      return Lang.timeline.importOfxLoaded(state.transactions.length);
    }
    return null;
  }, [state.error, state.isLoadingFile, state.isComparing, state.transactions.length]);

  return {
    goBack: () => {
      clearPersistedState();
      navigate(-1);
    },
    importType: state.importType,
    setImportType,
    accountOptions,
    selectedAccountId: state.selectedAccountId,
    setSelectedAccountId,
    cardOptions: cards,
    selectedCardId: state.selectedCardId,
    setSelectedCardId,
    fileName: state.fileName,
    openFilePicker,
    onFileInputChange,
    fileInputRef,
    isLoadingFile: state.isLoadingFile || state.isComparing,
    isImporting: state.isImporting,
    error: state.error,
    status,
    previewItems,
    previewIncome,
    previewExpense,
    selectedCount,
    totalCount,
    selectedWarningCount,
    importTransactions,
    togglePreviewItem,
    hasPreview: previewItems.length > 0,
    formatAmount,
  };
}
