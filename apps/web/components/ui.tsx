"use client";
import Link from "next/link";
import { createContext, useCallback, useContext, useId, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes, forwardRef } from "react";
import { ApiError } from "@/lib/api";
import { titleCase } from "@/lib/format";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

// ---------- buttons ----------
type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "danger" | "ghost"; loading?: boolean };
const variants = {
  primary: "bg-indigo-600 text-white hover:bg-indigo-700 disabled:bg-indigo-300",
  secondary: "border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 disabled:text-slate-400",
  danger: "bg-rose-600 text-white hover:bg-rose-700 disabled:bg-rose-300",
  ghost: "text-slate-700 hover:bg-slate-100",
};
export function Button({ variant = "primary", loading, className, children, disabled, ...p }: BtnProps) {
  return (
    <button {...p} disabled={disabled || loading} aria-busy={loading || undefined}
      className={cx("inline-flex items-center justify-center gap-2 rounded-md px-3.5 py-2 text-sm font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed", variants[variant], className)}>
      {loading && <Spinner small />}
      {children}
    </button>
  );
}
export function LinkButton({ href, children, variant = "primary", className }: { href: string; children: ReactNode; variant?: keyof typeof variants; className?: string }) {
  return <Link href={href} className={cx("inline-flex items-center justify-center rounded-md px-3.5 py-2 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500", variants[variant], className)}>{children}</Link>;
}

// ---------- form fields (always labelled, errors announced) ----------
interface FieldWrap { label: string; error?: string; hint?: string }
export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & FieldWrap>(function Input({ label, error, hint, className, ...p }, ref) {
  const id = useId();
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1 block text-sm font-medium text-slate-700">{label}</label>
      <input ref={ref} id={id} aria-invalid={!!error} aria-describedby={error ? `${id}-e` : hint ? `${id}-h` : undefined}
        className={cx("w-full rounded-md border px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-indigo-500", error ? "border-rose-500" : "border-slate-300")} {...p} />
      {hint && !error && <p id={`${id}-h`} className="mt-1 text-xs text-slate-500">{hint}</p>}
      {error && <p id={`${id}-e`} role="alert" className="mt-1 text-xs text-rose-600">{error}</p>}
    </div>
  );
});
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement> & FieldWrap>(function Textarea({ label, error, hint, className, ...p }, ref) {
  const id = useId();
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1 block text-sm font-medium text-slate-700">{label}</label>
      <textarea ref={ref} id={id} rows={3} aria-invalid={!!error} className={cx("w-full rounded-md border px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-indigo-500", error ? "border-rose-500" : "border-slate-300")} {...p} />
      {error && <p role="alert" className="mt-1 text-xs text-rose-600">{error}</p>}
      {hint && !error && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
    </div>
  );
});
export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement> & FieldWrap>(function Select({ label, error, className, children, ...p }, ref) {
  const id = useId();
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1 block text-sm font-medium text-slate-700">{label}</label>
      <select ref={ref} id={id} aria-invalid={!!error} className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" {...p}>{children}</select>
      {error && <p role="alert" className="mt-1 text-xs text-rose-600">{error}</p>}
    </div>
  );
});

// ---------- feedback states ----------
export function Spinner({ small }: { small?: boolean }) {
  return <span role="status" aria-label="Loading" className={cx("inline-block animate-spin rounded-full border-2 border-slate-300 border-t-indigo-600", small ? "h-4 w-4" : "h-6 w-6")} />;
}
export function Loading({ label = "Loading…" }: { label?: string }) {
  return <div className="flex items-center justify-center gap-3 py-12 text-slate-500" role="status"><Spinner />{label}</div>;
}
export function EmptyState({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed border-slate-300 bg-white px-6 py-12 text-center">
      <p className="font-medium text-slate-800">{title}</p>
      {hint && <p className="mt-1 text-sm text-slate-500">{hint}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
  const e = error instanceof ApiError ? error : null;
  return (
    <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-4 text-sm text-rose-800">
      <p className="font-medium">{e?.status === 403 ? "You don't have access to this." : e?.status === 404 ? "Not found." : "Something went wrong."}</p>
      <p className="mt-1">{e?.message ?? "Please try again."}</p>
      {e?.requestId && <p className="mt-1 text-xs opacity-70">Reference: {e.requestId}</p>}
      {retry && <Button variant="secondary" className="mt-3" onClick={retry}>Try again</Button>}
    </div>
  );
}
/** Inline form error list from API validation details. */
export function FormError({ error }: { error: unknown }) {
  if (!error) return null;
  const e = error instanceof ApiError ? error : null;
  return (
    <div role="alert" className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
      {e?.message ?? "Something went wrong."}
      {e?.details?.length ? <ul className="mt-1 list-disc pl-5 text-xs">{e.details.map((d, i) => <li key={i}>{d.path ? `${d.path}: ` : ""}{d.message}</li>)}</ul> : null}
    </div>
  );
}

// ---------- toasts ----------
interface Toast { id: number; kind: "success" | "error" | "info"; text: string }
const ToastCtx = createContext<(kind: Toast["kind"], text: string) => void>(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((kind: Toast["kind"], text: string) => {
    const id = Date.now() + Math.random();
    setItems((s) => [...s, { id, kind, text }]);
    setTimeout(() => setItems((s) => s.filter((t) => t.id !== id)), 4500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2">
        {items.map((t) => (
          <div key={t.id} className={cx("pointer-events-auto rounded-md px-4 py-3 text-sm text-white shadow-lg", t.kind === "success" ? "bg-emerald-600" : t.kind === "error" ? "bg-rose-600" : "bg-slate-800")}>{t.text}</div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

// ---------- display ----------
const badgeTone: Record<string, string> = {
  paid: "bg-emerald-100 text-emerald-800", delivered: "bg-emerald-100 text-emerald-800", completed: "bg-emerald-100 text-emerald-800", active: "bg-emerald-100 text-emerald-800", approved: "bg-emerald-100 text-emerald-800", refunded: "bg-emerald-100 text-emerald-800", captured: "bg-emerald-100 text-emerald-800", published: "bg-emerald-100 text-emerald-800", resolved_customer: "bg-emerald-100 text-emerald-800", resolved_seller: "bg-emerald-100 text-emerald-800",
  pending_payment: "bg-amber-100 text-amber-800", pending: "bg-amber-100 text-amber-800", submitted: "bg-amber-100 text-amber-800", requested: "bg-amber-100 text-amber-800", open: "bg-amber-100 text-amber-800", draft: "bg-amber-100 text-amber-800", processing: "bg-sky-100 text-sky-800", shipped: "bg-sky-100 text-sky-800", partially_shipped: "bg-sky-100 text-sky-800", seller_responded: "bg-sky-100 text-sky-800", received: "bg-sky-100 text-sky-800",
  cancelled: "bg-rose-100 text-rose-800", expired: "bg-slate-200 text-slate-700", rejected: "bg-rose-100 text-rose-800", suspended: "bg-rose-100 text-rose-800", failed: "bg-rose-100 text-rose-800", returned: "bg-violet-100 text-violet-800", return_requested: "bg-violet-100 text-violet-800",
};
export function Badge({ value }: { value: string }) {
  return <span className={cx("inline-block whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium", badgeTone[value] ?? "bg-slate-100 text-slate-700")}>{titleCase(value)}</span>;
}
export function Card({ title, children, actions, className }: { title?: string; children: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <section className={cx("rounded-lg border border-slate-200 bg-white p-5 shadow-sm", className)}>
      {(title || actions) && <div className="mb-3 flex items-center justify-between gap-3">{title && <h2 className="text-base font-semibold text-slate-900">{title}</h2>}{actions}</div>}
      {children}
    </section>
  );
}
export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-1 text-2xl font-semibold text-slate-900">{value}</p>
      {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}
export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div><h1 className="text-2xl font-bold text-slate-900">{title}</h1>{subtitle && <p className="mt-1 text-sm text-slate-600">{subtitle}</p>}</div>
      {actions}
    </div>
  );
}

// ---------- table + pagination ----------
export interface Column<T> { header: string; cell: (row: T) => ReactNode; className?: string }
export function DataTable<T>({ rows, columns, rowKey, caption }: { rows: T[]; columns: Column<T>[]; rowKey: (r: T) => string; caption: string }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
      <table className="min-w-full divide-y divide-slate-200 text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="bg-slate-50">
          <tr>{columns.map((c) => <th key={c.header} scope="col" className={cx("px-4 py-2.5 text-left font-medium text-slate-600", c.className)}>{c.header}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((r) => (
            <tr key={rowKey(r)} className="hover:bg-slate-50">{columns.map((c) => <td key={c.header} className={cx("px-4 py-2.5 align-top text-slate-800", c.className)}>{c.cell(r)}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export function Pagination({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  return (
    <nav aria-label="Pagination" className="mt-4 flex items-center justify-between text-sm">
      <span className="text-slate-600">Page {page} of {pages} · {total} total</span>
      <div className="flex gap-2">
        <Button variant="secondary" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</Button>
        <Button variant="secondary" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</Button>
      </div>
    </nav>
  );
}
export function Tabs({ tabs, value, onChange }: { tabs: { id: string; label: string }[]; value: string; onChange: (id: string) => void }) {
  return (
    <div role="tablist" className="mb-4 flex gap-1 overflow-x-auto border-b border-slate-200">
      {tabs.map((t) => (
        <button key={t.id} role="tab" aria-selected={value === t.id} onClick={() => onChange(t.id)}
          className={cx("whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500", value === t.id ? "border-indigo-600 text-indigo-700" : "border-transparent text-slate-600 hover:text-slate-900")}>{t.label}</button>
      ))}
    </div>
  );
}
