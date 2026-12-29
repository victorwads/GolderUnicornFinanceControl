import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import ResourceUsage from "./ResourceUsage";

describe("cached input resource display", () => {
  it("shows cached input as a subset and preserves the supplied cost", () => {
    vi.stubGlobal("CurrentLangInfo", { short: "pt-BR" });
    render(<ResourceUsage model={{
      navigate: vi.fn(), databases: [],
      aiModels: [{ name: "gpt-6.1-sol", requests: 1, tokensIn: 1000, tokensCachedIn: 800, tokensOut: 100 }],
      monthlyUsage: { currentCostBRL: 1, limitBRL: 5, progressPercent: 20, exceededAmountBRL: null },
      summary: { totalRequests: 1, tokensIn: 1000, tokensCachedIn: 800, tokensOut: 100, estimatedCostBRL: 1.48 },
    }} />);
    expect(screen.getAllByText(/Entrada cacheada/).length).toBeGreaterThan(0);
    expect(screen.getByText("800")).toBeTruthy();
    expect(screen.getAllByText("1.000")).toHaveLength(2);
    expect(screen.getByText(/1,48/)).toBeTruthy();
  });
});
