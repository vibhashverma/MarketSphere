"use client";
import { useRef } from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, newKey } from "@/lib/api";
import { money } from "@/lib/format";
import { Guard } from "@/components/Guard";
import { Button, Card, EmptyState, ErrorState, FormError, Input, LinkButton, Loading, PageHeader } from "@/components/ui";
import { useCart, useQuote } from "@/lib/cart";

const schema = z.object({
  name: z.string().trim().min(2, "Enter the recipient name"),
  line1: z.string().trim().min(3, "Enter a street address"),
  line2: z.string().trim().optional(),
  city: z.string().trim().min(2, "Enter a city"),
  region: z.string().trim().optional(),
  postalCode: z.string().trim().min(3, "Enter a postal code").max(12),
  country: z.string().trim().length(2, "Use a 2-letter country code (e.g. US)").transform((s) => s.toUpperCase()),
});
type Form = z.input<typeof schema>;

function CheckoutView() {
  const router = useRouter();
  const qc = useQueryClient();
  const cart = useCart();
  const quote = useQuote(!!cart.data?.data.items.length, cart.data?.data);
  // One idempotency key per checkout attempt: retries / double-clicks can never create a second order.
  const key = useRef(newKey());
  const { register, handleSubmit, formState: { errors } } = useForm<Form>({ resolver: zodResolver(schema), defaultValues: { country: "US" } });

  const place = useMutation({
    mutationFn: async (v: Form) => {
      const order = await api<{ data: { id: string; payment?: { id: string } } }>("/checkout", { method: "POST", idempotencyKey: key.current, body: { shippingAddress: schema.parse(v) } });
      return order.data;
    },
    onSuccess: (o) => { qc.invalidateQueries({ queryKey: ["cart"] }); router.push(`/orders/${o.id}?placed=1`); },
  });

  if (cart.isLoading) return <Loading />;
  if (cart.error) return <ErrorState error={cart.error} />;
  const c = cart.data!.data;
  if (!c.items.length) return <EmptyState title="Nothing to check out" action={<LinkButton href="/products">Browse products</LinkButton>} />;
  const qd = quote.data?.data;

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
      <Card title="Shipping address">
        <form id="checkout-form" onSubmit={handleSubmit((v) => place.mutate(v))} className="grid gap-4 sm:grid-cols-2" noValidate>
          <div className="sm:col-span-2"><FormError error={place.error} /></div>
          <Input label="Full name" autoComplete="name" className="sm:col-span-2" error={errors.name?.message} {...register("name")} />
          <Input label="Address line 1" autoComplete="address-line1" className="sm:col-span-2" error={errors.line1?.message} {...register("line1")} />
          <Input label="Address line 2 (optional)" autoComplete="address-line2" className="sm:col-span-2" {...register("line2")} />
          <Input label="City" autoComplete="address-level2" error={errors.city?.message} {...register("city")} />
          <Input label="State / region" autoComplete="address-level1" {...register("region")} />
          <Input label="Postal code" autoComplete="postal-code" error={errors.postalCode?.message} {...register("postalCode")} />
          <Input label="Country (2-letter)" autoComplete="country" maxLength={2} error={errors.country?.message} {...register("country")} />
          <p className="text-xs text-slate-500 sm:col-span-2">Stock is reserved for 15 minutes once you place the order. Payment is a sandbox simulation.</p>
        </form>
      </Card>
      <Card title="Review order" className="h-fit">
        <ul className="divide-y divide-slate-100 text-sm">
          {c.items.map((i) => <li key={i.id} className="flex justify-between gap-2 py-2"><span>{i.quantity} × {i.title} <span className="text-slate-500">({i.variant_name})</span></span><span>{money(i.lineCents)}</span></li>)}
        </ul>
        <dl className="mt-3 space-y-1 border-t border-slate-200 pt-3 text-sm">
          <div className="flex justify-between"><dt>Subtotal</dt><dd>{money(c.subtotalCents)}</dd></div>
          {c.discountCents > 0 && <div className="flex justify-between text-emerald-700"><dt>Discount</dt><dd>−{money(c.discountCents)}</dd></div>}
          <div className="flex justify-between"><dt>Shipping</dt><dd>{qd ? (qd.shipping_cents ? money(qd.shipping_cents) : "Free") : "…"}</dd></div>
          <div className="flex justify-between text-base font-semibold"><dt>Total</dt><dd>{qd ? money(qd.total_cents) : "…"}</dd></div>
        </dl>
        <Button type="submit" form="checkout-form" loading={place.isPending} className="mt-4 w-full" data-testid="place-order">Place order</Button>
      </Card>
    </div>
  );
}
export default function CheckoutPage() {
  return <Guard roles={["customer"]}><PageHeader title="Checkout" /><CheckoutView /></Guard>;
}
