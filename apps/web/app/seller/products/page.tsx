"use client";
import Link from "next/link";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { dateOnly } from "@/lib/format";
import { usePaged } from "@/lib/hooks";
import { Badge, Button, Card, DataTable, EmptyState, ErrorState, FormError, Input, Loading, PageHeader, Pagination, Select, Textarea, useToast } from "@/components/ui";

interface Row { id: string; title: string; status: string; created_at: string; variant_count: number }
const schema = z.object({ title: z.string().trim().min(2, "At least 2 characters").max(200), description: z.string().max(5000).optional(), categoryId: z.string().optional(), status: z.enum(["draft", "active"]) });
type Form = z.infer<typeof schema>;

export default function SellerProducts() {
  const [page, setPage] = useState(1);
  const [show, setShow] = useState(false);
  const qc = useQueryClient();
  const toast = useToast();
  const list = usePaged<Row>("seller-products", "/seller/products", { page });
  const cats = useQuery({ queryKey: ["categories"], queryFn: () => api<{ data: { id: string; name: string }[] }>("/categories", { auth: false }) });
  const { register, handleSubmit, reset, formState: { errors } } = useForm<Form>({ resolver: zodResolver(schema), defaultValues: { status: "draft" } });
  const create = useMutation({
    mutationFn: (v: Form) => api("/seller/products", { method: "POST", body: { ...v, categoryId: v.categoryId || null } }),
    onSuccess: () => { toast("success", "Product created — add variants and stock next"); reset(); setShow(false); qc.invalidateQueries({ queryKey: ["seller-products"] }); },
  });
  return (
    <>
      <PageHeader title="Products" actions={<Button onClick={() => setShow((s) => !s)}>{show ? "Close" : "New product"}</Button>} />
      {show && (
        <Card title="New product" className="mb-6">
          <form onSubmit={handleSubmit((v) => create.mutate(v))} className="grid gap-4 sm:grid-cols-2" noValidate>
            <div className="sm:col-span-2"><FormError error={create.error} /></div>
            <Input label="Title" className="sm:col-span-2" error={errors.title?.message} {...register("title")} />
            <Textarea label="Description" className="sm:col-span-2" error={errors.description?.message} {...register("description")} />
            <Select label="Category" {...register("categoryId")}><option value="">Uncategorized</option>{cats.data?.data.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
            <Select label="Status" {...register("status")}><option value="draft">Draft (hidden)</option><option value="active">Active (visible)</option></Select>
            <div className="sm:col-span-2"><Button type="submit" loading={create.isPending}>Create product</Button></div>
          </form>
        </Card>
      )}
      {list.isLoading ? <Loading /> : list.error ? <ErrorState error={list.error} retry={() => list.refetch()} /> : list.data!.data.length === 0 ? <EmptyState title="No products yet" hint="Create your first product to start selling." /> : (
        <>
          <DataTable caption="Your products" rows={list.data!.data} rowKey={(r) => r.id} columns={[
            { header: "Title", cell: (r) => <Link className="font-medium text-indigo-700 hover:underline" href={`/seller/products/${r.id}`}>{r.title}</Link> },
            { header: "Status", cell: (r) => <Badge value={r.status} /> },
            { header: "Variants", cell: (r) => r.variant_count },
            { header: "Created", cell: (r) => dateOnly(r.created_at) },
          ]} />
          <Pagination {...list.data!.meta} onPage={setPage} />
        </>
      )}
    </>
  );
}
