import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  API_PORT: z.coerce.number().default(4410),
  WEB_ORIGIN: z.string().default("http://localhost:3000"),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().optional(),
  RECOMMENDATION_URL: z.string().default("http://localhost:8410"),
  JWT_ACCESS_SECRET: z.string().min(16),
  WEBHOOK_SECRET: z.string().min(8),
  RECOMMENDATION_KEY: z.string().optional(),
  UPLOAD_DIR: z.string().default("uploads"),
  RESERVATION_TTL_MINUTES: z.coerce.number().default(15),
});
export type Env = z.infer<typeof schema>;

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    throw new Error("Invalid environment: " + parsed.error.issues.map((i) => i.path.join(".")).join(", "));
  }
  return parsed.data;
}
