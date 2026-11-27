"use client";
import { useState } from "react";
import { Guard } from "@/components/Guard";
import { FulfillmentPanel } from "@/components/Fulfillment";
import { InventoryManager } from "@/components/InventoryManager";
import { ReturnsManager } from "@/components/ReturnsManager";
import { usePaged } from "@/lib/hooks";
import { dateTime, money } from "@/lib/format";
import { Badge, EmptyState, ErrorState, Loading, PageHeader, Pagination, Select, Tabs } from "@/components/ui";

interface Row { id: string; order_number: string; status: string; total_cents: number; created_at: string; customer_email: string }

function Queue() {
  const [status, setStatus] = useState("paid");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const list = usePaged<Row>("wh-orders", "/admin/orders", { status, page });
  return (
    <>
      <Select label="Queue" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); setOpen(null); }} className="mb-4 w-64">
        <option value="paid">To pick &amp; pack (paid)</option><option value="processing">In progress (processing)</option><option value="partially_shipped">Partially shipped</option><option value="shipped">Shipped</option>
      </Select>
      {list.isLoading ? <Loading /> : list.error ? <ErrorState error={list.error} retry={() => list.refetch()} /> : list.data!.data.length === 0 ? <EmptyState title="Queue is empty" hint="Nothing waiting in this state." /> : (
        <>
          <ul className="space-y-3">
            {list.data!.data.map((o) => (
              <li key={o.id}>
                <button className="flex w-full items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 text-left hover:bg-slate-50" aria-expanded={open === o.id} onClick={() => setOpen(open === o.id ? null : o.id)}>
                  <span><span className="font-medium">{o.order_number}</span> <span className="text-sm text-slate-500">· {money(o.total_cents)} · {dateTime(o.created_at)}</span></span><Badge value={o.status} />
                </button>
                {open === o.id && <div className="mt-2"><FulfillmentPanel orderId={o.id} /></div>}
              </li>
            ))}
          </ul>
          <Pagination {...list.data!.meta} onPage={setPage} />
        </>
      )}
    </>
  );
}

export default function WarehousePage() {
  const [tab, setTab] = useState("fulfil");
  return (
    <Guard roles={["warehouse", "admin"]}>
      <PageHeader title="Warehouse" subtitle="Pick, pack and ship orders; manage stock, transfers and incoming returns." />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "fulfil", label: "Fulfillment" }, { id: "stock", label: "Stock & movements" }, { id: "returns", label: "Returns to receive" }]} />
      {tab === "fulfil" && <Queue />}
      {tab === "stock" && <InventoryManager allowTransfer showReservations />}
      {tab === "returns" && <ReturnsManager canDecide={false} canReceive />}
    </Guard>
  );
}
