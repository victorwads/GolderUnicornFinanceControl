import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";

import { toast } from "@hooks/use-toast";
import getRepositories, { waitUntilReady } from "@repositories";
import { getServices } from "@services";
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
  const [accounts, setAccounts] = useState<Omit<Account, "balance">[]>([]);
  const [balances, setBalances] = useState<Map<string, number> | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  useEffect(() => {
    let active = true;
    let dispose: Array<() => void> = [];

    const sync = () => {
      if (!active) return;
      setAccounts(toVisualAccounts(getRepositories().accounts.getCacheWithBank(true)));
    };

    const load = async () => {
      await waitUntilReady("banks", "accounts");
      if (!active) return;

      sync();

      const repositories = getRepositories();
      dispose = [
        repositories.accounts.addUpdatedEventListenner(sync),
        getServices().balance.watch(
          () => repositories.accounts.getCache().map(({ id }) => id), undefined,
          ({ accounts, complete }) => { if (complete) setBalances(accounts); },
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
    accounts: accounts
      .filter((account) => showArchived || !account.archived)
      .map((account) => ({ ...account, balance: balances?.get(account.id) ?? null })),
    selectedAccountId: id,
    hasArchived: accounts.some((account) => account.archived),
    showArchived,
    setShowArchived,
    unarchive,
  };
}
