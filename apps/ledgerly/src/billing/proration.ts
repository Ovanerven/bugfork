import { assertNonNegative } from "./errors.ts";
import { toMinor } from "./money.ts";
import type { PlanPrice } from "./plans.ts";

const DAY = 86_400_000;

/** Share of the billing period left on `from` (YYYY-MM-DD), between 0 and 1. */
export function remainingFraction(period: { start: string; end: string }, from: string): number {
  const length = Date.parse(period.end) - Date.parse(period.start);
  const left = Date.parse(period.end) - Date.parse(from);
  if (length < DAY) return 0;
  return Math.min(1, Math.max(0, left / length));
}

/** Adjustment in minor units for moving from one plan to another part-way through a period. */
export function prorate(from: PlanPrice, to: PlanPrice, fraction: number): number {
  const adjustment = Math.round((to.unitPrice - from.unitPrice) * fraction * 100);
  assertNonNegative(toMinor(from.unitPrice, from.currency) + adjustment, from.currency);
  return adjustment;
}
