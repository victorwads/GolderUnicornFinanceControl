/** How a period is shown: categories with their subcategories and whole percentages that add to 100. */

export interface BreakdownCategory {
  id: string;
  name: string;
  parentId?: string;
}

export interface BreakdownItem {
  /** A category id, "" without category, or "deleted" for categories that no longer exist. */
  id: string;
  kind: "category" | "uncategorized" | "deleted" | "direct";
  category?: BreakdownCategory;
  cents: number;
  /** Share of what was spent; absent when refunds were larger than the purchases. */
  percent?: number;
  /** The category and its subcategories, for the timeline filter. */
  categoryIds: string[];
  children: BreakdownItem[];
}

/** Whole percentages of positive amounts that add up exactly to `total` (largest remainder). */
export function toPercentages(amounts: number[], total = 100): number[] {
  const sum = amounts.reduce((value, amount) => value + amount, 0);
  if (sum <= 0) return amounts.map(() => 0);
  const exact = amounts.map((amount) => (amount * total) / sum);
  const result = exact.map(Math.floor);
  const missing = total - result.reduce((value, part) => value + part, 0);
  exact
    .map((value, index) => ({ index, remainder: value - result[index] }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index)
    .slice(0, missing)
    .forEach(({ index }) => result[index]++);
  return result;
}

function withPercentages(items: BreakdownItem[], total: number): BreakdownItem[] {
  items.sort((a, b) => b.cents - a.cents || a.id.localeCompare(b.id));
  const spent = items.filter(({ cents }) => cents > 0);
  const percentages = toPercentages(spent.map(({ cents }) => cents), total);
  spent.forEach((item, index) => { item.percent = percentages[index]; });
  return items;
}

export function breakDown(expenses: Record<string, number>, categories: BreakdownCategory[]): BreakdownItem[] {
  const byId = new Map(categories.map((category) => [category.id, category]));
  const roots = new Map<string, BreakdownItem>();
  const direct = new Map<string, number>();

  const rootOf = (id: string, kind: BreakdownItem["kind"], category?: BreakdownCategory) => {
    let item = roots.get(id);
    if (!item) roots.set(id, item = { id, kind, category, cents: 0, categoryIds: category ? [id] : [], children: [] });
    return item;
  };

  for (const [categoryId, cents] of Object.entries(expenses)) {
    if (cents === 0) continue;
    const category = byId.get(categoryId);
    if (!category) {
      const item = categoryId ? rootOf("deleted", "deleted") : rootOf("", "uncategorized");
      item.cents += cents;
      continue;
    }
    const parent = category.parentId ? byId.get(category.parentId) : undefined;
    const root = rootOf((parent ?? category).id, "category", parent ?? category);
    root.cents += cents;
    if (!parent) direct.set(root.id, cents);
    else {
      root.categoryIds.push(categoryId);
      root.children.push({ id: categoryId, kind: "category", category, cents, categoryIds: [categoryId], children: [] });
    }
  }

  const items = withPercentages([...roots.values()], 100);
  for (const item of items) {
    if (!item.children.length) continue;
    // What was filed in the category itself, beside its subcategories
    const own = direct.get(item.id);
    if (own) item.children.push({ id: item.id, kind: "direct", category: item.category, cents: own, categoryIds: [item.id], children: [] });
    // The parts add up to the share of the category
    withPercentages(item.children, item.percent ?? 0);
  }
  return items;
}
