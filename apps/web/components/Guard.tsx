"use client";
import Link from "next/link";
import { useRouter, usePathname } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { useAuth } from "@/lib/auth";
import { EmptyState, Loading, LinkButton } from "./ui";

/** Client-side route guard (UX). The API independently enforces every permission. */
export function Guard({ roles, children }: { roles?: string[]; children: ReactNode }) {
  const { user, loading, has } = useAuth();
  const router = useRouter();
  const path = usePathname();
  useEffect(() => {
    if (!loading && !user) router.replace(`/login?next=${encodeURIComponent(path)}`);
  }, [loading, user, router, path]);
  if (loading || !user) return <Loading />;
  if (roles && !has(...roles)) return <EmptyState title="You don't have access to this area" hint="Your account does not have the required role." action={<LinkButton href="/">Back to the shop</LinkButton>} />;
  return <>{children}</>;
}

export function SectionNav({ items, current }: { items: [string, string][]; current: string }) {
  return (
    <nav aria-label="Section" className="mb-6 flex gap-1 overflow-x-auto border-b border-slate-200">
      {items.map(([href, label]) => (
        <Link key={href} href={href} aria-current={current === href ? "page" : undefined}
          className={`whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium ${current === href ? "border-indigo-600 text-indigo-700" : "border-transparent text-slate-600 hover:text-slate-900"}`}>{label}</Link>
      ))}
    </nav>
  );
}
