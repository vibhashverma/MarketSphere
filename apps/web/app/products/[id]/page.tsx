"use client";
import { use, useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, media, qs, type Paged } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { dateOnly, money } from "@/lib/format";
import { Button, Card, EmptyState, ErrorState, FormError, Loading, Pagination, useToast } from "@/components/ui";
import { ProductGrid, type ProductSummary } from "@/components/ProductCard";

interface Variant { id: string; sku: string; name: string; attributes: Record<string, string>; price_cents: number; available: number }
interface Product { id: string; title: string; description: string; rating_avg: string; rating_count: number; category: string | null; store_name: string; seller_slug: string; variants: Variant[]; images: { id: string; url: string }[] }
interface Review { id: string; rating: number; body: string; author: string; created_at: string }

export default function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { user, has } = useAuth();
  const router = useRouter();
  const qc = useQueryClient();
  const toast = useToast();
  const [variantId, setVariantId] = useState<string>();
  const [qty, setQty] = useState(1);
  const [rp, setRp] = useState(1);

  const q = useQuery({ queryKey: ["product", id], queryFn: () => api<{ data: Product }>(`/products/${id}`, { auth: false }) });
  const reviews = useQuery({ queryKey: ["reviews", id, rp], queryFn: () => api<Paged<Review>>(`/products/${id}/reviews${qs({ page: rp, pageSize: 5 })}`, { auth: false }) });
  const related = useQuery({ queryKey: ["related", id], queryFn: () => api<{ data: ProductSummary[] }>(`/products/${id}/related`, { auth: false }) });
  const add = useMutation({
    mutationFn: () => api("/cart/items", { method: "POST", body: { variantId: variantId ?? q.data!.data.variants[0]!.id, quantity: qty } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["cart"] }); toast("success", "Added to cart"); },
  });

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const p = q.data!.data;
  const v = p.variants.find((x) => x.id === (variantId ?? p.variants[0]?.id));
  const img = media(p.images[0]?.url);

  return (
    <div className="space-y-10">
      <div className="grid gap-8 md:grid-cols-2">
        <div className="flex aspect-square items-center justify-center overflow-hidden rounded-xl bg-gradient-to-br from-indigo-50 to-slate-100 text-7xl text-slate-300">
          {img ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={img} alt={p.title} className="h-full w-full object-cover" /> : <span aria-hidden>🛍</span>}
        </div>
        <div>
          <p className="text-sm text-slate-500">{p.category} · sold by <span className="font-medium text-slate-700">{p.store_name}</span></p>
          <h1 className="mt-1 text-3xl font-bold">{p.title}</h1>
          {p.rating_count > 0 && <p className="mt-1 text-sm text-amber-600">★ {Number(p.rating_avg).toFixed(1)} <span className="text-slate-500">({p.rating_count} reviews)</span></p>}
          <p className="mt-4 text-3xl font-semibold">{v ? money(v.price_cents) : "—"}</p>
          <p className="mt-4 whitespace-pre-line text-slate-700">{p.description || "No description provided."}</p>

          <fieldset className="mt-6">
            <legend className="mb-2 text-sm font-medium">Choose an option</legend>
            <div className="flex flex-wrap gap-2">
              {p.variants.map((x) => (
                <label key={x.id} className={`cursor-pointer rounded-md border px-3 py-2 text-sm has-[:checked]:border-indigo-600 has-[:checked]:bg-indigo-50 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-indigo-500 ${x.available === 0 ? "opacity-50" : ""}`}>
                  <input type="radio" name="variant" className="sr-only" checked={v?.id === x.id} onChange={() => { setVariantId(x.id); setQty(1); }} />
                  {x.name} · {money(x.price_cents)}
                </label>
              ))}
            </div>
          </fieldset>

          {v && <p className={`mt-3 text-sm ${v.available === 0 ? "text-rose-600" : v.available <= 5 ? "text-amber-600" : "text-emerald-700"}`}>{v.available === 0 ? "Out of stock" : v.available <= 5 ? `Only ${v.available} left` : "In stock"}</p>}

          <div className="mt-5 flex items-end gap-3">
            <div>
              <label htmlFor="qty" className="mb-1 block text-sm font-medium">Quantity</label>
              <input id="qty" type="number" min={1} max={Math.max(1, Math.min(99, v?.available ?? 1))} value={qty} onChange={(e) => setQty(Math.max(1, Math.min(99, Number(e.target.value) || 1)))} className="w-20 rounded-md border border-slate-300 px-3 py-2 text-sm" />
            </div>
            <Button loading={add.isPending} disabled={!v || v.available === 0} onClick={() => (user ? add.mutate() : router.push(`/login?next=/products/${id}`))} data-testid="add-to-cart">
              {user ? "Add to cart" : "Sign in to buy"}
            </Button>
          </div>
          <div className="mt-3"><FormError error={add.error} /></div>
          {user && !has("customer") && <p className="mt-2 text-xs text-slate-500">Your account can’t place orders.</p>}
        </div>
      </div>

      <Card title="Customer reviews">
        {reviews.isLoading ? <Loading /> : reviews.error ? <ErrorState error={reviews.error} /> : reviews.data!.data.length === 0 ? <EmptyState title="No reviews yet" hint="Only customers who received this product can review it." /> : (
          <>
            <ul className="divide-y divide-slate-100">
              {reviews.data!.data.map((r) => (
                <li key={r.id} className="py-3">
                  <p className="text-sm"><span aria-label={`${r.rating} out of 5 stars`} className="text-amber-600">{"★".repeat(r.rating)}{"☆".repeat(5 - r.rating)}</span> <span className="font-medium">{r.author}</span> <span className="text-slate-500">· {dateOnly(r.created_at)}</span></p>
                  {r.body && <p className="mt-1 text-sm text-slate-700">{r.body}</p>}
                </li>
              ))}
            </ul>
            <Pagination {...reviews.data!.meta} onPage={setRp} />
          </>
        )}
      </Card>

      {related.data && related.data.data.length > 0 && (
        <section aria-labelledby="rel-h"><h2 id="rel-h" className="mb-3 text-xl font-semibold">You may also like</h2><ProductGrid items={related.data.data.slice(0, 4)} /></section>
      )}
    </div>
  );
}
