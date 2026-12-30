import { describe, expect, it } from "vitest";
import { isExplicitAcceptance } from "./confirmation";

describe("explicit acceptance", () => {
  it.each(["sim", "Sim!", "sim, pode excluir", "pode apagar por favor", "Confirmo.", "ok", "yes, go ahead", "sí", "oui", "हाँ", "是的"])(
    "accepts %s", (reply) => expect(isExplicitAcceptance(reply)).toBe(true));

  it.each([
    "", "não", "nao", "sim, mas muda para 60", "sim não", "pode não", "sim?", "excluir", "talvez", "acho que sim",
    "yes but later", "no", "cancelar", "deixa pra lá", "claro que não", "sim, a outra", "不是",
  ])("treats as no: %s", (reply) => expect(isExplicitAcceptance(reply)).toBe(false));
});
