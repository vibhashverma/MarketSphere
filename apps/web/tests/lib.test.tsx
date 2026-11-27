import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api, ApiError, tokenStore, qs } from "@/lib/api";
import { money, toCents } from "@/lib/format";
import { Button, Input, Pagination, EmptyState, ErrorState, Badge, FormError } from "@/components/ui";

describe("money formatting", () => {
  it("formats cents without float drift", () => {
    expect(money(1999)).toBe("$19.99");
    expect(money("4500")).toBe("$45.00");
    expect(money(null)).toBe("—");
  });
  it("parses user input into integer cents and rejects junk", () => {
    expect(toCents("19.99")).toBe(1999);
    expect(toCents("$5")).toBe(500);
    expect(toCents("0.1")).toBe(10);
    expect(toCents("1.005")).toBeNull();
    expect(toCents("-3")).toBeNull();
    expect(toCents("abc")).toBeNull();
    expect(toCents("")).toBeNull();
  });
  it("builds query strings, skipping empty values", () => {
    expect(qs({ q: "lamp", page: 2, x: "", y: undefined })).toBe("?q=lamp&page=2");
    expect(qs({})).toBe("");
  });
});

describe("api client", () => {
  beforeEach(() => { tokenStore.set(null); vi.restoreAllMocks(); });
  const json = (status: number, body: unknown) => new Response(status === 204 ? null : JSON.stringify(body), { status });

  it("turns the error envelope into ApiError with details and request id", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(json(400, { error: { code: "BAD_REQUEST", message: "Validation failed", details: [{ path: "email", message: "bad" }], requestId: "r-1" } }));
    const e = (await api("/x", { auth: false }).catch((x) => x)) as ApiError;
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ status: 400, code: "BAD_REQUEST", requestId: "r-1" });
    expect(e.details?.[0]?.path).toBe("email");
  });
  it("reports network failure with a friendly message (no stack traces)", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("fetch failed"));
    const e = (await api("/x").catch((x) => x)) as ApiError;
    expect(e).toMatchObject({ status: 0, code: "NETWORK" });
    expect(e.message).not.toMatch(/TypeError|fetch failed/);
  });
  it("refreshes once on 401 and retries with the new token; concurrent 401s share one refresh", async () => {
    tokenStore.set({ accessToken: "old", refreshToken: "r1" });
    let refreshCalls = 0;
    const seen: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      const u = String(url);
      if (u.endsWith("/auth/refresh")) { refreshCalls++; return json(200, { data: { accessToken: "new", refreshToken: "r2" } }); }
      const auth = (init?.headers as Record<string, string>).authorization;
      seen.push(auth);
      return auth === "Bearer new" ? json(200, { data: "ok" }) : json(401, { error: { code: "UNAUTHORIZED", message: "expired", requestId: "x" } });
    });
    const [a, b] = await Promise.all([api<{ data: string }>("/a"), api<{ data: string }>("/b")]);
    expect(a.data).toBe("ok");
    expect(b.data).toBe("ok");
    expect(refreshCalls).toBe(1);
    expect(tokenStore.get()).toEqual({ accessToken: "new", refreshToken: "r2" });
  });
  it("clears tokens when refresh fails", async () => {
    tokenStore.set({ accessToken: "old", refreshToken: "dead" });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => String(url).endsWith("/auth/refresh") ? json(401, {}) : json(401, { error: { code: "UNAUTHORIZED", message: "expired", requestId: "x" } }));
    await expect(api("/a")).rejects.toMatchObject({ status: 401 });
    expect(tokenStore.get()).toBeNull();
  });
  it("sends idempotency key and JSON body; handles 204", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(json(204, null));
    expect(await api("/c", { method: "POST", body: { a: 1 }, idempotencyKey: "k-123", auth: false })).toBeUndefined();
    const init = spy.mock.calls[0]![1]!;
    expect((init.headers as Record<string, string>)["idempotency-key"]).toBe("k-123");
    expect(init.body).toBe('{"a":1}');
  });
});

describe("accessible UI components", () => {
  it("Input is labelled and announces errors", () => {
    render(<Input label="Email" error="Enter a valid email" />);
    const input = screen.getByLabelText("Email");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a valid email");
    expect(input).toHaveAccessibleDescription("Enter a valid email");
  });
  it("Button shows busy state and blocks clicks while loading", async () => {
    const onClick = vi.fn();
    render(<Button loading onClick={onClick}>Save</Button>);
    const b = screen.getByRole("button", { name: /Save/ });
    expect(b).toBeDisabled();
    expect(b).toHaveAttribute("aria-busy", "true");
    await userEvent.click(b);
    expect(onClick).not.toHaveBeenCalled();
  });
  it("Pagination is keyboard-operable and bounded", async () => {
    const onPage = vi.fn();
    const { rerender } = render(<Pagination page={1} pageSize={10} total={25} onPage={onPage} />);
    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(onPage).toHaveBeenCalledWith(2);
    rerender(<Pagination page={3} pageSize={10} total={25} onPage={onPage} />);
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
    rerender(<Pagination page={1} pageSize={10} total={5} onPage={onPage} />);
    expect(screen.queryByRole("navigation")).toBeNull();
  });
  it("Empty and error states are explicit; errors never show internals", () => {
    render(<><EmptyState title="Nothing here" hint="Try later" /><ErrorState error={new ApiError(403, "FORBIDDEN", "Insufficient permissions", undefined, "req-9")} /></>);
    expect(screen.getByText("Nothing here")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("You don't have access to this.");
    expect(screen.getByText(/Reference: req-9/)).toBeInTheDocument();
  });
  it("FormError lists server validation details; Badge humanises statuses", () => {
    render(<><FormError error={new ApiError(400, "BAD_REQUEST", "Validation failed", [{ path: "title", message: "too short" }])} /><Badge value="partially_shipped" /></>);
    expect(screen.getByText("title: too short")).toBeInTheDocument();
    expect(screen.getByText("Partially Shipped")).toBeInTheDocument();
  });
});
