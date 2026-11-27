"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { api, qs, type Paged } from "@/lib/api";
import { EmptyState, ErrorState, Loading } from "@/components/ui";
import { ProductGrid, type ProductSummary } from "@/components/ProductCard";

export default function Home() {
  const router = useRouter();
  const cats = useQuery({ queryKey: ["categories"], queryFn: () => api<{ data: { id: string; name: string; slug: string }[] }>("/categories", { auth: false }) });
  const recs = useQuery({ queryKey: ["recs"], queryFn: () => api<{ data: ProductSummary[]; meta: { source: string; strategy: string } }>("/recommendations?limit=8") });
  const fresh = useQuery({ queryKey: ["fresh"], queryFn: () => api<Paged<ProductSummary>>(`/products${qs({ sort: "newest", pageSize: 8 })}`, { auth: false }) });

  return (
    <div className="space-y-10">
      <section className="rounded-2xl bg-gradient-to-r from-indigo-600 to-violet-600 px-6 py-12 text-white sm:px-12">
        <h1 className="text-3xl font-bold sm:text-4xl">Discover products from independent sellers</h1>
        <p className="mt-2 max-w-xl text-indigo-100">One cart, many stores. Sandbox payments — nothing real is charged.</p>
        <form role="search" className="mt-6 flex max-w-xl gap-2" onSubmit={(e) => { e.preventDefault(); const q = new FormData(e.currentTarget).get("q"); router.push(`/products${qs({ q: String(q ?? "") })}`); }}>
          <label htmlFor="home-q" className="sr-only">Search products</label>
          <input id="home-q" name="q" placeholder="Search for lamps, chargers, mugs…" className="w-full rounded-md px-4 py-2.5 text-slate-900 focus:outline-none focus:ring-2 focus:ring-white" />
          <button className="rounded-md bg-white px-5 py-2.5 font-medium text-indigo-700 hover:bg-indigo-50">Search</button>
        </form>
      </section>

      {cats.data && (
        <nav aria-label="Categories" className="flex flex-wrap gap-2">
          {cats.data.data.map((c) => <Link key={c.id} href={`/products?category=${c.slug}`} className="rounded-full border border-slate-300 bg-white px-4 py-1.5 text-sm hover:border-indigo-400 hover:text-indigo-700">{c.name}</Link>)}
        </nav>
      )}

      <section aria-labelledby="recs-h">
        <div className="mb-3 flex items-baseline justify-between">
          <h2 id="recs-h" className="text-xl font-semibold">Recommended for you</h2>
          {recs.data && <span className="text-xs text-slate-500">{recs.data.meta.source === "recommendation-service" ? `via ${recs.data.meta.strategy.replace(/_/g, " ")}` : "top-rated fallback"}</span>}
        </div>
        {recs.isLoading ? <Loading /> : recs.error ? <ErrorState error={recs.error} retry={() => recs.refetch()} /> : recs.data!.data.length ? <ProductGrid items={recs.data!.data} /> : <EmptyState title="No recommendations yet" />}
      </section>

      <section aria-labelledby="new-h">
        <h2 id="new-h" className="mb-3 text-xl font-semibold">New arrivals</h2>
        {fresh.isLoading ? <Loading /> : fresh.error ? <ErrorState error={fresh.error} retry={() => fresh.refetch()} /> : fresh.data!.data.length ? <ProductGrid items={fresh.data!.data} /> : <EmptyState title="No products yet" hint="Sellers haven't published anything." />}
      </section>
    </div>
  );
}
