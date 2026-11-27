"use client";
import { ReturnsManager } from "@/components/ReturnsManager";
import { PageHeader } from "@/components/ui";

export default function SellerReturns() {
  return <><PageHeader title="Returns" subtitle="Approve or reject return requests for your items. Refunds are issued when the warehouse receives the goods." /><ReturnsManager canDecide canReceive={false} /></>;
}
