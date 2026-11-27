"use client";
import Link from "next/link";
import { Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useMutation } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth";
import { Button, Card, FormError, Input } from "@/components/ui";

const schema = z.object({ email: z.string().email("Enter a valid email"), password: z.string().min(8, "At least 8 characters") });
type Form = z.infer<typeof schema>;

function LoginForm() {
  const { login } = useAuth();
  const router = useRouter();
  const next = useSearchParams().get("next");
  const { register, handleSubmit, formState: { errors } } = useForm<Form>({ resolver: zodResolver(schema) });
  const m = useMutation({
    mutationFn: (v: Form) => login(v.email, v.password),
    onSuccess: (u) => router.push(next && next.startsWith("/") ? next : u.roles.includes("admin") ? "/admin" : u.roles.includes("seller") ? "/seller" : "/"),
  });
  return (
    <div className="mx-auto max-w-md">
      <Card title="Sign in">
        <form onSubmit={handleSubmit((v) => m.mutate(v))} className="space-y-4" noValidate>
          <FormError error={m.error} />
          <Input label="Email" type="email" autoComplete="email" error={errors.email?.message} {...register("email")} />
          <Input label="Password" type="password" autoComplete="current-password" error={errors.password?.message} {...register("password")} />
          <Button type="submit" loading={m.isPending} className="w-full">Sign in</Button>
        </form>
        <p className="mt-4 text-sm text-slate-600">New here? <Link href="/register" className="text-indigo-700 underline">Create an account</Link></p>
        <details className="mt-4 text-xs text-slate-500">
          <summary className="cursor-pointer">Demo accounts (synthetic, password <code>Passw0rd!demo</code>)</summary>
          <ul className="mt-2 space-y-0.5">{["customer", "seller1", "seller2", "warehouse", "support", "admin"].map((r) => <li key={r}>{r}@marketsphere.test</li>)}</ul>
        </details>
      </Card>
    </div>
  );
}
export default function LoginPage() {
  return <Suspense><LoginForm /></Suspense>;
}
