import type { Ctx } from "../context.js";
import { withTx } from "../db.js";
import { logger } from "../logger.js";
import { expireStaleReservations } from "../modules/inventory/engine.js";
import { createRefund } from "../modules/payments/service.js";
import { transitionOrder } from "../modules/orders/state.js";

type Handler = (ctx: Ctx, payload: Record<string, any>) => Promise<void>;

/** Retry-safe handlers: each must be idempotent because a job can run more than once. */
export const handlers: Record<string, Handler> = {
  /** Feed purchase signals to the recommendation service. Events are additive facts; a duplicate run only adds weight once per delivery attempt that succeeded (dedupe_key guards re-enqueue). */
  async reco_events(ctx, p) {
    const { rows } = await ctx.db.query(
      "SELECT o.customer_id, v.product_id FROM orders o JOIN order_items oi ON oi.order_id=o.id JOIN product_variants v ON v.id=oi.variant_id WHERE o.id=$1",
      [p.orderId],
    );
    if (!rows.length) return;
    await ctx.providers.reco.post("/v1/events", { events: rows.map((r) => ({ user_id: r.customer_id, product_id: r.product_id, type: "purchase" })) });
  },
  async reco_sync(ctx) {
    const { syncCatalogToReco } = await import("../modules/discovery/routes.js");
    await syncCatalogToReco(ctx);
  },
  async send_email(ctx, p) {
    const u = (await ctx.db.query("SELECT email FROM users WHERE id=$1", [p.userId])).rows[0];
    if (u) await ctx.providers.email.send(u.email, String(p.subject), String(p.body ?? ""));
  },
  async auto_refund(ctx, p) {
    const pay = (await ctx.db.query("SELECT id, amount_cents, refunded_cents, status FROM payments WHERE id=$1", [p.paymentId])).rows[0];
    if (!pay || !["captured", "partially_refunded"].includes(pay.status)) return; // already refunded / nothing to do
    const remaining = pay.amount_cents - pay.refunded_cents;
    if (remaining <= 0) return;
    await createRefund(ctx, { paymentId: pay.id, amountCents: remaining, reason: String(p.reason ?? "automatic refund"), idempotencyKey: String(p.key ?? `auto:${pay.id}`) });
  },
};

export async function claimJob(ctx: Ctx) {
  return withTx(ctx.db, async (tx) => {
    const j = (await tx.query("SELECT * FROM jobs WHERE status='queued' AND run_at <= now() ORDER BY run_at FOR UPDATE SKIP LOCKED LIMIT 1")).rows[0];
    if (!j) return null;
    await tx.query("UPDATE jobs SET status='running', locked_at=now(), attempts=attempts+1 WHERE id=$1", [j.id]);
    return { ...j, attempts: j.attempts + 1 } as { id: string; type: string; payload: Record<string, any>; attempts: number; max_attempts: number };
  });
}

export async function runOneJob(ctx: Ctx): Promise<boolean> {
  const job = await claimJob(ctx);
  if (!job) return false;
  try {
    const fn = handlers[job.type];
    if (!fn) throw new Error(`no handler for job type ${job.type}`);
    await fn(ctx, job.payload);
    await ctx.db.query("UPDATE jobs SET status='done', locked_at=NULL, last_error=NULL WHERE id=$1", [job.id]);
  } catch (e) {
    const msg = String((e as Error).message ?? e).slice(0, 500);
    if (job.attempts >= job.max_attempts) {
      await ctx.db.query("UPDATE jobs SET status='failed', locked_at=NULL, last_error=$2 WHERE id=$1", [job.id, msg]); // recorded; admin can retry
      logger.error({ jobId: job.id, type: job.type, err: msg }, "job failed permanently");
    } else {
      const backoff = 2 ** job.attempts * 5;
      await ctx.db.query("UPDATE jobs SET status='queued', locked_at=NULL, last_error=$2, run_at = now() + ($3 || ' seconds')::interval WHERE id=$1", [job.id, msg, String(backoff)]);
    }
  }
  return true;
}

/** Periodic maintenance: expire reservations, recover crashed jobs, auto-complete old deliveries. */
export async function maintenanceTick(ctx: Ctx) {
  const expired = await withTx(ctx.db, (tx) => expireStaleReservations(tx));
  // hourly catalog mirror to the recommendation service (dedupe_key makes this idempotent across workers)
  await ctx.db.query("INSERT INTO jobs(type,payload,dedupe_key) VALUES ('reco_sync','{}', 'reco_sync:' || to_char(now() AT TIME ZONE 'UTC','YYYYMMDDHH24')) ON CONFLICT (dedupe_key) DO NOTHING");
  const recovered = (await ctx.db.query("UPDATE jobs SET status='queued', locked_at=NULL WHERE status='running' AND locked_at < now() - interval '5 minutes'")).rowCount;
  const toComplete = (await ctx.db.query(
    "SELECT o.id FROM orders o WHERE o.status='delivered' AND (SELECT max(created_at) FROM order_status_history h WHERE h.order_id=o.id AND h.to_status='delivered') < now() - interval '7 days' LIMIT 100",
  )).rows;
  for (const { id } of toComplete) {
    await withTx(ctx.db, (tx) => transitionOrder(tx, id, "completed", { reason: "return window elapsed" })).catch(() => {});
  }
  return { expired: expired.length, recovered, completed: toComplete.length };
}
