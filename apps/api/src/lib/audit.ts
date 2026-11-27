import type { Q } from "../db.js";

export async function audit(
  q: Q,
  a: { actor?: string | null; action: string; entityType: string; entityId?: string | null; metadata?: object; requestId?: string },
) {
  await q.query(
    "INSERT INTO audit_logs(actor_user_id, action, entity_type, entity_id, metadata, request_id) VALUES ($1,$2,$3,$4,$5,$6)",
    [a.actor ?? null, a.action, a.entityType, a.entityId ?? null, JSON.stringify(a.metadata ?? {}), a.requestId ?? null],
  );
}
