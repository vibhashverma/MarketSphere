export const ROLES = ["customer", "seller", "warehouse", "support", "admin"] as const;
export type Role = (typeof ROLES)[number];

export interface ApiError {
  error: { code: string; message: string; details?: unknown; requestId: string };
}
export interface ApiList<T> {
  data: T[];
  meta: { page: number; pageSize: number; total: number };
}

/** Role → permission matrix (source of truth; seeded into DB for visibility). */
export const ROLE_PERMISSIONS: Record<Role, readonly string[]> = {
  customer: ["cart:use", "checkout:create", "orders:view_own", "returns:create", "reviews:create", "disputes:create", "sellers:apply", "notifications:own"],
  seller: [
    "catalog:manage_own", "inventory:view_own", "inventory:adjust_own", "orders:view_seller", "orders:fulfill_own",
    "returns:manage_seller", "discounts:manage_own", "settlements:view_own", "disputes:respond", "reports:view_own", "notifications:own",
  ],
  warehouse: ["inventory:view_all", "inventory:adjust_all", "orders:view_warehouse", "orders:fulfill_warehouse", "returns:receive", "notifications:own"],
  support: ["support:lookup", "orders:view_all", "returns:manage_all", "refunds:issue", "disputes:manage", "reviews:moderate", "notifications:own"],
  admin: [
    "catalog:manage_all", "inventory:view_all", "inventory:adjust_all", "orders:view_all", "returns:manage_all", "refunds:issue",
    "reviews:moderate", "discounts:manage_all", "sellers:approve", "settlements:manage", "disputes:manage", "users:manage",
    "audit:view", "reports:view_all", "jobs:manage", "notifications:own",
  ],
};
export type Permission = string;
export function permissionsFor(roles: readonly string[]): Set<string> {
  const s = new Set<string>();
  for (const r of roles) for (const p of ROLE_PERMISSIONS[r as Role] ?? []) s.add(p);
  return s;
}
