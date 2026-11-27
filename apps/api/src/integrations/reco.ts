/** HTTP client for the FastAPI service. Timeouts everywhere; GETs retried once; never throws to callers that use `safe`. */
export interface RecoClient {
  get<T>(path: string): Promise<T>;
  post<T>(path: string, body: unknown): Promise<T>;
}

export function httpRecoClient(baseUrl: string, key?: string, timeoutMs = 2000): RecoClient {
  async function call<T>(method: "GET" | "POST", path: string, body?: unknown, attempts = 1): Promise<T> {
    let last: unknown;
    for (let i = 0; i < attempts; i++) {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const res = await fetch(baseUrl + path, {
          method,
          signal: ctrl.signal,
          headers: { "content-type": "application/json", ...(key ? { "x-internal-key": key } : {}) },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        if (!res.ok) throw new Error(`reco ${method} ${path} -> ${res.status}`);
        return (await res.json()) as T;
      } catch (e) {
        last = e;
      } finally {
        clearTimeout(t);
      }
    }
    throw last;
  }
  return {
    get: (p) => call("GET", p, undefined, 2), // idempotent: one retry
    post: (p, b) => call("POST", p, b, 1), // do not blindly retry non-idempotent calls
  };
}
