import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";

import { toast } from "@hooks/use-toast";
import getRepositories, { waitUntilLocal } from "@repositories";
import { useCollectionStatus } from "@pages/core/useCollectionStatus";
import { getBalanceStatus, getServices } from "@services";
import type { BalanceStatus } from "@components/BalanceValue";
import { WithInfoAccount } from "@models";
import {
  Account,
  AccountsListViewModel,
  AccountsRoute,
  ToCreateAccountRoute,
  ToEditAccountRoute,
  ToMoreRoute,
} from "@layouts/accounts/AccountsList";

function toVisualAccounts(accounts: WithInfoAccount[]): Omit<Account, "balance">[] {
  return accounts.map((account) => ({
    id: String(account.id),
    name: account.name,
    bank: account.bank.name,
    bankLogoUrl: account.bank.logoUrl,
    color: account.color || "#64748b",
    archived: !!account.archived,
  }));
}

export function useAccountsListModel(): AccountsListViewModel {
  const router = useNavigate();
  const { id } = useParams<{ id?: string }>();
  /** Null until they are read. */
  const [stored, setAccounts] = useState<Omit<Account, "balance">[] | null>(null);
  const accounts = stored ?? [];
  const [balances, setBalances] = useState<Map<string, number> | null>(null);
  const [balanceStatus, setBalanceStatus] = useState<BalanceStatus>("loading");
  const [showArchived, setShowArchived] = useState(false);
  const collection = useCollectionStatus("accounts");
  const status = collection === "known" && !stored ? "loading" : collection;

  useEffect(() => {
    let active = true;
    let dispose: Array<() => void> = [];

    const sync = () => {
      if (!active) return;
      setAccounts(toVisualAccounts(getRepositories().accounts.getCacheWithBank(true)));
    };

    const load = async () => {
      await waitUntilLocal("banks", "accounts");
      if (!active) return;

      sync();

      const repositories = getRepositories();
      dispose = [
        repositories.accounts.addUpdatedEventListenner(sync),
        getServices().balance.watch(
          () => repositories.accounts.getCache().map(({ id }) => id), undefined,
          (result) => {
            setBalances(result.accounts);
            setBalanceStatus(getBalanceStatus(result));
          },
        ),
      ];
    };

    load();

    return () => {
      active = false;
      dispose.forEach((unsubscribe) => unsubscribe());
    };
  }, []);

  function navigate(route: AccountsRoute) {
    switch (true) {
      case route instanceof ToMoreRoute:
        router("/settings");
        break;

      case route instanceof ToCreateAccountRoute:
        router("/accounts/create");
        break;

      case route instanceof ToEditAccountRoute:
        router(`/accounts/${route.accountId}`);
        break;

      default:
        console.warn("Unknown route type", route);
        break;
    }
  }

  async function unarchive(accountId: string) {
    try {
      await getRepositories().accounts.set({ id: accountId, archived: false }, true);
      toast({ title: Lang.accountArchive.unarchived });
    } catch (error) {
      console.error("Could not unarchive the account", error);
      toast({ variant: "destructive", title: Lang.accountArchive.unarchiveFailed });
    }
  }

  return {
    navigate,
    status,
    accounts: accounts
      .filter((account) => showArchived || !account.archived)
      .map((account) => ({ ...account, balance: balances?.get(account.id) ?? null })),
    balanceStatus,
    selectedAccountId: id,
    hasArchived: accounts.some((account) => account.archived),
    showArchived,
    setShowArchived,
    unarchive,
  };
}
