import { useEffect, useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";

import { SelectListOption } from "@components/ui/select-list";
import {
  AddCreditCardTransactionRoute,
  AddCreditCardTransactionViewModel,
  CardEntryKind,
  CreditCardTransactionForm,
  InstallmentPreview,
  ToPreviousRoute,
} from "@layouts/credit-cards/AddCreditCardTransaction";
import { useDeleteRecord } from "@features/record-deletion";
import {
  addInvoiceMonths, CreditCardInstallment, CreditCardRegistry, getInvoiceDates, suggestChangedInvoice, suggestInvoice, toSignedValue,
  toStoredValue, WithInvoiceTime,
} from "@models";
import { parseLocalDate, resolveEditedDate, toDateInputValue } from "@utils/LocalDate";
import { buildHierarchicalCategoryOptions } from "@pages/categories/categorySelectOptions";
import { useCategoryField } from "@pages/transactions/useCategoryField";
import { useFormSubmit } from "@pages/transactions/useFormSubmit";
import { useOpening } from "@pages/transactions/useOpening";
import { buildTimelineReturnPath, isTimelineDetailPath } from "@pages/core/timelineDetailNavigation";
import getRepositories, { waitUntilReady } from "@repositories";

import { buildCardOptions } from "./cardOptions";
import { isCardDay } from "./cardDays";
import { splitInstallments } from "./installments";

/** Same limit shown in the form, which submits without the native validation. */
const MAX_INSTALLMENTS = 24;

function toInvoiceMonthValue(month: number, year: number) {
  return `${year}-${String(month).padStart(2, "0")}`;
}

function buildDefaultInvoiceMonth() {
  const now = new Date();
  const nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  return `${nextMonth.getFullYear()}-${String(nextMonth.getMonth() + 1).padStart(2, "0")}`;
}

export function useAddCreditCardTransactionModel(): AddCreditCardTransactionViewModel {
  const navigate = useNavigate();
  const location = useLocation();
  const { id, registryId } = useParams<{ id?: string; registryId?: string }>();
  const resolvedRegistryId = registryId || id;
  const [searchParams] = useSearchParams();
  const isEdit = !!resolvedRegistryId;

  const [cards, setCards] = useState<SelectListOption[]>([]);
  const [categories, setCategories] = useState<SelectListOption[]>([]);
  const [registry, setRegistry] = useState<CreditCardRegistry | null>(null);
  const { opening, attempt, setState, fail } = useOpening(resolvedRegistryId);

  const [chosenKind, setKind] = useState<CardEntryKind | null>(null);
  const { register, handleSubmit, setValue, watch, reset } = useForm<CreditCardTransactionForm>({
    defaultValues: {
      date: toDateInputValue(new Date()),
      card: "",
      invoiceMonth: buildDefaultInvoiceMonth(),
      amount: 0,
      description: "",
      category: "",
      tags: [],
      notes: "",
      isInstallment: false,
      installments: 1,
    },
  });

  useEffect(() => {
    let active = true;

    const load = async () => {
      // Never the whole collection of entries: creating reads none, editing only the opened one
      await waitUntilReady("creditCards", "categories");
      if (!active) return;

      const repositories = getRepositories();
      const availableCategories = buildHierarchicalCategoryOptions(repositories.categories.getCache());
      const found = resolvedRegistryId ? await repositories.creditCardsTransactions.loadById(resolvedRegistryId) : undefined;
      if (!active) return;
      if (resolvedRegistryId) setState(found && !found._deletedAt ? undefined : "missing");
      const currentRegistry = found && !found._deletedAt ? found : null;

      const availableCards = buildCardOptions([currentRegistry?.cardId]);
      setCards(availableCards);
      setCategories(availableCategories);
      setRegistry(currentRegistry);

      if (currentRegistry) {
        reset({
          card: currentRegistry.cardId,
          date: currentRegistry.date ? toDateInputValue(currentRegistry.date) : "",
          invoiceMonth: toInvoiceMonthValue(currentRegistry.month, currentRegistry.year),
          amount: Math.abs(currentRegistry.value),
          description: currentRegistry.description,
          category: currentRegistry.categoryId || "",
          tags: currentRegistry.tags || [],
          notes: currentRegistry.observation || "",
          isInstallment: false,
          installments: 1,
        });
        return;
      }

      const cardFromQuery = searchParams.get("card");
      // A card asked for and not offered, as an archived one, is not replaced by another: the person chooses
      const nextCardId = cardFromQuery
        ? availableCards.find((card) => card.value === cardFromQuery)?.value
        : availableCards[0]?.value;
      if (nextCardId) {
        setValue("card", nextCardId);
      }

      const categoryFromQuery = searchParams.get("category");
      if (categoryFromQuery) {
        setValue("category", categoryFromQuery);
      }
    };

    load().catch((error) => { if (active) fail(error); });

    return () => {
      active = false;
    };
  }, [attempt, fail, resolvedRegistryId, reset, searchParams, setState, setValue]);

  // Stored purchases are positive and refunds negative
  const kind: CardEntryKind = chosenKind ?? (registry && toSignedValue(registry) > 0 ? "refund" : "purchase");
  // A refund is never split; an installment of a purchase only offers it when it is already one
  const canChooseKind = !registry?.installment || toSignedValue(registry) > 0;

  const amount = watch("amount");
  const installments = watch("installments");
  const isInstallment = watch("isInstallment");
  const invoiceMonth = watch("invoiceMonth");

  const purchaseDate = watch("date");
  const cardId = watch("card");

  /** A month the person picked stays until another card is chosen. */
  const [isInvoiceChosen, setIsInvoiceChosen] = useState(false);
  useEffect(() => {
    const date = parseLocalDate(purchaseDate);
    const card = cards.length ? getRepositories().creditCards.getLocalById(cardId) : undefined;
    if (isInvoiceChosen || !card || !date) return;
    const suggested = registry
      // A saved entry keeps its invoice unless the card or the day changes
      ? suggestChangedInvoice(registry, getRepositories().creditCards.getLocalById(registry.cardId), { card, date }) ?? registry
      : suggestInvoice(card, date);
    setValue("invoiceMonth", toInvoiceMonthValue(suggested.month, suggested.year));
  }, [cardId, cards, isInvoiceChosen, purchaseDate, registry, setValue]);

  const invoicePeriod = useMemo(() => {
    const card = cards.length ? getRepositories().creditCards.getLocalById(cardId) : undefined;
    const [year, month] = (invoiceMonth || "").split("-").map(Number);
    return card && month && isCardDay(card.closingDay) && isCardDay(card.dueDay) ? getInvoiceDates(card, { month, year }) : undefined;
  }, [cardId, cards, invoiceMonth]);

  const installmentPreviews = useMemo(() => {
    if (isEdit || kind === "refund" || !isInstallment || !Number.isInteger(installments) || installments < 2 || installments > MAX_INSTALLMENTS || !amount || !invoiceMonth) return [];

    const [year, month] = invoiceMonth.split("-").map(Number);
    const previews: InstallmentPreview[] = [];
    // The same values that will be saved: the cents left over go to the first ones
    const values = splitInstallments(amount, installments);

    for (let index = 0; index < installments; index++) {
      const invoice = addInvoiceMonths({ month, year }, index);
      const previewMonth = String(invoice.month).padStart(2, "0");
      const previewYear = invoice.year;

      previews.push({
        id: index,
        date: `${previewMonth}/${previewYear}`,
        monthYear: `${previewYear}-${previewMonth}`,
        installmentNumber: index + 1,
        value: values[index],
        purchaseDate: parseLocalDate(purchaseDate),
        isPaid: index === 0,
      });
    }

    return previews;
  }, [amount, installments, invoiceMonth, isEdit, isInstallment, kind, purchaseDate]);

  const categoryField = useCategoryField({
    watch,
    setValue,
    direction: "expense",
    transactionId: registry?.id,
  });

  const setFormValue: typeof categoryField.setValue = (field, value, options) => {
    if (field === "card" && value !== cardId) setIsInvoiceChosen(false);
    if (field === "invoiceMonth") setIsInvoiceChosen(true);
    categoryField.setValue(field, value, options);
  };

  const navigateBack = () => {
    const returnTo = searchParams.get("returnTo");
    if (returnTo) {
      navigate(returnTo);
      return;
    }

    if (isTimelineDetailPath(location.pathname)) {
      navigate(buildTimelineReturnPath(location.search));
      return;
    }

    navigate(-1);
  };

  const deletion = useDeleteRecord("cardEntry", registry?.id, navigateBack);

  const onSubmit = useFormSubmit(async (data: CreditCardTransactionForm) => {
    if (isEdit && !registry) return false;

    if (!data.card || !data.description.trim() || !data.amount) {
      window.alert(Lang.commons.fillAllFields);
      return false;
    }

    const [year, month] = data.invoiceMonth.split("-").map(Number);
    const installments = data.isInstallment && kind === "purchase" ? data.installments : 1;
    if (isEdit && installments !== 1) {
      window.alert("Não é possível parcelar um lançamento existente. Desative o parcelamento para salvar.");
      return false;
    }
    if (!Number.isInteger(installments) || installments < 1 || installments > MAX_INSTALLMENTS) {
      window.alert(`O número de parcelas deve ser um inteiro entre 1 e ${MAX_INSTALLMENTS}.`);
      return false;
    }

    // An entry imported without a date stays so while none is typed
    const date = data.date ? resolveEditedDate(data.date, registry?.date) : registry && !registry.date ? registry.date : undefined;
    if (!date && !(registry && !registry.date)) {
      window.alert(Lang.commons.fillAllFields);
      return false;
    }
    const createEntry = (id: string, value: number, invoice: WithInvoiceTime, installment?: CreditCardInstallment) => (
      new CreditCardRegistry(
        id,
        data.card,
        invoice.month,
        invoice.year,
        date!,
        data.description.trim(),
        value,
        data.tags || [],
        data.category || undefined,
        data.notes || undefined,
        registry?.relatedInfo,
        installment
      )
    );

    const repository = getRepositories().creditCardsTransactions;
    if (installments === 1) {
      const value = toStoredValue(Math.abs(data.amount) * (kind === "refund" ? 1 : -1), true);
      await repository.set(createEntry(registry?.id || "", value, { month, year }, registry?.installment));
    } else {
      const groupId = crypto.randomUUID();
      await repository.saveAll(
        splitInstallments(data.amount, installments).map((value, index) => createEntry(
          repository.newId(),
          value,
          addInvoiceMonths({ month, year }, index),
          { groupId, number: index + 1, total: installments }
        ))
      );
    }
    navigateBack();
  });

  function onNavigate(route: AddCreditCardTransactionRoute) {
    switch (true) {
      case route instanceof ToPreviousRoute:
        navigateBack();
        break;

      default:
        console.warn("Unknown route type", route);
        break;
    }
  }

  return {
    navigate: onNavigate,
    isEdit,
    register,
    handleSubmit,
    setValue: setFormValue,
    invoicePeriod,
    watch,
    onSubmit,
    cards,
    categories,
    categorySuggestion: categoryField.categorySuggestion,
    deletion,
    opening,
    kind,
    canChooseKind,
    setKind,
    installmentPreviews,
  };
}
