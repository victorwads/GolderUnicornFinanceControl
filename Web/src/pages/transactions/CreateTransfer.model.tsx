import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";

import { SelectListOption } from "@components/ui/select-list";
import {
  CreateTransferRoute,
  CreateTransferViewModel,
  ToPreviousRoute,
  TransferForm,
} from "@layouts/transactions/CreateTransfer";
import { useDeleteRecord } from "@features/record-deletion";
import { AccountsRegistry, TransferTransaction } from "@models";
import { buildAccountOptions } from "@pages/accounts/accountOptions";
import { buildTimelineReturnPath, isTimelineDetailPath } from "@pages/core/timelineDetailNavigation";
import { useFormSubmit } from "@pages/transactions/useFormSubmit";
import getRepositories, { waitUntilReady } from "@repositories";
import { getServices, isTransfer, type TransferLegs, withChanges } from "@services";
import { parseLocalDate, toDateInputValue } from "@utils/LocalDate";

import { useOpening } from "./useOpening";

const DEFAULT_DESCRIPTION = "Transferência";
const INCOMPLETE_TRANSFER_WARNING =
  "Esta transferência está incompleta: falta o vínculo com o lançamento da outra conta. Ela não pode ser alterada aqui.";

function toForm(registry: AccountsRegistry, legs: TransferLegs | undefined): TransferForm {
  const isSource = registry.value < 0;
  const { value, date, tags, observation } = legs?.source ?? registry;
  return {
    fromAccount: legs?.source.accountId ?? (isSource ? registry.accountId : ""),
    toAccount: legs?.target.accountId ?? (isSource ? "" : registry.accountId),
    amount: Math.abs(value),
    date: date ? toDateInputValue(date) : "",
    tags: tags || [],
    notes: observation || "",
  };
}

/** `warning` explains why the opened transfer cannot be saved. */
export function useCreateTransferModel(): CreateTransferViewModel & { warning?: string } {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { id } = useParams<{ id?: string }>();
  const isEdit = !!id;
  const [opened, setOpened] = useState<{ form: TransferForm; warning?: string } | null>(null);
  const [accounts, setAccounts] = useState<SelectListOption[]>([]);
  const { opening, attempt, setState, fail } = useOpening(id);

  const { register, handleSubmit, setValue, watch, reset } = useForm<TransferForm>({
    defaultValues: {
      fromAccount: "",
      toAccount: "",
      amount: 0,
      date: toDateInputValue(new Date()),
      tags: [],
      notes: "",
    },
  });

  useEffect(() => {
    let active = true;

    const options = (inUse?: string[]) =>
      buildAccountOptions(inUse).sort((left, right) => left.label.localeCompare(right.label));

    const load = async () => {
      // Never the whole collection of entries: creating reads none, editing only the two sides
      await waitUntilReady("accounts", "banks");
      if (!active) return;

      if (id) {
        const registry = await getRepositories().accountTransactions.loadById(id);
        if (!active) return;
        if (!registry || registry._deletedAt) {
          setState("missing");
          return;
        }
        if (!isTransfer(registry)) {
          navigate(buildTimelineReturnPath(location.search), { replace: true });
          return;
        }
        const { legs, mayBeElsewhere } = await getServices().transfers.loadTransferPair(registry);
        if (!active) return;
        if (mayBeElsewhere) {
          setState("offline");
          return;
        }
        const form = toForm(registry, legs);
        setAccounts(options([form.fromAccount, form.toAccount]));
        setOpened({ form, warning: legs ? undefined : INCOMPLETE_TRANSFER_WARNING });
        setState(undefined);
        reset(form);
        return;
      }

      const availableAccounts = options();
      setAccounts(availableAccounts);
      const accountFromQuery = searchParams.get("account") || "";
      const isOffered = availableAccounts.some((account) => account.value === accountFromQuery);
      const defaultFrom = isOffered ? accountFromQuery : availableAccounts[0]?.value || "";
      const defaultTo = availableAccounts.find((account) => account.value !== defaultFrom)?.value || "";

      if (defaultFrom) setValue("fromAccount", defaultFrom);
      if (defaultTo) setValue("toAccount", defaultTo);
    };

    load().catch((error) => { if (active) fail(error); });

    return () => {
      active = false;
    };
  }, [attempt, fail, id, location.search, navigate, reset, searchParams, setState, setValue]);

  function close() {
    navigate(isTimelineDetailPath(location.pathname) ? buildTimelineReturnPath(location.search) : "/timeline");
  }

  const deletion = useDeleteRecord("transfer", opened ? id : undefined, close);

  /** Applies only what the user changed to both sides, in one batch. */
  async function saveChanges(data: TransferForm, original: TransferForm, date: Date) {
    // Read again: the transfer may have changed or been deleted while the form was open.
    const registry = id ? await getRepositories().accountTransactions.loadById(id) : undefined;
    const legs = registry && !registry._deletedAt ? (await getServices().transfers.loadTransferPair(registry)).legs : undefined;
    if (!legs) {
      window.alert(INCOMPLETE_TRANSFER_WARNING);
      return false;
    }

    const changed = (field: keyof TransferForm) => JSON.stringify(data[field]) !== JSON.stringify(original[field]);
    const fields = (Object.keys(original) as (keyof TransferForm)[]).filter(changed);
    if (fields.length === 0) return;

    const transfer = {
      ...legs.source.transfer,
      sourceAccountId: data.fromAccount,
      targetAccountId: data.toAccount,
    };
    const accountsChanged = changed("fromAccount") || changed("toAccount");
    const update = (leg: TransferTransaction, accountId: string, direction: 1 | -1) => withChanges(leg, {
      ...(accountsChanged && { accountId, transfer }),
      ...(changed("amount") && { value: Math.abs(data.amount) * direction }),
      ...(changed("date") && { date }),
      ...(changed("tags") && { tags: data.tags }),
      ...(changed("notes") && {
        observation: data.notes || undefined,
        // The description repeats the notes unless it came from the assistant or an import.
        ...(leg.description === (original.notes.trim() || DEFAULT_DESCRIPTION) && {
          description: data.notes.trim() || DEFAULT_DESCRIPTION,
        }),
      }),
    });

    await getRepositories().accountTransactions.saveAll([
      update(legs.source, data.fromAccount, -1),
      update(legs.target, data.toAccount, 1),
    ]);
  }

  const onSubmit = useFormSubmit(async (data: TransferForm) => {
    if (isEdit && !opened) return false;
    if (opened?.warning) {
      window.alert(opened.warning);
      return false;
    }

    const description = data.notes.trim() || DEFAULT_DESCRIPTION;
    const amount = Math.abs(data.amount);

    const date = parseLocalDate(data.date);

    if (!data.fromAccount || !data.toAccount || !amount || !date) {
      window.alert(Lang.commons.fillAllFields);
      return false;
    }

    if (data.fromAccount === data.toAccount) {
      window.alert("A conta de origem e destino devem ser diferentes.");
      return false;
    }

    if (opened) {
      if (await saveChanges(data, opened.form, date) === false) return false;
      close();
      return;
    }

    const transfer = new TransferTransaction(
      "",
      {
        transferId: crypto.randomUUID(),
        sourceAccountId: data.fromAccount,
        targetAccountId: data.toAccount,
      },
      data.fromAccount,
      date,
      description,
      amount,
      data.tags || [],
      data.notes || undefined,
    );

    await getRepositories().accountTransactions.saveAll(transfer.toTuple());
    close();
  });

  function onNavigate(route: CreateTransferRoute) {
    switch (true) {
      case route instanceof ToPreviousRoute:
        if (isTimelineDetailPath(location.pathname)) {
          navigate(buildTimelineReturnPath(location.search));
          break;
        }
        navigate(-1);
        break;

      default:
        console.warn("Unknown route type", route);
        break;
    }
  }

  return {
    navigate: onNavigate,
    isEdit,
    warning: opened?.warning,
    deletion,
    opening,
    register,
    handleSubmit,
    setValue,
    watch,
    onSubmit,
    accounts,
  };
}
