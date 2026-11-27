"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth";
import { api } from "@/lib/api";

const cx = (...c: (string | false)[]) => c.filter(Boolean).join(" ");

/** Role-based navigation. Hiding links is UX only; every endpoint enforces authorization server-side. */
export function Header() {
  const { user, has, logout, loading } = useAuth();
  const path = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const cart = useQuery({ queryKey: ["cart"], queryFn: () => api<{ data: { items: { quantity: number }[] } }>("/cart"), enabled: !!user && has("customer") });
  const count = cart.data?.data.items.reduce((s, i) => s + i.quantity, 0) ?? 0;
  const notif = useQuery({ queryKey: ["notifications", "unread"], queryFn: () => api<{ unread: number }>("/notifications?pageSize=1"), enabled: !!user, refetchInterval: 60_000 });

  const staff: [string, string, boolean][] = [
    ["/seller", "Seller", has("seller")],
    ["/warehouse", "Warehouse", has("warehouse", "admin")],
    ["/support", "Support", has("support", "admin")],
    ["/admin", "Admin", has("admin")],
  ];
  const link = (href: string, label: string) => (
    <Link key={href} href={href} aria-current={path === href || (href !== "/" && path.startsWith(href)) ? "page" : undefined}
      className={cx("rounded-md px-3 py-2 text-sm font-medium hover:bg-slate-100", path.startsWith(href) && href !== "/" ? "text-indigo-700" : "text-slate-700")} onClick={() => setOpen(false)}>{label}</Link>
  );

  return (
    <header className="sticky top-0 z-40 border-b border-slate-200 bg-white/95 backdrop-blur">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:rounded focus:bg-white focus:px-3 focus:py-2">Skip to content</a>
      <div className="mx-auto flex max-w-7xl items-center gap-3 px-4 py-3">
        <Link href="/" className="text-lg font-bold text-indigo-700">MarketSphere</Link>
        <button className="ml-auto rounded-md p-2 md:hidden" aria-label="Toggle menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>☰</button>
        <nav aria-label="Main" className={cx("w-full flex-col gap-1 md:ml-4 md:flex md:w-auto md:flex-1 md:flex-row md:items-center", open ? "flex" : "hidden")}>
          {link("/products", "Shop")}
          {user && has("customer") && link("/orders", "My orders")}
          {staff.filter((s) => s[2]).map(([h, l]) => link(h, l))}
          <div className="md:ml-auto md:flex md:items-center md:gap-2">
            {user && has("customer") && (
              <Link href="/cart" className="relative rounded-md px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100" aria-label={`Cart, ${count} items`} data-testid="cart-link">
                Cart{count > 0 && <span className="ml-1 rounded-full bg-indigo-600 px-1.5 py-0.5 text-xs text-white">{count}</span>}
              </Link>
            )}
            {loading ? null : user ? (
              <>
                {link("/account", `${user.fullName.split(" ")[0]}${notif.data?.unread ? ` (${notif.data.unread})` : ""}`)}
                <button className="rounded-md px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100" onClick={async () => { await logout(); router.push("/"); }}>Sign out</button>
              </>
            ) : (
              <>
                {link("/login", "Sign in")}
                <Link href="/register" className="rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700">Create account</Link>
              </>
            )}
          </div>
        </nav>
      </div>
    </header>
  );
}
