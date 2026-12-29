import { describe, expect, it } from "vitest";

import { AccountsRegistry, CreditCardRegistry, RegistryType } from "@models";
import { breakDown, toPercentages } from "./services/categoryBreakdown";
import { addSpending, computeMonthSpending } from "./services/monthSpending";

const date = new Date(2026, 6, 5);
const account = (value: number, categoryId?: string, paid = true) =>
  new AccountsRegistry("a" + value + categoryId + paid, RegistryType.ACCOUNT, "acc", value, "x", date, paid, [], categoryId);
const card = (value: number, categoryId?: string) =>
  new CreditCardRegistry("c" + value + categoryId, "card", 8, 2026, date, "x", value, [], categoryId);

describe("spending of a month", () => {
  it("counts only real spending, in cents, and keeps income and unpaid apart", () => {
    const transfer = Object.assign(account(-500, "transfer"), { type: RegistryType.TRANSFER });
    const spending = computeMonthSpending(
      [
        account(-10.1, "food"), account(-0.2, "food"), account(-7), account(3000, "salary"), account(-40, "food", false),
        account(99, "food", false), transfer, account(-800, "fatura"), Object.assign(account(-1, "food"), { _deletedAt: date }),
      ],
      // A purchase is stored as positive and a refund as negative
      [card(25.5, "food"), card(-30, "travel")],
    );
    expect(spending).toEqual({
      expenses: { food: 3580, "": 700, travel: -3000 }, income: 300000, unpaidExpense: 4000, unpaidIncome: 9900, unreadable: 0,
    });
    expect(addSpending(spending, spending).expenses).toEqual({ food: 7160, "": 1400, travel: -6000 });
  });

  it("flags what it cannot read instead of adding a wrong amount", () => {
    const secret = Object.assign(account(-5, "food"), { encrypted: 2 });
    expect(computeMonthSpending([secret], [])).toMatchObject({ expenses: {}, unreadable: 1 });
  });
});

describe("breakdown by category", () => {
  const categories = [
    { id: "food", name: "Comida" }, { id: "snack", name: "Lanches", parentId: "food" },
    { id: "travel", name: "Viagem" }, { id: "home", name: "Casa" },
  ];

  it("nests subcategories and names what has no category", () => {
    const items = breakDown({ food: 100, snack: 200, "": 100, gone: 100, travel: -50, home: 0 }, categories);
    expect(items.map(({ id, cents, percent }) => [id, cents, percent])).toEqual([
      ["food", 300, 60], ["", 100, 20], ["deleted", 100, 20], ["travel", -50, undefined],
    ]);
    const [food] = items;
    expect(food.categoryIds).toEqual(["food", "snack"]);
    expect(food.children.map(({ kind, cents, percent }) => [kind, cents, percent])).toEqual([["category", 200, 40], ["direct", 100, 20]]);
  });

  it("gives whole percentages that add up to 100", () => {
    expect(toPercentages([1, 1, 1])).toEqual([34, 33, 33]);
    expect(toPercentages([998, 1, 1]).reduce((a, b) => a + b)).toBe(100);
    expect(toPercentages([])).toEqual([]);
  });
});
