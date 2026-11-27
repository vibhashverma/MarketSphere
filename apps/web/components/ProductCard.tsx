import Link from "next/link";
import { media } from "@/lib/api";
import { money } from "@/lib/format";

export interface ProductSummary {
  id: string;
  title: string;
  store_name?: string;
  min_price?: number;
  max_price?: number;
  rating_avg?: number | string;
  rating_count?: number;
  in_stock?: boolean;
  image_url?: string | null;
  category?: string;
  reason?: string;
}

export function ProductCard({ p }: { p: ProductSummary }) {
  const img = media(p.image_url);
  const price = p.min_price === undefined ? "" : p.max_price && p.max_price !== p.min_price ? `${money(p.min_price)} – ${money(p.max_price)}` : money(p.min_price);
  return (
    <li className="group flex flex-col overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm transition hover:shadow-md">
      <Link href={`/products/${p.id}`} className="flex flex-1 flex-col focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
        <div className="flex aspect-[4/3] items-center justify-center bg-gradient-to-br from-indigo-50 to-slate-100 text-4xl text-slate-300">
          {img ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={img} alt="" className="h-full w-full object-cover" loading="lazy" /> : <span aria-hidden>🛍</span>}
        </div>
        <div className="flex flex-1 flex-col gap-1 p-4">
          <h3 className="line-clamp-2 font-medium text-slate-900 group-hover:text-indigo-700">{p.title}</h3>
          {p.store_name && <p className="text-xs text-slate-500">by {p.store_name}</p>}
          <div className="mt-auto flex items-center justify-between pt-2">
            <span className="font-semibold text-slate-900">{price}</span>
            {p.in_stock === false ? <span className="text-xs font-medium text-rose-600">Out of stock</span> : Number(p.rating_count) > 0 ? <span className="text-xs text-amber-600" aria-label={`Rated ${p.rating_avg} out of 5`}>★ {Number(p.rating_avg).toFixed(1)} ({p.rating_count})</span> : null}
          </div>
          {p.reason && <p className="pt-1 text-xs italic text-slate-500">{p.reason}</p>}
        </div>
      </Link>
    </li>
  );
}
export function ProductGrid({ items }: { items: ProductSummary[] }) {
  return <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">{items.map((p) => <ProductCard key={p.id} p={p} />)}</ul>;
}
