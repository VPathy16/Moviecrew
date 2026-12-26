/**
 * What a film is likely to cost to generate. Pure functions, so they are
 * tested without React (pricing.test.ts).
 *
 * Generation is never one take per second of film: shots are redone and
 * extended. TAKES_PER_SECOND is the planning multiplier shown to people,
 * stated in the UI as "about two takes for every second you keep".
 */

export const TAKES_PER_SECOND = 2;

export type Range = { low: number; high: number };

export function usd(amount: number): string {
  if (amount < 1) return `$${amount.toFixed(2)}`;
  if (amount < 100) return `$${amount.toFixed(amount % 1 === 0 ? 0 : 2)}`;
  return `$${Math.round(amount).toLocaleString('en-US')}`;
}

export function perSecond(rate: number): string {
  return `${usd(rate)}/s`;
}

/** Cost range for a film of `minutes`, from one take per second up to the planning multiplier. */
export function filmCost(ratePerSecond: number, minutes: number): Range {
  const seconds = Math.max(0, minutes) * 60;
  return { low: ratePerSecond * seconds, high: ratePerSecond * seconds * TAKES_PER_SECOND };
}

export function rangeLabel({ low, high }: Range): string {
  return `${usd(low)} – ${usd(high)}`;
}

/** 1 to 3 marks for a tier's relative cost, cheapest = 1. */
export function costLevel(rate: number, allRates: readonly number[]): 1 | 2 | 3 {
  const sorted = [...new Set(allRates)].sort((a, b) => a - b);
  const index = sorted.indexOf(rate);
  if (index <= 0) return 1;
  if (index >= sorted.length - 1) return 3;
  return 2;
}
