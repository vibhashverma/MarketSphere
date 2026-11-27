import type { RequestHandler } from "express";
import jwt from "jsonwebtoken";
import { permissionsFor } from "@marketsphere/shared-types";
import { forbidden, unauthorized } from "../errors.js";

export function signAccess(secret: string, user: { id: string; roles: string[] }, ttlSeconds = 900) {
  return jwt.sign({ roles: user.roles }, secret, { subject: user.id, expiresIn: ttlSeconds, algorithm: "HS256" });
}

export const authenticate =
  (secret: string): RequestHandler =>
  (req, _res, next) => {
    const hdr = req.header("authorization");
    if (!hdr?.startsWith("Bearer ")) return next(unauthorized());
    try {
      const p = jwt.verify(hdr.slice(7), secret, { algorithms: ["HS256"] }) as jwt.JwtPayload;
      req.user = { id: String(p.sub), roles: Array.isArray(p.roles) ? p.roles : [] };
      next();
    } catch {
      next(unauthorized("Invalid or expired token"));
    }
  };

/** Allow if the user holds ANY of the listed permissions. */
export const requirePerm =
  (...codes: string[]): RequestHandler =>
  (req, _res, next) => {
    if (!req.user) return next(unauthorized());
    const have = permissionsFor(req.user.roles);
    next(codes.some((c) => have.has(c)) ? undefined : forbidden());
  };

export const can = (user: { roles: string[] } | undefined, code: string) => !!user && permissionsFor(user.roles).has(code);
