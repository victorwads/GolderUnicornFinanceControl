import { ArrowLeftRight, TrendingUp, TrendingDown, CreditCard, Calendar, DollarSign } from "lucide-react";
import { Card } from "@components/ui/card";
import { ScrollArea, ScrollBar } from "@components/ui/scroll-area";
import { useNavigate } from "react-router-dom";
import { useState, useEffect } from "react";

interface Action {
  id: string;
  icon: any;
  getLabel: () => string;
  color: string;
  route: string;
}

const CLICKS_STORAGE_KEY = "quick-actions-clicks";

const getClickCounts = (): Record<string, number> => {
  const stored = localStorage.getItem(CLICKS_STORAGE_KEY);
  return stored ? JSON.parse(stored) : {};
};

const incrementClickCount = (actionId: string) => {
  const counts = getClickCounts();
  counts[actionId] = (counts[actionId] || 0) + 1;
  localStorage.setItem(CLICKS_STORAGE_KEY, JSON.stringify(counts));
};

export const QuickActions = () => {
  const navigate = useNavigate();
  const allActions: Action[] = [
    { id: "transfer", icon: ArrowLeftRight, getLabel: () => Lang.visual.home.quickActionTransfer, color: "text-blue-600", route: "/timeline/entry/transfer/create" },
    { id: "income", icon: TrendingUp, getLabel: () => Lang.visual.home.quickActionIncome, color: "text-success", route: "/timeline/entry/account/income/create" },
    { id: "expense", icon: TrendingDown, getLabel: () => Lang.visual.home.quickActionExpense, color: "text-destructive", route: "/timeline/entry/account/expense/create" },
    { id: "credit-card", icon: CreditCard, getLabel: () => Lang.visual.home.quickActionCreditCard, color: "text-orange-600", route: "/timeline/entry/credit/create" },
    { id: "recurring", icon: Calendar, getLabel: () => Lang.visual.home.quickActionRecurring, color: "text-purple-600", route: "/recurrents/create" },
    { id: "pay", icon: DollarSign, getLabel: () => Lang.visual.home.quickActionPay, color: "text-warning", route: "/creditcards/unpaid" },
  ];
  const [sortedActions, setSortedActions] = useState<Action[]>(allActions);

  useEffect(() => {
    const counts = getClickCounts();
    const sorted = [...allActions].sort((a, b) => {
      const countA = counts[a.id] || 0;
      const countB = counts[b.id] || 0;
      return countB - countA;
    });
    setSortedActions(sorted);
  }, []);

  const handleActionClick = (action: Action) => {
    incrementClickCount(action.id);
    navigate(action.route);
  };

  return (
    <ScrollArea className="w-full">
      <div className="flex gap-3 pb-2">
        {sortedActions.map((action) => {
          const Icon = action.icon;
          return (
            <Card
              key={action.id}
              onClick={() => handleActionClick(action)}
              className="p-4 flex flex-col items-center gap-2 cursor-pointer transition-all duration-300 hover:shadow-md active:scale-95 bg-gradient-card border border-border/50 min-w-[90px] flex-shrink-0"
            >
              <div className={`w-10 h-10 rounded-full bg-background flex items-center justify-center ${action.color}`}>
                <Icon className="w-5 h-5" />
              </div>
              <span className="text-xs font-medium text-foreground text-center whitespace-nowrap">
                {action.getLabel()}
              </span>
            </Card>
          );
        })}
      </div>
      <ScrollBar orientation="horizontal" />
    </ScrollArea>
  );
};

export { incrementClickCount };
