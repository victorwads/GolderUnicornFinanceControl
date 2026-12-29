import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";

import { toSignedValue } from "@models";
import getRepositories, { waitUntilReady } from "@repositories";
import { nextMonthlyOccurrences } from "@utils/LocalDate";

import { getRecurrentSourceId } from "./recurrentSource";
import {
  RecurrentsListViewModel,
  RecurrentsRoute,
  Recurrent,
  ToCreateRecurrentRoute,
  ToEditRecurrentRoute,
  ToMoreRoute,
} from "@layouts/transactions/RecurrentsList";

function toVisualRecurrents(): Recurrent[] {
  const repositories = getRepositories();

  return repositories.recurrentTransactions
    .getCache()
    .map((registry): Recurrent => {
      const category = registry.categoryId
        ? repositories.categories.getLocalById(registry.categoryId)
        : undefined;
      const metadata = registry.recurrentMetadata;
      const isCreditCard = metadata?.isCreditCard ?? false;
      const sourceId = getRecurrentSourceId(metadata);
      const account = (isCreditCard ? repositories.creditCards : repositories.accounts).getLocalById(sourceId)?.name;

      return {
        id: String(registry.id),
        title: registry.description,
        amount: registry.value,
        type: toSignedValue(registry) >= 0 ? "income" : "expense",
        frequency: "monthly",
        nextDate: nextMonthlyOccurrences(metadata?.recurrentDay || 1, 1)[0].toLocaleDateString(CurrentLangInfo.short),
        category: category?.name || Lang.recurrentList.noCategory,
        account: account || (isCreditCard ? Lang.creditcards.title : Lang.accounts.title),
        accountType: isCreditCard ? "creditCard" : "account",
        tags: registry.tags,
      };
    })
    .sort((left, right) => left.title.localeCompare(right.title));
}

export function useRecurrentsListModel(): RecurrentsListViewModel {
  const router = useNavigate();
  const [recurrents, setRecurrents] = useState<Recurrent[]>([]);

  useEffect(() => {
    let active = true;
    let dispose: (() => void) | undefined;

    const sync = () => {
      if (!active) return;
      setRecurrents(toVisualRecurrents());
    };

    const load = async () => {
      await waitUntilReady("recurrentTransactions", "accounts", "creditCards", "categories");
      if (!active) return;

      sync();
      dispose = getRepositories().recurrentTransactions.addUpdatedEventListenner(sync);
    };

    load();

    return () => {
      active = false;
      dispose?.();
    };
  }, []);

  function navigate(route: RecurrentsRoute) {
    switch (true) {
      case route instanceof ToMoreRoute:
        router("/settings");
        break;

      case route instanceof ToCreateRecurrentRoute:
        router("/recurrents/create");
        break;

      case route instanceof ToEditRecurrentRoute:
        router(`/recurrents/${route.recurrentId}`);
        break;

      default:
        console.warn("Unknown route type", route);
        break;
    }
  }

  return {
    navigate,
    recurrents,
    incomes: recurrents.filter((item) => item.type === "income"),
    expenses: recurrents.filter((item) => item.type === "expense"),
  };
}
