"use client";
import { useState } from "react";
import { usePaged } from "@/lib/hooks";
import { dateOnly, money } from "@/lib/format";
import { Badge, DataTable, EmptyState, ErrorState, Loading, PageHeader, Pagination, Stat } from "@/components/ui";

interface Row { id: string; period_start: string; period_end: string; gross_cents: number; commission_cents: number; net_cents: number; status: string }

export default function SellerSettlements() {
  const [page, setPage] = useState(1);
  const list = usePaged<Row>("seller-settlements", "/seller/settlements", { page });
  const s = list.data?.summary as { accruedGrossCents: number; accruedCommissionCents: number; accruedNetCents: number } | undefined;
  return (
    <>
      <PageHeader title="Commissions & settlements" subtitle="Commission accrues when an order is paid and is settled once items are delivered. Returns reduce it." />
      {s && <div className="mb-6 grid gap-4 sm:grid-cols-3"><Stat label="Accrued gross" value={money(s.accruedGrossCents)} /><Stat label="Accrued commission" value={money(s.accruedCommissionCents)} /><Stat label="Accrued net" value={money(s.accruedNetCents)} /></div>}
      {list.isLoading ? <Loading /> : list.error ? <ErrorState error={list.error} /> : list.data!.data.length === 0 ? <EmptyState title="No settlements yet" hint="Admins run settlements periodically." /> : (
        <>
          <DataTable caption="Settlements" rows={list.data!.data} rowKey={(r) => r.id} columns={[
            { header: "Period", cell: (r) => `${dateOnly(r.period_start)} – ${dateOnly(r.period_end)}` }, { header: "Gross", cell: (r) => money(r.gross_cents), className: "text-right" },
            { header: "Commission", cell: (r) => `−${money(r.commission_cents)}`, className: "text-right" }, { header: "Net", cell: (r) => <strong>{money(r.net_cents)}</strong>, className: "text-right" }, { header: "Status", cell: (r) => <Badge value={r.status} /> },
          ]} />
          <Pagination {...list.data!.meta} onPage={setPage} />
        </>
      )}
    </>
  );
}
