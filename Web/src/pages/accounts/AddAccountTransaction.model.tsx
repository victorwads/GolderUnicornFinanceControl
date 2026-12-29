import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { useLocation, useNavigate, useParams } from "react-router-dom";

import { SelectListOption } from "@components/ui/select-list";
import { AccountTransactionForm, AccountTransactionRoute, AccountTransactionViewModel, ToPreviousRoute } from "@layouts/accounts/AddAccountTransaction";
import getRepositories, { waitUntilReady } from "@repositories";
import { AccountsRegistry, RegistryType } from "@models";
import { buildHierarchicalCategoryOptions } from "@pages/categories/categorySelectOptions";
import routes from "@features/navigate";
import { useDeleteRecord } from "@features/record-deletion";
import { isTransfer, withChanges } from "@pages/transactions/transferLegs";
import { useCategoryField } from "@pages/transactions/useCategoryField";
import { useFormSubmit } from "@pages/transactions/useFormSubmit";
import { useOpening } from "@pages/transactions/useOpening";
import { buildAccountOptions } from "./accountOptions";
import { buildTimelineReturnPath, isTimelineDetailPath } from "@pages/core/timelineDetailNavigation";
import { resolveEditedDate, toDateInputValue } from "@utils/LocalDate";

export function useAccountTransactionModel(): AccountTransactionViewModel {
  const navigate = useNavigate();
  const location = useLocation();
  const { id } = useParams<{ id?: string }>();

  const isExplicitIncomeRoute = location.pathname.includes("/income/");
  const [registry, setRegistry] = useState<AccountsRegistry | null>(null);
  const [accounts, setAccounts] = useState<SelectListOption[]>([]);
  const [categories, setCategories] = useState<SelectListOption[]>([]);
  const { opening, attempt, setState, fail } = useOpening(id);

  const { register, handleSubmit, setValue, watch, reset } = useForm<AccountTransactionForm>({
    defaultValues: {
      account: "",
      amount: 0,
      description: "",
      date: toDateInputValue(new Date()),
      category: "",
      tags: [],
      notes: "",
      isPaid: false,
    },
  });

  useEffect(() => {
    let active = true;

    const sync = async () => {
      // Never the whole collection of entries: creating reads none, editing only the opened one
      await waitUntilReady("accounts", "banks", "categories");
      if (!active) return;

      const repositories = getRepositories();
      setCategories(buildHierarchicalCategoryOptions(repositories.categories.getCache()));

      if (!id) {
        const availableAccounts = buildAccountOptions();
        setAccounts(availableAccounts);
        // Set when the form is opened from a timeline filtered by one account
        const filtered = new URLSearchParams(location.search).get("account");
        const preferred = availableAccounts.find((account) => account.value === filtered) ?? availableAccounts[0];
        if (preferred) {
          setValue("account", watch("account") || preferred.value);
        }
        return;
      }

      const existingRegistry = await repositories.accountTransactions.loadById(id);
      if (!active) return;
      if (!existingRegistry || existingRegistry._deletedAt) {
        setState("missing");
        return;
      }
      if (isTransfer(existingRegistry)) {
        // Only the transfer form changes both sides together.
        navigate(routes.timelineTransfer(id, location.search), { replace: true });
        return;
      }

      setAccounts(buildAccountOptions([existingRegistry.accountId]));
      setRegistry(existingRegistry);
      setState(undefined);
      reset({
        account: existingRegistry.accountId,
        amount: Math.abs(existingRegistry.value),
        description: existingRegistry.description,
        date: existingRegistry.date ? toDateInputValue(existingRegistry.date) : "",
        category: existingRegistry.categoryId || "",
        tags: existingRegistry.tags || [],
        notes: existingRegistry.observation || "",
        isPaid: existingRegistry.paid,
      });
    };

    sync().catch((error) => { if (active) fail(error); });

    return () => {
      active = false;
    };
  }, [attempt, fail, id, location.search, navigate, reset, setState, setValue, watch]);

  const isEdit = !!id;
  const [chosenIncome, setIsIncome] = useState<boolean | null>(null);
  const isIncome = chosenIncome ?? (registry ? registry.value >= 0 : isExplicitIncomeRoute);

  const categoryField = useCategoryField({
    watch,
    setValue,
    direction: isIncome ? "income" : "expense",
    transactionId: registry?.id,
  });

  const navigateBack = () => {
    if (isTimelineDetailPath(location.pathname)) {
      navigate(buildTimelineReturnPath(location.search));
      return;
    }

    navigate(-1);
  };

  const deletion = useDeleteRecord("accountEntry", registry?.id, navigateBack);

  function onNavigate(route: AccountTransactionRoute) {
    switch (true) {
      case route instanceof ToPreviousRoute:
        navigateBack();
        break;

      default:
        console.warn("Unknown route type", route);
        break;
    }
  }

  const onSubmit = useFormSubmit(async (data: AccountTransactionForm) => {
    if (isEdit && !registry) return false;

    const accountId = data.account;
    const date = resolveEditedDate(data.date, registry?.date);
    if (!accountId || !data.description.trim() || !date) {
      window.alert(Lang.commons.fillAllFields);
      return false;
    }

    const changes = {
      accountId,
      value: Math.abs(data.amount) * (isIncome ? 1 : -1),
      description: data.description.trim(),
      date,
      paid: data.isPaid,
      tags: data.tags || [],
      categoryId: data.category || undefined,
      observation: data.notes || undefined,
    };
    const created = () => new AccountsRegistry(
      "", RegistryType.ACCOUNT, changes.accountId, changes.value, changes.description, changes.date,
      changes.paid, changes.tags, changes.categoryId, changes.observation
    );

    await getRepositories().accountTransactions.set(registry ? withChanges(registry, changes) : created());
    if (isTimelineDetailPath(location.pathname)) {
      navigate(buildTimelineReturnPath(location.search));
      return;
    }

    navigate("/timeline");
  });

  return {
    navigate: onNavigate,
    isEdit,
    isIncome,
    setIsIncome,
    register,
    accounts,
    categories,
    categorySuggestion: categoryField.categorySuggestion,
    deletion,
    opening,
    handleSubmit,
    onSubmit,
    setValue: categoryField.setValue,
    watch,
  };
}
