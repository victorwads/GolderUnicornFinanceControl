import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useForm } from "react-hook-form";

import type { SelectListOption } from "@components/ui/select-list";
import { RecurrentTransaction, RecurrentTransactionMetadata, toSignedValue, toStoredValue } from "@models";
import getRepositories, { waitUntilReady } from "@repositories";
import { nextMonthlyOccurrences } from "@utils/LocalDate";
import { CreateRecurrentViewModel, RecurrentForm, ToPreviousRoute } from "@layouts/transactions/CreateRecurrent";
import { useSingleSubmit } from "@pages/core/useSingleSubmit";
import { buildHierarchicalCategoryOptions } from "@pages/categories/categorySelectOptions";

import { getRecurrentSourceId } from "./recurrentSource";

/** Same limit shown in the form, which submits without the native validation. */
const MAX_RECURRENCE_DAY = 28;

function buildAccountOptions(): SelectListOption[] {
  return getRepositories().accounts.getCacheWithBank(true).map((account) => ({
    label: account.name,
    value: account.id,
    iconUrl: account.bank.logoUrl,
    backgroundColor: account.color,
  }));
}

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
  const [registry, setRegistry] = useState<RecurrentTransaction | null>(null);
  const [accounts, setAccounts] = useState<SelectListOption[]>([]);
  const [cards, setCards] = useState<SelectListOption[]>([]);
  const [categories, setCategories] = useState<SelectListOption[]>([]);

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

    const syncOptions = () => {
      if (!active) return;
      setAccounts(buildAccountOptions());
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

  // An account id is not valid for a card, and vice versa.
  useEffect(() => {
    const options = type === "creditcard" ? cards : accounts;
    if (options.length > 0 && !options.some((option) => option.value === accountOrCard)) {
      setValue("accountOrCard", isEdit ? "" : options[0].value);
    }
  }, [accountOrCard, accounts, cards, isEdit, setValue, type]);

  function generatePreview() {
    return nextMonthlyOccurrences(recurrenceDay, 3);
  }

  const onSubmit = useSingleSubmit(async (data: RecurrentForm) => {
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
    // The form has no income option: new recurrences are expenses and saved ones keep their direction.
    const isIncome = !!registry && toSignedValue(registry) > 0;
    const signedValue = Math.abs(data.amount) * (isIncome ? 1 : -1);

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
    setValue,
    watch,
    onSubmit,
    type,
    recurrenceDay,
    amount,
    generatePreview,
    accounts,
    categories,
    cards,
  };
}
