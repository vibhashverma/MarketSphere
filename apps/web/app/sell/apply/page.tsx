"use client";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useMutation } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { Guard } from "@/components/Guard";
import { Button, Card, FormError, Input, PageHeader, Textarea, useToast } from "@/components/ui";

const schema = z.object({
  businessName: z.string().trim().min(2, "Enter your business name"),
  storeName: z.string().trim().min(2, "Enter a store name").max(80),
  slug: z.string().trim().min(3, "At least 3 characters").regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Lowercase letters, digits and dashes only"),
  description: z.string().max(1000).optional(),
  taxIdLast4: z.string().regex(/^\d{4}$/, "Exactly 4 digits").optional().or(z.literal("")),
});
type Form = z.infer<typeof schema>;

export default function ApplyPage() {
  const router = useRouter();
  const toast = useToast();
  const { register, handleSubmit, formState: { errors } } = useForm<Form>({ resolver: zodResolver(schema) });
  const m = useMutation({
    mutationFn: (v: Form) => api("/sellers/applications", { method: "POST", body: { ...v, taxIdLast4: v.taxIdLast4 || undefined } }),
    onSuccess: () => { toast("success", "Application submitted"); router.push("/account"); },
  });
  return (
    <Guard roles={["customer"]}>
      <PageHeader title="Apply to sell" subtitle="An administrator reviews every application. Use synthetic business details only." />
      <div className="max-w-xl">
        <Card>
          <form onSubmit={handleSubmit((v) => m.mutate(v))} className="space-y-4" noValidate>
            <FormError error={m.error} />
            <Input label="Business name" error={errors.businessName?.message} {...register("businessName")} />
            <Input label="Store name" error={errors.storeName?.message} {...register("storeName")} />
            <Input label="Store URL slug" hint="e.g. volt-gadgets" error={errors.slug?.message} {...register("slug")} />
            <Textarea label="Store description" error={errors.description?.message} {...register("description")} />
            <Input label="Tax ID — last 4 digits (optional)" inputMode="numeric" maxLength={4} error={errors.taxIdLast4?.message} {...register("taxIdLast4")} />
            <Button type="submit" loading={m.isPending}>Submit application</Button>
          </form>
        </Card>
      </div>
    </Guard>
  );
}
