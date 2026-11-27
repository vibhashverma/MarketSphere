import { z } from "zod";

export const moneyCents = z.number().int().nonnegative();
export const uuid = z.string().uuid();
export const pagination = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export const healthResponse = z.object({ status: z.enum(["ok", "degraded"]), service: z.string() });
