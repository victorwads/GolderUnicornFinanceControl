import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";

import { toast } from "@hooks/use-toast";
import getRepositories, { waitUntilLocal } from "@repositories";
import { useCollectionStatus } from "@pages/core/useCollectionStatus";
import { watchCurrentInvoices } from "./watchCurrentInvoices";
import {
  CreditCard,
  CreditCardsListViewModel,
  CreditCardsRoute,
  ToCreateCreditCardRoute,
  ToEditCreditCardRoute,
  ToMoreRoute,
} from "@layouts/credit-cards/CreditCardsList";

function getBrandColor(brand: string): string {
  switch (brand.trim().toLowerCase()) {
    case "visa":
      return "#1a1f71";
    case "mastercard":
      return "#eb001b";
    case "american express":
      return "#006fcf";
    case "elo":
      return "#f7c600";
    case "hipercard":
      return "#b3131b";
    case "diners club":
      return "#0079be";
    default:
      return "#475569";
  }
}

function getBrandLogoUrl(brand: string): string | undefined {
  const normalizedBrand = brand.trim().toLowerCase();
  switch (normalizedBrand) {
    case "american express":
      return "amex.png";
    case "diners club":
      return "diners.png";
    default:
      return normalizedBrand ? `${normalizedBrand}.png` : undefined;
  }
}

function toVisualCreditCards(): Omit<CreditCard, "invoice">[] {
  return getRepositories()
    .creditCards
    .getCache()
    .map((card) => ({
      id: String(card.id),
      name: card.name,
      brand: card.brand,
      brandLogoUrl: getBrandLogoUrl(card.brand),
      limit: card.limit,
      color: getBrandColor(card.brand),
      archived: !!card.archived,
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

export function useCreditCardsListModel(): CreditCardsListViewModel {
  const router = useNavigate();
  const { id } = useParams<{ id?: string }>();
  /** Null until they are read. */
  const [stored, setCreditCards] = useState<Omit<CreditCard, "invoice">[] | null>(null);
  const creditCards = stored ?? [];
  const [invoices, setInvoices] = useState<Map<string, number | null>>(new Map());
  const [showArchived, setShowArchived] = useState(false);
  const collection = useCollectionStatus("creditCards");
  const status = collection === "known" && !stored ? "loading" : collection;

  useEffect(() => {
    let active = true;
    let dispose: Array<() => void> = [];

    const sync = () => {
      if (!active) return;
      setCreditCards(toVisualCreditCards());
    };

    const load = async () => {
      await waitUntilLocal("creditCards");
      if (!active) return;

      sync();
      dispose = [
        getRepositories().creditCards.addUpdatedEventListenner(sync),
        watchCurrentInvoices((current) => {
          setInvoices(new Map([...current].map(([id, invoice]) => [id, invoice && invoice.total])));
        }),
      ];
    };

    load();

    return () => {
      active = false;
      dispose.forEach((unsubscribe) => unsubscribe());
    };
  }, []);

  function navigate(route: CreditCardsRoute) {
    switch (true) {
      case route instanceof ToMoreRoute:
        router("/settings");
        break;

      case route instanceof ToCreateCreditCardRoute:
        router("/creditcards/create");
        break;

      case route instanceof ToEditCreditCardRoute:
        router(`/creditcards/${route.cardId}`);
        break;

      default:
        console.warn("Unknown route type", route);
        break;
    }
  }

  async function unarchive(cardId: string) {
    try {
      await getRepositories().creditCards.set({ id: cardId, archived: false }, true);
    } catch (error) {
      console.error("Could not unarchive the card", error);
      toast({ variant: "destructive", title: Lang.accountArchive.unarchiveFailed });
    }
  }

  return {
    navigate,
    status,
    creditCards: creditCards
      .filter((card) => showArchived || !card.archived)
      .map((card) => ({ ...card, invoice: invoices.get(card.id) ?? null, isInvoiceMissing: invoices.get(card.id) === null })),
    selectedCreditCardId: id,
    hasArchived: creditCards.some((card) => card.archived),
    showArchived,
    setShowArchived,
    unarchive,
  };
}
