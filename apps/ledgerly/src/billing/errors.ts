export class InvoiceTotalNegativeError extends Error {
  override name = "InvoiceTotalNegativeError";
}

export function assertNonNegative(amountMinor: number, currency: string): void {
  if (amountMinor >= 0) return;
  const error = new InvoiceTotalNegativeError(`Invoice total is negative: ${amountMinor} ${currency}`);
  Error.captureStackTrace(error, assertNonNegative);
  throw error;
}
