import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { CreditCard, Account, HomeViewModel } from "@layouts/core/Home";
import getRepositories, { CreditCardWithInfos, waitUntilReady } from "@repositories";
import { WithInfoAccount } from "@models";
import { getCurrentUser } from "@configs";
import { getServices, sumBalances } from "@services";
import routes from "@features/navigate";

export function useHomeModel(): HomeViewModel {
  const navigate = useNavigate();
  const [accounts, setAccounts] = useState<Account[]>([])
  const [creditCards, setCreditCards] = useState<(CreditCard & { archived: boolean })[]>([])
  const [accountBalances, setAccountBalances] = useState<Record<string, number | undefined>>({});
  const [cardInvoices, setCardInvoices] = useState<Record<string, { name: string; value: number | null }>>({});
  const [totalBalance, setTotalBalance] = useState<number | null>(null);
  const [totalInvoices, setTotalInvoices] = useState<number | null>(null);

  useEffect(() => {
    let active = true;
    let dispose: Array<() => void> = [];

    const syncAccounts = () => {
      setAccounts(getRepositories().accounts.getCacheWithBank().map((account: WithInfoAccount) => ({
        id: account.id || '',
        name: account.name,
        bank: account.bank.name,
        color: account.color || "bg-gray-500",
      })));
    };

    waitUntilReady('banks', 'accounts').then(() => {
      if (!active) return;
      const { accounts: repo } = getRepositories();
      syncAccounts();
      dispose = [
        repo.addUpdatedEventListenner(syncAccounts),
        // Reads only the saved balances and the current month
        getServices().balance.watch(() => repo.getCache().map(({ id }) => id), undefined, ({ accounts: balances, complete }) => {
          // With entries missing on this device the values would be wrong: keep the last ones
          if (!complete) return;
          setAccountBalances(Object.fromEntries(balances));
          setTotalBalance(sumBalances(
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
    waitUntilReady('creditCards').then(() => {
      if (!active) return;
      const { creditCards: cards } = getRepositories();
      const watch = () => getServices().invoices.watchCurrent(() => cards.getCache(), (invoices) => {
        setCardInvoices(Object.fromEntries([...invoices].map(([id, { month: { year, month }, total }]) => (
          [id, { name: `${year}${String(month).padStart(2, "0")}`, value: total }]
        ))));
      }, (error) => console.error("Could not load the invoices", error));

      syncCards();
      let stop = watch();
      dispose = [
        () => stop(),
        cards.addUpdatedEventListenner(() => {
          syncCards();
          stop();
          stop = watch();
        }),
      ];
    });
    return () => {
      active = false;
      dispose.forEach((stop) => stop());
    };
  }, [])

  useEffect(() => {
    const loadedInvoices = Object.values(cardInvoices)
      .map((invoice) => invoice.value)
      .filter(i => i !== null) as number[];
    if (loadedInvoices.length === creditCards.length) {
      setTotalInvoices(sumBalances(loadedInvoices));
    }
  }, [cardInvoices, creditCards.length]);
  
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
  }))
    // An archived card only matters while there is something to pay
    .filter(({ archived, invoice }) => !archived || !!invoice);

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
    totalBalance,
    openAccordions,
    handleAccordionChange,
  };
}
