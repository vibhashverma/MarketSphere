"use client";
import { use, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, media } from "@/lib/api";
import { money, toCents } from "@/lib/format";
import { Badge, Button, Card, DataTable, ErrorState, FormError, Input, Loading, PageHeader, Select, Textarea, useToast } from "@/components/ui";

interface Variant { id: string; sku: string; name: string; price_cents: number; is_active: boolean }
interface Product { id: string; title: string; description: string; status: string; category_id: string | null; variants: Variant[]; images: { id: string; url: string }[] }

export default function ProductEditor({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ["seller-product", id], queryFn: () => api<{ data: Product }>(`/seller/products/${id}`) });
  const refresh = () => qc.invalidateQueries({ queryKey: ["seller-product", id] });
  const [f, setF] = useState<{ title?: string; description?: string; status?: string }>({});
  const [v, setV] = useState({ sku: "", name: "", price: "" });
  const [priceEdit, setPriceEdit] = useState<Record<string, string>>({});

  const save = useMutation({ mutationFn: () => api(`/seller/products/${id}`, { method: "PATCH", body: f }), onSuccess: () => { toast("success", "Saved"); setF({}); refresh(); } });
  const addVariant = useMutation({
    mutationFn: () => { const cents = toCents(v.price); if (cents === null) throw new Error("Enter a valid price like 19.99"); return api(`/seller/products/${id}/variants`, { method: "POST", body: { sku: v.sku, name: v.name, priceCents: cents } }); },
    onSuccess: () => { toast("success", "Variant added"); setV({ sku: "", name: "", price: "" }); refresh(); },
  });
  const patchVariant = useMutation({ mutationFn: (x: { id: string; body: object }) => api(`/seller/variants/${x.id}`, { method: "PATCH", body: x.body }), onSuccess: () => { refresh(); toast("success", "Variant updated"); } });
  const upload = useMutation({
    mutationFn: (file: File) => { const form = new FormData(); form.append("file", file); return api(`/seller/products/${id}/images`, { method: "POST", form }); },
    onSuccess: () => { toast("success", "Image uploaded"); refresh(); },
  });

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const p = q.data!.data;
  return (
    <>
      <PageHeader title={p.title} subtitle="Edit product, variants (SKUs) and images" actions={<Badge value={p.status} />} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Details">
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
            <FormError error={save.error} />
            <Input label="Title" defaultValue={p.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
            <Textarea label="Description" defaultValue={p.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
            <Select label="Status" defaultValue={p.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="draft">Draft</option><option value="active">Active</option><option value="archived">Archived</option></Select>
            <Button type="submit" loading={save.isPending} disabled={!Object.keys(f).length}>Save changes</Button>
          </form>
        </Card>
        <Card title="Images">
          <div className="mb-3 flex flex-wrap gap-3">{p.images.map((im) => /* eslint-disable-next-line @next/next/no-img-element */ <img key={im.id} src={media(im.url)!} alt="Product" className="h-24 w-24 rounded-md object-cover" />)}{!p.images.length && <p className="text-sm text-slate-500">No images yet.</p>}</div>
          <label className="block text-sm font-medium">Upload image (JPEG, PNG or WebP, max 2 MB)
            <input type="file" accept="image/jpeg,image/png,image/webp" className="mt-1 block text-sm" onChange={(e) => { const file = e.target.files?.[0]; if (file) upload.mutate(file); e.target.value = ""; }} />
          </label>
          <div className="mt-2"><FormError error={upload.error} /></div>
        </Card>
      </div>
      <Card title="Variants / SKUs" className="mt-6">
        <DataTable caption="Variants" rows={p.variants} rowKey={(x) => x.id} columns={[
          { header: "SKU", cell: (x) => <code className="text-xs">{x.sku}</code> },
          { header: "Name", cell: (x) => x.name },
          { header: "Price", cell: (x) => (
            <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); const c = toCents(priceEdit[x.id] ?? ""); if (c !== null) patchVariant.mutate({ id: x.id, body: { priceCents: c } }); }}>
              <label className="sr-only" htmlFor={`pr-${x.id}`}>Price for {x.sku}</label>
              <input id={`pr-${x.id}`} className="w-24 rounded-md border border-slate-300 px-2 py-1 text-sm" defaultValue={(x.price_cents / 100).toFixed(2)} onChange={(e) => setPriceEdit({ ...priceEdit, [x.id]: e.target.value })} />
              <Button type="submit" variant="secondary" disabled={priceEdit[x.id] === undefined}>Update</Button><span className="text-xs text-slate-400">{money(x.price_cents)}</span>
            </form>) },
          { header: "Active", cell: (x) => <input type="checkbox" aria-label={`${x.sku} active`} checked={x.is_active} onChange={(e) => patchVariant.mutate({ id: x.id, body: { isActive: e.target.checked } })} /> },
        ]} />
        <FormError error={patchVariant.error} />
        <form className="mt-4 grid gap-3 sm:grid-cols-4" onSubmit={(e) => { e.preventDefault(); addVariant.mutate(); }}>
          <Input label="SKU" required value={v.sku} onChange={(e) => setV({ ...v, sku: e.target.value })} />
          <Input label="Name" required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
          <Input label="Price (USD)" required inputMode="decimal" value={v.price} onChange={(e) => setV({ ...v, price: e.target.value })} />
          <div className="flex items-end"><Button type="submit" loading={addVariant.isPending}>Add variant</Button></div>
        </form>
        <div className="mt-2"><FormError error={addVariant.error} /></div>
        <p className="mt-3 text-xs text-slate-500">Set stock quantities on the Inventory tab.</p>
      </Card>
    </>
  );
}
