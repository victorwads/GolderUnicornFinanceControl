import type { MutationEffect } from "./tools/types";

/**
 * Single place that decides which assistant writes need the user's explicit acceptance.
 * Provisional default, waiting for the product decision: only new records are direct.
 */
export const CONFIRMATION_POLICY: Record<MutationEffect, boolean> = {
  create: false,
  update: true,
  delete: true,
  download: true,
};

export const needsConfirmation = (effect: MutationEffect): boolean => CONFIRMATION_POLICY[effect];

const ACCEPT = new Set([
  "sim", "confirmo", "confirmado", "confirmar", "confirma", "ok", "okay", "claro", "pode", "isso", "aceito",
  "yes", "yeah", "yep", "sure", "confirm", "confirmed",
  "si", "vale", "acepto",
  "oui", "accord", "confirme",
  "हाँ", "हां", "जी", "ठीक",
  "是", "是的", "好", "好的", "可以", "确认", "确定",
]);

/** Words that do not change the meaning of an acceptance, as in "sim, pode excluir por favor". */
const NEUTRAL = new Set([
  "por", "favor", "excluir", "apagar", "alterar", "mudar", "atualizar", "salvar",
  "please", "delete", "update", "change", "go", "ahead", "do", "it",
  "puedes", "borrar", "eliminar", "cambiar", "d", "supprimer", "modifier", "है",
]);

/** Accepts only a reply made entirely of acceptance words. Anything else means no. */
export function isExplicitAcceptance(reply: string): boolean {
  if (reply.includes("?") || reply.includes("？")) return false;

  const words = reply
    .toLocaleLowerCase()
    .replace(/[áàâã]/g, "a").replace(/í/g, "i")
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean);

  return words.some((word) => ACCEPT.has(word))
    && words.every((word) => ACCEPT.has(word) || NEUTRAL.has(word));
}
