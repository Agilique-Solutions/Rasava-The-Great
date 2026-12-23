PRAGMA journal_mode = WAL;
PRAGMA synchronous = FULL;
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS system_metadata (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS outlet_settings (
    id                       INTEGER PRIMARY KEY CHECK (id = 1),
    outlet_id                TEXT NOT NULL,
    outlet_code              TEXT NOT NULL,
    name                     TEXT NOT NULL,
    region_code              TEXT NOT NULL,
    country_code             TEXT NOT NULL,
    currency_code            TEXT NOT NULL,
    currency_symbol          TEXT NOT NULL,
    minor_unit_decimals      INTEGER NOT NULL CHECK (minor_unit_decimals BETWEEN 0 AND 4),
    locale                   TEXT NOT NULL,
    license_label            TEXT NOT NULL,
    license_no               TEXT NOT NULL,
    tax_id                   TEXT NOT NULL,
    grievance_email          TEXT NOT NULL,
    hub_code                 TEXT NOT NULL,
    device_code              TEXT NOT NULL,
    tz_offset_minutes        INTEGER NOT NULL,
    day_cutoff_hhmm          TEXT NOT NULL,
    fy_start_month           INTEGER NOT NULL CHECK (fy_start_month BETWEEN 1 AND 12),
    tax_registration_type    TEXT NOT NULL,
    tax_enabled              INTEGER NOT NULL CHECK (tax_enabled IN (0, 1)),
    tax_pricing_mode         TEXT NOT NULL CHECK (tax_pricing_mode IN ('EXCLUSIVE', 'INCLUSIVE')),
    round_off_mode           TEXT NOT NULL CHECK (round_off_mode IN ('NEAREST_WHOLE', 'NEAREST_HALF', 'NONE')),
    invoice_number_template  TEXT NOT NULL,
    session_ttl_hours        INTEGER NOT NULL CHECK (session_ttl_hours >= 1),
    kds_warning_min          INTEGER NOT NULL CHECK (kds_warning_min >= 1),
    kds_overdue_min          INTEGER NOT NULL CHECK (kds_overdue_min >= 1),
    default_credit_term_days INTEGER NOT NULL CHECK (default_credit_term_days >= 0),
    block_overdue_credit     INTEGER NOT NULL CHECK (block_overdue_credit IN (0, 1)),
    updated_at               TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tax_groups (
    id              TEXT PRIMARY KEY,
    name            TEXT NOT NULL UNIQUE,
    tax_regime      TEXT NOT NULL,
    components_json TEXT NOT NULL,
    is_default      INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
    updated_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS order_channels (
    code             TEXT PRIMARY KEY,
    label            TEXT NOT NULL,
    requires_table   INTEGER NOT NULL DEFAULT 0 CHECK (requires_table IN (0, 1)),
    requires_address INTEGER NOT NULL DEFAULT 0 CHECK (requires_address IN (0, 1)),
    requires_phone   INTEGER NOT NULL DEFAULT 0 CHECK (requires_phone IN (0, 1)),
    is_active        INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    display_order    INTEGER NOT NULL DEFAULT 0,
    updated_at       TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS additional_charges (
    id                    TEXT PRIMARY KEY,
    code                  TEXT NOT NULL UNIQUE,
    name                  TEXT NOT NULL,
    calc_mode             TEXT NOT NULL CHECK (calc_mode IN ('FIXED', 'PERCENT_SUBTOTAL')),
    value_minor_or_bps    INTEGER NOT NULL CHECK (value_minor_or_bps >= 0),
    tax_group_id          TEXT REFERENCES tax_groups(id) ON DELETE SET NULL,
    applies_channels_json TEXT NOT NULL DEFAULT '[]',
    is_default_enabled    INTEGER NOT NULL DEFAULT 0 CHECK (is_default_enabled IN (0, 1)),
    is_active             INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    updated_at            TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payment_methods (
    code              TEXT PRIMARY KEY,
    name              TEXT NOT NULL,
    is_credit         INTEGER NOT NULL DEFAULT 0 CHECK (is_credit IN (0, 1)),
    requires_reference INTEGER NOT NULL DEFAULT 0 CHECK (requires_reference IN (0, 1)),
    requires_customer INTEGER NOT NULL DEFAULT 0 CHECK (requires_customer IN (0, 1)),
    is_active         INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    display_order     INTEGER NOT NULL DEFAULT 0,
    updated_at        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS kitchen_stations (
    code          TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    display_order INTEGER NOT NULL DEFAULT 0,
    is_active     INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cancellation_reasons (
    id            TEXT PRIMARY KEY,
    reason        TEXT NOT NULL UNIQUE,
    display_order INTEGER NOT NULL DEFAULT 0,
    is_active     INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS print_profiles (
    id                   TEXT PRIMARY KEY,
    target               TEXT NOT NULL CHECK (target IN ('BILL', 'KOT', 'CANCEL_KOT')),
    receipt_layout       TEXT NOT NULL CHECK (receipt_layout IN ('standard', 'minimal', 'compact', 'fine_dining')),
    paper_width_mm       INTEGER NOT NULL CHECK (paper_width_mm IN (58, 80)),
    paper_chars_per_line INTEGER NOT NULL CHECK (paper_chars_per_line BETWEEN 24 AND 64),
    header_text          TEXT NOT NULL DEFAULT '',
    footer_text          TEXT NOT NULL DEFAULT '',
    show_tax_breakdown   INTEGER NOT NULL DEFAULT 1 CHECK (show_tax_breakdown IN (0, 1)),
    show_customer_details INTEGER NOT NULL DEFAULT 1 CHECK (show_customer_details IN (0, 1)),
    show_kot_item_prices INTEGER NOT NULL DEFAULT 0 CHECK (show_kot_item_prices IN (0, 1)),
    auto_print           INTEGER NOT NULL DEFAULT 1 CHECK (auto_print IN (0, 1)),
    copies               INTEGER NOT NULL DEFAULT 1 CHECK (copies BETWEEN 1 AND 5),
    updated_at           TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS printers (
    id                  TEXT PRIMARY KEY,
    name                TEXT NOT NULL,
    transport           TEXT NOT NULL CHECK (transport IN ('TCP_9100', 'OS_SYSTEM')),
    ip_address          TEXT,
    port                INTEGER,
    os_printer_name     TEXT,
    paper_spec          TEXT NOT NULL,
    print_profile_id    TEXT REFERENCES print_profiles(id) ON DELETE SET NULL,
    stations_json       TEXT NOT NULL DEFAULT '[]',
    fallback_printer_id TEXT REFERENCES printers(id) ON DELETE SET NULL,
    opens_cash_drawer   INTEGER NOT NULL DEFAULT 0 CHECK (opens_cash_drawer IN (0, 1)),
    is_active           INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    updated_at          TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS roles (
    id               TEXT PRIMARY KEY,
    name             TEXT NOT NULL UNIQUE,
    description      TEXT NOT NULL DEFAULT '',
    is_system        INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0, 1)),
    is_super_role    INTEGER NOT NULL DEFAULT 0 CHECK (is_super_role IN (0, 1)),
    permissions_json TEXT NOT NULL DEFAULT '[]',
    max_discount_pct REAL NOT NULL DEFAULT 0 CHECK (max_discount_pct BETWEEN 0 AND 100),
    max_void_minor   INTEGER NOT NULL DEFAULT 0 CHECK (max_void_minor >= 0),
    updated_at       TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS staff (
    id                      TEXT PRIMARY KEY,
    username                TEXT NOT NULL UNIQUE,
    name                    TEXT NOT NULL,
    role_id                 TEXT NOT NULL REFERENCES roles(id),
    password_hash           TEXT NOT NULL,
    pin_hash                TEXT,
    explicit_overrides_json TEXT NOT NULL DEFAULT '[]',
    is_active               INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    updated_at              TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS menu_categories (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL UNIQUE,
    display_order INTEGER NOT NULL DEFAULT 0,
    is_active     INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS menu_items (
    id                  TEXT PRIMARY KEY,
    category_id         TEXT NOT NULL REFERENCES menu_categories(id),
    name                TEXT NOT NULL,
    short_code          TEXT,
    dietary_type        TEXT NOT NULL CHECK (dietary_type IN ('VEG', 'NON_VEG', 'EGG', 'VEGAN', 'NA')),
    description         TEXT,
    tax_code            TEXT NOT NULL DEFAULT '',
    tax_group_id        TEXT REFERENCES tax_groups(id) ON DELETE SET NULL,
    tax_regime          TEXT NOT NULL,
    tax_rate_bps        INTEGER NOT NULL CHECK (tax_rate_bps BETWEEN 0 AND 10000),
    base_price_minor    INTEGER NOT NULL CHECK (base_price_minor >= 0),
    kitchen_station     TEXT NOT NULL,
    is_available        INTEGER NOT NULL DEFAULT 1 CHECK (is_available IN (0, 1)),
    is_active           INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    modifiers_json      TEXT NOT NULL DEFAULT '[]',
    channel_prices_json TEXT NOT NULL DEFAULT '[]',
    updated_at          TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS floor_sections (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL UNIQUE,
    display_order INTEGER NOT NULL DEFAULT 0,
    updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS dining_tables (
    id             TEXT PRIMARY KEY,
    section_id     TEXT NOT NULL REFERENCES floor_sections(id),
    zone_name      TEXT NOT NULL,
    table_code     TEXT NOT NULL UNIQUE,
    capacity       INTEGER NOT NULL CHECK (capacity >= 1),
    status         TEXT NOT NULL DEFAULT 'VACANT' CHECK (status IN ('VACANT', 'OCCUPIED', 'IN_KITCHEN', 'SERVED', 'BILLED')),
    merged_into_id TEXT REFERENCES dining_tables(id) ON DELETE SET NULL,
    version        INTEGER NOT NULL DEFAULT 1,
    updated_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS customers (
    id                   TEXT PRIMARY KEY,
    phone_e164           TEXT UNIQUE,
    display_name         TEXT NOT NULL,
    email                TEXT,
    credit_limit_minor   INTEGER NOT NULL DEFAULT 0 CHECK (credit_limit_minor >= 0),
    credit_balance_minor INTEGER NOT NULL DEFAULT 0 CHECK (credit_balance_minor >= 0),
    is_credit_allowed    INTEGER NOT NULL DEFAULT 1 CHECK (is_credit_allowed IN (0, 1)),
    is_blocked           INTEGER NOT NULL DEFAULT 0 CHECK (is_blocked IN (0, 1)),
    notes                TEXT,
    updated_at           TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS customer_addresses (
    id           TEXT PRIMARY KEY,
    customer_id  TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    label        TEXT NOT NULL,
    address_line TEXT NOT NULL,
    is_default   INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
    updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS customer_ledger (
    id           TEXT PRIMARY KEY,
    customer_id  TEXT NOT NULL REFERENCES customers(id),
    entry_type   TEXT NOT NULL CHECK (entry_type IN ('DEBIT_SALE', 'CREDIT_PAYMENT', 'ADJUSTMENT')),
    amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
    tender_type  TEXT,
    reference_id TEXT,
    note         TEXT,
    created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reservations (
    id                 TEXT PRIMARY KEY,
    guest_name         TEXT NOT NULL,
    guest_phone        TEXT NOT NULL,
    party_size         INTEGER NOT NULL CHECK (party_size >= 1),
    reserved_for       TEXT NOT NULL,
    grace_extended_min INTEGER NOT NULL DEFAULT 0 CHECK (grace_extended_min >= 0),
    table_id           TEXT REFERENCES dining_tables(id) ON DELETE SET NULL,
    status             TEXT NOT NULL DEFAULT 'CONFIRMED' CHECK (status IN ('CONFIRMED', 'SEATED', 'CANCELLED', 'NO_SHOW')),
    notes              TEXT,
    created_at         TEXT NOT NULL,
    updated_at         TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS waitlist_entries (
    id              TEXT PRIMARY KEY,
    guest_name      TEXT NOT NULL,
    guest_phone     TEXT NOT NULL,
    party_size      INTEGER NOT NULL CHECK (party_size >= 1),
    quoted_wait_min INTEGER NOT NULL CHECK (quoted_wait_min >= 0),
    status          TEXT NOT NULL DEFAULT 'WAITING' CHECK (status IN ('WAITING', 'SEATED', 'CANCELLED', 'NO_SHOW')),
    notes           TEXT,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS counters (
    counter_key TEXT PRIMARY KEY,
    last_seq    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
    scope           TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    response_json   TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    PRIMARY KEY (scope, idempotency_key)
);

CREATE TABLE IF NOT EXISTS orders (
    id                       TEXT PRIMARY KEY,
    business_date            TEXT NOT NULL,
    table_id                 TEXT REFERENCES dining_tables(id) ON DELETE SET NULL,
    customer_id              TEXT REFERENCES customers(id) ON DELETE SET NULL,
    channel                  TEXT NOT NULL,
    created_via              TEXT NOT NULL,
    order_number             TEXT NOT NULL UNIQUE,
    pax                      INTEGER,
    guest_name               TEXT,
    guest_phone              TEXT,
    delivery_address         TEXT,
    delivery_dispatch_status TEXT CHECK (delivery_dispatch_status IN ('PENDING', 'PREPARING', 'READY', 'DISPATCHED', 'DELIVERED')),
    credit_due_date          TEXT,
    notes                    TEXT,
    captain_id               TEXT,
    captain_name             TEXT,
    applied_charges_json     TEXT NOT NULL DEFAULT '[]',
    discount_minor           INTEGER NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
    discount_invoiced_minor  INTEGER NOT NULL DEFAULT 0 CHECK (discount_invoiced_minor >= 0),
    status                   TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'BILLED', 'CLOSED', 'CANCELLED')),
    cancel_reason            TEXT,
    version                  INTEGER NOT NULL DEFAULT 1,
    opened_at                TEXT NOT NULL,
    closed_at                TEXT
);

CREATE TABLE IF NOT EXISTS order_items (
    id                   TEXT PRIMARY KEY,
    order_id             TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    menu_item_id         TEXT NOT NULL REFERENCES menu_items(id),
    name_snap            TEXT NOT NULL,
    tax_code_snap        TEXT NOT NULL,
    tax_group_id_snap    TEXT,
    tax_regime_snap      TEXT NOT NULL,
    tax_rate_bps         INTEGER NOT NULL CHECK (tax_rate_bps BETWEEN 0 AND 10000),
    tax_components_json  TEXT NOT NULL DEFAULT '[]',
    kitchen_station      TEXT NOT NULL,
    qty_thousandths      INTEGER NOT NULL CHECK (qty_thousandths >= 0),
    invoiced_qty_th      INTEGER NOT NULL DEFAULT 0 CHECK (invoiced_qty_th >= 0 AND invoiced_qty_th <= qty_thousandths),
    unit_price_minor     INTEGER NOT NULL CHECK (unit_price_minor >= 0),
    discount_minor       INTEGER NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
    invoiced_discount_minor INTEGER NOT NULL DEFAULT 0 CHECK (invoiced_discount_minor >= 0),
    is_complimentary     INTEGER NOT NULL DEFAULT 0 CHECK (is_complimentary IN (0, 1)),
    complimentary_reason TEXT,
    seat_number          INTEGER,
    modifiers_json       TEXT NOT NULL DEFAULT '[]',
    note                 TEXT,
    kot_status           TEXT NOT NULL DEFAULT 'DRAFT' CHECK (kot_status IN ('DRAFT', 'FIRED', 'VOID_AFTER_KOT')),
    void_reason          TEXT,
    approved_by_id       TEXT
);

CREATE TABLE IF NOT EXISTS kots (
    id            TEXT PRIMARY KEY,
    device_id     TEXT NOT NULL,
    order_id      TEXT NOT NULL REFERENCES orders(id),
    business_date TEXT NOT NULL,
    kot_number    TEXT NOT NULL,
    station       TEXT NOT NULL,
    kot_type      TEXT NOT NULL CHECK (kot_type IN ('NEW', 'ADDON', 'VOID')),
    kds_status    TEXT NOT NULL DEFAULT 'PENDING' CHECK (kds_status IN ('PENDING', 'READY', 'SERVED')),
    reprint_count INTEGER NOT NULL DEFAULT 0,
    fired_by      TEXT NOT NULL,
    fired_at      TEXT NOT NULL,
    UNIQUE (business_date, kot_number)
);

CREATE TABLE IF NOT EXISTS kot_items (
    kot_id        TEXT NOT NULL REFERENCES kots(id) ON DELETE CASCADE,
    order_item_id TEXT NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
    qty_delta_th  INTEGER NOT NULL,
    note          TEXT,
    PRIMARY KEY (kot_id, order_item_id)
);

CREATE TABLE IF NOT EXISTS invoices (
    id                    TEXT PRIMARY KEY,
    order_id              TEXT NOT NULL REFERENCES orders(id),
    doc_type              TEXT NOT NULL CHECK (doc_type IN ('TAX_INVOICE', 'CREDIT_NOTE', 'BILL_OF_SUPPLY')),
    original_invoice_id   TEXT REFERENCES invoices(id),
    invoice_number        TEXT NOT NULL UNIQUE,
    business_date         TEXT NOT NULL,
    invoice_date          TEXT NOT NULL,
    split_label           TEXT,
    split_group_id        TEXT,
    supply_type           TEXT NOT NULL CHECK (supply_type IN ('B2C', 'B2B')),
    buyer_tax_id          TEXT,
    tax_jurisdiction_code TEXT NOT NULL,
    license_snap          TEXT NOT NULL,
    taxable_minor         INTEGER NOT NULL DEFAULT 0,
    bill_discount_minor   INTEGER NOT NULL DEFAULT 0,
    tax_total_minor       INTEGER NOT NULL DEFAULT 0,
    tax_breakdown_json    TEXT NOT NULL DEFAULT '[]',
    round_off_minor       INTEGER NOT NULL DEFAULT 0,
    total_minor           INTEGER NOT NULL,
    refunded_minor        INTEGER NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0),
    reprint_count         INTEGER NOT NULL DEFAULT 0,
    status                TEXT NOT NULL DEFAULT 'ISSUED' CHECK (status IN ('ISSUED', 'PARTIAL', 'PAID', 'REFUNDED', 'PARTIALLY_REFUNDED', 'CANCELLED')),
    issued_at             TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS invoice_lines (
    id                  TEXT PRIMARY KEY,
    invoice_id          TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    line_kind           TEXT NOT NULL DEFAULT 'ITEM' CHECK (line_kind IN ('ITEM', 'CHARGE')),
    order_item_id       TEXT REFERENCES order_items(id),
    charge_id           TEXT,
    item_name_snap      TEXT NOT NULL,
    tax_code_snap       TEXT NOT NULL,
    tax_regime          TEXT NOT NULL,
    qty_thousandths     INTEGER NOT NULL,
    taxable_minor       INTEGER NOT NULL,
    tax_total_minor     INTEGER NOT NULL DEFAULT 0,
    line_total_minor    INTEGER NOT NULL DEFAULT 0,
    tax_components_json TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS invoice_tax_components (
    id               TEXT PRIMARY KEY,
    invoice_id       TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    code             TEXT NOT NULL,
    name             TEXT NOT NULL,
    rate_bps         INTEGER NOT NULL,
    taxable_minor    INTEGER NOT NULL,
    tax_amount_minor INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS payments (
    id                TEXT PRIMARY KEY,
    invoice_id        TEXT NOT NULL REFERENCES invoices(id),
    business_date     TEXT NOT NULL,
    payment_kind      TEXT NOT NULL DEFAULT 'PAYMENT' CHECK (payment_kind IN ('PAYMENT', 'REFUND')),
    tender_type       TEXT NOT NULL,
    amount_minor      INTEGER NOT NULL CHECK (amount_minor > 0),
    tendered_minor    INTEGER NOT NULL DEFAULT 0 CHECK (tendered_minor >= 0),
    tip_minor         INTEGER NOT NULL DEFAULT 0 CHECK (tip_minor >= 0),
    psp_ref           TEXT,
    customer_id       TEXT REFERENCES customers(id) ON DELETE SET NULL,
    parent_payment_id TEXT REFERENCES payments(id),
    status            TEXT NOT NULL CHECK (status IN ('CAPTURED', 'REFUNDED', 'VOIDED')),
    idempotency_key   TEXT NOT NULL UNIQUE,
    created_at        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS print_jobs (
    id           TEXT PRIMARY KEY,
    printer_id   TEXT NOT NULL REFERENCES printers(id) ON DELETE CASCADE,
    job_kind     TEXT NOT NULL CHECK (job_kind IN ('KOT', 'CANCEL_KOT', 'BILL')),
    payload_json TEXT NOT NULL DEFAULT '{}',
    escpos_blob  BLOB NOT NULL,
    status       TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PRINTED', 'FAILED')),
    attempts     INTEGER NOT NULL DEFAULT 0,
    last_error   TEXT,
    created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS outbox_events (
    id         TEXT PRIMARY KEY,
    event_type TEXT NOT NULL,
    payload    TEXT NOT NULL,
    status     TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SYNCED', 'FAILED')),
    attempts   INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
    device_id  TEXT NOT NULL,
    role_id    TEXT NOT NULL,
    via_route  TEXT NOT NULL,
    expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
    id            TEXT PRIMARY KEY,
    business_date TEXT NOT NULL,
    kind          TEXT NOT NULL CHECK (kind IN ('VOID_ITEM', 'CANCEL_ORDER', 'COMP_ITEM', 'CREDIT_NOTE', 'REFUND', 'REPRINT', 'REOPEN_TABLE')),
    reference     TEXT NOT NULL,
    actor_id      TEXT NOT NULL,
    actor_name    TEXT NOT NULL,
    approver_id   TEXT,
    approver_name TEXT,
    amount_minor  INTEGER NOT NULL DEFAULT 0,
    reason        TEXT NOT NULL,
    occurred_at   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_orders_bdate_status ON orders(business_date, status);
CREATE INDEX IF NOT EXISTS idx_orders_status_opened ON orders(status, opened_at);
CREATE INDEX IF NOT EXISTS idx_orders_table_id ON orders(table_id);
CREATE INDEX IF NOT EXISTS idx_order_items_order_kot ON order_items(order_id, kot_status);
CREATE INDEX IF NOT EXISTS idx_kots_status_fired ON kots(kds_status, fired_at);
CREATE INDEX IF NOT EXISTS idx_kots_order_id ON kots(order_id);
CREATE INDEX IF NOT EXISTS idx_invoices_order_id ON invoices(order_id);
CREATE INDEX IF NOT EXISTS idx_invoices_split_group ON invoices(split_group_id);
CREATE INDEX IF NOT EXISTS idx_invoices_bdate ON invoices(business_date);
CREATE INDEX IF NOT EXISTS idx_invoice_lines_inv ON invoice_lines(invoice_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_one_active_per_table
    ON orders(table_id)
    WHERE table_id IS NOT NULL AND status NOT IN ('CLOSED', 'CANCELLED');
CREATE INDEX IF NOT EXISTS idx_invoice_tax_components_inv ON invoice_tax_components(invoice_id);
CREATE INDEX IF NOT EXISTS idx_payments_invoice_id ON payments(invoice_id);
CREATE INDEX IF NOT EXISTS idx_payments_bdate ON payments(business_date);
CREATE INDEX IF NOT EXISTS idx_customer_addresses_cust ON customer_addresses(customer_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_audit_bdate ON audit_logs(business_date, occurred_at);
CREATE INDEX IF NOT EXISTS idx_reservations_for ON reservations(reserved_for, status);
