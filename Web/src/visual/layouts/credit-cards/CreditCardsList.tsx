import { Button } from "@components/ui/button";
import { Card } from "@components/ui/card";
import { Badge } from "@components/ui/badge";
import { Checkbox } from "@components/ui/checkbox";
import { Label } from "@components/ui/label";
import { Skeleton } from "@components/ui/skeleton";
import { CollectionStatus, describeCollection, MissingCollectionNotice } from "@components/CollectionStatus";
import { ArrowLeft, Plus, CreditCard, ChevronRight } from "lucide-react";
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

export default function CreditCardsList({
  model: {
    navigate,
    status,
    creditCards,
    selectedCreditCardId,
    hasArchived,
    showArchived,
    setShowArchived,
    unarchive,
  },
  embedded = false,
}: {
  model: CreditCardsListViewModel;
  embedded?: boolean;
}) {
  const formatCurrency = (value: number) =>
    value.toLocaleString(CurrentLangInfo.short, {
      style: "currency",
      currency: "BRL",
      minimumFractionDigits: 2,
    });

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
              <h1 className="text-2xl font-bold text-foreground">{Lang.creditcards.title}</h1>
              <p className="text-sm text-muted-foreground">{describeCollection(status, Lang.creditcards.cardsListCount(creditCards.length))}</p>
            </div>
          </div>
          <Button
            size="icon"
            onClick={() => navigate(new ToCreateCreditCardRoute())}
          >
            <Plus className="h-5 w-5" />
          </Button>
        </div>
      </header>

      <div className="p-4 space-y-3 animate-fade-in">
        <MissingCollectionNotice status={status} />
        {hasArchived && (
          <div className="flex items-center gap-2">
            <Checkbox id="show-archived-cards" checked={showArchived} onCheckedChange={(checked) => setShowArchived(!!checked)} />
            <Label htmlFor="show-archived-cards">{Lang.accounts.showArchived}</Label>
          </div>
        )}
        {creditCards.map((card) => (
          <Card
            key={card.id}
            className={cn(
              // A long balance goes below the name on a narrow screen, instead of cutting it
              "relative p-4 flex flex-wrap items-center gap-x-4 gap-y-2 hover:bg-accent/50 transition-colors border-border/50",
              selectedCreditCardId === card.id ? "border-primary/50 bg-accent/60 ring-1 ring-primary/20" : ""
            )}
          >
            {/* Covers the card, so that it opens by click and by keyboard without holding another button */}
            <button
              type="button"
              className="absolute inset-0 cursor-pointer rounded-[inherit] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label={card.name}
              aria-current={selectedCreditCardId === card.id ? "true" : undefined}
              onClick={() => navigate(new ToEditCreditCardRoute(card.id.toString()))}
            />
            <div
              className={`h-12 w-12 rounded-lg flex items-center justify-center ${getColorProps(card.color).className}`}
              style={getColorProps(card.color).style}
            >
              {resolveBankResourceUrl(card.brandLogoUrl) ? (
                <div
                  className="h-full w-full rounded-lg"
                  style={{
                    backgroundImage: `url(${resolveBankResourceUrl(card.brandLogoUrl)})`,
                    backgroundPosition: "center",
                    backgroundRepeat: "no-repeat",
                    backgroundSize: "cover",
                  }}
                />
              ) : (
                <CreditCard className="h-6 w-6 text-white" />
              )}
            </div>
            <div className="flex-1 min-w-[8rem]">
              <p className="text-base font-semibold text-foreground truncate">{card.name}</p>
              <p className="text-sm text-muted-foreground">{card.brand}</p>
              <div className="mt-1 flex flex-wrap items-center gap-x-1 text-sm text-muted-foreground">
                {Lang.invoices.cardTotal}:
                {card.isInvoiceMissing
                  ? Lang.timeline.notOnDevice
                  : card.invoice === null
                  ? <Skeleton className="inline-block h-4 w-16" />
                  : <span className="font-medium text-foreground">{formatCurrency(card.invoice)}</span>}
              </div>
              {card.archived && (
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <Badge variant="secondary">{Lang.cardArchive.badge}</Badge>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="relative z-10"
                    aria-label={`${Lang.accountArchive.unarchive}: ${card.name}`}
                    onClick={() => unarchive(card.id)}
                  >
                    {Lang.accountArchive.unarchive}
                  </Button>
                </div>
              )}
            </div>
            <div className="ml-auto text-right flex items-center gap-3">
              <div>
                <p className="text-sm text-muted-foreground">{Lang.commons.limit}</p>
                <p className="text-base font-bold text-foreground">
                  {formatCurrency(card.limit)}
                </p>
              </div>
              <ChevronRight className="h-5 w-5 text-muted-foreground" />
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}

export interface CreditCard {
  id: string;
  name: string;
  brand: string;
  brandLogoUrl?: string;
  limit: number;
  /** Total of the invoice of this month. Null until it is known. */
  invoice: number | null;
  /** The invoice is not on this device. */
  isInvoiceMissing?: boolean;
  color: string;
  archived: boolean;
}

export interface CreditCardsListViewModel {
  navigate: (route: CreditCardsRoute) => void;
  status: CollectionStatus;
  creditCards: CreditCard[];
  selectedCreditCardId?: string;
  hasArchived: boolean;
  showArchived: boolean;
  setShowArchived: (show: boolean) => void;
  unarchive: (cardId: string) => void;
}

// Navigation Routes
export class CreditCardsRoute {}

export class ToMoreRoute extends CreditCardsRoute {}
export class ToCreateCreditCardRoute extends CreditCardsRoute {}
export class ToEditCreditCardRoute extends CreditCardsRoute {
  constructor(public cardId: string) { super() }
}
