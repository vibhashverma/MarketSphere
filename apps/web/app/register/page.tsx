"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useMutation } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth";
import { Button, Card, FormError, Input } from "@/components/ui";

const schema = z.object({
  fullName: z.string().trim().min(2, "Enter your name"),
  email: z.string().email("Enter a valid email"),
  password: z.string().min(8, "At least 8 characters").max(128),
});
type Form = z.infer<typeof schema>;

export default function RegisterPage() {
  const { register: signUp } = useAuth();
  const router = useRouter();
  const { register, handleSubmit, formState: { errors } } = useForm<Form>({ resolver: zodResolver(schema) });
  const m = useMutation({ mutationFn: (v: Form) => signUp(v.email, v.password, v.fullName), onSuccess: () => router.push("/") });
  return (
    <div className="mx-auto max-w-md">
      <Card title="Create your account">
        <form onSubmit={handleSubmit((v) => m.mutate(v))} className="space-y-4" noValidate>
          <FormError error={m.error} />
          <Input label="Full name" autoComplete="name" error={errors.fullName?.message} {...register("fullName")} />
          <Input label="Email" type="email" autoComplete="email" error={errors.email?.message} {...register("email")} />
          <Input label="Password" type="password" autoComplete="new-password" hint="At least 8 characters" error={errors.password?.message} {...register("password")} />
          <Button type="submit" loading={m.isPending} className="w-full">Create account</Button>
        </form>
        <p className="mt-4 text-sm text-slate-600">Already registered? <Link href="/login" className="text-indigo-700 underline">Sign in</Link></p>
      </Card>
    </div>
  );
}
