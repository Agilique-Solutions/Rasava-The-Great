use std::path::{Path, PathBuf};
use std::sync::mpsc as std_mpsc;

use argon2::password_hash::{PasswordHasher, SaltString};
use argon2::Argon2;
use chrono::Utc;
use rand::rngs::OsRng;
use rand::RngCore;
use rasava_core::dto::{
    AdditionalChargeDto, CancellationReasonDto, KitchenStationDto, OrderChannelDto,
    OutletSettingsDto, PaymentMethodDto, PrintProfileDto, PrinterConfigDto, TaxGroupDto,
};
use rasava_core::new_uuid_v7;
use rasava_core::tax::{RoundOffMode, TaxComponentDef, TaxPricingMode};
use rusqlite::{Connection, OpenFlags, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use tokio::sync::oneshot;
use uuid::Uuid;

const INIT_SQL: &str = include_str!("../migrations/001_init.sql");

#[derive(Debug, thiserror::Error)]
pub enum DbError {
    #[error("sqlite error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("core error: {0}")]
    Core(#[from] rasava_core::CoreError),
    #[error("writer channel closed")]
    WriterClosed,
    #[error("not found: {0}")]
    NotFound(String),
    #[error("bad request: {0}")]
    BadRequest(String),
    #[error("conflict: {0}")]
    Conflict(String),
    #[error("unauthorized: {0}")]
    Unauthorized(String),
    #[error("forbidden: {0}")]
    Forbidden(String),
    #[error("too many requests: {0}")]
    TooManyRequests(String),
}

pub type DbResult<T> = Result<T, DbError>;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StaffWithRole {
    pub id: Uuid,
    pub username: String,
    pub name: String,
    pub role_id: String,
    pub role_name: String,
    pub is_super_role: bool,
    pub role_permissions: Vec<String>,
    pub explicit_overrides: Vec<String>,
    pub max_discount_pct: f64,
    pub max_void_minor: i64,
    pub password_hash: String,
    pub pin_hash: Option<String>,
    pub is_active: bool,
    pub updated_at: String,
}

type WriteTask = Box<dyn FnOnce(&mut Connection) + Send + 'static>;

#[derive(Clone)]
pub struct LocalDb {
    db_path: PathBuf,
    writer_tx: std_mpsc::Sender<WriteTask>,
}

impl LocalDb {
    pub fn open(db_path: impl AsRef<Path>) -> DbResult<Self> {
        let db_path = db_path.as_ref().to_path_buf();
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| {
                DbError::BadRequest(format!(
                    "failed to create db directory {}: {e}",
                    parent.display()
                ))
            })?;
        }

        let init_conn = Connection::open(&db_path)?;
        ensure_schema_upgrades(&init_conn)?;
        init_conn.execute_batch(INIT_SQL)?;
        drop(init_conn);

        let (writer_tx, writer_rx) = std_mpsc::channel::<WriteTask>();
        let thread_path = db_path.clone();
        std::thread::Builder::new()
            .name("rasava-sqlite-writer".into())
            .spawn(move || {
                let mut conn = Connection::open(&thread_path)
                    .expect("failed to open dedicated sqlite writer connection");
                conn.execute_batch(
                    "PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;",
                )
                .expect("failed to set sqlite pragmas");

                while let Ok(task) = writer_rx.recv() {
                    task(&mut conn);
                }
            })
            .map_err(|e| DbError::BadRequest(format!("failed to spawn sqlite writer: {e}")))?;

        Ok(Self { db_path, writer_tx })
    }

    pub async fn write<T, F>(&self, f: F) -> DbResult<T>
    where
        T: Send + 'static,
        F: FnOnce(&mut Connection) -> DbResult<T> + Send + 'static,
    {
        let (tx, rx) = oneshot::channel();
        let task: WriteTask = Box::new(move |conn| {
            let res = f(conn);
            let _ = tx.send(res);
        });
        self.writer_tx.send(task).map_err(|_| DbError::WriterClosed)?;
        rx.await.map_err(|_| DbError::WriterClosed)?
    }

    pub async fn read<T, F>(&self, f: F) -> DbResult<T>
    where
        T: Send + 'static,
        F: FnOnce(&Connection) -> DbResult<T> + Send + 'static,
    {
        let path = self.db_path.clone();
        tokio::task::spawn_blocking(move || {
            let conn = Connection::open_with_flags(
                &path,
                OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
            )?;
            conn.busy_timeout(std::time::Duration::from_millis(5000))?;
            f(&conn)
        })
        .await
        .map_err(|_| DbError::WriterClosed)?
    }

    pub async fn backup_to_path(&self, dest: PathBuf) -> DbResult<()> {
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent).map_err(|e| {
                DbError::BadRequest(format!("failed to create backup directory: {e}"))
            })?;
        }
        self.read(move |src_conn| {
            let mut dst_conn = Connection::open(&dest)?;
            let backup = rusqlite::backup::Backup::new(src_conn, &mut dst_conn)?;
            backup.run_to_completion(100, std::time::Duration::from_millis(10), None)?;
            Ok(())
        })
        .await
    }
}

pub fn hash_secret(secret: &str) -> String {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(secret.as_bytes(), &salt)
        .expect("argon2 hash failed")
        .to_string()
}

pub fn resolve_or_create_jwt_secret(conn: &Connection) -> DbResult<String> {
    if let Ok(env_secret) = std::env::var("RASAVA_JWT_SECRET") {
        let trimmed = env_secret.trim();
        if !trimmed.is_empty() {
            return Ok(trimmed.to_string());
        }
    }

    if let Some(existing) = conn
        .query_row(
            "SELECT value FROM system_metadata WHERE key = 'jwt_secret'",
            [],
            |r| r.get::<_, String>(0),
        )
        .optional()?
    {
        return Ok(existing);
    }

    let mut bytes = [0_u8; 32];
    OsRng.fill_bytes(&mut bytes);
    let generated: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    let now = Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO system_metadata (key, value, updated_at) VALUES ('jwt_secret', ?1, ?2)",
        rusqlite::params![generated, now],
    )?;
    Ok(generated)
}

pub fn is_initialized(conn: &Connection) -> DbResult<bool> {
    let outlets: i64 = conn.query_row("SELECT COUNT(*) FROM outlet_settings", [], |r| r.get(0))?;
    let staff: i64 = conn.query_row("SELECT COUNT(*) FROM staff", [], |r| r.get(0))?;
    Ok(outlets > 0 && staff > 0)
}

/// Removes all operational and configuration data so a fresh seed or clean onboarding can run.
pub fn clear_all_data(conn: &mut Connection) -> DbResult<()> {
    conn.execute_batch(
        "PRAGMA foreign_keys = OFF;
         DELETE FROM audit_logs;
         DELETE FROM sessions;
         DELETE FROM outbox_events;
         DELETE FROM print_jobs;
         DELETE FROM payments;
         DELETE FROM invoice_tax_components;
         DELETE FROM invoice_lines;
         DELETE FROM invoices;
         DELETE FROM kot_items;
         DELETE FROM kots;
         DELETE FROM order_items;
         DELETE FROM orders;
         DELETE FROM idempotency_keys;
         DELETE FROM counters;
         DELETE FROM waitlist_entries;
         DELETE FROM reservations;
         DELETE FROM customer_ledger;
         DELETE FROM customer_addresses;
         DELETE FROM customers;
         DELETE FROM dining_tables;
         DELETE FROM floor_sections;
         DELETE FROM menu_items;
         DELETE FROM menu_categories;
         DELETE FROM staff;
         DELETE FROM roles;
         DELETE FROM printers;
         DELETE FROM print_profiles;
         DELETE FROM cancellation_reasons;
         DELETE FROM kitchen_stations;
         DELETE FROM payment_methods;
         DELETE FROM additional_charges;
         DELETE FROM order_channels;
         DELETE FROM tax_groups;
         DELETE FROM outlet_settings;
         PRAGMA foreign_keys = ON;",
    )?;
    Ok(())
}

pub fn parse_pricing_mode(s: &str) -> TaxPricingMode {
    match s {
        "INCLUSIVE" => TaxPricingMode::Inclusive,
        _ => TaxPricingMode::Exclusive,
    }
}

pub fn pricing_mode_str(m: TaxPricingMode) -> &'static str {
    match m {
        TaxPricingMode::Exclusive => "EXCLUSIVE",
        TaxPricingMode::Inclusive => "INCLUSIVE",
    }
}

pub fn parse_round_off_mode(s: &str) -> RoundOffMode {
    match s {
        "NEAREST_HALF" => RoundOffMode::NearestHalf,
        "NONE" => RoundOffMode::None,
        _ => RoundOffMode::NearestWhole,
    }
}

pub fn round_off_mode_str(m: RoundOffMode) -> &'static str {
    match m {
        RoundOffMode::NearestWhole => "NEAREST_WHOLE",
        RoundOffMode::NearestHalf => "NEAREST_HALF",
        RoundOffMode::None => "NONE",
    }
}

pub fn load_outlet_settings_opt(conn: &Connection) -> DbResult<Option<OutletSettingsDto>> {
    let mut stmt = conn.prepare(
        "SELECT outlet_id, outlet_code, name, region_code, country_code, currency_code, currency_symbol,
                minor_unit_decimals, locale, license_label, license_no, tax_id, grievance_email,
                hub_code, device_code, tz_offset_minutes, day_cutoff_hhmm, fy_start_month,
                tax_registration_type, tax_enabled, tax_pricing_mode, round_off_mode,
                invoice_number_template, session_ttl_hours, kds_warning_min, kds_overdue_min,
                default_credit_term_days, block_overdue_credit
         FROM outlet_settings WHERE id = 1",
    )?;

    let mut base = match stmt
        .query_row([], |r| {
            Ok(OutletSettingsDto {
                outlet_id: r.get(0)?,
                outlet_code: r.get(1)?,
                name: r.get(2)?,
                region_code: r.get(3)?,
                country_code: r.get(4)?,
                currency_code: r.get(5)?,
                currency_symbol: r.get(6)?,
                minor_unit_decimals: r.get::<_, i64>(7)? as u8,
                locale: r.get(8)?,
                license_label: r.get(9)?,
                license_no: r.get(10)?,
                tax_id: r.get(11)?,
                grievance_email: r.get(12)?,
                hub_code: r.get(13)?,
                device_code: r.get(14)?,
                tz_offset_minutes: r.get(15)?,
                day_cutoff_hhmm: r.get(16)?,
                fy_start_month: r.get::<_, i64>(17)? as u32,
                tax_registration_type: r.get(18)?,
                tax_enabled: r.get::<_, i64>(19)? != 0,
                tax_pricing_mode: parse_pricing_mode(&r.get::<_, String>(20)?),
                round_off_mode: parse_round_off_mode(&r.get::<_, String>(21)?),
                invoice_number_template: r.get(22)?,
                session_ttl_hours: r.get(23)?,
                kds_warning_min: r.get(24)?,
                kds_overdue_min: r.get(25)?,
                default_credit_term_days: r.get(26)?,
                block_overdue_credit: r.get::<_, i64>(27)? != 0,
                printers: Vec::new(),
                print_profiles: Vec::new(),
                tax_groups: Vec::new(),
                channels: Vec::new(),
                additional_charges: Vec::new(),
                payment_methods: Vec::new(),
                kitchen_stations: Vec::new(),
                cancellation_reasons: Vec::new(),
            })
        })
        .optional()?
    {
        Some(s) => s,
        None => return Ok(None),
    };

    let mut prt_stmt = conn.prepare(
        "SELECT id, name, transport, ip_address, port, os_printer_name, paper_spec,
                print_profile_id, stations_json, fallback_printer_id, opens_cash_drawer, is_active
         FROM printers ORDER BY name ASC",
    )?;
    base.printers = prt_stmt
        .query_map([], |r| {
            let stations_json: String = r.get(8)?;
            let stations: Vec<String> = serde_json::from_str(&stations_json).unwrap_or_default();
            Ok(PrinterConfigDto {
                id: r.get(0)?,
                name: r.get(1)?,
                transport: r.get(2)?,
                ip_address: r.get(3)?,
                port: r.get::<_, Option<i64>>(4)?.map(|p| p as u16),
                os_printer_name: r.get(5)?,
                paper_spec: r.get(6)?,
                print_profile_id: r.get(7)?,
                stations,
                fallback_printer_id: r.get(9)?,
                opens_cash_drawer: r.get::<_, i64>(10)? != 0,
                is_active: r.get::<_, i64>(11)? != 0,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let mut pp_stmt = conn.prepare(
        "SELECT id, target, receipt_layout, paper_width_mm, paper_chars_per_line,
                header_text, footer_text, show_tax_breakdown, show_customer_details,
                show_kot_item_prices, auto_print, copies
         FROM print_profiles ORDER BY target ASC",
    )?;
    base.print_profiles = pp_stmt
        .query_map([], |r| {
            Ok(PrintProfileDto {
                id: r.get(0)?,
                target: r.get(1)?,
                receipt_layout: r.get(2)?,
                paper_width_mm: r.get(3)?,
                paper_chars_per_line: r.get(4)?,
                header_text: r.get(5)?,
                footer_text: r.get(6)?,
                show_tax_breakdown: r.get::<_, i64>(7)? != 0,
                show_customer_details: r.get::<_, i64>(8)? != 0,
                show_kot_item_prices: r.get::<_, i64>(9)? != 0,
                auto_print: r.get::<_, i64>(10)? != 0,
                copies: r.get(11)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let mut tg_stmt = conn.prepare(
        "SELECT id, name, tax_regime, components_json, is_default
         FROM tax_groups ORDER BY is_default DESC, name ASC",
    )?;
    base.tax_groups = tg_stmt
        .query_map([], |r| {
            let comps_json: String = r.get(3)?;
            let components: Vec<TaxComponentDef> =
                serde_json::from_str(&comps_json).unwrap_or_default();
            Ok(TaxGroupDto {
                id: r.get(0)?,
                name: r.get(1)?,
                tax_regime: r.get(2)?,
                components,
                is_default: r.get::<_, i64>(4)? != 0,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let mut ch_stmt = conn.prepare(
        "SELECT code, label, requires_table, requires_address, requires_phone, is_active, display_order
         FROM order_channels ORDER BY display_order ASC",
    )?;
    base.channels = ch_stmt
        .query_map([], |r| {
            Ok(OrderChannelDto {
                code: r.get(0)?,
                label: r.get(1)?,
                requires_table: r.get::<_, i64>(2)? != 0,
                requires_address: r.get::<_, i64>(3)? != 0,
                requires_phone: r.get::<_, i64>(4)? != 0,
                is_active: r.get::<_, i64>(5)? != 0,
                display_order: r.get(6)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let mut ac_stmt = conn.prepare(
        "SELECT id, code, name, calc_mode, value_minor_or_bps, tax_group_id,
                applies_channels_json, is_default_enabled, is_active
         FROM additional_charges ORDER BY name ASC",
    )?;
    base.additional_charges = ac_stmt
        .query_map([], |r| {
            let ch_json: String = r.get(6)?;
            let applies_channels: Vec<String> = serde_json::from_str(&ch_json).unwrap_or_default();
            Ok(AdditionalChargeDto {
                id: r.get(0)?,
                code: r.get(1)?,
                name: r.get(2)?,
                calc_mode: r.get(3)?,
                value_minor_or_bps: r.get(4)?,
                tax_group_id: r.get(5)?,
                applies_channels,
                is_default_enabled: r.get::<_, i64>(7)? != 0,
                is_active: r.get::<_, i64>(8)? != 0,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let mut pm_stmt = conn.prepare(
        "SELECT code, name, is_credit, requires_reference, requires_customer, is_active, display_order
         FROM payment_methods ORDER BY display_order ASC, name ASC",
    )?;
    base.payment_methods = pm_stmt
        .query_map([], |r| {
            Ok(PaymentMethodDto {
                code: r.get(0)?,
                name: r.get(1)?,
                is_credit: r.get::<_, i64>(2)? != 0,
                requires_reference: r.get::<_, i64>(3)? != 0,
                requires_customer: r.get::<_, i64>(4)? != 0,
                is_active: r.get::<_, i64>(5)? != 0,
                display_order: r.get(6)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let mut ks_stmt = conn.prepare(
        "SELECT code, name, display_order, is_active
         FROM kitchen_stations ORDER BY display_order ASC, name ASC",
    )?;
    base.kitchen_stations = ks_stmt
        .query_map([], |r| {
            Ok(KitchenStationDto {
                code: r.get(0)?,
                name: r.get(1)?,
                display_order: r.get(2)?,
                is_active: r.get::<_, i64>(3)? != 0,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let mut cr_stmt = conn.prepare(
        "SELECT id, reason, display_order, is_active
         FROM cancellation_reasons ORDER BY display_order ASC, reason ASC",
    )?;
    base.cancellation_reasons = cr_stmt
        .query_map([], |r| {
            Ok(CancellationReasonDto {
                id: r.get(0)?,
                reason: r.get(1)?,
                display_order: r.get(2)?,
                is_active: r.get::<_, i64>(3)? != 0,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    Ok(Some(base))
}

pub fn load_outlet_settings(conn: &Connection) -> DbResult<OutletSettingsDto> {
    load_outlet_settings_opt(conn)?
        .ok_or_else(|| DbError::BadRequest("outlet not initialized; run /setup/initialize first".into()))
}

fn map_staff_row(r: &Row<'_>) -> Result<StaffWithRole, rusqlite::Error> {
    let id_str: String = r.get(0)?;
    let role_perms_json: String = r.get(6)?;
    let overrides_json: String = r.get(7)?;
    Ok(StaffWithRole {
        id: Uuid::parse_str(&id_str).unwrap_or_else(|_| new_uuid_v7()),
        username: r.get(1)?,
        name: r.get(2)?,
        role_id: r.get(3)?,
        role_name: r.get(4)?,
        is_super_role: r.get::<_, i64>(5)? != 0,
        role_permissions: serde_json::from_str(&role_perms_json).unwrap_or_default(),
        explicit_overrides: serde_json::from_str(&overrides_json).unwrap_or_default(),
        max_discount_pct: r.get(8)?,
        max_void_minor: r.get(9)?,
        password_hash: r.get(10)?,
        pin_hash: r.get(11)?,
        is_active: r.get::<_, i64>(12)? != 0,
        updated_at: r.get(13)?,
    })
}

pub fn load_staff_by_id(conn: &Connection, staff_id: &str) -> DbResult<Option<StaffWithRole>> {
    let row = conn
        .query_row(
            "SELECT s.id, s.username, s.name, s.role_id, r.name, r.is_super_role,
                    r.permissions_json, s.explicit_overrides_json, r.max_discount_pct,
                    r.max_void_minor, s.password_hash, s.pin_hash, s.is_active, s.updated_at
             FROM staff s
             JOIN roles r ON r.id = s.role_id
             WHERE s.id = ?1",
            rusqlite::params![staff_id],
            map_staff_row,
        )
        .optional()?;
    Ok(row)
}

pub fn load_staff_with_roles(conn: &Connection) -> DbResult<Vec<StaffWithRole>> {
    let mut stmt = conn.prepare(
        "SELECT s.id, s.username, s.name, s.role_id, r.name, r.is_super_role,
                r.permissions_json, s.explicit_overrides_json, r.max_discount_pct,
                r.max_void_minor, s.password_hash, s.pin_hash, s.is_active, s.updated_at
         FROM staff s
         JOIN roles r ON r.id = s.role_id
         ORDER BY s.name ASC",
    )?;
    let rows = stmt
        .query_map([], map_staff_row)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

fn table_missing_column(conn: &Connection, table: &str, column: &str) -> DbResult<bool> {
    let sql = format!("PRAGMA table_info({table})");
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query([])?;
    let mut exists = false;
    while let Some(row) = rows.next()? {
        exists = true;
        let name: String = row.get(1)?;
        if name == column {
            return Ok(false);
        }
    }
    Ok(exists)
}

fn ensure_schema_upgrades(conn: &Connection) -> DbResult<()> {
    if table_missing_column(conn, "order_items", "invoiced_discount_minor")? {
        conn.execute(
            "ALTER TABLE order_items ADD COLUMN invoiced_discount_minor INTEGER NOT NULL DEFAULT 0",
            [],
        )?;
    }
    if table_missing_column(conn, "invoices", "split_group_id")? {
        conn.execute("ALTER TABLE invoices ADD COLUMN split_group_id TEXT", [])?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_invoices_split_group ON invoices(split_group_id)",
            [],
        )?;
    }
    if table_missing_column(conn, "invoices", "bill_discount_minor")? {
        conn.execute(
            "ALTER TABLE invoices ADD COLUMN bill_discount_minor INTEGER NOT NULL DEFAULT 0",
            [],
        )?;
    }
    if table_missing_column(conn, "payments", "tendered_minor")? {
        conn.execute(
            "ALTER TABLE payments ADD COLUMN tendered_minor INTEGER NOT NULL DEFAULT 0",
            [],
        )?;
    }
    if table_missing_column(conn, "invoice_lines", "line_kind")? {
        conn.execute_batch(
            "PRAGMA foreign_keys = OFF;
             BEGIN;
             ALTER TABLE invoice_lines RENAME TO invoice_lines_old;
             CREATE TABLE invoice_lines (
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
             INSERT INTO invoice_lines (id, invoice_id, line_kind, order_item_id, charge_id, item_name_snap, tax_code_snap, tax_regime, qty_thousandths, taxable_minor, tax_total_minor, line_total_minor, tax_components_json)
             SELECT id, invoice_id, 'ITEM', order_item_id, NULL, item_name_snap, tax_code_snap, tax_regime, qty_thousandths, taxable_minor, tax_total_minor, taxable_minor + tax_total_minor, tax_components_json
             FROM invoice_lines_old;
             DROP TABLE invoice_lines_old;
             CREATE INDEX IF NOT EXISTS idx_invoice_lines_inv ON invoice_lines(invoice_id);
             COMMIT;
             PRAGMA foreign_keys = ON;",
        )?;
    }
    Ok(())
}
