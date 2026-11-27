export const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4410/api/v1";

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: { path: string; message: string }[],
    public requestId?: string,
  ) {
    super(message);
  }
}

export interface Tokens { accessToken: string; refreshToken: string }
const KEY = "ms.tokens";
let memory: Tokens | null = null;
let refreshing: Promise<boolean> | null = null;
const listeners = new Set<() => void>();

export const tokenStore = {
  get(): Tokens | null {
    if (memory) return memory;
    if (typeof window === "undefined") return null;
    try {
      memory = JSON.parse(window.localStorage.getItem(KEY) ?? "null");
    } catch {
      memory = null;
    }
    return memory;
  },
  set(t: Tokens | null) {
    memory = t;
    if (typeof window !== "undefined") {
      if (t) window.localStorage.setItem(KEY, JSON.stringify(t));
      else window.localStorage.removeItem(KEY);
    }
    listeners.forEach((l) => l());
  },
  subscribe(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
};

async function refreshTokens(): Promise<boolean> {
  const t = tokenStore.get();
  if (!t) return false;
  // Single-flight: concurrent 401s share one refresh; the slot is freed as soon as it settles so a
  // later expiry always triggers a fresh attempt (never reuse a stale resolved result).
  const p = (refreshing ??= (async () => {
    try {
      const res = await fetch(`${API_BASE}/auth/refresh`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ refreshToken: t.refreshToken }) });
      if (!res.ok) return false;
      const { data } = await res.json();
      tokenStore.set({ accessToken: data.accessToken, refreshToken: data.refreshToken });
      return true;
    } catch {
      return false;
    }
  })());
  try {
    const ok = await p;
    if (!ok) tokenStore.set(null);
    return ok;
  } finally {
    if (refreshing === p) refreshing = null;
  }
}

export interface ReqOpts {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
  form?: FormData;
  idempotencyKey?: string;
  auth?: boolean;
  signal?: AbortSignal;
}

/** Fetch wrapper: JSON envelope, bearer auth with single-flight refresh+retry on 401, typed errors. */
export async function api<T = unknown>(path: string, opts: ReqOpts = {}, retried = false): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.idempotencyKey) headers["idempotency-key"] = opts.idempotencyKey;
  const t = opts.auth === false ? null : tokenStore.get();
  if (t) headers.authorization = `Bearer ${t.accessToken}`;
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: opts.method ?? "GET",
      headers,
      body: opts.form ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
      signal: opts.signal,
    });
  } catch {
    throw new ApiError(0, "NETWORK", "Cannot reach the server. Check your connection and try again.");
  }
  if (res.status === 401 && t && !retried && !path.startsWith("/auth/")) {
    if (await refreshTokens()) return api<T>(path, opts, true);
  }
  if (res.status === 204) return undefined as T;
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const e = json?.error;
    throw new ApiError(res.status, e?.code ?? "ERROR", e?.message ?? `Request failed (${res.status})`, e?.details, e?.requestId);
  }
  return json as T;
}

export const newKey = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`) + "-k";
export const qs = (o: Record<string, string | number | boolean | undefined | null>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

export interface Paged<T> { data: T[]; meta: { page: number; pageSize: number; total: number } }
export const media = (url?: string | null) => (url ? (url.startsWith("http") ? url : API_BASE.replace(/\/api\/v1$/, "") + url) : null);
