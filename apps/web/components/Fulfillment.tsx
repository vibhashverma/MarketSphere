"use client";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, newKey } from "@/lib/api";
import { dateTime, money } from "@/lib/format";
import { Badge, Button, Card, ErrorState, FormError, Loading, useToast } from "./ui";

interface Item { id: string; title_snapshot: string; sku_snapshot: string; quantity: number; shipped_qty: number; fulfillment_status: string; seller_id: string }
interface Order { id: string; order_number: string; status: string; created_at: string; items: Item[]; shipping_address: Record<string, string>; shipments: { id: string; tracking_number: string; carrier: string; status: string }[] }

/** Pick / pack / ship workflow for one order. Server enforces seller ownership; warehouse/admin may fulfil any line. */
export function FulfillmentPanel({ orderId, onChange }: { orderId: string; onChange?: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [qty, setQty] = useState<Record<string, number>>({});
  const q = useQuery({ queryKey: ["order", orderId], queryFn: () => api<{ data: Order }>(`/orders/${orderId}`) });
  const refresh = () => { qc.invalidateQueries({ queryKey: ["order", orderId] }); onChange?.(); };
  const pack = useMutation({ mutationFn: (itemId: string) => api(`/orders/${orderId}/items/${itemId}/pack`, { method: "POST" }), onSuccess: () => { toast("success", "Marked as packed"); refresh(); } });
  const ship = useMutation({
    mutationFn: (items: { orderItemId: string; quantity: number }[]) => api(`/orders/${orderId}/shipments`, { method: "POST", body: { items }, idempotencyKey: newKey() }),
    onSuccess: () => { toast("success", "Shipment created (sandbox label)"); setQty({}); refresh(); },
  });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const o = q.data!.data;
  const shippable = o.items.filter((i) => i.shipped_qty < i.quantity);
  const chosen = Object.entries(qty).filter(([, n]) => n > 0).map(([orderItemId, quantity]) => ({ orderItemId, quantity }));
  const canAct = ["paid", "processing", "partially_shipped"].includes(o.status);
  const a = o.shipping_address;

  return (
    <Card title={`${o.order_number} · ${o.status.replace(/_/g, " ")}`} actions={<Badge value={o.status} />}>
      <p className="mb-3 text-xs text-slate-500">Ship to: {a.name}, {a.line1}, {a.city} {a.postalCode} {a.country} · placed {dateTime(o.created_at)}</p>
      <FormError error={pack.error ?? ship.error} />
      <ul className="divide-y divide-slate-100 text-sm">
        {o.items.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
            <div><p className="font-medium">{i.title_snapshot}</p><p className="text-slate-500">{i.sku_snapshot} · shipped {i.shipped_qty}/{i.quantity}</p></div>
            <div className="flex items-center gap-2">
              <Badge value={i.fulfillment_status} />
              {canAct && i.fulfillment_status === "unfulfilled" && <Button variant="secondary" loading={pack.isPending && pack.variables === i.id} onClick={() => pack.mutate(i.id)}>Pack</Button>}
              {canAct && i.shipped_qty < i.quantity && (
                <label className="flex items-center gap-1 text-xs">Ship
                  <input type="number" aria-label={`Quantity to ship for ${i.title_snapshot}`} min={0} max={i.quantity - i.shipped_qty} value={qty[i.id] ?? 0} onChange={(e) => setQty({ ...qty, [i.id]: Math.max(0, Math.min(i.quantity - i.shipped_qty, Number(e.target.value))) })} className="w-14 rounded-md border border-slate-300 px-2 py-1" />
                </label>
              )}
            </div>
          </li>
        ))}
      </ul>
      {canAct && shippable.length > 0 && <Button className="mt-3" disabled={!chosen.length} loading={ship.isPending} onClick={() => ship.mutate(chosen)}>Create shipment</Button>}
      {o.shipments.length > 0 && <ul className="mt-3 space-y-1 text-xs text-slate-600">{o.shipments.map((s) => <li key={s.id}>📦 {s.carrier} {s.tracking_number} — <Badge value={s.status} /></li>)}</ul>}
    </Card>
  );
}

export { money };
