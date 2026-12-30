import { useEffect, useRef, useState } from "react";

import getRepositories, { FinancialMonthConfig, readLocalFinancialMonth } from "@repositories";
import type { SettingsViewModel } from "@layouts/settings/Settings";

type FinancialMonth = Pick<FinancialMonthConfig, "day" | "mode">;

/** The financial month is the same on every device: it only changes here after the server accepts it. */
export function useFinancialMonthModel(): Pick<
  SettingsViewModel, "monthStartDay" | "setMonthStartDay" | "saveMonthStartDay" | "monthNameMode" | "setMonthNameMode" | "isSavingMonth"
> {
  const [saved, setSaved] = useState<FinancialMonth>(readLocalFinancialMonth);
  const [day, setDay] = useState(saved.day);
  const [isSaving, setIsSaving] = useState(false);
  const mounted = useRef(true);

  const show = (month: FinancialMonth) => {
    if (!mounted.current) return;
    setSaved(month);
    setDay(month.day);
  };

  useEffect(() => {
    mounted.current = true;
    getRepositories().user.getFinancialMonth()
      .then(show)
      .catch((error) => console.warn("Could not read the financial month", error));
    return () => { mounted.current = false; };
  }, []);

  async function save(next: FinancialMonth) {
    if (isSaving || (next.day === saved.day && next.mode === saved.mode)) return;
    if (!window.confirm(Lang.visual.settings.financialMonthConfirm)) {
      // With the keyboard, the slider reports the new value only after committing it, which is
      // after this answer: the saved one is shown again once that happened
      queueMicrotask(() => show(saved));
      return;
    }

    setIsSaving(true);
    try {
      if (navigator.onLine === false) throw new Error("offline");
      await getRepositories().user.setFinancialMonth({ day: next.day, mode: next.mode });
      show(next);
    } catch (error) {
      console.error("Could not save the financial month", error);
      show(saved);
      window.alert(Lang.visual.settings.financialMonthSaveError);
    } finally {
      if (mounted.current) setIsSaving(false);
    }
  }

  return {
    monthStartDay: [day],
    setMonthStartDay: ([value]) => setDay(value),
    saveMonthStartDay: ([value]) => { save({ ...saved, day: value }); },
    monthNameMode: saved.mode,
    setMonthNameMode: (value) => { save({ ...saved, mode: value as FinancialMonth["mode"] }); },
    isSavingMonth: isSaving,
  };
}
