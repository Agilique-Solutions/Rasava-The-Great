# Rasava POS — Architecture & Backend Specification

An offline-first, multi-terminal restaurant POS platform engineered for **global configurability** and **LAN reliability**.

---

## 1. System Architecture

| Component | Stack | Responsibilities |
| :--- | :--- | :--- |
| **`crates/rasava-core`** | Pure Rust library | Global minor-unit (`_minor`) math, multi-component tax engine (`calculate_global_invoice_taxes`), fiscal-year & template-driven invoice/KOT numbering, largest-remainder proportional splits, dynamic RBAC permission catalog, shared DTOs |
| **`crates/rasava-local-server`** | Headless Rust (`axum` + `rusqlite` WAL + `tokio`) | Sole authoritative operational hub on the LAN: table state, local cart -> KOT batching, KDS, Petpooja-style `1 Order -> N Invoices` split billing, multi-tender settlement & Khata credit ledger, DB-driven config (`payment_methods`, `kitchen_stations`, `cancellation_reasons`, `print_profiles`), `idempotency_keys`, optimistic locking, TCP 9100 & structured print queue, mDNS (`_rasava._tcp.local`), WebSocket push (`/ws/floor`), online SQLite backups, `outbox_events` queue for future cloud sync |
| **`apps/rasava-electron`** *(next phase)* | Electron + React + TypeScript | Counter POS, floor view, KDS screen, settings, OS printer rendering via `print_profiles`, mDNS server discovery, local-terminal cart before firing KOT |

### Explicit Scope Boundaries
- **No Inventory / Recipe / Purchase / Wastage tracking**: Menu availability uses a clean operational toggle (`is_available`).
- **No Shift Logic**: Daily reporting uses cutoff-aware `business_date` across orders, invoices, payments, and audit logs.
- **No Hold KOT**: Cart stays local to the terminal until fired (`POST /orders/{id}/fire-kot`).
- **Zero Hardcoded Content**: All tax regimes, currency/decimals, payment tenders, kitchen stations, cancellation reasons, print layouts, roles, and policies live in normalized SQLite tables. Fresh databases start clean and initialize via `POST /setup/initialize` or the standalone CLI seeder (`cargo run -p rasava-local-server --bin seed_demo -- --clean`).

---

## 2. Global Money, Tax & Numbering Rules

1. **Integer Minor Units (`_minor`)**: All monetary amounts (`base_price_minor`, `unit_price_minor`, `taxable_minor`, `total_minor`, `amount_minor`, `credit_balance_minor`, etc.) are stored as `i64` in currency minor units paired with `currency_code`, `currency_symbol`, `minor_unit_decimals`, and `locale` in `outlet_settings`.
2. **Global Multi-Component Tax Engine**:
   - Supports arbitrary `tax_groups` and `tax_components` (`code`, `name`, `rate_bps`, `applies_intrastate_only`, `applies_interstate_only`) covering India GST (CGST+SGST / IGST), State VAT, UK/EU/UAE VAT, US Sales Tax, Composition/Zero tax, or `tax_enabled = false`.
   - Supports both **Inclusive** and **Exclusive** tax pricing modes and configurable rounding (`NEAREST_WHOLE`, `NEAREST_HALF`, `NONE`).
   - Invoices normalize tax breakdowns into `invoice_tax_components` (`code`, `name`, `rate_bps`, `taxable_minor`, `tax_amount_minor`) + `tax_breakdown_json`, including taxes on `additional_charges`.
3. **Invoice & KOT Numbering**:
   - Configurable `fy_start_month` (`1..=12`, e.g., `4` for April 1 Indian FY, `1` for calendar FY), `day_cutoff_hhmm` (`business_date`), and `invoice_number_template` (default preset `{FY}{OUTLET}{DOC}{DEV}/{SEQ6}`).
   - Daily resetting KOT counter keyed by `business_date`.

---

## 3. Petpooja / Toast `1 Order -> N Invoices` Split Billing

- **Order lifecycle remains singular**: Kitchen tickets (`kots`) and table state live on one `orders` row.
- **Check Split (`1 Order -> N Invoices`)**: Supports whole-item splits, **quantity-level splits** (`{ order_item_id, qty_thousandths }`), and **equal / percentage / custom-amount batch splits** (`POST /orders/{id}/invoices/split`), plus non-persisting previews (`POST /orders/{id}/invoices/preview-split`) and nullable `seat_number` tags on `order_items`.
- **Payment Split (`1 Invoice -> N Payments`)**: Supports multi-tender split settlements configured in DB `payment_methods`, idempotent retries, Khata credit ledger entries with overdue/block enforcement, credit notes (`CREDIT_NOTE` reversing `KHATA` ledger), and partial/full invoice refunds (`POST /invoices/{id}/refund`).

---

## 4. Custom Dynamic RBAC & LAN Resilience

- **Custom Roles over Atomic Permissions (`rasava-core/src/permissions.rs`)**: Outlets create any custom roles combining permissions (`pos.order`, `pos.settle`, `pos.refund`, `pos.void_item`, `pos.reopen`, `pos.discount`, `kds.manage`, `menu.manage`, `reports.view`, `settings.manage`, `staff.manage`, `customers.manage`, `reservations.manage`) plus per-staff explicit overrides (`+perm` / `-perm`).
- **On-the-spot PIN Escalation**: Restricted actions (`discount`, `void-item`, `comp-item`, `reopen`) accept an optional approver `manager_pin`.
- **Auth & Sessions**: Argon2 password/PIN hashes, DB-backed `sessions` revocation (`/auth/logout`), configurable `session_ttl_hours`, sliding-window `AuthRateLimiter`, and CSPRNG-persisted JWT secret in `system_metadata` when `RASAVA_JWT_SECRET` is unset.
- **Concurrency & Idempotency**: `idempotency_keys` table for safe retries on order/KOT/invoice/refund mutations + `version` optimistic locking (`409 Conflict` on stale table/order edits).

---

## 5. Normalized SQLite Schema Overview

- **System & Configuration**: `system_metadata`, `outlet_settings` (singleton `id = 1`), `tax_groups`, `order_channels`, `additional_charges`, `payment_methods`, `kitchen_stations`, `cancellation_reasons`, `print_profiles`, `printers`, `roles`, `staff`, `sessions`, `counters`, `idempotency_keys`.
- **Catalog, Floor & Guests**: `menu_categories`, `menu_items`, `floor_sections`, `dining_tables`, `customers`, `customer_addresses`, `customer_ledger`, `reservations`, `waitlist_entries`.
- **Operations, Billing & Audit**: `orders`, `order_items`, `kots`, `kot_items`, `invoices`, `invoice_lines`, `invoice_tax_components`, `payments`, `print_jobs`, `audit_logs`, `outbox_events`.
