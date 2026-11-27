"use client";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { dateTime } from "@/lib/format";
import { usePaged } from "@/lib/hooks";
import { Badge, Button, Card, DataTable, EmptyState, ErrorState, FormError, Loading, Pagination, Select, Textarea, useToast } from "./ui";

interface Row { id: string; status: string; subject: string; created_at: string; order_number: string }
interface Detail { id: string; status: string; subject: string; resolution_note: string | null; messages: { id: string; body: string; author: string; created_at: string }[] }

function DisputeDetail({ id, canResolve, onClose }: { id: string; canResolve: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [body, setBody] = useState("");
  const [outcome, setOutcome] = useState("customer");
  const [note, setNote] = useState("");
  const q = useQuery({ queryKey: ["dispute", id], queryFn: () => api<{ data: Detail }>(`/disputes/${id}`) });
  const refresh = () => { qc.invalidateQueries({ queryKey: ["dispute", id] }); qc.invalidateQueries({ queryKey: ["disputes"] }); };
  const reply = useMutation({ mutationFn: () => api(`/disputes/${id}/messages`, { method: "POST", body: { body } }), onSuccess: () => { setBody(""); refresh(); } });
  const resolve = useMutation({ mutationFn: () => api(`/disputes/${id}/resolve`, { method: "POST", body: { outcome, note } }), onSuccess: () => { toast("success", "Dispute resolved"); refresh(); } });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} />;
  const d = q.data!.data;
  const closed = ["resolved_customer", "resolved_seller", "closed"].includes(d.status);
  return (
    <Card title={d.subject} actions={<><Badge value={d.status} /><Button variant="ghost" onClick={onClose}>Close</Button></>}>
      <ol className="space-y-3">{d.messages.map((m) => <li key={m.id} className="rounded-md bg-slate-50 p-3 text-sm"><p className="text-xs text-slate-500">{m.author} · {dateTime(m.created_at)}</p><p className="mt-1 whitespace-pre-line">{m.body}</p></li>)}</ol>
      {d.resolution_note && <p className="mt-3 rounded-md bg-emerald-50 p-3 text-sm text-emerald-800">Resolution: {d.resolution_note}</p>}
      {!closed && (
        <>
          <form className="mt-4 space-y-2" onSubmit={(e) => { e.preventDefault(); reply.mutate(); }}>
            <FormError error={reply.error} />
            <Textarea label="Reply" required value={body} onChange={(e) => setBody(e.target.value)} />
            <Button type="submit" loading={reply.isPending} disabled={!body.trim()}>Send reply</Button>
          </form>
          {canResolve && (
            <form className="mt-4 grid gap-2 border-t border-slate-100 pt-4 sm:grid-cols-3" onSubmit={(e) => { e.preventDefault(); resolve.mutate(); }}>
              <div className="sm:col-span-3"><FormError error={resolve.error} /></div>
              <Select label="Outcome" value={outcome} onChange={(e) => setOutcome(e.target.value)}><option value="customer">In customer's favour</option><option value="seller">In seller's favour</option><option value="closed">Close without ruling</option></Select>
              <Textarea label="Resolution note" required minLength={3} value={note} onChange={(e) => setNote(e.target.value)} className="sm:col-span-2" />
              <div><Button type="submit" variant="secondary" loading={resolve.isPending}>Resolve</Button></div>
            </form>
          )}
        </>
      )}
    </Card>
  );
}

export function DisputesManager({ canResolve }: { canResolve: boolean }) {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("open");
  const [open, setOpen] = useState<string | null>(null);
  const list = usePaged<Row>("disputes", "/disputes", { page, status });
  return (
    <>
      <Select label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="mb-4 w-56"><option value="">All</option>{["open", "seller_responded", "resolved_customer", "resolved_seller", "closed"].map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}</Select>
      {open && <div className="mb-6"><DisputeDetail id={open} canResolve={canResolve} onClose={() => setOpen(null)} /></div>}
      {list.isLoading ? <Loading /> : list.error ? <ErrorState error={list.error} retry={() => list.refetch()} /> : list.data!.data.length === 0 ? <EmptyState title="No disputes" /> : (
        <>
          <DataTable caption="Disputes" rows={list.data!.data} rowKey={(r) => r.id} columns={[
            { header: "Subject", cell: (r) => <button className="font-medium text-indigo-700 hover:underline" onClick={() => setOpen(r.id)}>{r.subject}</button> },
            { header: "Order", cell: (r) => r.order_number }, { header: "Opened", cell: (r) => dateTime(r.created_at) }, { header: "Status", cell: (r) => <Badge value={r.status} /> },
          ]} />
          <Pagination {...list.data!.meta} onPage={setPage} />
        </>
      )}
    </>
  );
}
