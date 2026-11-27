"use client";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Paged } from "@/lib/api";
import { dateTime } from "@/lib/format";
import { useAuth } from "@/lib/auth";
import { Guard } from "@/components/Guard";
import { Badge, Button, Card, EmptyState, ErrorState, Loading, PageHeader } from "@/components/ui";

interface Notification { id: string; kind: string; title: string; body: string; read_at: string | null; created_at: string }

function Account() {
  const { user, has } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["notifications", "list"], queryFn: () => api<Paged<Notification> & { unread: number }>("/notifications?pageSize=20") });
  const done = () => { qc.invalidateQueries({ queryKey: ["notifications"] }); };
  const readAll = useMutation({ mutationFn: () => api("/notifications/read-all", { method: "POST" }), onSuccess: done });
  const readOne = useMutation({ mutationFn: (id: string) => api(`/notifications/${id}/read`, { method: "POST" }), onSuccess: done });
  const seller = useQuery({ queryKey: ["seller-me"], queryFn: () => api<{ data: { status: string; store_name: string } }>("/sellers/me"), retry: false });

  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <div className="space-y-6">
        <Card title="Profile">
          <dl className="space-y-2 text-sm"><div><dt className="text-slate-500">Name</dt><dd className="font-medium">{user!.fullName}</dd></div><div><dt className="text-slate-500">Email</dt><dd className="font-medium">{user!.email}</dd></div>
            <div><dt className="text-slate-500">Roles</dt><dd className="flex flex-wrap gap-1">{user!.roles.map((r) => <Badge key={r} value={r} />)}</dd></div></dl>
        </Card>
        {has("customer") && (
          <Card title="Sell on MarketSphere">
            {seller.data ? <p className="text-sm">Your store <strong>{seller.data.data.store_name}</strong> is <Badge value={seller.data.data.status} />. {seller.data.data.status === "active" && <Link className="text-indigo-700 underline" href="/seller">Open seller portal</Link>}</p>
              : <><p className="mb-3 text-sm text-slate-600">Open a store and reach customers. Applications are reviewed by an admin.</p><Link href="/sell/apply" className="inline-flex rounded-md bg-indigo-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-indigo-700">Apply to sell</Link></>}
          </Card>
        )}
      </div>
      <Card title={`Notifications${q.data?.unread ? ` (${q.data.unread} new)` : ""}`} className="lg:col-span-2" actions={<Button variant="secondary" onClick={() => readAll.mutate()} disabled={!q.data?.unread}>Mark all read</Button>}>
        {q.isLoading ? <Loading /> : q.error ? <ErrorState error={q.error} /> : q.data!.data.length === 0 ? <EmptyState title="You're all caught up" /> : (
          <ul className="divide-y divide-slate-100">
            {q.data!.data.map((n) => (
              <li key={n.id} className="flex items-start justify-between gap-3 py-3 text-sm">
                <div><p className={n.read_at ? "text-slate-600" : "font-semibold"}>{n.title}</p>{n.body && <p className="text-slate-500">{n.body}</p>}<p className="text-xs text-slate-400">{dateTime(n.created_at)}</p></div>
                {!n.read_at && <Button variant="ghost" onClick={() => readOne.mutate(n.id)}>Mark read</Button>}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
export default function AccountPage() {
  return <Guard><PageHeader title="My account" /><Account /></Guard>;
}
