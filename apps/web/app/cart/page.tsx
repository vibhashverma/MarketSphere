"use client";
import { useState } from "react";
import Link from "next/link";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCart, useQuote } from "@/lib/cart";
import { api } from "@/lib/api";
import { money } from "@/lib/format";
import { Guard } from "@/components/Guard";
import { Button, Card, EmptyState, ErrorState, FormError, Input, LinkButton, Loading, PageHeader, useToast } from "@/components/ui";

function CartView() {
  const qc = useQueryClient();
  const toast = useToast();
  const [code, setCode] = useState("");
  const cart = useCart();
  const quote = useQuote(!!cart.data?.data.items.length, cart.data?.data);
  const refresh = () => { qc.invalidateQueries({ queryKey: ["cart"] }); qc.invalidateQueries({ queryKey: ["quote"] }); };
  const setQty = useMutation({ mutationFn: (v: { id: string; quantity: number }) => api(`/cart/items/${v.id}`, { method: "PATCH", body: { quantity: v.quantity } }), onSuccess: refresh });
  const remove = useMutation({ mutationFn: (id: string) => api(`/cart/items/${id}`, { method: "DELETE" }), onSuccess: () => { refresh(); toast("info", "Item removed"); } });
  const apply = useMutation({ mutationFn: () => api("/cart/discount", { method: "POST", body: { code } }), onSuccess: () => { refresh(); setCode(""); toast("success", "Discount applied"); } });
  const clear = useMutation({ mutationFn: () => api("/cart/discount", { method: "DELETE" }), onSuccess: refresh });

  if (cart.isLoading) return <Loading />;
  if (cart.error) return <ErrorState error={cart.error} retry={() => cart.refetch()} />;
  const c = cart.data!.data;
  if (!c.items.length) return <EmptyState title="Your cart is empty" hint="Browse the shop and add something you like." action={<LinkButton href="/products">Start shopping</LinkButton>} />;
  const blocked = c.items.some((i) => !i.purchasable);
  const qd = quote.data?.data;

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
      <ul className="space-y-3" aria-label="Cart items">
        {c.items.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center gap-4 rounded-lg border border-slate-200 bg-white p-4">
            <div className="min-w-0 flex-1">
              <p className="font-medium">{i.title}</p>
              <p className="text-sm text-slate-500">{i.variant_name} · {i.store_name}</p>
              {!i.purchasable && <p role="alert" className="mt-1 text-sm text-rose-600">{i.available === 0 ? "Out of stock" : `Only ${i.available} available`} — adjust or remove to continue.</p>}
            </div>
            <div className="flex items-center gap-2">
              <label htmlFor={`q-${i.id}`} className="sr-only">Quantity for {i.title}</label>
              <input id={`q-${i.id}`} type="number" min={1} max={99} defaultValue={i.quantity} className="w-16 rounded-md border border-slate-300 px-2 py-1.5 text-sm" onBlur={(e) => { const n = Math.max(1, Math.min(99, Number(e.target.value) || 1)); if (n !== i.quantity) setQty.mutate({ id: i.id, quantity: n }); }} />
              <span className="w-20 text-right font-medium">{money(i.lineCents)}</span>
              <Button variant="ghost" onClick={() => remove.mutate(i.id)} aria-label={`Remove ${i.title}`}>✕</Button>
            </div>
          </li>
        ))}
        <FormError error={setQty.error ?? remove.error} />
      </ul>

      <Card title="Order summary" className="h-fit">
        <dl className="space-y-2 text-sm">
          <div className="flex justify-between"><dt>Subtotal</dt><dd>{money(c.subtotalCents)}</dd></div>
          {c.discountCode && <div className="flex justify-between text-emerald-700"><dt>Discount ({c.discountCode})</dt><dd>−{money(c.discountCents)}</dd></div>}
          <div className="flex justify-between"><dt>Shipping</dt><dd>{qd ? (qd.shipping_cents === 0 ? "Free" : money(qd.shipping_cents)) : "…"}</dd></div>
          <div className="flex justify-between border-t border-slate-200 pt-2 text-base font-semibold"><dt>Total</dt><dd data-testid="cart-total">{qd ? money(qd.total_cents) : money(c.totalCents)}</dd></div>
        </dl>
        {c.discountError && <p role="alert" className="mt-2 text-xs text-rose-600">{c.discountError}</p>}
        <form className="mt-4 flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (code) apply.mutate(); }}>
          <Input label="Discount code" value={code} onChange={(e) => setCode(e.target.value)} className="flex-1" placeholder="WELCOME10" />
          <Button type="submit" variant="secondary" loading={apply.isPending}>Apply</Button>
        </form>
        {c.discountCode && <Button variant="ghost" className="mt-1" onClick={() => clear.mutate()}>Remove code</Button>}
        <div className="mt-2"><FormError error={apply.error} /></div>
        <LinkButton href={blocked ? "#" : "/checkout"} className={`mt-4 w-full ${blocked ? "pointer-events-none opacity-50" : ""}`}>Proceed to checkout</LinkButton>
        <p className="mt-2 text-xs text-slate-500">Prices are confirmed by the server at checkout. <Link className="underline" href="/products">Continue shopping</Link></p>
      </Card>
    </div>
  );
}
export default function CartPage() {
  return <Guard roles={["customer"]}><PageHeader title="Your cart" /><CartView /></Guard>;
}
