/** All money is integer cents. Rounding is half-up and done with integer math only. */
export function bpsOf(amountCents: number, bps: number): number {
  return Math.floor((amountCents * bps + 5000) / 10000);
}
export function percentOf(amountCents: number, pct: number): number {
  return Math.floor((amountCents * pct + 50) / 100);
}
/** floor(a * num / den) without floating point error for realistic magnitudes */
export function proportion(a: number, num: number, den: number): number {
  return den === 0 ? 0 : Number((BigInt(a) * BigInt(num)) / BigInt(den));
}
export const SHIPPING_FLAT_CENTS = 500;
export const FREE_SHIPPING_THRESHOLD_CENTS = 5000;
export const shippingFor = (subtotalAfterDiscount: number) => (subtotalAfterDiscount >= FREE_SHIPPING_THRESHOLD_CENTS ? 0 : SHIPPING_FLAT_CENTS);
