"use client";
import { DiscountsManager } from "@/components/DiscountsManager";
import { PageHeader } from "@/components/ui";

export default function SellerDiscounts() {
  return <><PageHeader title="Discounts" subtitle="Codes you create apply only to your store's items." /><DiscountsManager /></>;
}
