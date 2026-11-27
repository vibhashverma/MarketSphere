"use client";
import Link from "next/link";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, qs, type Paged } from "@/lib/api";
import { dateTime, money } from "@/lib/format";
import { Guard } from "@/components/Guard";
import { Badge, DataTable, EmptyState, ErrorState, LinkButton, Loading, PageHeader, Pagination } from "@/components/ui";

interface OrderRow { id: string; order_number: string; status: string; total_cents: number; created_at: string }

function Orders() {
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ["orders", page], queryFn: () => api<Paged<OrderRow>>(`/orders${qs({ page, pageSize: 10 })}`) });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  if (!q.data!.data.length) return <EmptyState title="No orders yet" hint="When you place an order it will show up here." action={<LinkButton href="/products">Start shopping</LinkButton>} />;
  return (
    <>
      <DataTable caption="Your orders" rows={q.data!.data} rowKey={(o) => o.id} columns={[
        { header: "Order", cell: (o) => <Link className="font-medium text-indigo-700 hover:underline" href={`/orders/${o.id}`}>{o.order_number}</Link> },
        { header: "Placed", cell: (o) => dateTime(o.created_at) },
        { header: "Status", cell: (o) => <Badge value={o.status} /> },
        { header: "Total", cell: (o) => money(o.total_cents), className: "text-right" },
      ]} />
      <Pagination {...q.data!.meta} onPage={setPage} />
    </>
  );
}
export default function OrdersPage() {
  return <Guard roles={["customer"]}><PageHeader title="My orders" /><Orders /></Guard>;
}
