"use client";
import Link from "next/link";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { dateOnly, dateTime, money } from "@/lib/format";
import { usePaged } from "@/lib/hooks";
import { Guard } from "@/components/Guard";
import { DisputesManager } from "@/components/DisputesManager";
import { DiscountsManager } from "@/components/DiscountsManager";
import { InventoryManager } from "@/components/InventoryManager";
import { ReturnsManager } from "@/components/ReturnsManager";
import { Badge, Button, Card, DataTable, EmptyState, ErrorState, FormError, Input, Loading, PageHeader, Pagination, Select, Stat, Tabs, useToast } from "@/components/ui";

// ---------------- overview ----------------
interface Overview { kpi: Record<string, number>; ordersByStatus: { status: string; n: number }[]; daily: { day: string; orders: number; gmv_cents: number }[]; topSellers: { store_name: string; gross_cents: number; orders: number }[] }
function OverviewTab() {
  const q = useQuery({ queryKey: ["admin-overview"], queryFn: () => api<{ data: Overview }>("/admin/reports/overview") });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const { kpi, ordersByStatus, daily, topSellers } = q.data!.data;
  const max = Math.max(1, ...daily.map((d) => Number(d.gmv_cents)));
  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="GMV (30d)" value={money(kpi.gmv_30d_cents)} /><Stat label="Orders (30d)" value={kpi.orders_30d} />
        <Stat label="Commission earned" value={money(kpi.commission_total_cents)} /><Stat label="Pending seller applications" value={kpi.pending_applications} />
        <Stat label="Open disputes" value={kpi.open_disputes} /><Stat label="Open returns" value={kpi.open_returns} />
        <Stat label="Low-stock rows" value={kpi.low_stock_rows} /><Stat label="Failed jobs" value={kpi.failed_jobs} hint={kpi.failed_jobs ? "Needs attention (System tab)" : "All clear"} />
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Daily GMV (14 days)">
          {daily.length === 0 ? <EmptyState title="No paid orders in this window" /> : (
            <figure><div className="flex h-40 items-end gap-1" role="img" aria-label="Bar chart of daily gross merchandise value">
              {daily.map((d) => <div key={d.day} className="flex-1 rounded-t bg-indigo-500" style={{ height: `${(Number(d.gmv_cents) / max) * 100}%`, minHeight: 4 }} title={`${dateOnly(d.day)}: ${money(d.gmv_cents)} (${d.orders} orders)`} />)}
            </div><figcaption className="mt-1 text-xs text-slate-500">Hover bars for details</figcaption></figure>
          )}
        </Card>
        <Card title="Orders by status">
          {ordersByStatus.length === 0 ? <EmptyState title="No orders yet" /> : <ul className="space-y-1.5 text-sm">{ordersByStatus.map((s) => <li key={s.status} className="flex justify-between"><Badge value={s.status} /><span className="font-medium">{s.n}</span></li>)}</ul>}
        </Card>
      </div>
      <Card title="Top sellers">
        {topSellers.length === 0 ? <EmptyState title="No sales yet" /> : <DataTable caption="Top sellers" rows={topSellers} rowKey={(s) => s.store_name} columns={[{ header: "Store", cell: (s) => s.store_name }, { header: "Orders", cell: (s) => s.orders }, { header: "Gross", cell: (s) => money(s.gross_cents), className: "text-right" }]} />}
      </Card>
    </div>
  );
}

// ---------------- sellers ----------------
interface App { id: string; status: string; business_name: string; created_at: string; seller_id: string; seller_status: string; store_name: string; email: string }
interface Seller { id: string; status: string; commission_bps: number; store_name: string; slug: string; email: string }
function SellersTab() {
  const qc = useQueryClient();
  const toast = useToast();
  const [page, setPage] = useState(1);
  const apps = usePaged<App>("admin-apps", "/admin/seller-applications", { status: "submitted" });
  const sellers = usePaged<Seller>("admin-sellers", "/admin/sellers", { page });
  const [bps, setBps] = useState<Record<string, string>>({});
  const refresh = () => { qc.invalidateQueries({ queryKey: ["admin-apps"] }); qc.invalidateQueries({ queryKey: ["admin-sellers"] }); };
  const decide = useMutation({ mutationFn: (x: { id: string; action: "approve" | "reject" }) => api(`/admin/seller-applications/${x.id}/${x.action}`, { method: "POST", body: {} }), onSuccess: (_r, x) => { toast("success", `Application ${x.action}d`); refresh(); } });
  const setStatus = useMutation({ mutationFn: (x: { id: string; action: "suspend" | "reactivate" }) => api(`/admin/sellers/${x.id}/${x.action}`, { method: "POST" }), onSuccess: refresh });
  const setRate = useMutation({ mutationFn: (x: { id: string; bps: number }) => api(`/admin/sellers/${x.id}/commission`, { method: "PATCH", body: { bps: x.bps } }), onSuccess: () => { toast("success", "Commission updated"); refresh(); } });
  return (
    <div className="space-y-6">
      <Card title="Pending applications">
        <FormError error={decide.error} />
        {apps.isLoading ? <Loading /> : apps.error ? <ErrorState error={apps.error} /> : apps.data!.data.length === 0 ? <EmptyState title="No pending applications" /> : (
          <DataTable caption="Pending applications" rows={apps.data!.data} rowKey={(a) => a.id} columns={[
            { header: "Store", cell: (a) => <><p className="font-medium">{a.store_name}</p><p className="text-xs text-slate-500">{a.business_name}</p></> }, { header: "Applicant", cell: (a) => a.email }, { header: "Submitted", cell: (a) => dateTime(a.created_at) },
            { header: "", cell: (a) => <div className="flex gap-2"><Button loading={decide.isPending && decide.variables?.id === a.id} onClick={() => decide.mutate({ id: a.id, action: "approve" })}>Approve</Button><Button variant="danger" onClick={() => decide.mutate({ id: a.id, action: "reject" })}>Reject</Button></div> },
          ]} />
        )}
      </Card>
      <Card title="All sellers">
        <FormError error={setStatus.error ?? setRate.error} />
        {sellers.isLoading ? <Loading /> : sellers.error ? <ErrorState error={sellers.error} /> : (
          <>
            <DataTable caption="Sellers" rows={sellers.data!.data} rowKey={(s) => s.id} columns={[
              { header: "Store", cell: (s) => <><p className="font-medium">{s.store_name}</p><p className="text-xs text-slate-500">{s.email}</p></> }, { header: "Status", cell: (s) => <Badge value={s.status} /> },
              { header: "Commission %", cell: (s) => (
                <form className="flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); const v = Math.round(Number(bps[s.id]) * 100); if (Number.isFinite(v)) setRate.mutate({ id: s.id, bps: v }); }}>
                  <label className="sr-only" htmlFor={`c-${s.id}`}>Commission percent for {s.store_name}</label>
                  <input id={`c-${s.id}`} className="w-16 rounded-md border border-slate-300 px-2 py-1 text-sm" defaultValue={(s.commission_bps / 100).toFixed(1)} onChange={(e) => setBps({ ...bps, [s.id]: e.target.value })} />
                  <Button type="submit" variant="secondary" disabled={bps[s.id] === undefined}>Set</Button>
                </form>) },
              { header: "", cell: (s) => (s.status === "active" ? <Button variant="danger" onClick={() => setStatus.mutate({ id: s.id, action: "suspend" })}>Suspend</Button> : s.status === "suspended" ? <Button variant="secondary" onClick={() => setStatus.mutate({ id: s.id, action: "reactivate" })}>Reactivate</Button> : null) },
            ]} />
            <Pagination {...sellers.data!.meta} onPage={setPage} />
          </>
        )}
      </Card>
    </div>
  );
}

// ---------------- users ----------------
const ALL_ROLES = ["customer", "seller", "warehouse", "support", "admin"];
interface U { id: string; email: string; full_name: string; is_active: boolean; roles: string[] }
function UsersTab() {
  const qc = useQueryClient();
  const toast = useToast();
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const [page, setPage] = useState(1);
  const list = usePaged<U>("admin-users", "/admin/users", { q: term, page });
  const patch = useMutation({ mutationFn: (x: { id: string; body: object }) => api(`/admin/users/${x.id}`, { method: "PATCH", body: x.body }), onSuccess: () => { toast("success", "User updated"); qc.invalidateQueries({ queryKey: ["admin-users"] }); } });
  return (
    <>
      <form className="mb-4 flex max-w-lg items-end gap-2" role="search" onSubmit={(e) => { e.preventDefault(); setTerm(q); setPage(1); }}><Input label="Search users" className="flex-1" value={q} onChange={(e) => setQ(e.target.value)} /><Button type="submit">Search</Button></form>
      <FormError error={patch.error} />
      {list.isLoading ? <Loading /> : list.error ? <ErrorState error={list.error} /> : (
        <>
          <DataTable caption="Users" rows={list.data!.data} rowKey={(u) => u.id} columns={[
            { header: "User", cell: (u) => <><p className="font-medium">{u.full_name}</p><p className="text-xs text-slate-500">{u.email}</p></> },
            { header: "Roles", cell: (u) => (
              <div className="flex flex-wrap gap-2">{ALL_ROLES.map((r) => (
                <label key={r} className="flex items-center gap-1 text-xs"><input type="checkbox" checked={u.roles.includes(r)} onChange={(e) => { const roles = e.target.checked ? [...u.roles, r] : u.roles.filter((x) => x !== r); if (roles.length) patch.mutate({ id: u.id, body: { roles } }); }} />{r}</label>))}</div>) },
            { header: "Active", cell: (u) => <input type="checkbox" aria-label={`${u.email} active`} checked={u.is_active} onChange={(e) => patch.mutate({ id: u.id, body: { isActive: e.target.checked } })} /> },
          ]} />
          <Pagination {...list.data!.meta} onPage={setPage} />
        </>
      )}
    </>
  );
}

// ---------------- orders / catalog ----------------
function OrdersTab() {
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const list = usePaged<{ id: string; order_number: string; status: string; total_cents: number; created_at: string; customer_email: string }>("admin-orders", "/admin/orders", { status, page });
  return (
    <>
      <Select label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="mb-4 w-56"><option value="">All</option>{["pending_payment", "paid", "processing", "partially_shipped", "shipped", "delivered", "completed", "cancelled", "expired", "return_requested", "returned"].map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}</Select>
      {list.isLoading ? <Loading /> : list.error ? <ErrorState error={list.error} /> : list.data!.data.length === 0 ? <EmptyState title="No orders" /> : (
        <>
          <DataTable caption="Orders" rows={list.data!.data} rowKey={(o) => o.id} columns={[
            { header: "Order", cell: (o) => <Link className="font-medium text-indigo-700 hover:underline" href={`/orders/${o.id}`}>{o.order_number}</Link> }, { header: "Customer", cell: (o) => o.customer_email },
            { header: "Placed", cell: (o) => dateTime(o.created_at) }, { header: "Status", cell: (o) => <Badge value={o.status} /> }, { header: "Total", cell: (o) => money(o.total_cents), className: "text-right" },
          ]} />
          <Pagination {...list.data!.meta} onPage={setPage} />
        </>
      )}
    </>
  );
}
function CatalogTab() {
  const [page, setPage] = useState(1);
  const qc = useQueryClient();
  const list = usePaged<{ id: string; title: string; status: string; seller_id: string; variant_count: number }>("admin-products", "/seller/products", { page });
  const archive = useMutation({ mutationFn: (id: string) => api(`/seller/products/${id}`, { method: "PATCH", body: { status: "archived" } }), onSuccess: () => qc.invalidateQueries({ queryKey: ["admin-products"] }) });
  return list.isLoading ? <Loading /> : list.error ? <ErrorState error={list.error} /> : (
    <>
      <DataTable caption="All products" rows={list.data!.data} rowKey={(p) => p.id} columns={[
        { header: "Title", cell: (p) => <Link className="text-indigo-700 hover:underline" href={`/products/${p.id}`}>{p.title}</Link> }, { header: "Status", cell: (p) => <Badge value={p.status} /> }, { header: "Variants", cell: (p) => p.variant_count },
        { header: "", cell: (p) => p.status !== "archived" && <Button variant="danger" onClick={() => archive.mutate(p.id)}>Archive</Button> },
      ]} />
      <Pagination {...list.data!.meta} onPage={setPage} />
    </>
  );
}

// ---------------- settlements ----------------
interface St { id: string; store_name: string; period_start: string; period_end: string; gross_cents: number; commission_cents: number; net_cents: number; status: string }
function SettlementsTab() {
  const qc = useQueryClient();
  const toast = useToast();
  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState(today.slice(0, 8) + "01");
  const [to, setTo] = useState(today);
  const [page, setPage] = useState(1);
  const list = usePaged<St>("admin-settlements", "/admin/settlements", { page });
  const refresh = () => qc.invalidateQueries({ queryKey: ["admin-settlements"] });
  const run = useMutation({ mutationFn: () => api<{ data: { created: string[] } }>("/admin/settlements/run", { method: "POST", body: { periodStart: from, periodEnd: to } }), onSuccess: (r) => { toast("info", `${r.data.created.length} settlement(s) created`); refresh(); } });
  const step = useMutation({ mutationFn: (x: { id: string; action: "approve" | "pay" }) => api(`/admin/settlements/${x.id}/${x.action}`, { method: "POST" }), onSuccess: refresh });
  return (
    <div className="space-y-6">
      <Card title="Run settlement for a period">
        <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); run.mutate(); }}>
          <Input label="From" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /><Input label="To" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          <Button type="submit" loading={run.isPending}>Generate drafts</Button>
        </form>
        <p className="mt-2 text-xs text-slate-500">Includes accrued commissions on delivered items. Re-running a period never duplicates a settlement.</p>
        <div className="mt-2"><FormError error={run.error ?? step.error} /></div>
      </Card>
      {list.isLoading ? <Loading /> : list.error ? <ErrorState error={list.error} /> : list.data!.data.length === 0 ? <EmptyState title="No settlements yet" /> : (
        <>
          <DataTable caption="Settlements" rows={list.data!.data} rowKey={(s) => s.id} columns={[
            { header: "Seller", cell: (s) => s.store_name }, { header: "Period", cell: (s) => `${dateOnly(s.period_start)} – ${dateOnly(s.period_end)}` }, { header: "Gross", cell: (s) => money(s.gross_cents), className: "text-right" },
            { header: "Commission", cell: (s) => money(s.commission_cents), className: "text-right" }, { header: "Net", cell: (s) => <strong>{money(s.net_cents)}</strong>, className: "text-right" }, { header: "Status", cell: (s) => <Badge value={s.status} /> },
            { header: "", cell: (s) => (s.status === "draft" ? <Button onClick={() => step.mutate({ id: s.id, action: "approve" })}>Approve</Button> : s.status === "approved" ? <Button onClick={() => step.mutate({ id: s.id, action: "pay" })}>Mark paid</Button> : null) },
          ]} />
          <Pagination {...list.data!.meta} onPage={setPage} />
        </>
      )}
    </div>
  );
}

// ---------------- audit + system ----------------
function AuditTab() {
  const [page, setPage] = useState(1);
  const [action, setAction] = useState("");
  const list = usePaged<{ id: number; action: string; entity_type: string; entity_id: string | null; actor: string | null; request_id: string | null; created_at: string }>("audit", "/admin/audit-logs", { page, action });
  return (
    <>
      <Input label="Filter by action prefix (e.g. refund, seller, support)" className="mb-4 max-w-sm" value={action} onChange={(e) => { setAction(e.target.value); setPage(1); }} />
      {list.isLoading ? <Loading /> : list.error ? <ErrorState error={list.error} /> : (
        <>
          <DataTable caption="Audit log" rows={list.data!.data} rowKey={(a) => String(a.id)} columns={[
            { header: "When", cell: (a) => dateTime(a.created_at) }, { header: "Actor", cell: (a) => a.actor ?? "system" }, { header: "Action", cell: (a) => <code className="text-xs">{a.action}</code> },
            { header: "Entity", cell: (a) => <span className="text-xs">{a.entity_type} {a.entity_id?.slice(0, 8)}</span> }, { header: "Request", cell: (a) => <span className="text-xs text-slate-400">{a.request_id?.slice(0, 8)}</span> },
          ]} />
          <Pagination {...list.data!.meta} onPage={setPage} />
        </>
      )}
    </>
  );
}
function SystemTab() {
  const qc = useQueryClient();
  const toast = useToast();
  const health = useQuery({ queryKey: ["sys-health"], queryFn: () => api<{ data: { db: { ok: boolean; latencyMs: number }; jobs: { status: string; n: number }[]; webhooks: { status: string; n: number }[] } }>("/admin/system/health"), refetchInterval: 15_000 });
  const failed = usePaged<{ id: string; type: string; attempts: number; last_error: string | null; updated_at: string }>("failed-jobs", "/admin/jobs", { status: "failed" });
  const retry = useMutation({ mutationFn: (id: string) => api(`/admin/jobs/${id}/retry`, { method: "POST" }), onSuccess: () => { toast("success", "Job re-queued"); qc.invalidateQueries({ queryKey: ["failed-jobs"] }); } });
  const sync = useMutation({ mutationFn: () => api<{ data: { products: number } }>("/admin/recommendations/sync", { method: "POST" }), onSuccess: (r) => toast("success", `Synced ${r.data.products} products to the recommendation service`) });
  return (
    <div className="space-y-6">
      <Card title="Health">
        {health.isLoading ? <Loading /> : health.error ? <ErrorState error={health.error} /> : (
          <div className="grid gap-4 text-sm sm:grid-cols-3">
            <div><p className="text-slate-500">Database</p><p className="text-lg font-semibold text-emerald-700">OK · {health.data!.data.db.latencyMs} ms</p></div>
            <div><p className="text-slate-500">Jobs</p><p>{health.data!.data.jobs.map((j) => `${j.status}: ${j.n}`).join(" · ") || "none"}</p></div>
            <div><p className="text-slate-500">Webhook events</p><p>{health.data!.data.webhooks.map((j) => `${j.status}: ${j.n}`).join(" · ") || "none"}</p></div>
          </div>
        )}
        <div className="mt-4"><Button variant="secondary" loading={sync.isPending} onClick={() => sync.mutate()}>Sync catalog → recommendations</Button><FormError error={sync.error} /></div>
      </Card>
      <Card title="Failed background jobs (controlled recovery)">
        <FormError error={retry.error} />
        {failed.isLoading ? <Loading /> : failed.data && failed.data.data.length === 0 ? <EmptyState title="No failed jobs" /> : failed.data ? (
          <DataTable caption="Failed jobs" rows={failed.data.data} rowKey={(j) => j.id} columns={[{ header: "Type", cell: (j) => j.type }, { header: "Attempts", cell: (j) => j.attempts }, { header: "Error", cell: (j) => <span className="text-xs">{j.last_error}</span> }, { header: "", cell: (j) => <Button variant="secondary" onClick={() => retry.mutate(j.id)}>Retry</Button> }]} />
        ) : null}
      </Card>
    </div>
  );
}

const TABS = [["overview", "Overview"], ["sellers", "Sellers"], ["users", "Users"], ["catalog", "Catalog"], ["orders", "Orders"], ["inventory", "Inventory"], ["returns", "Returns"], ["disputes", "Disputes"], ["discounts", "Discounts"], ["settlements", "Commissions & settlements"], ["audit", "Audit log"], ["system", "System"]] as const;
export default function AdminPage() {
  const [tab, setTab] = useState<string>("overview");
  return (
    <Guard roles={["admin"]}>
      <PageHeader title="Marketplace administration" />
      <Tabs value={tab} onChange={setTab} tabs={TABS.map(([id, label]) => ({ id, label }))} />
      {tab === "overview" && <OverviewTab />}
      {tab === "sellers" && <SellersTab />}
      {tab === "users" && <UsersTab />}
      {tab === "catalog" && <CatalogTab />}
      {tab === "orders" && <OrdersTab />}
      {tab === "inventory" && <InventoryManager allowTransfer showReservations />}
      {tab === "returns" && <ReturnsManager canDecide canReceive />}
      {tab === "disputes" && <DisputesManager canResolve />}
      {tab === "discounts" && <DiscountsManager />}
      {tab === "settlements" && <SettlementsTab />}
      {tab === "audit" && <AuditTab />}
      {tab === "system" && <SystemTab />}
    </Guard>
  );
}
