import { useEffect, useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { useLocation, useNavigate, useParams } from "react-router-dom";

import { SelectListOption } from "@components/ui/select-list";
import { AccountTransactionForm, AccountTransactionRoute, AccountTransactionViewModel, ToPreviousRoute } from "@layouts/accounts/AddAccountTransaction";
import getRepositories, { waitUntilReady } from "@repositories";
import { AccountsRegistry, RegistryType } from "@models";
import { buildHierarchicalCategoryOptions } from "@pages/categories/categorySelectOptions";
import routes from "@features/navigate";
import { isTransfer, withChanges } from "@pages/transactions/transferLegs";
import { useSingleSubmit } from "@pages/core/useSingleSubmit";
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
      await waitUntilReady("accounts", "banks", "categories", "accountTransactions");
      if (!active) return;

      const repositories = getRepositories();
      const availableAccounts = repositories.accounts.getCacheWithBank(true).map<SelectListOption>((account) => ({
        label: account.name,
        value: account.id,
        iconUrl: account.bank.logoUrl,
        backgroundColor: account.color,
      }));

      const availableCategories = buildHierarchicalCategoryOptions(repositories.categories.getCache());

      setAccounts(availableAccounts);
      setCategories(availableCategories);

      if (!id) {
        if (availableAccounts[0]) {
          setValue("account", watch("account") || availableAccounts[0].value);
        }
        return;
      }

      const existingRegistry = repositories.accountTransactions.getLocalById(id);
      if (!existingRegistry || existingRegistry._deletedAt) {
        navigate(buildTimelineReturnPath(location.search), { replace: true });
        return;
      }
      if (isTransfer(existingRegistry)) {
        // Only the transfer form changes both sides together.
        navigate(routes.timelineTransfer(id, location.search), { replace: true });
        return;
      }

      setRegistry(existingRegistry);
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

    sync();

    return () => {
      active = false;
    };
  }, [id, location.search, navigate, reset, setValue, watch]);

  const isEdit = !!id;
  const isIncome = useMemo(() => {
    if (registry) return registry.value >= 0;
    return isExplicitIncomeRoute;
  }, [isExplicitIncomeRoute, registry]);

  const navigateBack = () => {
    if (isTimelineDetailPath(location.pathname)) {
      navigate(buildTimelineReturnPath(location.search));
      return;
    }

    navigate(-1);
  };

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

  const onSubmit = useSingleSubmit(async (data: AccountTransactionForm) => {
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
    register,
    accounts,
    categories,
    handleSubmit,
    onSubmit,
    setValue,
    watch,
  };
}
