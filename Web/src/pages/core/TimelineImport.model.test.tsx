import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AccountsRegistry, CreditCard, CreditCardRegistry, RegistryType } from "@models";

const { repositories } = vi.hoisted(() => ({ repositories: {} as any }));
vi.mock("@repositories", () => ({ default: () => repositories, waitUntilReady: async () => undefined }));
vi.mock("@services", async () => {
  const { ImportService } = await import("../../data/service/import/ImportService");
  return {
    ...(await import("../../data/service/import/ofxCardEntries")),
    ...(await import("../../data/service/import/timelineImportIdentity")),
    getServices: () => ({
      imports: new ImportService(repositories.accountTransactions, repositories.creditCardsTransactions, repositories.creditCards),
    }),
  };
});

import TimelineImport from "@layouts/core/TimelineImport";
import { useTimelineImportModel } from "./TimelineImport.model";

process.env.TZ = "America/Sao_Paulo";

/** Follows the contract used here: writes in parts, reads by period and never everything in memory. */
class FakeRepository {
  stored = new Map<string, any>();
  isComplete = true;
  refusePart = 0;
  /** What tells the real repository that an entry is new. */
  made = new Set<string>();
  newId = () => { const id = `new-${this.made.size}`; this.made.add(id); return id; };
  getCache = () => { throw new Error("The history is not in memory"); };
  getLocalById = (id: string) => this.stored.get(id);
  walk = vi.fn(async ({ range }: any, visit: (items: any[]) => void) => {
    visit([...this.stored.values()].filter(({ date }) => date >= range.start && date <= range.end));
    return { complete: this.isComplete, confirmed: true, missing: [] };
  });
  saveAll = vi.fn(async (items: any[]) => {
    for (let start = 0, part = 1; start < items.length; start += 400, part += 1) {
      if (part === this.refusePart) throw new Error("refused");
      items.slice(start, start + 400).forEach((item) => this.stored.set(item.id, item));
    }
  });
}

type Line = { fitId?: string; day?: string; amount: number; memo: string; type?: string };
const toFile = (lines: Line[]) => new File([
  "OFXHEADER:100\n<OFX><BANKTRANLIST>\n",
  ...lines.map(({ fitId, day = "20260310", amount, memo, type }) =>
    `<STMTTRN>\n${type ? `<TRNTYPE>${type}\n` : ""}<DTPOSTED>${day}\n<TRNAMT>${amount}\n${fitId ? `<FITID>${fitId}\n` : ""}<MEMO>${memo}\n</STMTTRN>\n`),
  "</BANKTRANLIST></OFX>",
], "extrato.ofx");
const purchases = (count: number): Line[] => Array.from({ length: count }, (_, i) => ({
  fitId: `F${i}`, day: `202603${String((i % 28) + 1).padStart(2, "0")}`, amount: -(i + 1), memo: `Compra ${i}`,
}));

let cards: FakeRepository;
let accounts: FakeRepository;
const wrapper = (path: string) => ({ children }: { children: ReactNode }) => <MemoryRouter initialEntries={[path]}>{children}</MemoryRouter>;

async function open(lines: Line[], path = "/timeline/import?card=card") {
  const { result, unmount } = renderHook(useTimelineImportModel, { wrapper: wrapper(path) });
  await act(async () => { await Promise.resolve(); });
  await load(result, lines);
  return { result, unmount: () => { act(() => result.current.goBack()); unmount(); } };
}
async function load(result: any, lines: Line[]) {
  act(() => result.current.onFileInputChange({ target: { files: [toFile(lines)], value: "" } } as any));
  await waitFor(() => {
    expect(result.current.totalCount).toBe(lines.length);
    expect(result.current.isLoadingFile).toBe(false);
  });
}
const importNow = (result: any) => act(() => result.current.importTransactions());

beforeEach(() => {
  (globalThis as any).CurrentLangInfo = { short: "pt-BR" };
  cards = new FakeRepository();
  accounts = new FakeRepository();
  const listen = () => () => undefined;
  const card = Object.assign(new CreditCard("card", "Cartão", 1000, "Visa", "a", 10, 17), { bank: {} });
  Object.assign(repositories, {
    accounts: { getCacheWithBank: () => [{ id: "acc", name: "Conta", bank: {} }], addUpdatedEventListenner: listen },
    creditCards: {
      getCacheWithBank: () => [card, { ...card, id: "other" }], getLocalById: () => card, addUpdatedEventListenner: listen,
    },
    categories: { getCache: () => [] },
    accountTransactions: accounts,
    creditCardsTransactions: cards,
  });
  vi.stubGlobal("alert", vi.fn());
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("invoice of the imported purchases", () => {
  it("does not repeat a purchase that is in another invoice, and does not move it", async () => {
    const lines = [{ fitId: "F1", day: "20260305", amount: -10, memo: "Mercado" }, { fitId: "F2", day: "20260312", amount: -20, memo: "Farmácia" }];
    const first = await open(lines);
    await importNow(first.result);
    first.unmount();
    // Closing on the 10th and due on the 17th
    expect([...cards.stored.values()].map(({ month, year }) => [month, year])).toEqual([[3, 2026], [4, 2026]]);

    // As the old rule saved them, or as the person moved them
    cards.stored.forEach((entry) => { entry.month += 2; });
    const again = await open(lines);
    await waitFor(() => expect(again.result.current.previewItems.every(({ duplicateState }) => duplicateState === "blocked")).toBe(true));
    await importNow(again.result);
    again.unmount();
    expect([...cards.stored.values()].map(({ month }) => month)).toEqual([5, 6]);
  });
});

describe("credits in the file of a card", () => {
  const lines: Line[] = [
    { fitId: "1", amount: -100, memo: "Mercado", type: "DEBIT" },
    { fitId: "2", day: "20260311", amount: 800, memo: "Pagamento recebido", type: "PAYMENT" },
    { fitId: "3", day: "20260312", amount: 30, memo: "Estorno Loja", type: "CREDIT" },
  ];
  const invert = (items: Line[]) => items.map((line) => ({ ...line, amount: -line.amount }));
  const values = () => [...cards.stored.values()].map(({ value }) => value);

  it.each([["negative", lines], ["positive", invert(lines)]])("start unselected, and a refund is saved as negative (%s purchases)", async (sign, file) => {
    const { result, unmount } = await open(file);
    expect(result.current.purchaseSign).toBe(sign);
    expect(result.current.previewItems.map(({ selected, canSelect, type }) => [selected, canSelect, type])).toEqual([
      [true, true, "expense"], [false, false, "income"], [false, true, "income"],
    ]);
    expect(result.current.creditsNotice).toBe(Lang.timeline.importOfxCreditsNotice(1, 1));
    // The payment cannot be marked
    result.current.previewItems.slice(1).forEach(({ id }) => act(() => result.current.togglePreviewItem(id)));
    expect([result.current.selectedCount, result.current.previewExpense, result.current.previewIncome]).toEqual([2, 100, 30]);
    await importNow(result);
    expect(values()).toEqual([100, -30]);
    unmount();
  });

  it("imports only the purchases when no credit is marked, and nothing of a file with only credits", async () => {
    const all = await open(lines);
    await importNow(all.result);
    all.unmount();
    expect(values()).toEqual([100]);

    const { result, unmount } = await open([{ fitId: "9", amount: 15, memo: "Estorno", type: "CREDIT" }]);
    expect(result.current.selectedCount).toBe(0);
    await importNow(result);
    expect(result.current.error).toBe(Lang.timeline.importOfxNoneSelected);
    expect(values()).toEqual([100]);
    unmount();
  });

  it("asks for the sign when it is not clear, and imports nothing until it is chosen", async () => {
    const { result, unmount } = await open([{ amount: 10, memo: "A" }, { amount: 20, memo: "B" }]);
    expect(result.current.purchaseSign).toBe("unknown");
    expect(result.current.previewItems.some(({ selected, canSelect }) => selected || canSelect)).toBe(false);
    await importNow(result);
    expect(result.current.error).toBe(Lang.timeline.importOfxSignUnknown);
    expect(cards.saveAll).not.toHaveBeenCalled();

    act(() => result.current.setPurchaseSign("negative"));
    expect(result.current.previewItems.map(({ selected, canSelect }) => [selected, canSelect])).toEqual([[false, true], [false, true]]);
    act(() => result.current.setPurchaseSign("positive"));
    expect(result.current.selectedCount).toBe(2);
    await importNow(result);
    expect(values()).toEqual([10, 20]);
    unmount();
  });

  it.each([["the same file", lines], ["the signs changed by the bank", invert(lines)]])(
    "does not repeat nor change what was imported before as a purchase, with %s", async (_, file) => {
      const first = await open(lines);
      await importNow(first.result);
      first.unmount();
      const [saved] = [...cards.stored.values()];
      // The old way: every line as a purchase
      const old = (id: string, day: number, value: number, info: object) => (
        new CreditCardRegistry(id, "card", 3, 2026, new Date(2026, 2, day), "Antigo", value, [], undefined, undefined, { source: "ofx", ...info })
      );
      cards.stored.set("payment", old("payment", 11, 800, { fitId: "2", identity: "2|2026-03-11|00:00:00|800.00|pagamento recebido#1" }));
      cards.stored.set("refund", old("refund", 12, 30, { fitId: "3" }));

      const { result, unmount } = await open(file);
      await waitFor(() => expect(result.current.previewItems.every(({ duplicateState }) => duplicateState === "blocked")).toBe(true));
      expect(result.current.selectedCount).toBe(0);
      expect(result.current.previewItems.map(({ duplicateReason }) => duplicateReason)).toEqual(Array(3).fill(Lang.timeline.importOfxAlreadyImported));
      result.current.previewItems.forEach(({ id }) => act(() => result.current.togglePreviewItem(id)));
      await importNow(result);
      expect(cards.stored.size).toBe(3);
      expect(cards.stored.get(saved.id)).toBe(saved);
      expect(cards.stored.get("payment").value).toBe(800);
      expect(cards.stored.get("refund").value).toBe(30);
      unmount();
    },
  );

  it("names refunds as refunds in the summary, and only imports with something selected", async () => {
    const { result, unmount } = await open(lines);
    const importButton = () => screen.getByRole("button", { name: Lang.timeline.importOfxImport }) as HTMLButtonElement;
    act(() => result.current.togglePreviewItem(result.current.previewItems[2].id));
    const view = render(<TimelineImport model={result.current} />);
    expect(screen.getByText(Lang.timeline.importOfxRefunds)).toBeTruthy();
    expect(screen.getByText(Lang.timeline.importOfxPurchases)).toBeTruthy();
    expect(screen.queryByText(Lang.timeline.summaryIncomeLabel)).toBeNull();
    expect(importButton().disabled).toBe(false);

    [0, 2].forEach((index) => act(() => result.current.togglePreviewItem(result.current.previewItems[index].id)));
    view.rerender(<TimelineImport model={result.current} />);
    expect(importButton().disabled).toBe(true);
    unmount();
  });

  // Already imported, or only with the same value on the same day
  it.each([["recognized", lines], ["similar", lines.map(({ fitId, ...line }) => ({ ...line, memo: `${line.memo} 2` }))]])(
    "shows what already exists with the sign of the line of the file (%s)", async (_, file) => {
      for (const [path, indexes, signs] of [
        ["/timeline/import?card=card", [0, 2], ["-", "+"]],
        ["/timeline/import?account=acc", [0, 1, 2], ["-", "+", "+"]],
      ] as const) {
        const first = await open(lines, path);
        if (path.includes("card")) act(() => first.result.current.togglePreviewItem(first.result.current.previewItems[2].id));
        await importNow(first.result);
        first.unmount();

        const { result, unmount } = await open(indexes.map((index) => file[index]), path);
        await waitFor(() => expect(result.current.previewItems.every(({ duplicateState }) => duplicateState === "blocked")).toBe(true));
        const view = render(<TimelineImport model={result.current} />);
        view.container.querySelectorAll("button.mt-3").forEach((button) => fireEvent.click(button));
        const shown = screen.getAllByText(/^[+-] /).map(({ textContent }) => textContent![0]);
        expect(shown).toEqual(signs.flatMap((sign) => [sign, sign]));
        view.unmount();
        unmount();
      }
    },
  );

  it("saves the entries with ids of the repository, which keeps the balances of before them", async () => {
    const { result, unmount } = await open(purchases(3), "/timeline/import?account=acc");
    await importNow(result);
    expect([...accounts.stored.keys()]).toEqual([...accounts.made]);
    expect(accounts.made.size).toBe(3);
    unmount();
  });

  it("keeps the signs of a bank account", async () => {
    const { result, unmount } = await open(lines, "/timeline/import?account=acc");
    expect([result.current.purchaseSign, result.current.creditsNotice, result.current.selectedCount]).toEqual([null, null, 3]);
    await importNow(result);
    expect([...accounts.stored.values()].map(({ value }) => value)).toEqual([-100, 800, 30]);
    unmount();
  });
});

describe("import tried again after a failure", () => {
  it.each([
    ["card", "/timeline/import?card=card", () => cards],
    ["account", "/timeline/import?account=acc", () => accounts],
  ])("saves only what is missing in the %s", async (_, path, repository) => {
    repository().refusePart = 2;
    const { result, unmount } = await open(purchases(450), path);
    await importNow(result);
    expect(repository().stored.size).toBe(400);
    expect(result.current.error).toBe(Lang.timeline.importOfxPartial(400, 50));
    await waitFor(() => expect(result.current.selectedCount).toBe(50));

    repository().refusePart = 0;
    await importNow(result);
    expect(repository().stored.size).toBe(450);
    expect(repository().saveAll.mock.lastCall![0]).toHaveLength(50);
    expect(alert).toHaveBeenCalledWith(Lang.timeline.importOfxDone(50, 0));
    unmount();
  });

  it("recognizes the same file in another session", async () => {
    const first = await open(purchases(3));
    await importNow(first.result);
    first.unmount();

    const { result, unmount } = await open(purchases(4));
    await waitFor(() => expect(result.current.selectedCount).toBe(1));
    expect(result.current.previewItems[0]).toMatchObject({ duplicateState: "blocked", duplicateReason: Lang.timeline.importOfxAlreadyImported });
    result.current.previewItems.filter(({ selected }) => !selected).forEach(({ id }) => act(() => result.current.togglePreviewItem(id)));
    await importNow(result);
    expect(cards.stored.size).toBe(4);
    expect(alert).toHaveBeenLastCalledWith(Lang.timeline.importOfxDone(1, 3));
    unmount();
  });

  it("does not take a purchase of another card as imported", async () => {
    const first = await open(purchases(2), "/timeline/import?card=other");
    await importNow(first.result);
    first.unmount();
    const { result, unmount } = await open(purchases(2));
    expect(result.current.selectedCount).toBe(2);
    await importNow(result);
    expect(cards.stored.size).toBe(4);
    unmount();
  });
});

describe("purchases that look the same", () => {
  it.each<[string, Line[]]>([
    ["a repeated fitId", [{ fitId: "0", amount: -10, memo: "Café" }, { fitId: "0", amount: -25, memo: "Livro" }, { fitId: "0", day: "20260311", amount: -10, memo: "Café" }]],
    ["a repeated fitId and the same amount", [{ fitId: "0", amount: -10, memo: "Café" }, { fitId: "0", amount: -10, memo: "Suco" }]],
    ["no fitId and everything equal", [{ amount: -10, memo: "Café" }, { amount: -10, memo: "Café" }]],
  ])("keeps all of them with %s, and none twice", async (_, lines) => {
    const first = await open(lines);
    expect(new Set(first.result.current.previewItems.map(({ id }) => id)).size).toBe(lines.length);
    await importNow(first.result);
    expect(cards.stored.size).toBe(lines.length);
    first.unmount();

    const { result, unmount } = await open(lines);
    await waitFor(() => expect(result.current.selectedCount).toBe(0));
    unmount();
  });

  it("imports the second of two equal ones when only the first was saved", async () => {
    const lines = [{ amount: -10, memo: "Café" }, { amount: -10, memo: "Café" }];
    const first = await open(lines);
    act(() => first.result.current.togglePreviewItem(first.result.current.previewItems[1].id));
    await importNow(first.result);
    expect(cards.stored.size).toBe(1);
    first.unmount();

    const { result, unmount } = await open(lines);
    const second = result.current.previewItems[1];
    if (!second.selected) act(() => result.current.togglePreviewItem(second.id));
    await importNow(result);
    expect(cards.stored.size).toBe(2);
    unmount();
  });
});

describe("what already exists", () => {
  it.each<[string, any]>([
    ["card", { source: "ofx", fileName: "x", fitId: "F0" }],
    ["account", JSON.stringify({ source: "ofx", fitId: "F0", signature: "ofx:fit:F0" })],
    ["account", "ofx:fit:F0"],
  ])("recognizes older imports in the %s, even with another description", async (type, info) => {
    const date = new Date(2026, 2, 1);
    if (type === "card") cards.stored.set("old", new CreditCardRegistry("old", "card", 3, 2026, date, "Editado", 1, [], undefined, undefined, info));
    else accounts.stored.set("old", new AccountsRegistry("old", RegistryType.ACCOUNT, "acc", -1, "Editado", date, true, [], undefined, undefined, info));
    const { result, unmount } = await open(purchases(1), type === "card" ? undefined : "/timeline/import?account=acc");
    await waitFor(() => expect(result.current.selectedCount).toBe(0));
    act(() => result.current.togglePreviewItem(result.current.previewItems[0].id));
    await importNow(result);
    expect(cards.stored.size + accounts.stored.size).toBe(1);
    unmount();
  });

  it("imports nothing when the period cannot be checked", async () => {
    cards.isComplete = false;
    const { result, unmount } = await open(purchases(2));
    expect(result.current.error).toBe(Lang.timeline.importOfxCannotCompare);
    await importNow(result);
    expect(cards.saveAll).not.toHaveBeenCalled();
    expect(result.current.isImporting).toBe(false);

    cards.isComplete = true;
    await importNow(result);
    expect(cards.stored.size).toBe(2);
    unmount();
  });

  it("puts a purchase at the end of a month in the next invoice, without skipping one", async () => {
    const { result, unmount } = await open([{ day: "20260131", amount: -10, memo: "Café" }]);
    await importNow(result);
    expect([...cards.stored.values()][0]).toMatchObject({ month: 2, year: 2026 });
    unmount();
  });
});
