"use client";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, newKey } from "@/lib/api";
import { dateTime } from "@/lib/format";
import { usePaged } from "@/lib/hooks";
import { Badge, Button, Card, DataTable, EmptyState, ErrorState, FormError, Input, Loading, Pagination, Select, Tabs, useToast } from "./ui";

interface Row { variant_id: string; warehouse_id: string; warehouse: string; sku: string; title: string; variant: string; on_hand: number; reserved: number; available: number }
interface Ledger { id: number; sku: string; movement: string; qty: number; note: string | null; created_at: string }

export function InventoryManager({ allowTransfer = false, showReservations = false }: { allowTransfer?: boolean; showReservations?: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [tab, setTab] = useState("stock");
  const [page, setPage] = useState(1);
  const [low, setLow] = useState(false);
  const [adj, setAdj] = useState({ delta: "", reason: "" });
  const [target, setTarget] = useState<Row | null>(null);
  const [xfer, setXfer] = useState({ to: "", qty: "" });

  const stock = usePaged<Row>("inventory", "/inventory", { page, lowStock: low ? 5 : undefined });
  const ledger = usePaged<Ledger>("ledger", "/inventory/ledger", { page }, tab === "ledger");
  const reservations = usePaged<{ id: string; order_number: string; sku: string; quantity: number; expires_at: string }>("reservations", "/inventory/reservations", { page }, tab === "reservations");
  const warehouses = useQuery({ queryKey: ["warehouses"], queryFn: () => api<{ data: { id: string; name: string; code: string }[] }>("/warehouses") });
  const done = () => { qc.invalidateQueries({ queryKey: ["inventory"] }); qc.invalidateQueries({ queryKey: ["ledger"] }); setTarget(null); setAdj({ delta: "", reason: "" }); };

  const adjust = useMutation({
    mutationFn: () => api("/inventory/adjustments", { method: "POST", idempotencyKey: newKey(), body: { variantId: target!.variant_id, warehouseId: target!.warehouse_id, delta: Number(adj.delta), reason: adj.reason, kind: Number(adj.delta) > 0 ? "receipt" : "adjustment" } }),
    onSuccess: () => { toast("success", "Stock updated"); done(); },
  });
  const transfer = useMutation({
    mutationFn: () => api("/inventory/transfers", { method: "POST", idempotencyKey: newKey(), body: { variantId: target!.variant_id, fromWarehouseId: target!.warehouse_id, toWarehouseId: xfer.to, quantity: Number(xfer.qty) } }),
    onSuccess: () => { toast("success", "Stock transferred"); setXfer({ to: "", qty: "" }); done(); },
  });

  const tabs = [{ id: "stock", label: "Stock levels" }, { id: "ledger", label: "Movement ledger" }, ...(showReservations ? [{ id: "reservations", label: "Active reservations" }] : [])];
  return (
    <>
      <Tabs tabs={tabs} value={tab} onChange={(t) => { setTab(t); setPage(1); }} />
      {tab === "stock" && (
        <>
          <label className="mb-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={low} onChange={(e) => { setLow(e.target.checked); setPage(1); }} /> Low stock only (≤ 5 available)</label>
          {stock.isLoading ? <Loading /> : stock.error ? <ErrorState error={stock.error} retry={() => stock.refetch()} /> : stock.data!.data.length === 0 ? <EmptyState title="No stock records" hint="Add variants to a product, then receive stock here." /> : (
            <>
              <DataTable caption="Stock levels" rows={stock.data!.data} rowKey={(r) => r.variant_id + r.warehouse_id} columns={[
                { header: "Product", cell: (r) => <><p className="font-medium">{r.title}</p><p className="text-xs text-slate-500">{r.variant} · {r.sku}</p></> },
                { header: "Warehouse", cell: (r) => r.warehouse },
                { header: "On hand", cell: (r) => r.on_hand, className: "text-right" },
                { header: "Reserved", cell: (r) => r.reserved, className: "text-right" },
                { header: "Available", cell: (r) => <span className={r.available <= 5 ? "font-semibold text-amber-700" : ""}>{r.available}</span>, className: "text-right" },
                { header: "", cell: (r) => <Button variant="secondary" onClick={() => setTarget(r)}>Adjust</Button> },
              ]} />
              <Pagination {...stock.data!.meta} onPage={setPage} />
            </>
          )}
          {target && (
            <Card title={`Adjust ${target.sku} @ ${target.warehouse}`} className="mt-6">
              <form className="grid gap-3 sm:grid-cols-3" onSubmit={(e) => { e.preventDefault(); adjust.mutate(); }}>
                <div className="sm:col-span-3"><FormError error={adjust.error} /></div>
                <Input label="Change (+ receive / − remove)" required inputMode="numeric" pattern="-?[0-9]+" value={adj.delta} onChange={(e) => setAdj({ ...adj, delta: e.target.value })} />
                <Input label="Reason" required minLength={3} value={adj.reason} onChange={(e) => setAdj({ ...adj, reason: e.target.value })} />
                <div className="flex items-end gap-2"><Button type="submit" loading={adjust.isPending}>Apply</Button><Button type="button" variant="ghost" onClick={() => setTarget(null)}>Cancel</Button></div>
              </form>
              {allowTransfer && (
                <form className="mt-4 grid gap-3 border-t border-slate-100 pt-4 sm:grid-cols-3" onSubmit={(e) => { e.preventDefault(); transfer.mutate(); }}>
                  <div className="sm:col-span-3"><FormError error={transfer.error} /></div>
                  <Select label="Transfer to warehouse" required value={xfer.to} onChange={(e) => setXfer({ ...xfer, to: e.target.value })}><option value="">Select…</option>{warehouses.data?.data.filter((w) => w.id !== target.warehouse_id).map((w) => <option key={w.id} value={w.id}>{w.code} — {w.name}</option>)}</Select>
                  <Input label="Quantity" required inputMode="numeric" value={xfer.qty} onChange={(e) => setXfer({ ...xfer, qty: e.target.value })} />
                  <div className="flex items-end"><Button type="submit" variant="secondary" loading={transfer.isPending}>Transfer</Button></div>
                </form>
              )}
            </Card>
          )}
        </>
      )}
      {tab === "ledger" && (ledger.isLoading ? <Loading /> : ledger.error ? <ErrorState error={ledger.error} /> : (
        <>
          <DataTable caption="Stock movement ledger" rows={ledger.data!.data} rowKey={(r) => String(r.id)} columns={[
            { header: "When", cell: (r) => dateTime(r.created_at) }, { header: "SKU", cell: (r) => <code className="text-xs">{r.sku}</code> },
            { header: "Movement", cell: (r) => <Badge value={r.movement} /> }, { header: "Qty", cell: (r) => <span className={r.qty < 0 ? "text-rose-700" : "text-emerald-700"}>{r.qty > 0 ? `+${r.qty}` : r.qty}</span>, className: "text-right" }, { header: "Note", cell: (r) => r.note ?? "" },
          ]} />
          <Pagination {...ledger.data!.meta} onPage={setPage} />
        </>
      ))}
      {tab === "reservations" && (reservations.isLoading ? <Loading /> : reservations.error ? <ErrorState error={reservations.error} /> : reservations.data!.data.length === 0 ? <EmptyState title="No active reservations" /> : (
        <DataTable caption="Active reservations" rows={reservations.data!.data} rowKey={(r) => r.id} columns={[
          { header: "Order", cell: (r) => r.order_number }, { header: "SKU", cell: (r) => <code className="text-xs">{r.sku}</code> }, { header: "Qty", cell: (r) => r.quantity }, { header: "Expires", cell: (r) => dateTime(r.expires_at) },
        ]} />
      ))}
    </>
  );
}
