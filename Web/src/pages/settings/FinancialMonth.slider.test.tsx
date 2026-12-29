import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Slider } from "@components/ui/slider";
import { useFinancialMonthModel } from "./FinancialMonth.model";

const { user } = vi.hoisted(() => ({ user: {} as any }));
vi.mock("@repositories", () => ({ default: () => ({ user }), readLocalFinancialMonth: () => ({ day: 5, mode: "start" }) }));

/** The slider of the settings screen, with the same properties. */
function Screen() {
  const model = useFinancialMonthModel();
  return <>
    <Slider value={model.monthStartDay} onValueChange={model.setMonthStartDay} onValueCommit={model.saveMonthStartDay}
      min={1} max={28} step={1} />
    <output>{model.monthStartDay[0]}</output>
  </>;
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  user.getFinancialMonth = vi.fn(async () => ({ day: 5, mode: "start" }));
  user.setFinancialMonth = vi.fn(async () => undefined);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("start day of the financial month, changed with the keyboard", () => {
  async function press(answer: boolean) {
    const confirm = vi.fn(() => answer);
    vi.stubGlobal("confirm", confirm);
    render(<Screen />);
    // The saved month arrives before the person touches the slider
    await act(async () => {});
    await act(async () => { fireEvent.keyDown(screen.getByRole("slider"), { key: "ArrowRight" }); });
    expect(confirm).toHaveBeenCalledTimes(1);
  }

  it("shows the saved day again when the person cancels", async () => {
    await press(false);

    expect(screen.getByRole("status").textContent).toBe("5");
    expect(screen.getByRole("slider").getAttribute("aria-valuenow")).toBe("5");
    expect(user.setFinancialMonth).not.toHaveBeenCalled();
  });

  it("saves the new day when the person accepts", async () => {
    await press(true);

    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("6"));
    expect(user.setFinancialMonth).toHaveBeenCalledWith({ day: 6, mode: "start" });
  });
});
