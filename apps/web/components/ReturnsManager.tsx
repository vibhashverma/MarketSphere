"use client";
import { useState } from "react";
import Link from "next/link";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { dateTime } from "@/lib/format";
import { usePaged } from "@/lib/hooks";
import { Badge, Button, DataTable, EmptyState, ErrorState, FormError, Loading, Pagination, Select, useToast } from "./ui";

interface Row { id: string; status: string; reason: string; created_at: string; order_number: string; order_id: string }

/** mode: decide = approve/reject (seller, support, admin); receive = mark goods received -> restock + refund (warehouse, admin). */
export function ReturnsManager({ canDecide, canReceive }: { canDecide: boolean; canReceive: boolean }) {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const qc = useQueryClient();
  const toast = useToast();
  const list = usePaged<Row>("returns", "/returns", { page, status });
  const act = useMutation({
    mutationFn: (x: { id: string; action: "approve" | "reject" | "receive" }) => api<{ data: { refundCents?: number } }>(`/returns/${x.id}/${x.action}`, { method: "POST" }),
    onSuccess: (r, x) => { toast("success", x.action === "receive" ? `Received and refunded $${((r.data.refundCents ?? 0) / 100).toFixed(2)}` : `Return ${x.action}d`); qc.invalidateQueries({ queryKey: ["returns"] }); },
  });
  return (
    <>
      <Select label="Filter by status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="mb-4 w-56">
        <option value="">All</option>{["requested", "approved", "rejected", "received", "refunded"].map((s) => <option key={s} value={s}>{s}</option>)}
      </Select>
      <FormError error={act.error} />
      {list.isLoading ? <Loading /> : list.error ? <ErrorState error={list.error} retry={() => list.refetch()} /> : list.data!.data.length === 0 ? <EmptyState title="No returns" /> : (
        <>
          <DataTable caption="Returns" rows={list.data!.data} rowKey={(r) => r.id} columns={[
            { header: "Order", cell: (r) => <Link className="text-indigo-700 hover:underline" href={`/orders/${r.order_id}`}>{r.order_number}</Link> },
            { header: "Reason", cell: (r) => r.reason }, { header: "Requested", cell: (r) => dateTime(r.created_at) }, { header: "Status", cell: (r) => <Badge value={r.status} /> },
            { header: "Actions", cell: (r) => (
              <div className="flex gap-2">
                {canDecide && r.status === "requested" && <><Button loading={act.isPending && act.variables?.id === r.id} onClick={() => act.mutate({ id: r.id, action: "approve" })}>Approve</Button><Button variant="danger" onClick={() => act.mutate({ id: r.id, action: "reject" })}>Reject</Button></>}
                {canReceive && ["approved", "received"].includes(r.status) && <Button loading={act.isPending && act.variables?.id === r.id} onClick={() => act.mutate({ id: r.id, action: "receive" })}>{r.status === "received" ? "Retry refund" : "Mark received & refund"}</Button>}
              </div>) },
          ]} />
          <Pagination {...list.data!.meta} onPage={setPage} />
        </>
      )}
    </>
  );
}
