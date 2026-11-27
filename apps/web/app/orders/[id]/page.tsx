"use client";
import { Suspense, use, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { dateTime, money } from "@/lib/format";
import { useAuth } from "@/lib/auth";
import { Guard } from "@/components/Guard";
import { Badge, Button, Card, ErrorState, FormError, Loading, PageHeader, Select, Textarea, useToast } from "@/components/ui";

interface Item { id: string; variant_id: string; title_snapshot: string; sku_snapshot: string; unit_price_cents: number; quantity: number; product_id: string; shipped_qty: number; returned_qty: number; fulfillment_status: string; seller_id: string }
interface Order {
  id: string; order_number: string; status: string; customer_id: string; subtotal_cents: number; discount_cents: number; shipping_cents: number; total_cents: number; created_at: string;
  shipping_address: Record<string, string>; items: Item[]; history: { from_status: string | null; to_status: string; reason: string | null; created_at: string }[];
  shipments: { id: string; carrier: string; tracking_number: string; status: string }[]; payment: { id: string; status: string; amount_cents: number; refunded_cents: number } | null;
}

function ReturnForm({ order, onDone }: { order: Order; onDone: () => void }) {
  const toast = useToast();
  const returnable = order.items.filter((i) => i.fulfillment_status === "delivered" && i.shipped_qty - i.returned_qty > 0);
  const [sel, setSel] = useState<Record<string, number>>({});
  const [reason, setReason] = useState("");
  const m = useMutation({
    mutationFn: () => api("/returns", { method: "POST", body: { orderId: order.id, reason, items: Object.entries(sel).filter(([, q]) => q > 0).map(([orderItemId, quantity]) => ({ orderItemId, quantity })) } }),
    onSuccess: () => { toast("success", "Return requested"); onDone(); },
  });
  if (!returnable.length) return <p className="text-sm text-slate-600">No items are eligible for return.</p>;
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
      <FormError error={m.error} />
      {returnable.map((i) => (
        <div key={i.id} className="flex items-center justify-between gap-3 text-sm">
          <span>{i.title_snapshot}</span>
          <label className="flex items-center gap-2">Qty to return
            <input type="number" min={0} max={i.shipped_qty - i.returned_qty} value={sel[i.id] ?? 0} onChange={(e) => setSel({ ...sel, [i.id]: Number(e.target.value) })} className="w-16 rounded-md border border-slate-300 px-2 py-1" />
          </label>
        </div>
      ))}
      <Textarea label="Reason for return" required minLength={3} value={reason} onChange={(e) => setReason(e.target.value)} />
      <Button type="submit" loading={m.isPending} disabled={!Object.values(sel).some((q) => q > 0) || reason.length < 3}>Submit return request</Button>
    </form>
  );
}

function ReviewForm({ item, productId, onDone }: { item: Item; productId: string; onDone: () => void }) {
  const toast = useToast();
  const [rating, setRating] = useState("5");
  const [body, setBody] = useState("");
  const m = useMutation({ mutationFn: () => api(`/products/${productId}/reviews`, { method: "POST", body: { orderItemId: item.id, rating: Number(rating), body } }), onSuccess: () => { toast("success", "Thanks for your review"); onDone(); } });
  return (
    <form className="mt-2 space-y-2 rounded-md bg-slate-50 p-3" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
      <FormError error={m.error} />
      <Select label="Rating" value={rating} onChange={(e) => setRating(e.target.value)}>{[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{n} star{n > 1 ? "s" : ""}</option>)}</Select>
      <Textarea label="Review (optional)" value={body} onChange={(e) => setBody(e.target.value)} maxLength={2000} />
      <Button type="submit" loading={m.isPending}>Post review</Button>
    </form>
  );
}

function OrderView({ id }: { id: string }) {
  const sp = useSearchParams();
  const qc = useQueryClient();
  const toast = useToast();
  const { user } = useAuth();
  const [tab, setTab] = useState<"return" | "dispute" | null>(null);
  const [reviewFor, setReviewFor] = useState<string | null>(null);
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const q = useQuery({ queryKey: ["order", id], queryFn: () => api<{ data: Order }>(`/orders/${id}`) });
  const refresh = () => qc.invalidateQueries({ queryKey: ["order", id] });
  const pay = useMutation({ mutationFn: (outcome: "succeeded" | "failed") => api<{ data: { orderStatus: string } }>(`/payments/${q.data!.data.payment!.id}/confirm`, { method: "POST", body: { outcome } }), onSuccess: (r) => { refresh(); toast(r.data.orderStatus === "paid" ? "success" : "info", r.data.orderStatus === "paid" ? "Payment received (sandbox)" : `Order is ${r.data.orderStatus}`); } });
  const cancel = useMutation({ mutationFn: () => api(`/orders/${id}/cancel`, { method: "POST" }), onSuccess: () => { refresh(); toast("info", "Order cancelled"); } });
  const dispute = useMutation({ mutationFn: () => api("/disputes", { method: "POST", body: { orderId: id, subject, message } }), onSuccess: () => { toast("success", "Dispute opened — support will reply in your notifications"); setTab(null); setSubject(""); setMessage(""); } });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const o = q.data!.data;
  const mine = o.customer_id === user?.id;
  const a = o.shipping_address;
  return (
    <div className="space-y-6">
      {sp.get("placed") && <div role="status" className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">Order placed! {o.status === "pending_payment" ? "Your items are reserved for 15 minutes — complete payment below." : ""}</div>}
      <PageHeader title={`Order ${o.order_number}`} subtitle={`Placed ${dateTime(o.created_at)}`} actions={<Badge value={o.status} />} />

      {mine && o.status === "pending_payment" && o.payment && (
        <Card title="Complete your payment (sandbox)">
          <p className="mb-3 text-sm text-slate-600">No real money moves. Choose an outcome to simulate the payment provider.</p>
          <div className="flex flex-wrap gap-2">
            <Button loading={pay.isPending} onClick={() => pay.mutate("succeeded")} data-testid="pay-now">Pay {money(o.total_cents)}</Button>
            <Button variant="secondary" disabled={pay.isPending} onClick={() => pay.mutate("failed")}>Simulate failed payment</Button>
            <Button variant="danger" disabled={pay.isPending} onClick={() => cancel.mutate()}>Cancel order</Button>
          </div>
          <div className="mt-2"><FormError error={pay.error ?? cancel.error} /></div>
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Items" className="lg:col-span-2">
          <ul className="divide-y divide-slate-100">
            {o.items.map((i) => (
              <li key={i.id} className="py-3 text-sm">
                <div className="flex justify-between gap-3">
                  <div><p className="font-medium">{i.title_snapshot}</p><p className="text-slate-500">{i.sku_snapshot} · {i.quantity} × {money(i.unit_price_cents)}</p></div>
                  <div className="text-right"><p className="font-medium">{money(i.quantity * i.unit_price_cents)}</p><Badge value={i.fulfillment_status} /></div>
                </div>
                {i.returned_qty > 0 && <p className="mt-1 text-xs text-violet-700">{i.returned_qty} returned</p>}
                {mine && i.fulfillment_status === "delivered" && (
                  reviewFor === i.id ? <ReviewForm item={i} productId={i.product_id} onDone={() => setReviewFor(null)} /> : <Button variant="ghost" className="mt-1 !px-0" onClick={() => setReviewFor(i.id)}>Write a review</Button>
                )}
              </li>
            ))}
          </ul>
          <dl className="mt-3 space-y-1 border-t border-slate-200 pt-3 text-sm">
            <div className="flex justify-between"><dt>Subtotal</dt><dd>{money(o.subtotal_cents)}</dd></div>
            {o.discount_cents > 0 && <div className="flex justify-between text-emerald-700"><dt>Discount</dt><dd>−{money(o.discount_cents)}</dd></div>}
            <div className="flex justify-between"><dt>Shipping</dt><dd>{o.shipping_cents ? money(o.shipping_cents) : "Free"}</dd></div>
            <div className="flex justify-between text-base font-semibold"><dt>Total</dt><dd>{money(o.total_cents)}</dd></div>
            {o.payment && <div className="flex justify-between text-slate-500"><dt>Payment</dt><dd><Badge value={o.payment.status} />{o.payment.refunded_cents > 0 && ` · refunded ${money(o.payment.refunded_cents)}`}</dd></div>}
          </dl>
        </Card>

        <div className="space-y-6">
          <Card title="Shipping to"><address className="text-sm not-italic text-slate-700">{a.name}<br />{a.line1}{a.line2 ? <><br />{a.line2}</> : null}<br />{a.city}{a.region ? `, ${a.region}` : ""} {a.postalCode}<br />{a.country}</address></Card>
          <Card title="Tracking">
            {o.shipments.length ? <ul className="space-y-2 text-sm">{o.shipments.map((s) => <li key={s.id}><span className="font-medium">{s.carrier}</span> {s.tracking_number} <Badge value={s.status} /></li>)}</ul> : <p className="text-sm text-slate-500">Not shipped yet.</p>}
          </Card>
          <Card title="Timeline">
            <ol className="space-y-2 border-l border-slate-200 pl-4 text-sm">
              {o.history.map((h, i) => <li key={i}><Badge value={h.to_status} /> <span className="text-xs text-slate-500">{dateTime(h.created_at)}</span>{h.reason && <p className="text-xs text-slate-500">{h.reason}</p>}</li>)}
            </ol>
          </Card>
        </div>
      </div>

      {mine && (
        <Card title="Need help?">
          <div className="flex flex-wrap gap-2">
            {["paid", "processing"].includes(o.status) && <Button variant="danger" loading={cancel.isPending} onClick={() => cancel.mutate()}>Cancel &amp; refund</Button>}
            {["delivered", "completed", "return_requested"].includes(o.status) && <Button variant="secondary" onClick={() => setTab(tab === "return" ? null : "return")}>Request a return</Button>}
            {o.status !== "pending_payment" && <Button variant="secondary" onClick={() => setTab(tab === "dispute" ? null : "dispute")}>Open a dispute</Button>}
            <Link href="/orders" className="px-3 py-2 text-sm text-indigo-700 underline">All orders</Link>
          </div>
          <div className="mt-2"><FormError error={cancel.error} /></div>
          {tab === "return" && <div className="mt-4"><ReturnForm order={o} onDone={() => { setTab(null); refresh(); }} /></div>}
          {tab === "dispute" && (
            <form className="mt-4 space-y-3" onSubmit={(e) => { e.preventDefault(); dispute.mutate(); }}>
              <FormError error={dispute.error} />
              <label className="block text-sm font-medium">Subject<input required minLength={3} value={subject} onChange={(e) => setSubject(e.target.value)} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2" /></label>
              <Textarea label="What happened?" required minLength={3} value={message} onChange={(e) => setMessage(e.target.value)} />
              <Button type="submit" loading={dispute.isPending}>Submit dispute</Button>
            </form>
          )}
        </Card>
      )}
    </div>
  );
}

export default function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <Guard><Suspense fallback={<Loading />}><OrderView id={id} /></Suspense></Guard>;
}
