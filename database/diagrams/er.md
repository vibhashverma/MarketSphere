# ER diagram (generated from the live schema by `npm run docs:er`)

```mermaid
erDiagram
  audit_logs {
    bigint id PK
    uuid actor_user_id FK
    text action
    text entity_type
    text entity_id
    jsonb metadata
    text request_id
    timestamptz created_at
  }
  cart_items {
    uuid id PK
    uuid cart_id FK
    uuid variant_id FK
    integer quantity
  }
  carts {
    uuid id PK
    uuid user_id FK
    text status
    text discount_code
    timestamptz updated_at
    timestamptz created_at
  }
  categories {
    uuid id PK
    uuid parent_id FK
    text name
    text slug UK
  }
  commissions {
    uuid id PK
    uuid order_item_id FK
    uuid seller_id FK
    bigint gross_cents
    integer rate_bps
    bigint commission_cents
    text status
    uuid settlement_id FK
    timestamptz created_at
  }
  discount_redemptions {
    uuid id PK
    uuid discount_id FK
    uuid order_id FK
    uuid user_id FK
    timestamptz created_at
  }
  discounts {
    uuid id PK
    text code UK
    uuid seller_id FK
    text kind
    integer value
    bigint min_subtotal_cents
    integer max_redemptions
    integer per_customer_limit
    integer redeemed_count
    timestamptz starts_at
    timestamptz ends_at
    boolean is_active
    timestamptz created_at
  }
  dispute_messages {
    uuid id PK
    uuid dispute_id FK
    uuid author_id FK
    text body
    timestamptz created_at
  }
  disputes {
    uuid id PK
    uuid order_id FK
    uuid opened_by FK
    uuid seller_id FK
    text status
    text subject
    text resolution_note
    uuid assigned_to FK
    timestamptz created_at
    timestamptz updated_at
  }
  inventory {
    uuid variant_id PK
    uuid warehouse_id PK
    integer on_hand
    integer reserved
    timestamptz updated_at
  }
  inventory_reservations {
    uuid id PK
    uuid order_id FK
    uuid variant_id FK
    uuid warehouse_id FK
    integer quantity
    text status
    timestamptz expires_at
    timestamptz created_at
  }
  jobs {
    uuid id PK
    text type
    jsonb payload
    text dedupe_key UK
    text status
    integer attempts
    integer max_attempts
    timestamptz run_at
    timestamptz locked_at
    text last_error
    timestamptz created_at
    timestamptz updated_at
  }
  notifications {
    uuid id PK
    uuid user_id FK
    text kind
    text title
    text body
    timestamptz read_at
    timestamptz created_at
  }
  order_items {
    uuid id PK
    uuid order_id FK
    uuid seller_id FK
    uuid variant_id FK
    text title_snapshot
    text sku_snapshot
    bigint unit_price_cents
    integer quantity
    integer shipped_qty
    integer returned_qty
    text fulfillment_status
  }
  order_status_history {
    bigint id PK
    uuid order_id FK
    text from_status
    text to_status
    uuid actor_user_id FK
    text reason
    timestamptz created_at
  }
  orders {
    uuid id PK
    text order_number UK
    uuid customer_id FK
    text status
    bigint subtotal_cents
    bigint discount_cents
    bigint shipping_cents
    bigint total_cents
    text discount_code
    jsonb shipping_address
    text idempotency_key
    timestamptz created_at
    timestamptz updated_at
  }
  payment_events {
    bigint id PK
    uuid payment_id FK
    text event_type
    text provider_event_id
    bigint amount_cents
    timestamptz created_at
  }
  payments {
    uuid id PK
    uuid order_id FK
    text provider
    text provider_payment_id
    text status
    bigint amount_cents
    bigint refunded_cents
    character currency
    timestamptz created_at
    timestamptz updated_at
  }
  permissions {
    integer id PK
    text code UK
  }
  product_images {
    uuid id PK
    uuid product_id FK
    text storage_key
    text mime_type
    integer size_bytes
    integer position
    timestamptz created_at
  }
  product_variants {
    uuid id PK
    uuid product_id FK
    text sku UK
    text name
    jsonb attributes
    bigint price_cents
    character currency
    boolean is_active
    timestamptz deleted_at
    timestamptz created_at
    timestamptz updated_at
  }
  products {
    uuid id PK
    uuid seller_id FK
    uuid category_id FK
    text title
    text description
    text status
    numeric rating_avg
    integer rating_count
    timestamptz deleted_at
    timestamptz created_at
    timestamptz updated_at
  }
  refresh_tokens {
    uuid id PK
    uuid user_id FK
    uuid family_id
    text token_hash UK
    timestamptz expires_at
    timestamptz used_at
    timestamptz revoked_at
    text user_agent
    timestamptz created_at
  }
  refunds {
    uuid id PK
    uuid payment_id FK
    uuid return_id FK
    bigint amount_cents
    text status
    text reason
    text idempotency_key
    uuid created_by FK
    timestamptz created_at
  }
  return_items {
    uuid return_id PK
    uuid order_item_id PK
    integer quantity
  }
  returns {
    uuid id PK
    uuid order_id FK
    uuid requested_by FK
    text status
    text reason
    timestamptz created_at
    timestamptz updated_at
  }
  reviews {
    uuid id PK
    uuid product_id FK
    uuid user_id FK
    uuid order_item_id FK
    integer rating
    text body
    text status
    timestamptz created_at
  }
  role_permissions {
    integer role_id PK
    integer permission_id PK
  }
  roles {
    integer id PK
    text name UK
  }
  seller_applications {
    uuid id PK
    uuid seller_id FK
    text status
    text business_name
    text tax_id_last4
    text notes
    uuid reviewed_by FK
    timestamptz reviewed_at
    timestamptz created_at
  }
  seller_profiles {
    uuid seller_id PK
    text store_name
    text slug UK
    text description
    text support_email
    timestamptz updated_at
  }
  sellers {
    uuid id PK
    uuid owner_user_id FK
    text status
    integer commission_bps
    timestamptz deleted_at
    timestamptz created_at
    timestamptz updated_at
  }
  settlements {
    uuid id PK
    uuid seller_id FK
    date period_start
    date period_end
    bigint gross_cents
    bigint commission_cents
    bigint net_cents
    text status
    timestamptz created_at
  }
  shipment_items {
    uuid shipment_id PK
    uuid order_item_id PK
    integer quantity
  }
  shipments {
    uuid id PK
    uuid order_id FK
    uuid seller_id FK
    uuid warehouse_id FK
    text carrier
    text tracking_number
    text provider_shipment_id
    text status
    timestamptz created_at
  }
  shipping_events {
    bigint id PK
    uuid shipment_id FK
    text provider_event_id UK
    text status
    timestamptz occurred_at
  }
  stock_ledger {
    bigint id PK
    uuid variant_id FK
    uuid warehouse_id FK
    text movement
    integer qty
    text ref_type
    uuid ref_id
    text idempotency_key UK
    uuid actor_user_id FK
    text note
    timestamptz created_at
  }
  uploads {
    uuid id PK
    uuid owner_user_id FK
    text storage_key UK
    text mime_type
    integer size_bytes
    timestamptz created_at
  }
  user_roles {
    uuid user_id PK
    integer role_id PK
  }
  users {
    uuid id PK
    text email
    text password_hash
    text full_name
    boolean is_active
    timestamptz deleted_at
    timestamptz created_at
    timestamptz updated_at
  }
  warehouses {
    uuid id PK
    text name
    text code UK
    boolean is_active
  }
  webhook_events {
    uuid id PK
    text provider
    text provider_event_id
    text event_type
    jsonb payload
    text status
    text error
    timestamptz received_at
  }
  users |o--o{ audit_logs : "actor_user_id"
  carts ||--o{ cart_items : "cart_id"
  product_variants ||--o{ cart_items : "variant_id"
  users ||--o{ carts : "user_id"
  categories |o--o{ categories : "parent_id"
  order_items ||--o{ commissions : "order_item_id"
  sellers ||--o{ commissions : "seller_id"
  settlements |o--o{ commissions : "settlement_id"
  discounts ||--o{ discount_redemptions : "discount_id"
  orders ||--o{ discount_redemptions : "order_id"
  users ||--o{ discount_redemptions : "user_id"
  sellers |o--o{ discounts : "seller_id"
  disputes ||--o{ dispute_messages : "dispute_id"
  users ||--o{ dispute_messages : "author_id"
  orders ||--o{ disputes : "order_id"
  sellers |o--o{ disputes : "seller_id"
  users |o--o{ disputes : "assigned_to"
  users ||--o{ disputes : "opened_by"
  product_variants ||--o{ inventory : "variant_id"
  warehouses ||--o{ inventory : "warehouse_id"
  orders ||--o{ inventory_reservations : "order_id"
  product_variants ||--o{ inventory_reservations : "variant_id"
  warehouses ||--o{ inventory_reservations : "warehouse_id"
  users ||--o{ notifications : "user_id"
  orders ||--o{ order_items : "order_id"
  product_variants ||--o{ order_items : "variant_id"
  sellers ||--o{ order_items : "seller_id"
  orders ||--o{ order_status_history : "order_id"
  users |o--o{ order_status_history : "actor_user_id"
  users ||--o{ orders : "customer_id"
  payments ||--o{ payment_events : "payment_id"
  orders ||--o{ payments : "order_id"
  products ||--o{ product_images : "product_id"
  products ||--o{ product_variants : "product_id"
  categories |o--o{ products : "category_id"
  sellers ||--o{ products : "seller_id"
  users ||--o{ refresh_tokens : "user_id"
  payments ||--o{ refunds : "payment_id"
  returns |o--o{ refunds : "return_id"
  users |o--o{ refunds : "created_by"
  order_items ||--o{ return_items : "order_item_id"
  returns ||--o{ return_items : "return_id"
  orders ||--o{ returns : "order_id"
  users ||--o{ returns : "requested_by"
  order_items ||--o{ reviews : "order_item_id"
  products ||--o{ reviews : "product_id"
  users ||--o{ reviews : "user_id"
  permissions ||--o{ role_permissions : "permission_id"
  roles ||--o{ role_permissions : "role_id"
  sellers ||--o{ seller_applications : "seller_id"
  users |o--o{ seller_applications : "reviewed_by"
  sellers ||--o{ seller_profiles : "seller_id"
  users ||--o{ sellers : "owner_user_id"
  sellers ||--o{ settlements : "seller_id"
  order_items ||--o{ shipment_items : "order_item_id"
  shipments ||--o{ shipment_items : "shipment_id"
  orders ||--o{ shipments : "order_id"
  sellers ||--o{ shipments : "seller_id"
  warehouses |o--o{ shipments : "warehouse_id"
  shipments ||--o{ shipping_events : "shipment_id"
  product_variants ||--o{ stock_ledger : "variant_id"
  users |o--o{ stock_ledger : "actor_user_id"
  warehouses ||--o{ stock_ledger : "warehouse_id"
  users ||--o{ uploads : "owner_user_id"
  roles ||--o{ user_roles : "role_id"
  users ||--o{ user_roles : "user_id"
```
