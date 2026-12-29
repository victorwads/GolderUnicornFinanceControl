import { act, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { Toaster } from "@components/ui/toaster";
import { notifyWriteRejection } from "../../data/repositories/writeRejections";
import WriteRejectionNotice from "./WriteRejectionNotice";

vi.mock("@repositories", async () => await vi.importActual("../../data/repositories/writeRejections"));

it("tells the person that a write was refused and undone", () => {
  render(<><WriteRejectionNotice /><Toaster /></>);
  act(() => notifyWriteRejection({ entityName: "Account Registry", ids: ["a"], error: new Error("permission-denied") }));
  expect(screen.getByText(Lang.formSave.rejectedText)).toBeInTheDocument();
});
