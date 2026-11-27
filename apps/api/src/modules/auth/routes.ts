import { Router } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Ctx } from "../../context.js";
import { withTx, type Q } from "../../db.js";
import { conflict, unauthorized } from "../../errors.js";
import { h, parse } from "../../lib/http.js";
import { hashPassword, verifyPassword, sha256, randomToken } from "../../lib/password.js";
import { audit } from "../../lib/audit.js";
import { authenticate, signAccess } from "../../middleware/auth.js";

const REFRESH_DAYS = 14;
const DUMMY_HASH = "scrypt$16384$AAAAAAAAAAAAAAAAAAAAAA==$AAAA";
const credentials = z.object({ email: z.string().email().max(254), password: z.string().min(8).max(128) });
const registerSchema = credentials.extend({ fullName: z.string().trim().min(2).max(100) });
const refreshSchema = z.object({ refreshToken: z.string().min(20).max(200) });

export function authRoutes(ctx: Ctx) {
  const r = Router();
  const { db, env } = ctx;

  async function rolesOf(userId: string, q: Q = db): Promise<string[]> {
    const { rows } = await q.query("SELECT r.name FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=$1", [userId]);
    return rows.map((x) => x.name);
  }
  async function issue(userId: string, roles: string[], familyId: string, ua: string | undefined, q: Q = db) {
    const refresh = randomToken();
    await q.query(
      "INSERT INTO refresh_tokens(user_id,family_id,token_hash,expires_at,user_agent) VALUES ($1,$2,$3, now() + ($4 || ' days')::interval,$5)",
      [userId, familyId, sha256(refresh), String(REFRESH_DAYS), ua?.slice(0, 200) ?? null],
    );
    return { accessToken: signAccess(env.JWT_ACCESS_SECRET, { id: userId, roles }), refreshToken: refresh, expiresIn: 900 };
  }

  r.post("/register", h(async (req, res) => {
    const b = parse(registerSchema, req.body);
    const hash = await hashPassword(b.password);
    const user = await withTx(db, async (tx) => {
      const ins = await tx.query(
        "INSERT INTO users(email,password_hash,full_name) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id, email, full_name",
        [b.email, hash, b.fullName],
      );
      const u = ins.rows[0];
      if (!u) throw conflict("EMAIL_TAKEN", "An account with this email already exists");
      await tx.query("INSERT INTO user_roles(user_id, role_id) SELECT $1, id FROM roles WHERE name='customer'", [u.id]);
      await audit(tx, { actor: u.id, action: "user.register", entityType: "user", entityId: u.id, requestId: String(req.id) });
      return u;
    });
    const tokens = await issue(user.id, ["customer"], randomUUID(), req.header("user-agent"));
    res.status(201).json({ data: { user: { id: user.id, email: user.email, fullName: user.full_name, roles: ["customer"] }, ...tokens } });
  }));

  r.post("/login", h(async (req, res) => {
    const b = parse(credentials, req.body);
    const { rows } = await db.query(
      "SELECT id,email,full_name,password_hash,is_active FROM users WHERE lower(email)=lower($1) AND deleted_at IS NULL",
      [b.email],
    );
    const u = rows[0];
    const ok = await verifyPassword(b.password, u ? u.password_hash : DUMMY_HASH); // constant-ish timing
    if (!u || !ok || !u.is_active) throw unauthorized("Invalid email or password");
    const roles = await rolesOf(u.id);
    const tokens = await issue(u.id, roles, randomUUID(), req.header("user-agent"));
    await audit(db, { actor: u.id, action: "user.login", entityType: "user", entityId: u.id, requestId: String(req.id) });
    res.json({ data: { user: { id: u.id, email: u.email, fullName: u.full_name, roles }, ...tokens } });
  }));

  // Rotation with reuse detection: a used token presented again revokes the whole family.
  r.post("/refresh", h(async (req, res) => {
    const { refreshToken } = parse(refreshSchema, req.body);
    const hash = sha256(refreshToken);
    const result = await withTx(db, async (tx) => {
      const { rows } = await tx.query("SELECT * FROM refresh_tokens WHERE token_hash=$1 FOR UPDATE", [hash]);
      const t = rows[0];
      if (!t) return { fail: true as const };
      if (t.used_at || t.revoked_at) {
        await tx.query("UPDATE refresh_tokens SET revoked_at=now() WHERE family_id=$1 AND revoked_at IS NULL", [t.family_id]);
        await audit(tx, { actor: t.user_id, action: "auth.refresh_reuse_detected", entityType: "user", entityId: t.user_id, requestId: String(req.id) });
        return { fail: true as const }; // commit the revocation, then reject
      }
      if (new Date(t.expires_at) < new Date()) return { fail: true as const };
      const active = await tx.query("SELECT is_active FROM users WHERE id=$1 AND deleted_at IS NULL", [t.user_id]);
      if (!active.rows[0]?.is_active) return { fail: true as const };
      await tx.query("UPDATE refresh_tokens SET used_at=now() WHERE id=$1", [t.id]);
      const roles = await rolesOf(t.user_id, tx);
      return { fail: false as const, tokens: await issue(t.user_id, roles, t.family_id, req.header("user-agent"), tx) };
    });
    if (result.fail) throw unauthorized("Invalid or expired refresh token");
    res.json({ data: result.tokens });
  }));

  r.post("/logout", h(async (req, res) => {
    const { refreshToken } = parse(refreshSchema, req.body);
    await db.query(
      "UPDATE refresh_tokens SET revoked_at=now() WHERE family_id=(SELECT family_id FROM refresh_tokens WHERE token_hash=$1) AND revoked_at IS NULL",
      [sha256(refreshToken)],
    );
    res.status(204).end();
  }));

  r.post("/logout-all", authenticate(env.JWT_ACCESS_SECRET), h(async (req, res) => {
    await db.query("UPDATE refresh_tokens SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL", [req.user!.id]);
    res.status(204).end();
  }));

  r.get("/me", authenticate(env.JWT_ACCESS_SECRET), h(async (req, res) => {
    const { rows } = await db.query("SELECT id,email,full_name FROM users WHERE id=$1 AND deleted_at IS NULL", [req.user!.id]);
    if (!rows[0]) throw unauthorized();
    res.json({ data: { id: rows[0].id, email: rows[0].email, fullName: rows[0].full_name, roles: await rolesOf(rows[0].id) } });
  }));
  return r;
}
