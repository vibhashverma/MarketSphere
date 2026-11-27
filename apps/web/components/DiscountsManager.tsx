"use client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { api } from "@/lib/api";
import { money, toCents } from "@/lib/format";
import { Badge, Button, Card, DataTable, EmptyState, ErrorState, FormError, Input, Loading, PageHeader, Select, useToast } from "@/components/ui";

interface D { id: string; code: string; kind: "percent" | "fixed"; value: number; min_subtotal_cents: number; max_redemptions: number | null; redeemed_count: number; is_active: boolean; seller_id: string | null }
const schema = z.object({ code: z.string().trim().min(3).max(32).regex(/^[A-Za-z0-9_-]+$/, "Letters, digits, - and _"), kind: z.enum(["percent", "fixed"]), value: z.string().min(1), min: z.string().optional(), max: z.string().optional(), per: z.string().optional() });
type Form = z.infer<typeof schema>;

export function DiscountsManager() {
  const qc = useQueryClient();
  const toast = useToast();
  const list = useQuery({ queryKey: ["discounts"], queryFn: () => api<{ data: D[] }>("/discounts") });
  const { register, handleSubmit, reset, watch, formState: { errors } } = useForm<Form>({ resolver: zodResolver(schema), defaultValues: { kind: "percent", per: "1" } });
  const kind = watch("kind");
  const create = useMutation({
    mutationFn: (v: Form) => {
      const value = v.kind === "percent" ? Number(v.value) : toCents(v.value);
      if (!value || !Number.isInteger(value)) throw new Error(v.kind === "percent" ? "Percent must be a whole number 1-100" : "Enter an amount like 5.00");
      return api("/discounts", { method: "POST", body: { code: v.code, kind: v.kind, value, minSubtotalCents: toCents(v.min || "0") ?? 0, maxRedemptions: v.max ? Number(v.max) : null, perCustomerLimit: Number(v.per || 1) } });
    },
    onSuccess: () => { toast("success", "Discount created"); reset(); qc.invalidateQueries({ queryKey: ["discounts"] }); },
  });
  const toggle = useMutation({ mutationFn: (d: D) => api(`/discounts/${d.id}`, { method: "PATCH", body: { isActive: !d.is_active } }), onSuccess: () => qc.invalidateQueries({ queryKey: ["discounts"] }) });
  return (
    <>
      <Card title="New discount code" className="mb-6">
        <form onSubmit={handleSubmit((v) => create.mutate(v))} className="grid gap-3 sm:grid-cols-3" noValidate>
          <div className="sm:col-span-3"><FormError error={create.error} /></div>
          <Input label="Code" error={errors.code?.message} {...register("code")} />
          <Select label="Type" {...register("kind")}><option value="percent">Percent off</option><option value="fixed">Fixed amount off</option></Select>
          <Input label={kind === "percent" ? "Percent (1-100)" : "Amount (USD)"} inputMode="decimal" error={errors.value?.message} {...register("value")} />
          <Input label="Minimum subtotal (USD)" inputMode="decimal" {...register("min")} />
          <Input label="Total redemptions cap" inputMode="numeric" hint="Leave empty for unlimited" {...register("max")} />
          <Input label="Per-customer limit" inputMode="numeric" {...register("per")} />
          <div><Button type="submit" loading={create.isPending}>Create</Button></div>
        </form>
      </Card>
      {list.isLoading ? <Loading /> : list.error ? <ErrorState error={list.error} /> : list.data!.data.length === 0 ? <EmptyState title="No discount codes yet" /> : (
        <DataTable caption="Discount codes" rows={list.data!.data} rowKey={(d) => d.id} columns={[
          { header: "Code", cell: (d) => <code>{d.code}</code> }, { header: "Value", cell: (d) => (d.kind === "percent" ? `${d.value}%` : money(d.value)) },
          { header: "Min", cell: (d) => money(d.min_subtotal_cents) }, { header: "Used", cell: (d) => `${d.redeemed_count}${d.max_redemptions ? ` / ${d.max_redemptions}` : ""}` },
          { header: "Scope", cell: (d) => (d.seller_id ? "Your store" : "Marketplace-wide") }, { header: "Status", cell: (d) => <Badge value={d.is_active ? "active" : "draft"} /> },
          { header: "", cell: (d) => <Button variant="secondary" onClick={() => toggle.mutate(d)}>{d.is_active ? "Disable" : "Enable"}</Button> },
        ]} />
      )}
    </>
  );
}
