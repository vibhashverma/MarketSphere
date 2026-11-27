export const ROLES = ["customer", "seller", "warehouse", "support", "admin"] as const;
export type Role = (typeof ROLES)[number];

export interface ApiError {
  error: { code: string; message: string; details?: unknown; requestId: string };
}
export interface ApiList<T> {
  data: T[];
  meta: { page: number; pageSize: number; total: number };
}
