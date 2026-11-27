"use client";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { Guard, SectionNav } from "@/components/Guard";

export default function SellerLayout({ children }: { children: ReactNode }) {
  const path = usePathname();
  const current = ["/seller/products", "/seller/inventory", "/seller/orders", "/seller/returns", "/seller/disputes", "/seller/discounts", "/seller/settlements"].find((p) => path.startsWith(p)) ?? "/seller";
  return (
    <Guard roles={["seller"]}>
      <SectionNav current={current} items={[["/seller", "Dashboard"], ["/seller/products", "Products"], ["/seller/inventory", "Inventory"], ["/seller/orders", "Orders"], ["/seller/returns", "Returns"], ["/seller/disputes", "Disputes"], ["/seller/discounts", "Discounts"], ["/seller/settlements", "Settlements"]]} />
      {children}
    </Guard>
  );
}
