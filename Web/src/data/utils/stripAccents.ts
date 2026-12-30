/** Lowercase and without accents, so that "distribuicao" and "Distribuição" are the same text. */
export function stripAccents(text: string): string {
  return text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
}
