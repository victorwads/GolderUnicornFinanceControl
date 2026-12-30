import { ProjectStorage } from "@utils/ProjectStorage";

/**
 * The financial month of the person. It is the same on every device: they share the saved
 * balances, so they have to agree on the month of each entry.
 */
export interface FinancialMonthConfig {
  /** Day of the month the financial month starts on, 1 to 28. */
  day: number;
  /** Whether it is named after the month it starts in or the next one. */
  mode: "start" | "next";
  /** Time zone that tells the day of an entry. */
  timeZone: string;
}

const DAY_KEY = "financeDay";
const MODE_KEY = "financeMode";
const TIME_ZONE_KEY = "financeTimeZone";

export const deviceTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function isValidFinancialMonth(config: Partial<FinancialMonthConfig>): config is FinancialMonthConfig {
  const { day, mode, timeZone } = config;
  if (!Number.isInteger(day) || day! < 1 || day! > 28 || (mode !== "start" && mode !== "next") || !timeZone) return false;
  try {
    return Boolean(new Intl.DateTimeFormat("en", { timeZone }));
  } catch {
    return false;
  }
}

/** The copy of this device: what a change made offline uses. */
export function readLocalFinancialMonth(): FinancialMonthConfig {
  const config = {
    day: Number(ProjectStorage.get(DAY_KEY) || 1),
    mode: ProjectStorage.get(MODE_KEY) || "start",
    timeZone: ProjectStorage.get(TIME_ZONE_KEY) || deviceTimeZone(),
  } as FinancialMonthConfig;
  return isValidFinancialMonth(config) ? config : { day: 1, mode: "start", timeZone: deviceTimeZone() };
}

export function writeLocalFinancialMonth({ day, mode, timeZone }: FinancialMonthConfig): void {
  ProjectStorage.set(DAY_KEY, String(day));
  ProjectStorage.set(MODE_KEY, mode);
  ProjectStorage.set(TIME_ZONE_KEY, timeZone);
}

/** Identifies the configuration in the counters. */
export const configKey = ({ day, mode }: FinancialMonthConfig) => `${day}${mode}`;

const formatters = new Map<string, Intl.DateTimeFormat>();
function getFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "numeric", day: "numeric" });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/** "AAAA-MM" of the financial month of the date, whatever the time zone of this device. */
export function toFinancialMonth(date: Date, { day: cutOff, mode, timeZone }: FinancialMonthConfig): string {
  const parts: Record<string, number> = {};
  for (const { type, value } of getFormatter(timeZone).formatToParts(date)) parts[type] = Number(value);
  const index = parts.year * 12 + parts.month - 1 + (mode === "next" ? 1 : 0) - (parts.day < cutOff ? 1 : 0);
  return `${String(Math.floor(index / 12)).padStart(4, "0")}-${String(index % 12 + 1).padStart(2, "0")}`;
}
