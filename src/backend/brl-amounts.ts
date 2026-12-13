const placesByScale: Record<string, number> = {
  mil: 3,
  milhão: 6,
  milhões: 6,
  bilhão: 9,
  bilhões: 9,
};

// Keep the quotation intact. Present the exact base-unit amount separately for pt-BR scaled BRL.
export function amountsInReais(
  text: string,
  includeUnscaled = false,
): Record<string, number | string> | undefined {
  const scaled =
    /(?:([-−])\s*)?R\$\s*([-−]?)\s*(\d+(?:\.\d{3})*)(?:,(\d+))?(?:\s*(milh(?:ão|ões)|bilh(?:ão|ões)|mil))?(?![\p{L}\d]|[.,]\d)/giu;
  const amounts: Record<string, number | string> = {};
  for (const [literal, prefix, sign, whole, decimal = "", unit] of text.matchAll(scaled)) {
    if (!unit && !includeUnscaled) continue;
    const places = unit ? placesByScale[unit.toLocaleLowerCase("pt-BR")] : 0;
    const integer = (
      whole.replaceAll(".", "") + decimal.padEnd(places, "0").slice(0, places)
    ).replace(/^0+(?=\d)/u, "");
    const fraction = decimal.slice(places).replace(/0+$/u, "");
    const exact = (prefix || sign ? "-" : "") + integer + (fraction ? `.${fraction}` : "");
    const number = Number(exact);
    // JSON can represent safe integer units exactly. Keep decimal and larger units lossless.
    amounts[literal] = !fraction && Number.isSafeInteger(number) ? number : exact;
  }
  return Object.keys(amounts).length ? amounts : undefined;
}
