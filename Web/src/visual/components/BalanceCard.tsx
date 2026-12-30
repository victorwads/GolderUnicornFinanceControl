import { Eye, EyeOff } from "lucide-react";
import { useState } from "react";
import { Card } from "@components/ui/card";
import { BalanceStatus, BalanceValue } from "@components/BalanceValue";

interface BalanceCardProps {
  /** How many accounts, or why it is not known. */
  accountsText: string;
  totalBalance: number | null;
  status: BalanceStatus;
}

export const BalanceCard = ({ accountsText, totalBalance, status }: BalanceCardProps) => {
  const [isVisible, setIsVisible] = useState(true);
  const locale = CurrentLangInfo.short;
  const formattedDate = new Date().toLocaleDateString(locale);

  return (
    <Card className="bg-gradient-primary text-white p-5 shadow-lg border-0 overflow-hidden relative">
      <div className="absolute top-0 right-0 w-24 h-24 bg-white/5 rounded-full -translate-y-1/2 translate-x-1/2" />
      <div className="absolute bottom-0 left-0 w-20 h-20 bg-white/5 rounded-full translate-y-1/2 -translate-x-1/2" />
      
      <div className="relative z-10">
        <div className="flex items-center justify-between mb-2">
          <span className="text-white/80 text-sm font-medium">{Lang.timeline.balance}</span>
          <button
            onClick={() => setIsVisible(!isVisible)}
            className="text-white/80 hover:text-white transition-colors p-1"
          >
            {isVisible ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
          </button>
        </div>

        <div className="mb-2">
          {isVisible || status === "loading" || status === "unavailable" ? (
            <h2 className="text-3xl font-bold tracking-tight">
              <BalanceValue value={totalBalance} status={status} skeletonClassName="h-9 w-48 bg-white/20" noteClassName="text-white/80" />
            </h2>
          ) : (
            <div className="flex gap-2">
              {[...Array(6)].map((_, i) => (
                <div key={i} className="w-3 h-3 rounded-full bg-white/40" />
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2">
          <p className="text-xs text-white/60 text-right">
            {accountsText} • {formattedDate}
          </p>
        </div>
      </div>
    </Card>
  );
};
