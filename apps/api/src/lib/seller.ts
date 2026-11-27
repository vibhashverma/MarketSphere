import type { Q } from "../db.js";
import { forbidden } from "../errors.js";

export async function sellerIdFor(q: Q, userId: string, opts: { requireActive?: boolean } = {}): Promise<string> {
  const s = (await q.query("SELECT id, status FROM sellers WHERE owner_user_id=$1 AND deleted_at IS NULL", [userId])).rows[0];
  if (!s) throw forbidden("No seller account");
  if (opts.requireActive !== false && s.status !== "active") throw forbidden(`Seller account is ${s.status}`);
  return s.id;
}
