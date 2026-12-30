import { beforeEach, describe, expect, it, vi } from "vitest";

const meaning = vi.hoisted(() => ({ isWithout: false }));
vi.mock("@features/semantic-search/services/meaningSearch", () => ({
  prepareMeaningSearch: async () => ({
    blend: (matches: { item: unknown; score: number }[]) =>
      matches.map(({ item, score }) => ({ item, score, textScore: score, matchedBy: "text" })),
    isWithoutMeaning: () => meaning.isWithout,
  }),
}));
vi.mock("@configs", () => ({ getCurrentUser: () => null }));
vi.mock("@repositories", () => ({ default: vi.fn() }));

import { AssistantTools } from "./AssistantToolsDefinition";
import { createRepositories } from "./testRepositories";

const search = (query: string) => new AssistantTools(createRepositories().asRepositories)
  .execute("search_id_in_domain", { domain: "accountTransactions", query }) as Promise<any>;

beforeEach(() => { meaning.isWithout = false; });

describe("search while the search by meaning is not ready", () => {
  it("tells the assistant that the match is not safe to change or delete", async () => {
    meaning.isWithout = true;
    const answer = await search("mercado");
    expect(answer.result).toHaveLength(1);
    expect(answer.notice).toContain("Without meaning");
    expect(answer.notice).toContain("never change or delete");
    expect((await search("nothing like this")).notice).toContain("Without meaning");
  });

  it("says nothing when the meaning was compared", async () => {
    expect((await search("mercado")).notice).toBeUndefined();
  });
});
