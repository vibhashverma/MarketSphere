"use client";
import { DisputesManager } from "@/components/DisputesManager";
import { PageHeader } from "@/components/ui";

export default function SellerDisputes() {
  return <><PageHeader title="Disputes" subtitle="Customer disputes about your orders. Reply to help support resolve them." /><DisputesManager canResolve={false} /></>;
}
