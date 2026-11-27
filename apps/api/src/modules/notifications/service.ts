import type { Q } from "../../db.js";
import type { Ctx } from "../../context.js";

/** In-app notification + (sandbox) email job, written in the caller's transaction (outbox pattern). */
export async function notify(q: Q, userId: string, kind: string, title: string, body = "", _ctx?: Ctx) {
  await q.query("INSERT INTO notifications(user_id,kind,title,body) VALUES ($1,$2,$3,$4)", [userId, kind, title, body]);
  await q.query("INSERT INTO jobs(type,payload) VALUES ('send_email',$1)", [JSON.stringify({ userId, subject: title, body })]);
}
