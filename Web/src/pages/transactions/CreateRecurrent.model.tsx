import { useEffect, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useForm } from "react-hook-form";

import type { SelectListOption } from "@components/ui/select-list";
import { useDeleteRecord } from "@features/record-deletion";
import { RecurrentTransaction, RecurrentTransactionMetadata, toSignedValue, toStoredValue } from "@models";
import getRepositories, { waitUntilReady } from "@repositories";
import { nextMonthlyOccurrences } from "@utils/LocalDate";
import { CreateRecurrentViewModel, RecurrentDirection, RecurrentForm, ToPreviousRoute } from "@layouts/transactions/CreateRecurrent";
import { useFormSubmit } from "@pages/transactions/useFormSubmit";
import { buildAccountOptions } from "@pages/accounts/accountOptions";
import { buildHierarchicalCategoryOptions } from "@pages/categories/categorySelectOptions";

import { getRecurrentSourceId } from "./recurrentSource";
import { useCategoryField } from "./useCategoryField";

/** Same limit shown in the form, which submits without the native validation. */
const MAX_RECURRENCE_DAY = 28;

function buildCardOptions(): SelectListOption[] {
  return getRepositories().creditCards.getCacheWithBank().map((card) => ({
    label: card.name,
    value: card.id,
    iconUrl: card.bank.logoUrl,
  }));
}

export function useCreateRecurrentModel(): CreateRecurrentViewModel {
  const navigate = useNavigate();
  const { id } = useParams<{ id?: string }>();
  const isEdit = !!id;
  const [searchParams] = useSearchParams();
  /** Set when the form is opened from a timeline filtered by one account. */
  const filteredAccount = searchParams.get("account");
  const [registry, setRegistry] = useState<RecurrentTransaction | null>(null);
  const [accounts, setAccounts] = useState<SelectListOption[]>([]);
  const [cards, setCards] = useState<SelectListOption[]>([]);
  const [categories, setCategories] = useState<SelectListOption[]>([]);
  const [chosenDirection, setChosenDirection] = useState<RecurrentDirection | null>(null);

  const { register, handleSubmit, setValue, watch, reset } = useForm<RecurrentForm>({
    defaultValues: {
      type: "account",
      accountOrCard: "",
      amount: 0,
      recurrenceDay: 1,
      description: "",
      category: "",
      tags: [],
      notes: "",
    },
  });

  useEffect(() => {
    let active = true;
    let dispose: Array<() => void> = [];

    /** An archived account stays offered to the recurrence that already uses it. */
    let inUse: string | undefined;
    const syncOptions = () => {
      if (!active) return;
      setAccounts(buildAccountOptions([inUse]));
      setCards(buildCardOptions());
      setCategories(buildHierarchicalCategoryOptions(getRepositories().categories.getCache()));
    };

    const load = async () => {
      await waitUntilReady("accounts", "banks", "creditCards", "categories", "recurrentTransactions");
      if (!active) return;

      const repositories = getRepositories();
      const current = id ? repositories.recurrentTransactions.getLocalById(id) : undefined;
      if (id && (!current || current._deletedAt)) {
        navigate("/recurrents", { replace: true });
        return;
      }

      inUse = current && getRecurrentSourceId(current.recurrentMetadata);
      syncOptions();
      dispose = [
        repositories.accounts.addUpdatedEventListenner(syncOptions),
        repositories.creditCards.addUpdatedEventListenner(syncOptions),
        repositories.categories.addUpdatedEventListenner(syncOptions),
      ];

      setRegistry(current ?? null);
      if (current) {
        reset({
          type: current.recurrentMetadata?.isCreditCard ? "creditcard" : "account",
          accountOrCard: getRecurrentSourceId(current.recurrentMetadata),
          recurrenceDay: current.recurrentMetadata?.recurrentDay ?? 1,
          amount: Math.abs(current.value),
          description: current.description,
          category: current.categoryId || "",
          tags: current.tags || [],
          notes: current.observation || "",
        });
      }
    };

    load();

    return () => {
      active = false;
      dispose.forEach((unsubscribe) => unsubscribe());
    };
  }, [id, navigate, reset]);

  const type = watch("type");
  const recurrenceDay = watch("recurrenceDay");
  const amount = watch("amount");
  const accountOrCard = watch("accountOrCard");

  const storedDirection: RecurrentDirection = registry && toSignedValue(registry) > 0 ? "income" : "expense";
  // A card only takes expenses; an old card recurrence saved as income can still be corrected.
  const canChooseDirection = type === "account" || (!!registry?.recurrentMetadata?.isCreditCard && storedDirection === "income");
  const direction: RecurrentDirection = canChooseDirection ? chosenDirection ?? storedDirection : "expense";

  const categoryField = useCategoryField({
    watch,
    setValue,
    direction,
    transactionId: registry?.id,
  });

  // An account id is not valid for a card, and vice versa.
  useEffect(() => {
    const options = type === "creditcard" ? cards : accounts;
    if (options.length > 0 && !options.some((option) => option.value === accountOrCard)) {
      const preferred = options.find((option) => option.value === filteredAccount) ?? options[0];
      setValue("accountOrCard", isEdit ? "" : preferred.value);
    }
  }, [accountOrCard, accounts, cards, filteredAccount, isEdit, setValue, type]);

  function generatePreview() {
    return nextMonthlyOccurrences(recurrenceDay, 3);
  }

  const deletion = useDeleteRecord("recurrence", registry?.id, () => navigate("/recurrents"));

  const onSubmit = useFormSubmit(async (data: RecurrentForm) => {
    if (isEdit && !registry) return false;

    const isCreditCard = data.type === "creditcard";
    const hasSource = (isCreditCard ? cards : accounts).some((option) => option.value === data.accountOrCard);
    if (!hasSource || !data.description.trim() || !data.amount) {
      window.alert(Lang.commons.fillAllFields);
      return false;
    }

    // The assistant accepts days up to 31: keep them while the day is not edited.
    const isUnchangedDay = data.recurrenceDay === registry?.recurrentMetadata?.recurrentDay;
    const isValidDay = Number.isInteger(data.recurrenceDay) && data.recurrenceDay >= 1 && data.recurrenceDay <= MAX_RECURRENCE_DAY;
    if (!isUnchangedDay && !isValidDay) {
      window.alert(Lang.recurrent.recurrenceDayDescription);
      return false;
    }

    const recurrentMetadata: RecurrentTransactionMetadata = {
      recurrentId: registry?.recurrentMetadata?.recurrentId || crypto.randomUUID(),
      recurrentType: "monthly",
      recurrentDay: data.recurrenceDay,
      ...(isCreditCard
        ? { isCreditCard: true, cardId: data.accountOrCard }
        : { isCreditCard: false, accountId: data.accountOrCard }),
    };
    const signedValue = Math.abs(data.amount) * (direction === "income" ? 1 : -1);

    await getRepositories().recurrentTransactions.set(new RecurrentTransaction(
      registry?.id || "",
      recurrentMetadata,
      toStoredValue(signedValue, isCreditCard),
      data.description.trim(),
      registry?.date || new Date(),
      data.category || undefined,
      data.notes || undefined,
      data.tags || [],
    ));
    navigate("/recurrents");
  });

  return {
    navigate: (route) => {
      if (route instanceof ToPreviousRoute) {
        navigate(-1);
        return;
      }
      navigate("/recurrents");
    },
    isEdit,
    register,
    handleSubmit,
    setValue: categoryField.setValue,
    watch,
    onSubmit,
    type,
    direction,
    canChooseDirection,
    setDirection: setChosenDirection,
    recurrenceDay,
    amount,
    generatePreview,
    accounts,
    categories,
    categorySuggestion: categoryField.categorySuggestion,
    deletion,
    cards,
  };
}
