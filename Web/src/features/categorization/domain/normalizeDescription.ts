const ACQUIRER_PREFIX = /^\s*(?:pag|pagseguro|pg|mp|mercpago|mercadopago|mercado pago|ec|dl|ebn|sumup|stone|ton|cielo|getnet|paypal|picpay|infinitepay|zoop|appmax)\s*\*/;

/** Words that describe the operation, the store unit or the country instead of the merchant. */
const NOISE_WORDS = new Set((
  'a ao aos as com da das de do dos e em na nas no nos o os para pra por um uma '
  + 'compra compras pagamento pagamentos pagto pgto pag pago debito credito deb cred cartao visa mastercard elo '
  + 'pix ted doc tef transf transferencia transferencias enviado enviada recebido recebida boleto titulo bancario fatura '
  + 'qr qrcode code autom automatico autoriz autorizado conta contas parc parcela parcelas parcelado nr num ref '
  + 'ltda me epp eireli sa cia loja lj filial fil fl www http https app br bra brasil '
  + 'sp rj mg rs sc df ba ce pe'
).split(' '));

const CITY_SUFFIX = /\s(?:sao paulo|rio de janeiro|belo horizonte|porto alegre|curitiba|brasilia|salvador|fortaleza|recife|campinas|guarulhos|osasco|barueri|santos|florianopolis|goiania|manaus|sao bernardo(?: do campo)?|santo andre)(?=(?:\s(?:br|bra|sp|rj|mg|rs|sc|pr|df|ba|ce|pe|go|am))*\s*$)/;

export function stripAccents(text: string): string {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}

/** Every word, without judging which ones are noise. */
export function splitWords(text: string): string[] {
  return stripAccents(text).replace(/['’`]/g, '').match(/[a-z0-9]+/g) ?? [];
}

/** Payments sent to people, whose names may look like merchants: "PIX MARIA DA LUZ". */
export function isBankTransfer(description: string): boolean {
  return /\b(?:pix|ted|doc|transf\w*)\b/.test(stripAccents(description));
}

/**
 * Reduces a typed description or a card statement line to the words that identify the merchant.
 * "IFD*BURGER KING 0123 PARC 02/10 SAO PAULO BR" becomes [ifood, burger, king].
 * Returns [] when only noise is left, as in "PAGAMENTO FATURA CARTAO".
 */
export function merchantTokens(description: string): string[] {
  const text = stripAccents(description)
    .replace(ACQUIRER_PREFIX, ' ')
    .replace(/\bifd\s*\*/g, ' ifood ')
    .replace(/\bc\s*&\s*a\b/g, ' cea ')
    .replace(/\b99\s*\*?\s*(app|pop|taxi|food|moto|tecnologia)\b/g, (_, service) => (service === 'food' ? ' ninetyninefood ' : ' ninetynine '))
    .replace(/^\s*99\s*(?:\*|$)/, ' ninetynine ')
    .replace(CITY_SUFFIX, ' ');

  // Dates, times, installments, store numbers and authorization codes all have digits.
  return splitWords(text).filter((word) => !NOISE_WORDS.has(word) && !/^\d+[a-z]?$/.test(word) && !/\d.*\d/.test(word));
}
