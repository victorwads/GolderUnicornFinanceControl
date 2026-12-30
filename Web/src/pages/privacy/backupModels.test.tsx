import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  exportUserData: vi.fn(),
  importUserData: vi.fn(),
}));
vi.mock("react-router-dom", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@layouts/privacy/ExportData", () => ({ ToMoreRoute: class {} }));
vi.mock("@features/security/downloadEncryptionKey", () => ({ downloadEncryptionKeyFile: vi.fn() }));
vi.mock("@features/settings/settingsActions", () => ({
  exportUserData: mocks.exportUserData,
  importUserData: mocks.importUserData,
  deleteAllUserData: vi.fn(),
}));

import { useExportDataModel } from "./ExportData.model";
import { usePrivacyModel } from "./Privacy.model";

beforeEach(() => vi.clearAllMocks());

describe("telas de backup", () => {
  it("não anuncia sucesso quando a exportação saiu incompleta", async () => {
    mocks.exportUserData.mockResolvedValue({ failedDomains: [{ domain: "accounts", message: "offline" }] });
    const { result } = renderHook(() => useExportDataModel());
    await act(async () => { await result.current.handleExport("json"); });
    expect(mocks.toast).toHaveBeenCalledOnce();
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ variant: "destructive" }));
  });

  it("pede a senha ao importar um ZIP protegido", async () => {
    const prompt = vi.fn(() => "segredo");
    vi.stubGlobal("prompt", prompt);
    mocks.importUserData.mockImplementation(async (_files, _progress, options) => {
      expect(await options.requestPassword("backup.zip", true)).toBe("segredo");
      return { importedFiles: [], failedFiles: [], totalImportedCount: 0 };
    });
    const { result } = renderHook(() => usePrivacyModel());
    await act(async () => { await result.current.handleImportFiles([new File(["x"], "backup.zip")]); });
    expect(prompt).toHaveBeenCalledWith(expect.stringContaining("Senha incorreta"));
  });
});
