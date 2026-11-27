"use client";
import Link from "next/link";
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api, newKey } from "@/lib/api";
import { dateTime, money, toCents } from "@/lib/format";
import { usePaged } from "@/lib/hooks";
import { Guard } from "@/components/Guard";
import { DisputesManager } from "@/components/DisputesManager";
import { ReturnsManager } from "@/components/ReturnsManager";
import { Badge, Button, Card, DataTable, EmptyState, ErrorState, FormError, Input, Loading, PageHeader, Pagination, Tabs, Textarea, useToast } from "@/components/ui";

interface OrderRow { id: string; order_number: string; status: string; total_cents: number; created_at: string; customer_email: string }
interface OrderDetail { id: string; order_number: string; status: string; total_cents: number; payment: { id: string; status: string; amount_cents: number; refunded_cents: number } | null }

function RefundForm({ orderId }: { orderId: string }) {
  const toast = useToast();
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [key] = useState(newKey); // stable per form instance => a double-click can never refund twice
  const q = useQuery({ queryKey: ["order", orderId], queryFn: () => api<{ data: OrderDetail }>(`/orders/${orderId}`) });
  const m = useMutation({
    mutationFn: () => { const cents = toCents(amount); if (!cents) throw new Error("Enter an amount like 12.50"); return api("/refunds", { method: "POST", idempotencyKey: key, body: { paymentId: q.data!.data.payment!.id, amountCents: cents, reason } }); },
    onSuccess: () => { toast("success", "Refund issued (sandbox)"); q.refetch(); },
  });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} />;
  const p = q.data!.data.payment;
  if (!p || !["captured", "partially_refunded", "refunded"].includes(p.status)) return <p className="text-sm text-slate-600">This order has no captured payment to refund.</p>;
  const left = p.amount_cents - p.refunded_cents;
  return (
    <form className="mt-3 grid gap-3 sm:grid-cols-3" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
      <p className="text-sm sm:col-span-3">Paid {money(p.amount_cents)} · refunded {money(p.refunded_cents)} · <strong>refundable {money(left)}</strong></p>
      <div className="sm:col-span-3"><FormError error={m.error} /></div>
      <Input label="Refund amount (USD)" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
      <Textarea label="Reason" className="sm:col-span-2" value={reason} onChange={(e) => setReason(e.target.value)} />
      <div><Button type="submit" loading={m.isPending} disabled={left === 0 || reason.length < 3}>Issue refund</Button></div>
    </form>
  );
}

function OrderLookup() {
  const [q, setQ] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [page, setPage] = useState(1);
  const [sel, setSel] = useState<string | null>(null);
  const list = usePaged<OrderRow>("support-orders", "/admin/orders", { q: submitted, page });
  return (
    <>
      <form className="mb-4 flex max-w-lg items-end gap-2" role="search" onSubmit={(e) => { e.preventDefault(); setSubmitted(q); setPage(1); }}>
        <Input label="Order number" className="flex-1" placeholder="MS-…" value={q} onChange={(e) => setQ(e.target.value)} /><Button type="submit">Search</Button>
      </form>
      <p className="mb-3 text-xs text-slate-500">Lookups are recorded in the audit log.</p>
      {list.isLoading ? <Loading /> : list.error ? <ErrorState error={list.error} retry={() => list.refetch()} /> : list.data!.data.length === 0 ? <EmptyState title="No orders found" /> : (
        <>
          <DataTable caption="Orders" rows={list.data!.data} rowKey={(o) => o.id} columns={[
            { header: "Order", cell: (o) => <Link className="font-medium text-indigo-700 hover:underline" href={`/orders/${o.id}`}>{o.order_number}</Link> }, { header: "Customer", cell: (o) => o.customer_email },
            { header: "Placed", cell: (o) => dateTime(o.created_at) }, { header: "Status", cell: (o) => <Badge value={o.status} /> }, { header: "Total", cell: (o) => money(o.total_cents), className: "text-right" },
            { header: "", cell: (o) => <Button variant="secondary" onClick={() => setSel(sel === o.id ? null : o.id)}>Refund…</Button> },
          ]} />
          <Pagination {...list.data!.meta} onPage={setPage} />
          {sel && <Card title="Issue a refund" className="mt-6"><RefundForm orderId={sel} /></Card>}
        </>
      )}
    </>
  );
}

function CustomerLookup() {
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const res = useQuery({ queryKey: ["support-customers", term], enabled: term.length >= 3, queryFn: () => api<{ data: { id: string; email: string; full_name: string; order_count: number }[] }>(`/support/customers?q=${encodeURIComponent(term)}`) });
  return (
    <>
      <form className="mb-4 flex max-w-lg items-end gap-2" role="search" onSubmit={(e) => { e.preventDefault(); setTerm(q.trim()); }}>
        <Input label="Name or email (min 3 chars)" className="flex-1" value={q} onChange={(e) => setQ(e.target.value)} /><Button type="submit" disabled={q.trim().length < 3}>Search</Button>
      </form>
      {res.isFetching ? <Loading /> : res.error ? <ErrorState error={res.error} /> : res.data ? (res.data.data.length ? <DataTable caption="Customers" rows={res.data.data} rowKey={(c) => c.id} columns={[{ header: "Name", cell: (c) => c.full_name }, { header: "Email", cell: (c) => c.email }, { header: "Orders", cell: (c) => c.order_count }]} /> : <EmptyState title="No customers found" />) : null}
    </>
  );
}

export default function SupportPage() {
  const [tab, setTab] = useState("orders");
  return (
    <Guard roles={["support", "admin"]}>
      <PageHeader title="Support desk" subtitle="Look up orders and customers, handle disputes, returns and refunds. Actions are audited." />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "orders", label: "Order lookup & refunds" }, { id: "customers", label: "Customers" }, { id: "disputes", label: "Disputes" }, { id: "returns", label: "Returns" }]} />
      {tab === "orders" && <OrderLookup />}
      {tab === "customers" && <CustomerLookup />}
      {tab === "disputes" && <DisputesManager canResolve />}
      {tab === "returns" && <ReturnsManager canDecide canReceive={false} />}
    </Guard>
  );
}
