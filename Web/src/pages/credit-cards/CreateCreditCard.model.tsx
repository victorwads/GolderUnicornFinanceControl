import { useEffect, useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { useNavigate, useParams } from "react-router-dom";

import { SelectListOption } from "@components/ui/select-list";
import { CreditCard } from "@models";
import { useSingleSubmit } from "@pages/core/useSingleSubmit";
import getRepositories, { waitUntilReady } from "@repositories";
import {
  CreateCreditCardRoute,
  CreditCardForm,
  CreditCardViewModel,
  ToPreviousRoute,
} from "@layouts/credit-cards/CreateCreditCard";

function buildBrandOptions(): SelectListOption[] {
  return [
    { label: "Visa", value: "Visa", iconUrl: "visa.png" },
    { label: "Mastercard", value: "Mastercard", iconUrl: "mastercard.png" },
    { label: "American Express", value: "American Express", iconUrl: "amex.png" },
    { label: "Elo", value: "Elo", iconUrl: "elo.png" },
    { label: "Hipercard", value: "Hipercard", iconUrl: "hipercard.png" },
    { label: "Diners Club", value: "Diners Club", iconUrl: "diners.png" },
  ];
}

function buildAccountOptions(): SelectListOption[] {
  return getRepositories()
    .accounts
    .getCacheWithBank(false)
    .map((account) => ({
      label: account.name,
      value: account.id,
      iconUrl: account.bank.logoUrl,
      backgroundColor: account.color,
    }))
    .sort((left, right) => left.label.localeCompare(right.label));
}

export function useCreateCreditCardModel(): CreditCardViewModel {
  const router = useNavigate();
  const { id } = useParams<{ id?: string }>();
  const isEdit = !!id;
  const [accounts, setAccounts] = useState<SelectListOption[]>([]);
  const brands = useMemo(() => buildBrandOptions(), []);

  const { register, handleSubmit, setValue, watch, reset } = useForm<CreditCardForm>({
    defaultValues: {
      name: "",
      limit: 0,
      brand: "",
      account: "",
      closingDay: 1,
      dueDay: 10,
    },
  });

  useEffect(() => {
    let active = true;

    const load = async () => {
      await waitUntilReady("accounts", "banks", "creditCards");
      if (!active) return;

      setAccounts(buildAccountOptions());

      const creditCard = id ? getRepositories().creditCards.getLocalById(id) : undefined;
      if (!creditCard) return;

      reset({
        name: creditCard.name,
        limit: creditCard.limit,
        brand: creditCard.brand,
        account: creditCard.accountId,
        closingDay: creditCard.closingDay,
        dueDay: creditCard.dueDay,
      });
    };

    load();

    return () => {
      active = false;
    };
  }, [id, reset]);

  const onSubmit = useSingleSubmit(async (data: CreditCardForm) => {
    if (!data.name.trim() || !data.account || !data.brand) {
      window.alert(Lang.commons.fillAllFields);
      return false;
    }

    const current = id ? getRepositories().creditCards.getLocalById(id) : undefined;
    if (id && !current) return false;

    const nextCard = new CreditCard(
      current?.id || "",
      data.name.trim(),
      data.limit,
      data.brand,
      data.account,
      data.closingDay,
      data.dueDay,
      current?.archived ?? false,
      current?.importInfo,
    );

    await getRepositories().creditCards.set(nextCard);
    router("/creditcards");
  });

  function navigate(route: CreateCreditCardRoute) {
    switch (true) {
      case route instanceof ToPreviousRoute:
        router(-1);
        break;

      default:
        console.warn("Unknown route type", route);
        break;
    }
  }

  return {
    navigate,
    isEdit,
    register,
    handleSubmit,
    setValue,
    watch,
    onSubmit,
    brands,
    accounts,
  };
}
