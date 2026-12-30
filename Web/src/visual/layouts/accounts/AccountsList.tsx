import { Button } from "@components/ui/button";
import { Card } from "@components/ui/card";
import { Badge } from "@components/ui/badge";
import { Checkbox } from "@components/ui/checkbox";
import { Label } from "@components/ui/label";
import { BalanceStatus, BalanceValue } from "@components/BalanceValue";
import { CollectionStatus, describeCollection, MissingCollectionNotice } from "@components/CollectionStatus";
import { ArrowLeft, Plus, Wallet, ChevronRight } from "lucide-react";
import { resolveBankResourceUrl } from "@lib/assetUrls";
import { cn } from "@lib/utils";

function getColorProps(color: string) {
  if (color.startsWith("#") || color.startsWith("rgb") || color.startsWith("hsl")) {
    return {
      className: "",
      style: { backgroundColor: color },
    };
  }

  return {
    className: color,
    style: undefined,
  };
}

export default function AccountsList({
  model: {
    navigate,
    status,
    accounts,
    balanceStatus,
    selectedAccountId,
    hasArchived,
    showArchived,
    setShowArchived,
    unarchive,
  },
  embedded = false,
}: {
  model: AccountsListViewModel;
  embedded?: boolean;
}) {
  return (
    <div className={cn("mx-auto", embedded ? "min-h-full" : "max-w-4xl")}>
      <header className="sticky top-0 z-10 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60 border-b border-border p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button
              variant="ghost"
              size="icon"
              onClick={() => navigate(new ToMoreRoute())}
            >
              <ArrowLeft className="h-5 w-5" />
            </Button>
            <div>
              <h1 className="text-2xl font-bold text-foreground">{Lang.accounts.title}</h1>
              <p className="text-sm text-muted-foreground">{describeCollection(status, Lang.accounts.accountListCount(accounts.length))}</p>
            </div>
          </div>
          <Button
            size="icon"
            onClick={() => navigate(new ToCreateAccountRoute())}
          >
            <Plus className="h-5 w-5" />
          </Button>
        </div>
      </header>

      <div className="p-4 space-y-3 animate-fade-in">
        <MissingCollectionNotice status={status} />
        {hasArchived && (
          <div className="flex items-center gap-2">
            <Checkbox id="show-archived" checked={showArchived} onCheckedChange={(checked) => setShowArchived(!!checked)} />
            <Label htmlFor="show-archived">{Lang.accounts.showArchived}</Label>
          </div>
        )}
        {accounts.map((account) => (
          <Card
            key={account.id}
            className={cn(
              // A long balance goes below the name on a narrow screen, instead of cutting it
              "relative p-4 flex flex-wrap items-center gap-x-4 gap-y-2 hover:bg-accent/50 transition-colors border-border/50",
              selectedAccountId === account.id ? "border-primary/50 bg-accent/60 ring-1 ring-primary/20" : ""
            )}
          >
            {/* Covers the card, so that it opens by click and by keyboard without holding another button */}
            <button
              type="button"
              className="absolute inset-0 cursor-pointer rounded-[inherit] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label={account.name}
              aria-current={selectedAccountId === account.id ? "true" : undefined}
              onClick={() => navigate(new ToEditAccountRoute(account.id.toString()))}
            />
            <div
              className={`h-12 w-12 rounded-lg flex items-center justify-center ${getColorProps(account.color).className}`}
              style={getColorProps(account.color).style}
            >
              {resolveBankResourceUrl(account.bankLogoUrl) ? (
                <div
                  className="h-full w-full rounded-lg"
                  style={{
                    backgroundImage: `url(${resolveBankResourceUrl(account.bankLogoUrl)})`,
                    backgroundPosition: "center",
                    backgroundRepeat: "no-repeat",
                    backgroundSize: "cover",
                  }}
                />
              ) : (
                <Wallet className="h-6 w-6 text-white" />
              )}
            </div>
            <div className="flex-1 min-w-[8rem]">
              <p className="text-base font-semibold text-foreground truncate">{account.name}</p>
              <p className="text-sm text-muted-foreground">{account.bank}</p>
              {account.archived && (
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <Badge variant="secondary">{Lang.accountArchive.badge}</Badge>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="relative z-10"
                    aria-label={`${Lang.accountArchive.unarchive}: ${account.name}`}
                    onClick={() => unarchive(account.id)}
                  >
                    {Lang.accountArchive.unarchive}
                  </Button>
                </div>
              )}
            </div>
            <div className="ml-auto text-right flex items-center gap-3">
              <div>
                <p className="text-sm text-muted-foreground">{Lang.commons.balance}</p>
                <BalanceValue
                  value={account.balance}
                  status={balanceStatus}
                  className="text-base font-bold text-foreground"
                  skeletonClassName="h-6 w-20"
                />
              </div>
              <ChevronRight className="h-5 w-5 text-muted-foreground" />
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}

export interface Account {
  id: string;
  name: string;
  bank: string;
  bankLogoUrl?: string;
  /** Null until it is known. */
  balance: number | null;
  color: string;
  archived: boolean;
}

export interface AccountsListViewModel {
  navigate: (route: AccountsRoute) => void;
  status: CollectionStatus;
  accounts: Account[];
  balanceStatus: BalanceStatus;
  selectedAccountId?: string;
  hasArchived: boolean;
  showArchived: boolean;
  setShowArchived: (show: boolean) => void;
  unarchive: (accountId: string) => void;
}

// Navigation Routes
export class AccountsRoute {}

export class ToMoreRoute extends AccountsRoute {}
export class ToCreateAccountRoute extends AccountsRoute {}
export class ToEditAccountRoute extends AccountsRoute {
  constructor(public accountId: string) { super() }
}
