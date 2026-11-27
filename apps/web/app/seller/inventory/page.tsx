"use client";
import { InventoryManager } from "@/components/InventoryManager";
import { PageHeader } from "@/components/ui";

export default function SellerInventory() {
  return <><PageHeader title="Inventory" subtitle="Receive stock, correct counts and review every movement. Reserved units are held for open checkouts." /><InventoryManager /></>;
}
