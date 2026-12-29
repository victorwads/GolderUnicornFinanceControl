import { useEffect, useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";

import { SelectListOption } from "@components/ui/select-list";
import {
  AddCreditCardTransactionRoute,
  AddCreditCardTransactionViewModel,
  CreditCardTransactionForm,
  InstallmentPreview,
  ToPreviousRoute,
} from "@layouts/credit-cards/AddCreditCardTransaction";
import { CreditCardInstallment, CreditCardRegistry, WithInvoiceTime } from "@models";
import { buildHierarchicalCategoryOptions } from "@pages/categories/categorySelectOptions";
import { useSingleSubmit } from "@pages/core/useSingleSubmit";
import { buildTimelineReturnPath, isTimelineDetailPath } from "@pages/core/timelineDetailNavigation";
import getRepositories, { waitUntilReady } from "@repositories";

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

function buildCardOptions(): SelectListOption[] {
  return getRepositories()
    .creditCards
    .getCacheWithBank()
    .map((card) => ({
      label: card.name,
      value: card.id,
      iconUrl: card.bank.logoUrl,
    }))
    .sort((left, right) => left.label.localeCompare(right.label));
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

  const { register, handleSubmit, setValue, watch, reset } = useForm<CreditCardTransactionForm>({
    defaultValues: {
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
      await waitUntilReady("creditCards", "creditCardsTransactions", "categories");
      if (!active) return;

      const repositories = getRepositories();
      const availableCards = buildCardOptions();
      const availableCategories = buildHierarchicalCategoryOptions(repositories.categories.getCache());
      const currentRegistry = resolvedRegistryId ? repositories.creditCardsTransactions.getLocalById(resolvedRegistryId) ?? null : null;

      setCards(availableCards);
      setCategories(availableCategories);
      setRegistry(currentRegistry);

      if (currentRegistry) {
        reset({
          card: currentRegistry.cardId,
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
      const nextCardId = cardFromQuery || availableCards[0]?.value || "";
      if (nextCardId) {
        setValue("card", nextCardId);
      }

      const categoryFromQuery = searchParams.get("category");
      if (categoryFromQuery) {
        setValue("category", categoryFromQuery);
      }
    };

    load();

    return () => {
      active = false;
    };
  }, [resolvedRegistryId, reset, searchParams, setValue]);

  const amount = watch("amount");
  const installments = watch("installments");
  const isInstallment = watch("isInstallment");
  const invoiceMonth = watch("invoiceMonth");

  const installmentValue = installments > 1 ? amount / installments : amount;

  const installmentPreviews = useMemo(() => {
    if (isEdit || !isInstallment || !Number.isInteger(installments) || installments < 2 || installments > MAX_INSTALLMENTS || !amount || !invoiceMonth) return [];

    const [year, month] = invoiceMonth.split("-").map(Number);
    const previews: InstallmentPreview[] = [];

    for (let index = 0; index < installments; index++) {
      const invoice = CreditCardRegistry.addInvoiceMonths({ month, year }, index);
      const previewMonth = String(invoice.month).padStart(2, "0");
      const previewYear = invoice.year;

      previews.push({
        id: index,
        date: `${previewMonth}/${previewYear}`,
        monthYear: `${previewYear}-${previewMonth}`,
        installmentNumber: index + 1,
        isPaid: index === 0,
      });
    }

    return previews;
  }, [amount, installments, invoiceMonth, isEdit, isInstallment]);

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

  const onSubmit = useSingleSubmit(async (data: CreditCardTransactionForm) => {
    if (isEdit && !registry) return false;

    if (!data.card || !data.description.trim() || !data.amount) {
      window.alert(Lang.commons.fillAllFields);
      return false;
    }

    const [year, month] = data.invoiceMonth.split("-").map(Number);
    const installments = data.isInstallment ? data.installments : 1;
    if (isEdit && installments !== 1) {
      window.alert("Não é possível parcelar um lançamento existente. Desative o parcelamento para salvar.");
      return false;
    }
    if (!Number.isInteger(installments) || installments < 1 || installments > MAX_INSTALLMENTS) {
      window.alert(`O número de parcelas deve ser um inteiro entre 1 e ${MAX_INSTALLMENTS}.`);
      return false;
    }

    const date = registry?.date || new Date();
    const createEntry = (id: string, value: number, invoice: WithInvoiceTime, installment?: CreditCardInstallment) => (
      new CreditCardRegistry(
        id,
        data.card,
        invoice.month,
        invoice.year,
        date,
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
      // Card entries are stored as positive for purchases and negative for refunds.
      const value = Math.abs(data.amount) * (registry && registry.value < 0 ? -1 : 1);
      await repository.set(createEntry(registry?.id || "", value, { month, year }, registry?.installment));
    } else {
      const groupId = crypto.randomUUID();
      await repository.saveAll(
        splitInstallments(data.amount, installments).map((value, index) => createEntry(
          crypto.randomUUID(),
          value,
          CreditCardRegistry.addInvoiceMonths({ month, year }, index),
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
    setValue,
    watch,
    onSubmit,
    cards,
    categories,
    installmentValue,
    installmentPreviews,
  };
}
