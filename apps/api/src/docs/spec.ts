/**
 * OpenAPI 3.0 spec built from a compact endpoint table. A test (tests/docs.test.ts) walks the live Express
 * router and fails if any registered route is missing here (or documented but not implemented) => docs cannot drift.
 */
type Method = "get" | "post" | "patch" | "delete";
interface Ep {
  method: Method; path: string; tag: string; summary: string;
  auth: "public" | "bearer" | "signature";
  roles?: string;
  query?: string[];
  body?: unknown;
  multipart?: boolean;
  res?: unknown;
  status?: number;
  headers?: string[];
  errors?: number[];
}

const PAGE = ["page", "pageSize"];
const ID = "11111111-1111-4111-8111-111111111111";
const money = 4500;
const order = { id: ID, order_number: "MS-261128-AB12CD", status: "pending_payment", subtotal_cents: 4000, discount_cents: 0, shipping_cents: 500, total_cents: money, payment: { id: ID, provider: "sandbox-pay", provider_payment_id: "pay_sbx_0123abcd", status: "initiated", amount_cents: money } };
const list = (row: unknown) => ({ data: [row], meta: { page: 1, pageSize: 20, total: 1 } });
const address = { name: "Cora Customer", line1: "1 Test Street", city: "Testville", postalCode: "12345", country: "US" };
const tokens = { accessToken: "<jwt>", refreshToken: "<opaque>", expiresIn: 900 };

export const endpoints: Ep[] = [
  // ---- Auth ----
  { method: "post", path: "/auth/register", tag: "Auth", summary: "Create a customer account", auth: "public", body: { email: "cora@example.com", password: "S3cure-pass!", fullName: "Cora Customer" }, res: { data: { user: { id: ID, email: "cora@example.com", fullName: "Cora Customer", roles: ["customer"] }, ...tokens } }, status: 201, errors: [400, 409, 429] },
  { method: "post", path: "/auth/login", tag: "Auth", summary: "Sign in; returns a 15-minute access JWT and a rotating refresh token", auth: "public", body: { email: "customer@marketsphere.test", password: "Passw0rd!demo" }, res: { data: { user: { id: ID, email: "customer@marketsphere.test", fullName: "Cora Customer", roles: ["customer"] }, ...tokens } }, errors: [400, 401, 429] },
  { method: "post", path: "/auth/refresh", tag: "Auth", summary: "Rotate refresh token (reuse of a used token revokes the whole session family)", auth: "public", body: { refreshToken: "<opaque>" }, res: { data: tokens }, errors: [401, 429] },
  { method: "post", path: "/auth/logout", tag: "Auth", summary: "Revoke the session identified by the refresh token", auth: "public", body: { refreshToken: "<opaque>" }, status: 204 },
  { method: "post", path: "/auth/logout-all", tag: "Auth", summary: "Revoke every session of the current user", auth: "bearer", status: 204, errors: [401] },
  { method: "get", path: "/auth/me", tag: "Auth", summary: "Current user and roles", auth: "bearer", res: { data: { id: ID, email: "cora@example.com", fullName: "Cora Customer", roles: ["customer"] } }, errors: [401] },

  // ---- Catalog ----
  { method: "get", path: "/categories", tag: "Catalog", summary: "List categories", auth: "public", res: { data: [{ id: ID, parent_id: null, name: "Home", slug: "home" }] } },
  { method: "get", path: "/products", tag: "Catalog", summary: "Search / filter / sort / paginate active products", auth: "public", query: ["q", "category (slug)", "seller (store slug)", "minPrice (cents)", "maxPrice (cents)", "inStock (true|false)", "sort (newest|price_asc|price_desc|rating)", ...PAGE], res: list({ id: ID, title: "Desk Lamp", store_name: "Cozy Living", min_price: 3499, max_price: 4999, in_stock: true, rating_avg: "4.50", rating_count: 2, image_url: null }), errors: [400] },
  { method: "get", path: "/products/{id}", tag: "Catalog", summary: "Product detail with variants and live availability", auth: "public", res: { data: { id: ID, title: "Desk Lamp", description: "…", variants: [{ id: ID, sku: "COZY-3-STA", name: "Standard", price_cents: 3499, available: 100 }], images: [] } }, errors: [400, 404] },
  { method: "get", path: "/media/{key}", tag: "Catalog", summary: "Serve an uploaded product image (nosniff, validated key)", auth: "public", errors: [404] },
  { method: "get", path: "/products/{id}/related", tag: "Discovery", summary: "Related products (recommendation service, falls back to local top-rated)", auth: "public", res: { data: [{ id: ID, title: "Mug", reason: "Often viewed or bought together with 'Desk Lamp'", strategy: "co_occurrence" }], meta: { source: "recommendation-service" } } },
  { method: "get", path: "/recommendations", tag: "Discovery", summary: "Personalised (if authenticated) or cold-start recommendations with explanations", auth: "public", query: ["limit (1-24)"], res: { data: [{ id: ID, title: "Mug", reason: "No history yet for this customer — showing the most popular items", strategy: "cold_start_popular" }], meta: { source: "recommendation-service", strategy: "cold_start_popular" } }, errors: [400] },
  { method: "get", path: "/stores/{slug}", tag: "Sellers", summary: "Public store profile", auth: "public", res: { data: { store_name: "Cozy Living", slug: "cozy-living", description: "…" } }, errors: [404] },
  { method: "get", path: "/products/{id}/reviews", tag: "Reviews", summary: "Published reviews", auth: "public", query: PAGE, res: list({ id: ID, rating: 5, body: "Great", author: "Cora", created_at: "2026-11-28T00:00:00Z" }) },
  { method: "post", path: "/products/{id}/reviews", tag: "Reviews", summary: "Post a review (verified buyer, delivered item, one per item)", auth: "bearer", roles: "customer", body: { orderItemId: ID, rating: 5, body: "Great lamp" }, status: 201, res: { data: { id: ID, rating: 5, body: "Great lamp" } }, errors: [400, 404, 409, 422] },

  // ---- Seller catalog ----
  { method: "get", path: "/seller/products", tag: "Seller catalog", summary: "Own products (admin: all)", auth: "bearer", roles: "seller, admin", query: PAGE, res: list({ id: ID, title: "Desk Lamp", status: "active", variant_count: 2 }), errors: [401, 403] },
  { method: "post", path: "/seller/products", tag: "Seller catalog", summary: "Create a product", auth: "bearer", roles: "seller (active)", body: { title: "Great Lamp", description: "…", categoryId: ID, status: "draft" }, status: 201, res: { data: { id: ID, title: "Great Lamp", status: "draft" } }, errors: [400, 401, 403] },
  { method: "get", path: "/seller/products/{id}", tag: "Seller catalog", summary: "Own product with variants and images (404 for other sellers' products)", auth: "bearer", roles: "seller, admin", res: { data: { id: ID, title: "Great Lamp", variants: [], images: [] } }, errors: [403, 404] },
  { method: "patch", path: "/seller/products/{id}", tag: "Seller catalog", summary: "Update a product", auth: "bearer", roles: "seller (owner), admin", body: { title: "New title", status: "active" }, res: { data: { id: ID, title: "New title", status: "active" } }, errors: [400, 403, 404] },
  { method: "delete", path: "/seller/products/{id}", tag: "Seller catalog", summary: "Soft-delete a product (order history preserved)", auth: "bearer", roles: "seller (owner), admin", status: 204, errors: [403, 404] },
  { method: "post", path: "/seller/products/{id}/variants", tag: "Seller catalog", summary: "Add a variant / SKU", auth: "bearer", roles: "seller (owner), admin", body: { sku: "LAMP-STD", name: "Standard", attributes: { color: "black" }, priceCents: 3499 }, status: 201, res: { data: { id: ID, sku: "LAMP-STD", name: "Standard", price_cents: 3499 } }, errors: [400, 404, 409] },
  { method: "patch", path: "/seller/variants/{id}", tag: "Seller catalog", summary: "Update variant price / name / active flag", auth: "bearer", roles: "seller (owner), admin", body: { priceCents: 3999 }, res: { data: { id: ID, sku: "LAMP-STD", price_cents: 3999, is_active: true } }, errors: [400, 404] },
  { method: "delete", path: "/seller/variants/{id}", tag: "Seller catalog", summary: "Soft-delete a variant", auth: "bearer", roles: "seller (owner), admin", status: 204, errors: [404] },
  { method: "post", path: "/seller/products/{id}/images", tag: "Seller catalog", summary: "Upload an image (multipart field `file`; JPEG/PNG/WebP, ≤ 2 MB; content sniffed)", auth: "bearer", roles: "seller (owner), admin", multipart: true, status: 201, res: { data: { id: ID, url: "/api/v1/media/products/<id>/<uuid>.png" } }, errors: [400, 404, 413, 422] },

  // ---- Seller onboarding ----
  { method: "post", path: "/sellers/applications", tag: "Sellers", summary: "Apply to become a seller", auth: "bearer", roles: "customer", body: { businessName: "Biz Inc", storeName: "My Shop", slug: "my-shop", description: "…", taxIdLast4: "1234" }, status: 201, res: { data: { sellerId: ID, applicationId: ID, status: "submitted" } }, errors: [400, 409] },
  { method: "get", path: "/sellers/me", tag: "Sellers", summary: "Own seller account / application status", auth: "bearer", res: { data: { id: ID, status: "active", commission_bps: 1000, store_name: "My Shop", slug: "my-shop" } }, errors: [404] },
  { method: "patch", path: "/sellers/me", tag: "Sellers", summary: "Update store profile", auth: "bearer", roles: "seller", body: { storeName: "My Shop", description: "Updated" }, res: { data: { store_name: "My Shop" } } },
  { method: "get", path: "/admin/seller-applications", tag: "Sellers", summary: "Review queue", auth: "bearer", roles: "admin", query: ["status", ...PAGE], res: list({ id: ID, status: "submitted", business_name: "Biz Inc", store_name: "My Shop", email: "x@y.z" }), errors: [403] },
  { method: "post", path: "/admin/seller-applications/{id}/approve", tag: "Sellers", summary: "Approve (grants seller role)", auth: "bearer", roles: "admin", body: { notes: "OK" }, res: { data: { id: ID, status: "approved" } }, errors: [403, 404, 409] },
  { method: "post", path: "/admin/seller-applications/{id}/reject", tag: "Sellers", summary: "Reject", auth: "bearer", roles: "admin", body: { notes: "Incomplete" }, res: { data: { id: ID, status: "rejected" } }, errors: [403, 404, 409] },
  { method: "get", path: "/admin/sellers", tag: "Sellers", summary: "All sellers", auth: "bearer", roles: "admin", query: PAGE, res: list({ id: ID, status: "active", commission_bps: 1000, store_name: "My Shop" }) },
  { method: "post", path: "/admin/sellers/{id}/suspend", tag: "Sellers", summary: "Suspend a seller (hidden from storefront, cannot sell)", auth: "bearer", roles: "admin", res: { data: { id: ID, status: "suspended" } }, errors: [409] },
  { method: "post", path: "/admin/sellers/{id}/reactivate", tag: "Sellers", summary: "Reactivate a suspended seller", auth: "bearer", roles: "admin", res: { data: { id: ID, status: "active" } }, errors: [409] },
  { method: "patch", path: "/admin/sellers/{id}/commission", tag: "Sellers", summary: "Set commission rate (basis points, 0-5000)", auth: "bearer", roles: "admin", body: { bps: 1200 }, res: { data: { id: ID, commission_bps: 1200 } }, errors: [400, 404] },

  // ---- Inventory ----
  { method: "get", path: "/warehouses", tag: "Inventory", summary: "Warehouses", auth: "bearer", roles: "seller, warehouse, admin", res: { data: [{ id: ID, name: "Main Warehouse", code: "WH-MAIN", is_active: true }] } },
  { method: "get", path: "/inventory", tag: "Inventory", summary: "Stock levels (seller: own variants only)", auth: "bearer", roles: "seller, warehouse, admin", query: ["lowStock (max available)", ...PAGE], res: list({ variant_id: ID, warehouse: "WH-MAIN", sku: "LAMP-STD", on_hand: 50, reserved: 2, available: 48 }) },
  { method: "post", path: "/inventory/adjustments", tag: "Inventory", summary: "Receive or correct stock (idempotent; cannot drop below reserved)", auth: "bearer", roles: "seller (own), warehouse, admin", headers: ["Idempotency-Key"], body: { variantId: ID, warehouseId: ID, delta: 25, reason: "supplier delivery", kind: "receipt" }, status: 201, res: { data: { on_hand: 75, reserved: 2, available: 73 }, meta: { replayed: false } }, errors: [400, 404, 422] },
  { method: "post", path: "/inventory/transfers", tag: "Inventory", summary: "Move stock between warehouses (atomic, idempotent)", auth: "bearer", roles: "warehouse, admin", headers: ["Idempotency-Key"], body: { variantId: ID, fromWarehouseId: ID, toWarehouseId: ID, quantity: 5 }, status: 201, res: { data: { ok: true }, meta: { replayed: false } }, errors: [400, 422] },
  { method: "get", path: "/inventory/ledger", tag: "Inventory", summary: "Append-only stock movement ledger", auth: "bearer", roles: "seller (own), warehouse, admin", query: ["variantId", ...PAGE], res: list({ id: 1, sku: "LAMP-STD", movement: "reserve", qty: 1, ref_type: "order", created_at: "2026-11-28T00:00:00Z" }) },
  { method: "get", path: "/inventory/reservations", tag: "Inventory", summary: "Active stock reservations", auth: "bearer", roles: "warehouse, admin", query: PAGE, res: list({ id: ID, order_number: "MS-…", sku: "LAMP-STD", quantity: 1, status: "active", expires_at: "2026-11-28T00:15:00Z" }) },

  // ---- Cart ----
  { method: "get", path: "/cart", tag: "Cart", summary: "Active cart with server-side prices and availability", auth: "bearer", roles: "customer", res: { data: { id: ID, items: [{ id: ID, title: "Desk Lamp", quantity: 1, price_cents: 3499, lineCents: 3499, available: 48, purchasable: true }], subtotalCents: 3499, discountCode: null, discountCents: 0, totalCents: 3499 } } },
  { method: "delete", path: "/cart", tag: "Cart", summary: "Empty the cart", auth: "bearer", roles: "customer", res: { data: { items: [], subtotalCents: 0 } } },
  { method: "post", path: "/cart/items", tag: "Cart", summary: "Add an item (quantities merge; client prices are ignored)", auth: "bearer", roles: "customer", body: { variantId: ID, quantity: 1 }, status: 201, res: { data: { items: [], subtotalCents: 3499 } }, errors: [400, 404] },
  { method: "patch", path: "/cart/items/{id}", tag: "Cart", summary: "Change quantity", auth: "bearer", roles: "customer", body: { quantity: 2 }, res: { data: { subtotalCents: 6998 } }, errors: [400, 404] },
  { method: "delete", path: "/cart/items/{id}", tag: "Cart", summary: "Remove an item", auth: "bearer", roles: "customer", res: { data: { items: [] } }, errors: [404] },
  { method: "post", path: "/cart/discount", tag: "Cart", summary: "Apply a discount code (validated; redeemed atomically at checkout)", auth: "bearer", roles: "customer", body: { code: "WELCOME10" }, res: { data: { discountCode: "WELCOME10", discountCents: 350 } }, errors: [422] },
  { method: "delete", path: "/cart/discount", tag: "Cart", summary: "Remove the discount code", auth: "bearer", roles: "customer", res: { data: { discountCode: null } } },
  { method: "get", path: "/cart/quote", tag: "Cart", summary: "Price quote from the Python pricing service (falls back to local calculator; `meta.source` says which)", auth: "bearer", roles: "customer", res: { data: { subtotal_cents: 3499, discount_cents: 0, shipping_cents: 500, total_cents: 3999 }, meta: { source: "pricing-service" } } },

  // ---- Checkout / orders ----
  { method: "post", path: "/checkout", tag: "Checkout", summary: "Create an order from the cart: reserves stock all-or-nothing, redeems discount, creates a payment intent. Idempotent per Idempotency-Key.", auth: "bearer", roles: "customer", headers: ["Idempotency-Key"], body: { shippingAddress: address }, status: 201, res: { data: order, meta: { replayed: false } }, errors: [400, 401, 409, 422] },
  { method: "get", path: "/orders", tag: "Orders", summary: "My orders", auth: "bearer", roles: "customer", query: ["status", ...PAGE], res: list(order) },
  { method: "get", path: "/orders/{id}", tag: "Orders", summary: "Order detail (owner, staff; sellers see only their lines; others get 404)", auth: "bearer", res: { data: { ...order, items: [], history: [], shipments: [] } }, errors: [400, 404] },
  { method: "get", path: "/orders/{id}/tracking", tag: "Shipping", summary: "Shipments and tracking events", auth: "bearer", res: { data: [{ id: ID, carrier: "SANDBOX-EXPRESS", tracking_number: "SBX0000000001", status: "in_transit", events: [] }] }, errors: [404] },
  { method: "post", path: "/orders/{id}/cancel", tag: "Orders", summary: "Cancel (pending → release stock; paid & unshipped → restock + full refund)", auth: "bearer", roles: "customer (owner), staff", res: { data: { ...order, status: "cancelled" } }, errors: [404, 409] },
  { method: "post", path: "/orders/{id}/items/{itemId}/pack", tag: "Fulfillment", summary: "Mark a line packed", auth: "bearer", roles: "seller (own lines), warehouse", res: { data: { id: ID, fulfillmentStatus: "packed" } }, errors: [404, 409] },
  { method: "post", path: "/orders/{id}/shipments", tag: "Shipping", summary: "Create a shipment (partial fulfillment supported; sandbox carrier label)", auth: "bearer", roles: "seller (own lines), warehouse", headers: ["Idempotency-Key (optional)"], body: { items: [{ orderItemId: ID, quantity: 1 }] }, status: 201, res: { data: { id: ID, carrier: "SANDBOX-EXPRESS", tracking_number: "SBX0000000001" } }, errors: [400, 404, 409, 422] },
  { method: "get", path: "/seller/orders", tag: "Orders", summary: "Orders containing my items (my lines only)", auth: "bearer", roles: "seller", query: PAGE, res: list({ id: ID, order_number: "MS-…", status: "paid", items: [] }) },
  { method: "get", path: "/admin/orders", tag: "Orders", summary: "All orders (support lookups are audited)", auth: "bearer", roles: "support, warehouse, admin", query: ["status", "q (order number)", ...PAGE], res: list({ id: ID, order_number: "MS-…", status: "paid", total_cents: 4500, customer_email: "cora@example.com" }) },

  // ---- Payments / webhooks ----
  { method: "post", path: "/payments/{id}/confirm", tag: "Payments", summary: "SANDBOX ONLY (disabled in production): simulate the provider outcome through the same idempotent processor as the webhook", auth: "bearer", roles: "customer (owner)", body: { outcome: "succeeded" }, res: { data: { result: "processed", orderStatus: "paid" } }, errors: [404] },
  { method: "post", path: "/webhooks/payment", tag: "Webhooks", summary: "Payment provider webhook. HMAC-SHA256 `X-Signature: t=<unix>,v1=<hex>` over `${t}.${rawBody}`, 5-minute tolerance. Deduplicated on (provider, event id).", auth: "signature", headers: ["X-Signature"], body: { id: "evt_123", type: "payment.succeeded", data: { paymentId: "pay_sbx_0123abcd", amountCents: 4500 } }, res: { received: true, result: "processed" }, errors: [400, 401] },
  { method: "post", path: "/webhooks/shipping", tag: "Webhooks", summary: "Carrier callback; out-of-order statuses are recorded but never move a shipment backwards. Deduplicated.", auth: "signature", headers: ["X-Signature"], body: { id: "shp_evt_1", type: "shipment.status", data: { carrier: "SANDBOX-EXPRESS", trackingNumber: "SBX0000000001", status: "delivered" } }, res: { received: true, result: "processed" }, errors: [400, 401] },
  { method: "post", path: "/refunds", tag: "Refunds", summary: "Issue a refund. Idempotent per (payment, Idempotency-Key); cannot exceed the refundable amount; provider failure rolls back and can be retried.", auth: "bearer", roles: "support, admin", headers: ["Idempotency-Key"], body: { paymentId: ID, amountCents: 1000, reason: "goodwill" }, status: 201, res: { data: { id: ID, amount_cents: 1000, status: "completed", replayed: false } }, errors: [400, 404, 409, 422] },

  // ---- Returns ----
  { method: "post", path: "/returns", tag: "Returns", summary: "Request a return of delivered items", auth: "bearer", roles: "customer (owner)", body: { orderId: ID, reason: "defective", items: [{ orderItemId: ID, quantity: 1 }] }, status: 201, res: { data: { id: ID, status: "requested" } }, errors: [404, 409, 422] },
  { method: "get", path: "/returns", tag: "Returns", summary: "Returns visible to me (customer own / seller own items / staff)", auth: "bearer", query: ["status", ...PAGE], res: list({ id: ID, status: "requested", reason: "defective", order_number: "MS-…" }) },
  { method: "get", path: "/returns/{id}", tag: "Returns", summary: "Return detail", auth: "bearer", res: { data: { id: ID, status: "requested", items: [] } }, errors: [404] },
  { method: "post", path: "/returns/{id}/approve", tag: "Returns", summary: "Approve (seller of the items, support, admin)", auth: "bearer", roles: "seller (owner of all items), support, admin", res: { data: { id: ID, status: "approved" } }, errors: [404, 409] },
  { method: "post", path: "/returns/{id}/reject", tag: "Returns", summary: "Reject", auth: "bearer", roles: "seller (owner of all items), support, admin", res: { data: { id: ID, status: "rejected" } }, errors: [404, 409] },
  { method: "post", path: "/returns/{id}/receive", tag: "Returns", summary: "Goods received → restock → refund (items value minus proportional discount; shipping non-refundable). Safe to retry.", auth: "bearer", roles: "warehouse, admin", res: { data: { id: ID, status: "refunded", refundCents: 3000, replayed: false } }, errors: [404, 409] },

  // ---- Settlements / commissions ----
  { method: "get", path: "/seller/settlements", tag: "Settlements", summary: "My settlements + accrued commission summary", auth: "bearer", roles: "seller", query: PAGE, res: { ...list({ id: ID, period_start: "2026-11-01", period_end: "2026-11-30", gross_cents: 6000, commission_cents: 600, net_cents: 5400, status: "draft" }), summary: { accruedGrossCents: 6000, accruedCommissionCents: 600, accruedNetCents: 5400 } } },
  { method: "get", path: "/admin/settlements", tag: "Settlements", summary: "All settlements", auth: "bearer", roles: "admin", query: PAGE, res: list({ id: ID, store_name: "Cozy Living", net_cents: 5400, status: "draft" }) },
  { method: "post", path: "/admin/settlements/run", tag: "Settlements", summary: "Create draft settlements for a period (re-running a period is a no-op)", auth: "bearer", roles: "admin", body: { periodStart: "2026-11-01", periodEnd: "2026-11-30" }, status: 201, res: { data: { created: [ID] } }, errors: [400, 403] },
  { method: "post", path: "/admin/settlements/{id}/approve", tag: "Settlements", summary: "draft → approved", auth: "bearer", roles: "admin", res: { data: { id: ID, status: "approved" } }, errors: [404, 409] },
  { method: "post", path: "/admin/settlements/{id}/pay", tag: "Settlements", summary: "approved → paid", auth: "bearer", roles: "admin", res: { data: { id: ID, status: "paid" } }, errors: [404, 409] },

  // ---- Disputes / support / discounts / notifications ----
  { method: "post", path: "/disputes", tag: "Disputes", summary: "Open a dispute on my order", auth: "bearer", roles: "customer (owner)", body: { orderId: ID, subject: "Item not as described", message: "Details…" }, status: 201, res: { data: { id: ID, status: "open" } }, errors: [404] },
  { method: "get", path: "/disputes", tag: "Disputes", summary: "Disputes visible to me", auth: "bearer", query: ["status", ...PAGE], res: list({ id: ID, status: "open", subject: "…", order_number: "MS-…" }) },
  { method: "get", path: "/disputes/{id}", tag: "Disputes", summary: "Dispute with messages (parties and staff only)", auth: "bearer", res: { data: { id: ID, status: "open", messages: [] } }, errors: [404] },
  { method: "post", path: "/disputes/{id}/messages", tag: "Disputes", summary: "Reply to a dispute", auth: "bearer", body: { body: "Please send photos" }, status: 201, res: { data: { ok: true } }, errors: [404, 409] },
  { method: "post", path: "/disputes/{id}/resolve", tag: "Disputes", summary: "Resolve (support/admin)", auth: "bearer", roles: "support, admin", body: { outcome: "customer", note: "Refund approved" }, res: { data: { id: ID, status: "resolved_customer" } }, errors: [403, 409] },
  { method: "get", path: "/support/customers", tag: "Support", summary: "Customer lookup (audited)", auth: "bearer", roles: "support", query: ["q (≥3 chars)"], res: { data: [{ id: ID, email: "cora@example.com", full_name: "Cora Customer", order_count: 3 }] }, errors: [403] },
  { method: "get", path: "/discounts", tag: "Discounts", summary: "Discount codes (seller: own)", auth: "bearer", roles: "seller, admin", res: { data: [{ id: ID, code: "WELCOME10", kind: "percent", value: 10 }] } },
  { method: "post", path: "/discounts", tag: "Discounts", summary: "Create a code (sellers: scoped to own items; admin: marketplace-wide)", auth: "bearer", roles: "seller, admin", body: { code: "SAVE20", kind: "percent", value: 20, maxRedemptions: 100, perCustomerLimit: 1 }, status: 201, res: { data: { id: ID, code: "SAVE20" } }, errors: [400, 409] },
  { method: "patch", path: "/discounts/{id}", tag: "Discounts", summary: "Enable / disable", auth: "bearer", roles: "seller (own), admin", body: { isActive: false }, res: { data: { id: ID, is_active: false } }, errors: [404] },
  { method: "get", path: "/notifications", tag: "Notifications", summary: "My notifications", auth: "bearer", query: PAGE, res: { ...list({ id: ID, kind: "order.paid", title: "Payment received", read_at: null }), unread: 1 } },
  { method: "post", path: "/notifications/read-all", tag: "Notifications", summary: "Mark all read", auth: "bearer", status: 204 },
  { method: "post", path: "/notifications/{id}/read", tag: "Notifications", summary: "Mark one read", auth: "bearer", status: 204, errors: [404] },

  // ---- Admin ----
  { method: "get", path: "/admin/users", tag: "Admin", summary: "List users", auth: "bearer", roles: "admin", query: ["q", ...PAGE], res: list({ id: ID, email: "x@y.z", roles: ["customer"], is_active: true }) },
  { method: "patch", path: "/admin/users/{id}", tag: "Admin", summary: "Change roles / deactivate (revokes sessions; cannot lock yourself out)", auth: "bearer", roles: "admin", body: { roles: ["customer", "support"], isActive: true }, res: { data: { id: ID } }, errors: [400, 404, 409] },
  { method: "post", path: "/admin/reviews/{id}/hide", tag: "Reviews", summary: "Moderate a review", auth: "bearer", roles: "support, admin", status: 204, errors: [404] },
  { method: "get", path: "/admin/audit-logs", tag: "Admin", summary: "Audit trail", auth: "bearer", roles: "admin", query: ["action (prefix)", "entityType", ...PAGE], res: list({ id: 1, action: "refund.completed", entity_type: "refund", actor: "support@…", request_id: "…" }) },
  { method: "get", path: "/admin/reports/overview", tag: "Reports", summary: "Marketplace KPIs, daily GMV, orders by status, top sellers", auth: "bearer", roles: "admin", res: { data: { kpi: { gmv_30d_cents: 0, orders_30d: 0 }, ordersByStatus: [], daily: [], topSellers: [] } } },
  { method: "get", path: "/seller/reports/summary", tag: "Reports", summary: "Seller sales summary", auth: "bearer", roles: "seller", res: { data: { gross_cents: 6000, orders: 2, units: 3, lowStockRows: 0 } } },
  { method: "get", path: "/admin/jobs", tag: "Admin", summary: "Background jobs by status (default failed)", auth: "bearer", roles: "admin", query: ["status", ...PAGE], res: list({ id: ID, type: "send_email", status: "failed", attempts: 5, last_error: "…" }) },
  { method: "post", path: "/admin/jobs/{id}/retry", tag: "Admin", summary: "Re-queue a failed job (controlled recovery)", auth: "bearer", roles: "admin", res: { data: { id: ID, status: "queued" } }, errors: [409] },
  { method: "get", path: "/admin/system/health", tag: "Admin", summary: "DB latency, job and webhook counters", auth: "bearer", roles: "admin", res: { data: { db: { ok: true, latencyMs: 2 }, jobs: [], webhooks: [] } } },
  { method: "post", path: "/admin/recommendations/sync", tag: "Admin", summary: "Push the active catalog to the recommendation service", auth: "bearer", roles: "admin", res: { data: { products: 46 } }, errors: [400] },
];

const errorMsg: Record<number, string> = { 400: "Validation failed / malformed request", 401: "Missing, invalid or expired credentials / signature", 403: "Authenticated but not permitted", 404: "Not found (also used to avoid revealing other users' resources)", 409: "Conflict with current state (duplicate, invalid transition, out of stock, …)", 413: "Payload too large", 422: "Business rule violation", 429: "Rate limited" };
const errBody = (code: string, message: string) => ({ error: { code, message, requestId: "7c2f…" } });

export function buildSpec(baseUrl = "http://localhost:4410") {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const e of endpoints) {
    const params = [...e.path.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1], in: "path", required: true, schema: { type: "string", format: m[1] === "key" || m[1] === "slug" ? undefined : "uuid" } }));
    const query = (e.query ?? []).map((q) => ({ name: q.split(" ")[0], in: "query", required: false, description: q, schema: { type: "string" } }));
    const headers = (e.headers ?? []).map((h) => ({ name: h.split(" ")[0], in: "header", required: !h.includes("optional"), description: h, schema: { type: "string" } }));
    const status = String(e.status ?? 200);
    const responses: Record<string, unknown> = {
      [status]: e.res === undefined ? { description: status === "204" ? "No content" : "OK" } : { description: "Success", content: { "application/json": { example: e.res } } },
    };
    for (const code of [...(e.errors ?? []), ...(e.auth === "bearer" ? [401] : [])].filter((c, i, a) => a.indexOf(c) === i)) {
      responses[String(code)] = { description: errorMsg[code], content: { "application/json": { example: errBody(String(code === 404 ? "NOT_FOUND" : code === 401 ? "UNAUTHORIZED" : code === 403 ? "FORBIDDEN" : code === 409 ? "CONFLICT" : code === 422 ? "UNPROCESSABLE" : "BAD_REQUEST"), errorMsg[code]!) } } };
    }
    const op: Record<string, unknown> = {
      tags: [e.tag], summary: e.summary,
      description: `**Auth:** ${e.auth === "public" ? "none" : e.auth === "signature" ? "HMAC signature (no bearer token)" : "Bearer JWT"}${e.roles ? `  \n**Roles:** ${e.roles}` : ""}`,
      parameters: [...params, ...query, ...headers],
      responses,
    };
    if (e.auth === "bearer") op.security = [{ bearerAuth: [] }];
    if (e.body !== undefined) op.requestBody = { required: true, content: { "application/json": { example: e.body, schema: { type: "object" } } } };
    if (e.multipart) op.requestBody = { required: true, content: { "multipart/form-data": { schema: { type: "object", properties: { file: { type: "string", format: "binary" } } } } } };
    (paths[e.path] ??= {})[e.method] = op;
  }
  return {
    openapi: "3.0.3",
    info: {
      title: "MarketSphere API", version: "1.0.0",
      description: "Multi-vendor marketplace REST API. All responses use `{data, meta}` or `{error:{code,message,details?,requestId}}`. Money is integer cents (USD). Send `X-Request-Id` to correlate logs. Payments, shipping and email are SANDBOX MOCKS.",
    },
    servers: [{ url: `${baseUrl}/api/v1`, description: "Local" }],
    tags: [...new Set(endpoints.map((e) => e.tag))].map((name) => ({ name })),
    components: { securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" } } },
    paths,
  };
}
