/** Number of minor-unit digits per ISO 4217 currency. */
export const CURRENCY_EXPONENT: Record<string, number> = { EUR: 2, USD: 2, JPY: 0 };

export function toMinor(major: number, currency: string): number {
  const exponent = CURRENCY_EXPONENT[currency];
  if (exponent === undefined) throw new Error(`Unsupported currency ${currency}`);
  return Math.round(major * 10 ** exponent);
}
