import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ModelStatus, SemanticSearchState } from "@features/semantic-search/models/types";

const session = vi.hoisted(() => ({
  isAccepted: false,
  state: null as unknown,
  isCompatible: true,
  acceptSemanticSearch: vi.fn(async () => true),
  removeSemanticSearch: vi.fn(async () => undefined),
  setIndexingPaused: vi.fn(),
}));
vi.mock("@features/semantic-search/services/semanticSearchSession", () => ({
  acceptSemanticSearch: session.acceptSemanticSearch,
  removeSemanticSearch: session.removeSemanticSearch,
  setIndexingPaused: session.setIndexingPaused,
  isSemanticSearchAccepted: () => session.isAccepted,
  getSemanticSearchState: () => session.state,
  subscribeToSemanticSearch: () => () => undefined,
}));
vi.mock("@features/semantic-search/services/modelCache", () => ({ isModelDownloaded: async () => false }));
vi.mock("@features/semantic-search/services/webGpu", () => ({ canRunModel: async () => session.isCompatible }));

import SemanticSearchSettings from "@layouts/settings/SemanticSearchSettings";
import { useSemanticSearchModel } from "./SemanticSearch.model";

const Card = () => <SemanticSearchSettings model={useSemanticSearchModel()} />;
const show = async (model?: ModelStatus, progress: Partial<SemanticSearchState> = {}) => {
  session.isAccepted = !!model;
  session.state = model ? { model, paused: false, indexed: 1, total: 1, isPartial: false, ...progress } : null;
  await act(async () => { render(<Card />); });
};
const ready: ModelStatus = { state: "ready", loadMs: 1 };
const failed = (reason: "gpu-lost" | "error"): ModelStatus => ({ state: "failed", error: new Error("x"), reason });

beforeEach(() => { vi.clearAllMocks(); session.isCompatible = true; });
afterEach(cleanup);

describe("semantic search settings", () => {
  it("asks for consent with the size and the terms before any download", async () => {
    await show();
    expect(session.acceptSemanticSearch).not.toHaveBeenCalled();
    expect(screen.getByRole("link").getAttribute("href")).toBe("https://ai.google.dev/gemma/terms");
    fireEvent.click(screen.getByRole("button", { name: /219 MB/ }));
    expect(session.acceptSemanticSearch).toHaveBeenCalledOnce();
  });

  it("offers nothing on an incompatible device", async () => {
    session.isCompatible = false;
    await show();
    expect(screen.getByRole("status").textContent).toContain("não é compatível");
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("shows the progress and lets the user pause", async () => {
    await show(ready, { indexed: 3, total: 10 });
    expect(screen.getByRole("status").textContent).toContain("3 de 10");
    fireEvent.click(screen.getByRole("button", { name: "Pausar" }));
    expect(session.setIndexingPaused).toHaveBeenCalledWith(true);
  });

  it("does not say it is ready while the records are still being read", async () => {
    await show(ready, { indexed: 0, total: 0, isReading: true } as Partial<SemanticSearchState>);
    expect(screen.getByRole("status").textContent).toContain("Lendo seus registros");
  });

  it("says when the search covers only part of the history", async () => {
    await show(ready, { isPartial: true });
    expect(screen.getByText(/Parte do histórico/)).toBeTruthy();
  });

  it("explains a lost graphics card without offering to retry in the same session", async () => {
    await show(failed("gpu-lost"));
    expect(screen.getByRole("status").textContent).toContain("placa gráfica");
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
  });

  it("retries another failure only when asked", async () => {
    await show(failed("error"));
    expect(session.acceptSemanticSearch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(session.acceptSemanticSearch).toHaveBeenCalledOnce();
  });

  it("removes only after a confirmation", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    await show(ready);
    const button = screen.getByRole("button", { name: "Desligar e apagar" });
    fireEvent.click(button);
    expect(session.removeSemanticSearch).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(button); });
    expect(session.removeSemanticSearch).toHaveBeenCalledOnce();
    confirm.mockRestore();
  });
});
