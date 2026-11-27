import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

export interface CartItem { id: string; variant_id: string; quantity: number; variant_name: string; sku: string; price_cents: number; title: string; store_name: string; lineCents: number; available: number; purchasable: boolean }
export interface Cart { id: string; items: CartItem[]; subtotalCents: number; discountCode: string | null; discountCents: number; discountError?: string; totalCents: number }
export interface Quote { subtotal_cents: number; discount_cents: number; shipping_cents: number; total_cents: number }

export function useCart() {
  return useQuery({ queryKey: ["cart"], queryFn: () => api<{ data: Cart }>("/cart") });
}
export function useQuote(enabled: boolean, dep: unknown) {
  return useQuery({ queryKey: ["quote", dep], queryFn: () => api<{ data: Quote; meta: { source: string } }>("/cart/quote"), enabled });
}

