import type { Request, Response, NextFunction, RequestHandler } from "express";
import { z, type ZodTypeAny } from "zod";
import { badRequest } from "../errors.js";

/** Wrap async handlers so rejections reach the error middleware (Express 4). */
export const h =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    fn(req, res, next).catch(next);
  };

export function parse<S extends ZodTypeAny>(schema: S, data: unknown): z.infer<S> {
  const r = schema.safeParse(data);
  if (!r.success) {
    throw badRequest("Validation failed", r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
  }
  return r.data;
}

export const idParam = z.string().uuid();
export function uuidParam(req: Request, name: string): string {
  return parse(idParam, req.params[name]);
}

export function paging(q: unknown) {
  const p = parse(z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(20) }), q);
  return { ...p, limit: p.pageSize, offset: (p.page - 1) * p.pageSize };
}
export const list = <T>(data: T[], total: number, p: { page: number; pageSize: number }) => ({
  data,
  meta: { page: p.page, pageSize: p.pageSize, total },
});
