"use client";
import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { api, qs, type Paged } from "@/lib/api";
import { toCents } from "@/lib/format";
import { Button, EmptyState, ErrorState, Input, Loading, Pagination, Select } from "@/components/ui";
import { ProductGrid, type ProductSummary } from "@/components/ProductCard";

function Catalog() {
  const sp = useSearchParams();
  const router = useRouter();
  const get = (k: string) => sp.get(k) ?? "";
  const page = Number(get("page") || 1);
  const [q, setQ] = useState(get("q"));
  const [min, setMin] = useState(get("min"));
  const [max, setMax] = useState(get("max"));

  const params = { q: get("q"), category: get("category"), minPrice: toCents(get("min")) ?? undefined, maxPrice: toCents(get("max")) ?? undefined, inStock: get("inStock"), sort: get("sort") || "newest", page, pageSize: 12 };
  const cats = useQuery({ queryKey: ["categories"], queryFn: () => api<{ data: { id: string; name: string; slug: string }[] }>("/categories", { auth: false }) });
  const list = useQuery({ queryKey: ["products", params], queryFn: () => api<Paged<ProductSummary>>(`/products${qs(params)}`, { auth: false }), placeholderData: (p) => p });

  const set = (patch: Record<string, string | number>) => {
    const next = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(patch)) (v === "" ? next.delete(k) : next.set(k, String(v)));
    if (!("page" in patch)) next.delete("page");
    router.push(`/products?${next.toString()}`);
  };

  return (
    <div className="grid gap-6 lg:grid-cols-[240px_1fr]">
      <aside aria-label="Filters" className="space-y-4">
        <form role="search" onSubmit={(e) => { e.preventDefault(); set({ q, min, max }); }} className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
          <Input label="Search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search products" />
          <Select label="Category" value={get("category")} onChange={(e) => set({ category: e.target.value })}>
            <option value="">All categories</option>
            {cats.data?.data.map((c) => <option key={c.id} value={c.slug}>{c.name}</option>)}
          </Select>
          <div className="grid grid-cols-2 gap-2">
            <Input label="Min $" inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)} />
            <Input label="Max $" inputMode="decimal" value={max} onChange={(e) => setMax(e.target.value)} />
          </div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={get("inStock") === "true"} onChange={(e) => set({ inStock: e.target.checked ? "true" : "" })} /> In stock only</label>
          <Button type="submit" className="w-full">Apply</Button>
          <Button type="button" variant="ghost" className="w-full" onClick={() => { setQ(""); setMin(""); setMax(""); router.push("/products"); }}>Clear</Button>
        </form>
      </aside>
      <section aria-label="Results">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-slate-600" aria-live="polite">{list.data ? `${list.data.meta.total} product${list.data.meta.total === 1 ? "" : "s"}` : ""}</p>
          <Select label="Sort" value={params.sort} onChange={(e) => set({ sort: e.target.value })} className="w-48">
            <option value="newest">Newest</option><option value="price_asc">Price: low to high</option><option value="price_desc">Price: high to low</option><option value="rating">Top rated</option>
          </Select>
        </div>
        {list.isLoading ? <Loading /> : list.error ? <ErrorState error={list.error} retry={() => list.refetch()} /> : list.data!.data.length === 0 ? <EmptyState title="No products match your filters" hint="Try a different search or clear the filters." /> : (
          <>
            <ProductGrid items={list.data!.data} />
            <Pagination {...list.data!.meta} onPage={(p) => set({ page: p })} />
          </>
        )}
      </section>
    </div>
  );
}
export default function ProductsPage() {
  return <Suspense fallback={<Loading />}><Catalog /></Suspense>;
}
