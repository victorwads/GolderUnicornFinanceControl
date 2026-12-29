import { BalanceCard } from "@components/BalanceCard";
import { BalanceStatus, BalanceValue } from "@components/BalanceValue";
import { CollectionStatus, describeCollection, MissingValue } from "@components/CollectionStatus";
import { QuickActions } from "@components/QuickActions";
import { Card } from "@components/ui/card";
import { CreditCard, Wallet } from "lucide-react";
import { Skeleton } from "@components/ui/skeleton";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@components/ui/accordion";

interface HomeProps {
  model: HomeViewModel;
}

export default function Home({ model }: HomeProps) {
  const {
    creditCards,
    accounts,
    totalInvoices,
    totalBalance,
    balanceStatus,
    accountsStatus,
    cardsStatus,
    invoicesStatus,
    openAccordions,
    handleAccordionChange,
    userName,
    toAccountTimeline,
    toCreditCardInvoice,
  } = model;
  const locale = CurrentLangInfo.short;
  const formatCurrency = (value: number) =>
    value.toLocaleString(locale, {
      style: "currency",
      currency: "BRL",
      minimumFractionDigits: 2,
    });

  return (
    <div className="max-w-7xl mx-auto p-4 space-y-6 animate-fade-in">
      <header className="pt-4 pb-2">
        <h1 className="text-2xl font-bold text-foreground">{Lang.visual.home.greeting(userName)}</h1>
        <p className="text-muted-foreground">{Lang.visual.home.subtitle}</p>
      </header>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <BalanceCard accountsText={describeCollection(accountsStatus, Lang.visual.home.accountsActive(accounts.length))} totalBalance={totalBalance} status={balanceStatus} />

        <section>
          <h2 className="text-lg font-semibold text-foreground mb-3">{Lang.visual.home.quickActions}</h2>
          <QuickActions />
        </section>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Accordion 
          type="single" 
          collapsible
          value={openAccordions.includes('accounts') ? 'accounts' : ''}
          onValueChange={handleAccordionChange('accounts')}
        >
          <AccordionItem value="accounts" className="border-0">
            <Card className="overflow-hidden border-border/50">
              <AccordionTrigger className="px-4 py-3 hover:no-underline hover:bg-accent/50 transition-colors">
                <div className="flex items-center gap-3 flex-1">
                  <div className="h-9 w-9 rounded-lg bg-primary/10 flex items-center justify-center">
                    <Wallet className="h-4 w-4 text-primary" />
                  </div>
                  <div className="text-left flex-1">
                    <p className="text-sm font-semibold text-foreground">{Lang.accounts.title}</p>
                    <p className="text-xs text-muted-foreground">{describeCollection(accountsStatus, Lang.visual.home.accountsActive(accounts.length))}</p>
                  </div>
                </div>
              </AccordionTrigger>
              <AccordionContent className="px-4 pb-3">
                <div className="space-y-2 pt-2">
                  {accounts.map((account) => (
                    <button
                      key={account.id}
                      type="button"
                      className="flex w-full items-center gap-3 rounded-lg bg-accent/30 p-2.5 text-left transition-colors hover:bg-accent/50"
                      onClick={() => toAccountTimeline(account.id)}
                    >
                      <div className={`h-8 w-8 rounded-lg ${account.color} flex items-center justify-center`}>
                        <Wallet className="h-4 w-4 text-white" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-foreground truncate">{account.name}</p>
                        <p className="text-xs text-muted-foreground">{account.bank}</p>
                      </div>
                      <BalanceValue
                        value={account.balance}
                        status={balanceStatus}
                        className="text-right text-sm font-bold text-foreground"
                        skeletonClassName="h-5 w-20"
                      />
                    </button>
                  ))}
                </div>
              </AccordionContent>
            </Card>
          </AccordionItem>
        </Accordion>

        <Accordion 
          type="single" 
          collapsible 
          value={openAccordions.includes('credit-cards') ? 'credit-cards' : ''}
          onValueChange={handleAccordionChange('credit-cards')}
        >
          <AccordionItem value="credit-cards" className="border-0">
            <Card className="overflow-hidden border-border/50">
              <AccordionTrigger className="px-4 py-3 hover:no-underline hover:bg-accent/50 transition-colors">
                <div className="flex items-center gap-3 flex-1">
                  <div className="h-9 w-9 rounded-lg bg-primary/10 flex items-center justify-center">
                    <CreditCard className="h-4 w-4 text-primary" />
                  </div>
                  <div className="text-left flex-1">
                    <p className="text-sm font-semibold text-foreground">{Lang.creditcards.title}</p>
                    <p className="text-xs text-muted-foreground">{describeCollection(cardsStatus, Lang.visual.home.creditCardsCount(creditCards.length))}</p>
                  </div>
                </div>
              </AccordionTrigger>
              <AccordionContent className="px-4 pb-3">
                <div className="space-y-2 pt-2">
                  {creditCards.map((card) => (
                    <button
                      key={card.id}
                      type="button"
                      className="flex w-full items-center gap-3 rounded-lg bg-accent/30 p-2.5 text-left transition-colors hover:bg-accent/50 disabled:cursor-default disabled:opacity-70"
                      disabled={!card.invoiceName}
                      onClick={() => card.invoiceName && toCreditCardInvoice(card.id, card.invoiceName)}
                    >
                      <div className={`h-8 w-8 rounded-lg ${card.color} flex items-center justify-center`}>
                        <CreditCard className="h-4 w-4 text-white" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-foreground truncate">{card.name}</p>
                        <p className="text-xs text-muted-foreground">{card.brand}</p>
                      </div>
                      {card.isInvoiceMissing ? (
                        <MissingValue />
                      ) : !card.invoice && card.invoice !== 0 ? (
                        <Skeleton className="h-5 w-20" />
                      ) : (
                        <p className="text-sm font-bold text-foreground">{formatCurrency(card.invoice || 0)}</p>
                      )}
                    </button>
                  ))}
                </div>
              </AccordionContent>
              <div className="px-4 py-3 border-t border-border bg-accent/20">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-semibold text-muted-foreground">{Lang.visual.home.totalInvoices}</p>
                  {invoicesStatus === "missing" ? (
                    <MissingValue />
                  ) : totalInvoices === null ? (
                    <Skeleton className="h-6 w-28" />
                  ) : (
                    <p className="text-base font-bold text-primary">{formatCurrency(totalInvoices)}</p>
                  )}
                </div>
              </div>
            </Card>
          </AccordionItem>
        </Accordion>
      </div>
    </div>
  );
}

export interface CreditCard {
  id: string;
  name: string;
  brand: string;
  invoice?: number | null;
  invoiceName?: string;
  /** The invoice is not on this device. */
  isInvoiceMissing?: boolean;
  color?: string;
}

export interface Account {
  id: string;
  name: string;
  bank: string;
  balance?: number;
  color?: string;
}

export interface HomeViewModel {
  userName: string;
  navigate: (path: string) => void;
  toAccountTimeline: (accountId: string) => void;
  toCreditCardInvoice: (cardId: string, invoiceName: string) => void;
  creditCards: CreditCard[];
  accounts: Account[];
  totalInvoices: number | null;
  totalBalance: number | null;
  balanceStatus: BalanceStatus;
  accountsStatus: CollectionStatus;
  cardsStatus: CollectionStatus;
  invoicesStatus: CollectionStatus;
  openAccordions: string[];
  handleAccordionChange: (accordionId: string) => (value: string) => void;
}
