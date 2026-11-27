/**
 * Third-party adapters. ALL ARE LOCAL SANDBOX MOCKS (no real provider is contacted).
 * They expose the same shapes a real provider adapter would, with timeout + bounded retry
 * applied only to idempotent (keyed) calls.
 */
import { createHmac, timingSafeEqual, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { logger } from "../logger.js";

export async function withTimeout<T>(p: Promise<T>, ms: number, label = "call"): Promise<T> {
  let t: NodeJS.Timeout;
  const timeout = new Promise<never>((_, rej) => (t = setTimeout(() => rej(new Error(`${label} timed out after ${ms}ms`)), ms)));
  try {
    return await Promise.race([p, timeout]);
  } finally {
    clearTimeout(t!);
  }
}

/** Retry with exponential backoff. Only use for idempotent operations. */
export async function withRetry<T>(fn: () => Promise<T>, opts: { attempts?: number; baseMs?: number; timeoutMs?: number } = {}): Promise<T> {
  const { attempts = 3, baseMs = 100, timeoutMs = 2000 } = opts;
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await withTimeout(fn(), timeoutMs);
    } catch (e) {
      last = e;
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, baseMs * 2 ** i));
    }
  }
  throw last;
}

// ---------- webhook signing (shared by payment + shipping sandboxes) ----------
export function signPayload(secret: string, rawBody: string, ts = Math.floor(Date.now() / 1000)) {
  const sig = createHmac("sha256", secret).update(`${ts}.${rawBody}`).digest("hex");
  return `t=${ts},v1=${sig}`;
}
export function verifySignature(secret: string, rawBody: string | Buffer, header: string | undefined, toleranceSec = 300): boolean {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(",").map((kv) => kv.split("=") as [string, string]));
  const ts = Number(parts.t);
  const v1 = parts.v1;
  if (!Number.isFinite(ts) || !v1) return false;
  if (Math.abs(Date.now() / 1000 - ts) > toleranceSec) return false;
  const expected = createHmac("sha256", secret).update(`${ts}.${rawBody.toString()}`).digest();
  const given = Buffer.from(v1, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

// ---------- payment sandbox ----------
export interface PaymentProvider {
  name: string;
  createPayment(input: { orderId: string; amountCents: number; currency: string }): Promise<{ providerPaymentId: string }>;
  refund(input: { providerPaymentId: string; amountCents: number; idempotencyKey: string }): Promise<{ providerRefundId: string }>;
}
export const sandboxPayments: PaymentProvider = {
  name: "sandbox-pay",
  async createPayment({ orderId }) {
    return { providerPaymentId: `pay_sbx_${orderId.replace(/-/g, "").slice(0, 16)}${randomUUID().slice(0, 6)}` };
  },
  async refund({ idempotencyKey }) {
    // deterministic per idempotency key, like a real provider replaying the same refund
    return { providerRefundId: `re_sbx_${idempotencyKey.replace(/\W/g, "").slice(0, 24)}` };
  },
};

// ---------- shipping sandbox ----------
export interface ShippingProvider {
  createShipment(input: { orderId: string; idempotencyKey: string }): Promise<{ providerShipmentId: string; carrier: string; trackingNumber: string }>;
}
export const sandboxShipping: ShippingProvider = {
  async createShipment({ idempotencyKey }) {
    const tail = idempotencyKey.replace(/\W/g, "").toUpperCase().slice(-10).padStart(10, "0");
    return { providerShipmentId: `shp_sbx_${tail}`, carrier: "SANDBOX-EXPRESS", trackingNumber: `SBX${tail}` };
  },
};

// ---------- email sandbox ----------
export const sandboxEmail = {
  async send(to: string, subject: string, _body: string) {
    logger.info({ to: to.replace(/(.).+(@.+)/, "$1***$2"), subject }, "sandbox email sent (not delivered)");
    return { messageId: `msg_sbx_${randomUUID()}` };
  },
};

// ---------- object storage (local disk adapter) ----------
export interface ObjectStorage {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
}
export function localStorage(dir: string): ObjectStorage {
  const root = path.resolve(dir);
  const safe = (key: string) => {
    const p = path.resolve(root, key);
    if (!p.startsWith(root + path.sep)) throw new Error("invalid storage key");
    return p;
  };
  return {
    async put(key, data) {
      const p = safe(key);
      await fs.mkdir(path.dirname(p), { recursive: true });
      await fs.writeFile(p, data);
    },
    async get(key) {
      return fs.readFile(safe(key));
    },
  };
}
