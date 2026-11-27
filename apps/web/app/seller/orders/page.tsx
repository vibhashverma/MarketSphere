"use client";
import { useState } from "react";
import { FulfillmentPanel } from "@/components/Fulfillment";
import { usePaged } from "@/lib/hooks";
import { dateTime } from "@/lib/format";
import { Badge, EmptyState, ErrorState, Loading, PageHeader, Pagination } from "@/components/ui";

interface Row { id: string; order_number: string; status: string; created_at: string; ship_city: string; items: { id: string; title: string; quantity: number; shipped: number }[] }

export default function SellerOrders() {
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const list = usePaged<Row>("seller-orders", "/seller/orders", { page });
  return (
    <>
      <PageHeader title="Orders" subtitle="Only orders containing your items are shown, and only your line items." />
      {list.isLoading ? <Loading /> : list.error ? <ErrorState error={list.error} retry={() => list.refetch()} /> : list.data!.data.length === 0 ? <EmptyState title="No orders yet" hint="Paid orders for your products appear here." /> : (
        <>
          <ul className="space-y-3">
            {list.data!.data.map((o) => (
              <li key={o.id}>
                <button className="flex w-full items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 text-left hover:bg-slate-50" aria-expanded={open === o.id} onClick={() => setOpen(open === o.id ? null : o.id)}>
                  <span><span className="font-medium">{o.order_number}</span> <span className="text-sm text-slate-500">· {o.items.length} line(s) · {o.ship_city} · {dateTime(o.created_at)}</span></span>
                  <Badge value={o.status} />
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
