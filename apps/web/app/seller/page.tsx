"use client";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { money } from "@/lib/format";
import { Badge, Card, ErrorState, Loading, PageHeader, Stat } from "@/components/ui";

export default function SellerDashboard() {
  const me = useQuery({ queryKey: ["seller-me"], queryFn: () => api<{ data: { store_name: string; status: string; commission_bps: number } }>("/sellers/me") });
  const sum = useQuery({ queryKey: ["seller-summary"], queryFn: () => api<{ data: { gross_cents: number; orders: number; units: number; lowStockRows: number } }>("/seller/reports/summary") });
  const set = useQuery({ queryKey: ["seller-settle-sum"], queryFn: () => api<{ summary: { accruedGrossCents: number; accruedCommissionCents: number; accruedNetCents: number } }>("/seller/settlements?pageSize=1") });
  if (me.isLoading || sum.isLoading) return <Loading />;
  if (me.error || sum.error) return <ErrorState error={me.error ?? sum.error} />;
  const s = sum.data!.data;
  return (
    <>
      <PageHeader title={me.data!.data.store_name} subtitle={`Commission rate ${(me.data!.data.commission_bps / 100).toFixed(1)}%`} actions={<Badge value={me.data!.data.status} />} />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Gross sales" value={money(s.gross_cents)} hint="Paid orders, all time" />
        <Stat label="Orders" value={s.orders} />
        <Stat label="Units sold" value={s.units} />
        <Stat label="Low-stock rows" value={s.lowStockRows} hint="≤ 5 available" />
      </div>
      <Card title="Unsettled earnings" className="mt-6">
        {set.data ? (
          <dl className="grid gap-4 text-sm sm:grid-cols-3">
            <div><dt className="text-slate-500">Gross</dt><dd className="text-lg font-semibold">{money(set.data.summary.accruedGrossCents)}</dd></div>
            <div><dt className="text-slate-500">Marketplace commission</dt><dd className="text-lg font-semibold">−{money(set.data.summary.accruedCommissionCents)}</dd></div>
            <div><dt className="text-slate-500">Net payable</dt><dd className="text-lg font-semibold text-emerald-700">{money(set.data.summary.accruedNetCents)}</dd></div>
          </dl>
        ) : <Loading />}
      </Card>
    </>
  );
}
