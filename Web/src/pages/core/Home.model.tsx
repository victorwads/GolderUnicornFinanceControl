import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { CreditCard, Account, HomeViewModel } from "@layouts/core/Home";
import getRepositories, { CreditCardWithInfos, waitUntilLocal } from "@repositories";
import { WithInfoAccount } from "@models";
import { getCurrentUser } from "@configs";
import { getBalanceStatus, getServices, sumBalances } from "@services";
import type { BalanceStatus } from "@components/BalanceValue";
import type { CollectionStatus } from "@components/CollectionStatus";
import { watchCurrentInvoices } from "@pages/credit-cards/watchCurrentInvoices";
import { useCollectionStatus } from "./useCollectionStatus";
import routes from "@features/navigate";

export function useHomeModel(): HomeViewModel {
  const navigate = useNavigate();
  /** Null until they are read: an empty list means that there is none. */
  const [storedAccounts, setAccounts] = useState<Account[] | null>(null)
  const [storedCards, setCreditCards] = useState<(CreditCard & { archived: boolean })[] | null>(null)
  const [accountBalances, setAccountBalances] = useState<Record<string, number | undefined>>({});
  /** Null for the ones that are not on this device. */
  const [cardInvoices, setCardInvoices] = useState<Record<string, { name: string; value: number } | null>>({});
  const [totalBalance, setTotalBalance] = useState<number | null>(null);
  const [balanceStatus, setBalanceStatus] = useState<BalanceStatus>("loading");
  const accountsCollection = useCollectionStatus("accounts");
  const cardsCollection = useCollectionStatus("creditCards");
  const accounts = storedAccounts ?? [];
  const creditCards = storedCards ?? [];
  const accountsStatus = accountsCollection === "known" && !storedAccounts ? "loading" : accountsCollection;
  const cardsStatus = cardsCollection === "known" && !storedCards ? "loading" : cardsCollection;

  useEffect(() => {
    let active = true;
    let dispose: Array<() => void> = [];

    // The accounts and their balances do not wait for the names of the banks
    let areBanksKnown = false;
    const syncAccounts = () => {
      setAccounts(getRepositories().accounts.getCacheWithBank().map((account: WithInfoAccount) => ({
        id: account.id || '',
        name: account.name,
        bank: areBanksKnown ? account.bank.name : "",
        color: account.color || "bg-gray-500",
      })));
    };

    waitUntilLocal('accounts').then(() => {
      if (!active) return;
      const { accounts: repo } = getRepositories();
      syncAccounts();
      waitUntilLocal('banks').then(() => {
        if (!active) return;
        areBanksKnown = true;
        syncAccounts();
      }).catch((error) => console.error("Could not read the banks", error));
      dispose = [
        repo.addUpdatedEventListenner(syncAccounts),
        // Reads only the saved balances, when there are
        getServices().balance.watch(() => repo.getCache().map(({ id }) => id), undefined, (result) => {
          const { accounts: balances } = result;
          setBalanceStatus(getBalanceStatus(result));
          setAccountBalances(Object.fromEntries(balances));
          // Nothing known is not a total of zero
          setTotalBalance(getBalanceStatus(result) === "unavailable" ? null : sumBalances(
            repo.getCache().filter(({ includeInTotal }) => includeInTotal).map(({ id }) => balances.get(id) ?? 0)
          ));
        }),
      ];
    });
    return () => {
      active = false;
      dispose.forEach((stop) => stop());
    };
  }, [])

  useEffect(() => {
    let active = true;
    let dispose: Array<() => void> = [];

    const syncCards = () => {
      setCreditCards(getRepositories().creditCards.getCacheWithBank().map((creditCard: CreditCardWithInfos) => ({
        id: creditCard.id || '',
        name: creditCard.name,
        brand: creditCard.brand,
        archived: !!creditCard.archived,
      })));
    };
    waitUntilLocal('creditCards').then(() => {
      if (!active) return;
      syncCards();
      dispose = [
        getRepositories().creditCards.addUpdatedEventListenner(syncCards),
        watchCurrentInvoices((invoices) => {
          setCardInvoices(Object.fromEntries([...invoices].map(([id, invoice]) => (
            [id, invoice && { name: `${invoice.month.year}${String(invoice.month.month).padStart(2, "0")}`, value: invoice.total }]
          ))));
        }),
      ];
    });
    return () => {
      active = false;
      dispose.forEach((stop) => stop());
    };
  }, [])

  const [openAccordions, setOpenAccordions] = useState<string[]>(() => {
    const saved = localStorage.getItem('home-accordion-state');
    return saved ? JSON.parse(saved) : [];
  });

  useEffect(() => {
    localStorage.setItem('home-accordion-state', JSON.stringify(openAccordions));
  }, [openAccordions]);

  const handleAccordionChange = (accordionId: string) => (value: string) => {
    setOpenAccordions(prev => {
      if (value) {
        return [...prev.filter(id => id !== accordionId), accordionId];
      } else {
        return prev.filter(id => id !== accordionId);
      }
    });
  };

  // Build credit cards with loaded invoices
  const creditCardsWithValues: CreditCard[] = creditCards.map(({ archived, ...card }) => ({
    ...card,
    archived,
    invoice: cardInvoices[card.id]?.value ?? null,
    invoiceName: cardInvoices[card.id]?.name,
    isInvoiceMissing: cardInvoices[card.id] === null,
  }))
    // An archived card only matters while there is something to pay
    .filter(({ archived, invoice }) => !archived || !!invoice);

  // Without knowing the cards, or the invoice of one of them, the total would be wrong
  const invoices = creditCards.map(({ id }) => cardInvoices[id]);
  const invoicesStatus: CollectionStatus = cardsStatus !== "known" ? cardsStatus
    : invoices.includes(null) ? "missing" : invoices.includes(undefined as never) ? "loading" : "known";
  const totalInvoices = invoicesStatus === "known" ? sumBalances(invoices.map((invoice) => invoice!.value)) : null;

  // Of accounts that are not known there is no balance, not even zero, and the ones that just arrived are not in the total yet
  const isSummed = accounts.every(({ id }) => id in accountBalances);
  const shownBalanceStatus: BalanceStatus = accountsStatus === "missing" ? "unavailable"
    : accountsStatus === "loading" || (balanceStatus === "current" && !isSummed) ? "loading" : balanceStatus;

  const accountsWithBalances: Account[] = accounts.map(account => ({
    ...account,
    balance: accountBalances[account.id],
  }));

  return {
    userName: getCurrentUser()?.displayName || getCurrentUser()?.email?.split("@")[0] || "",
    navigate,
    toAccountTimeline: (accountId: string) => navigate(routes.timeline(accountId)),
    toCreditCardInvoice: (cardId: string, invoiceName: string) => navigate(routes.invoice(cardId, invoiceName)),
    creditCards: creditCardsWithValues,
    accounts: accountsWithBalances,
    totalInvoices,
    totalBalance: shownBalanceStatus === "loading" || shownBalanceStatus === "unavailable" ? null : totalBalance,
    balanceStatus: shownBalanceStatus,
    accountsStatus,
    cardsStatus,
    invoicesStatus,
    openAccordions,
    handleAccordionChange,
  };
}
