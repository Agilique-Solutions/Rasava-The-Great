pub mod auth;
pub mod customers;
pub mod kots;
pub mod menu;
pub mod orders;
pub mod reports;
pub mod reservations;
pub mod settings;
pub mod staff;
pub mod tables;

use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};

use axum::extract::ws::{Message, WebSocket};
use axum::extract::{State, WebSocketUpgrade};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, patch, post, put};
use axum::{Json, Router};
use chrono::{DateTime, Duration, NaiveTime, Utc};
use mdns_sd::ServiceDaemon;
use rasava_core::dto::{HealthResponse, OutletSettingsDto, PrinterConfigDto, WsFloorEvent};
use rasava_core::new_uuid_v7;
use rasava_core::numbering::business_date_for_timestamp;
use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use tokio::sync::{broadcast, Notify};
use tower_http::cors::CorsLayer;
use uuid::Uuid;

use crate::auth::AuthRateLimiter;
use crate::db::{load_outlet_settings_opt, DbError, LocalDb};

pub const API_VERSION: &str = "2.1.0";

#[derive(Clone)]
pub struct AppState {
    pub db: LocalDb,
    pub floor_tx: broadcast::Sender<WsFloorEvent>,
    pub print_notify: Arc<Notify>,
    pub floor_seq: Arc<AtomicI64>,
    pub clock_offset_ms: Arc<AtomicI64>,
    pub jwt_secret: String,
    pub rate_limiter: Arc<AuthRateLimiter>,
    pub mdns_daemon: Arc<Mutex<Option<ServiceDaemon>>>,
    pub listen_port: u16,
}

#[derive(Debug, Serialize)]
struct ApiErrorBody {
    error: String,
}

impl IntoResponse for DbError {
    fn into_response(self) -> Response {
        let status = match &self {
            DbError::NotFound(_) => StatusCode::NOT_FOUND,
            DbError::BadRequest(_) | DbError::Core(_) => StatusCode::BAD_REQUEST,
            DbError::Conflict(_) => StatusCode::CONFLICT,
            DbError::Unauthorized(_) => StatusCode::UNAUTHORIZED,
            DbError::Forbidden(_) => StatusCode::FORBIDDEN,
            DbError::TooManyRequests(_) => StatusCode::TOO_MANY_REQUESTS,
            _ => StatusCode::INTERNAL_SERVER_ERROR,
        };
        (status, Json(ApiErrorBody { error: self.to_string() })).into_response()
    }
}

impl AppState {
    pub fn adjusted_utc_now(&self) -> DateTime<Utc> {
        let offset = self.clock_offset_ms.load(Ordering::Relaxed);
        Utc::now() + Duration::milliseconds(offset)
    }

    pub fn next_floor_seq(&self) -> i64 {
        self.floor_seq.fetch_add(1, Ordering::SeqCst) + 1
    }

    pub fn emit_topics(
        &self,
        topics: &[&str],
        event_type: &str,
        order_id: Option<Uuid>,
        table_id: Option<Uuid>,
        payload: serde_json::Value,
    ) -> i64 {
        let seq = self.next_floor_seq();
        let _ = self.floor_tx.send(WsFloorEvent {
            floor_seq: seq,
            topics: topics.iter().map(|t| (*t).to_string()).collect(),
            event_type: event_type.to_string(),
            order_id,
            table_id,
            payload,
        });
        seq
    }
}

pub fn build_router(state: AppState) -> Router {
    Router::new()
        .route("/health", get(health))
        .route("/setup/status", get(settings::setup_status))
        .route("/setup/initialize", post(settings::initialize_outlet))
        .route("/ws/floor", get(ws_floor))
        // Auth
        .route("/auth/login", post(auth::login))
        .route("/auth/pin-switch", post(auth::pin_switch))
        .route("/auth/logout", post(auth::logout))
        .route("/auth/me", get(auth::me))
        .route("/admin/backup", post(settings::create_backup))
        // Staff & Custom Roles
        .route("/permissions", get(staff::list_permissions))
        .route("/roles", get(staff::list_roles).post(staff::create_role))
        .route("/roles/{id}", put(staff::update_role).delete(staff::delete_role))
        .route("/staff", get(staff::list_staff).post(staff::create_staff))
        .route("/staff/{id}", put(staff::update_staff))
        // Outlet Settings, Tax Groups, Channels, Charges, Payment Methods, Stations, Reasons, Printers
        .route("/settings", get(settings::get_settings).put(settings::update_settings))
        .route("/tax-groups", post(settings::create_tax_group))
        .route("/tax-groups/{id}", put(settings::update_tax_group).delete(settings::delete_tax_group))
        .route("/channels/{code}", put(settings::update_channel))
        .route("/charges", post(settings::create_charge))
        .route("/charges/{id}", put(settings::update_charge).delete(settings::delete_charge))
        .route("/payment-methods", post(settings::create_payment_method))
        .route("/payment-methods/{code}", put(settings::update_payment_method).delete(settings::delete_payment_method))
        .route("/kitchen-stations", post(settings::create_kitchen_station))
        .route("/kitchen-stations/{code}", put(settings::update_kitchen_station).delete(settings::delete_kitchen_station))
        .route("/cancellation-reasons", post(settings::create_cancellation_reason))
        .route("/cancellation-reasons/{id}", put(settings::update_cancellation_reason).delete(settings::delete_cancellation_reason))
        .route("/print-profiles", post(settings::create_print_profile))
        .route("/print-profiles/{id}", put(settings::update_print_profile).delete(settings::delete_print_profile))
        .route("/printers", post(settings::create_printer))
        .route("/printers/{id}", put(settings::update_printer).delete(settings::delete_printer))
        .route("/printers/{id}/test-print", post(settings::test_print))
        .route("/print-jobs", get(settings::list_print_jobs))
        .route("/print-jobs/retry-failed", post(settings::retry_all_failed_print_jobs))
        .route("/print-jobs/{id}/retry", post(settings::retry_print_job))
        .route("/print-jobs/{id}/ack", post(settings::ack_print_job))
        // Menu Catalog
        .route("/menu/categories", get(menu::list_categories).post(menu::create_category))
        .route("/menu/categories/{id}", put(menu::update_category).delete(menu::delete_category))
        .route("/menu", get(menu::list_menu_items).post(menu::create_menu_item))
        .route("/menu/{id}", put(menu::update_menu_item).delete(menu::delete_menu_item))
        .route("/menu/{id}/availability", patch(menu::toggle_availability))
        // Floor Sections & Dining Tables
        .route("/floor-sections", get(tables::list_sections).post(tables::create_section))
        .route("/floor-sections/{id}", put(tables::update_section).delete(tables::delete_section))
        .route("/tables", get(tables::list_tables).post(tables::create_table))
        .route("/tables/{id}", put(tables::update_table).delete(tables::delete_table))
        .route("/tables/{id}/seat", post(tables::seat_table))
        .route("/tables/{id}/party", patch(tables::edit_party))
        .route("/tables/{id}/transfer", post(tables::transfer_table))
        .route("/tables/{id}/merge", post(tables::merge_tables))
        .route("/tables/{id}/unmerge", post(tables::unmerge_table))
        .route("/tables/{id}/mark-served", post(tables::mark_served))
        .route("/tables/{id}/reopen", post(tables::reopen_table))
        .route("/tables/{id}/vacate", post(tables::vacate_table))
        // Orders, Local-Cart KOTs, Petpooja Split Invoices & Payments
        .route("/orders", get(orders::list_orders).post(orders::create_order))
        .route("/orders/{id}", get(orders::get_order_detail))
        .route("/orders/{id}/guest", patch(orders::update_order_guest))
        .route("/orders/{id}/dispatch", patch(orders::update_dispatch_status))
        .route("/orders/{id}/charges", post(orders::apply_order_charges))
        .route("/orders/{id}/items", post(orders::add_order_item))
        .route(
            "/orders/{id}/items/{item_id}",
            patch(orders::update_order_item).delete(orders::delete_order_item),
        )
        .route("/orders/{id}/fire-kot", post(orders::fire_kot))
        .route("/orders/{id}/discount", post(orders::apply_discount))
        .route("/orders/{id}/comp-item", post(orders::comp_item))
        .route("/orders/{id}/void-item", post(orders::void_item))
        .route("/orders/{id}/cancel", post(orders::cancel_order))
        .route("/orders/{id}/reopen", post(orders::reopen_order))
        .route("/orders/{id}/settle", post(orders::settle_order))
        .route("/orders/{id}/proforma", get(orders::get_order_proforma))
        .route("/orders/{id}/invoice", post(orders::create_invoice))
        .route("/orders/{id}/invoices/preview-split", post(orders::preview_split_invoices))
        .route("/orders/{id}/invoices/split", post(orders::split_invoices))
        .route("/invoices", get(orders::list_invoices))
        .route("/invoices/{id}/receipt", get(orders::get_invoice_receipt))
        .route("/invoices/{id}/payments", post(orders::record_payments))
        .route("/invoices/{id}/refund", post(orders::refund_invoice))
        .route("/invoices/{id}/reprint", post(orders::reprint_invoice))
        .route("/invoices/{id}/cancel", post(orders::cancel_invoice))
        .route("/invoices/{id}/credit-note", post(orders::issue_credit_note))
        // KDS
        .route("/kots", get(kots::list_kots))
        .route("/kots/{id}/bump", post(kots::bump_kot))
        .route("/kots/{id}/revert", post(kots::revert_kot))
        // Customers, Addresses & Credit Ledger
        .route("/customers", get(customers::list_customers).post(customers::create_customer))
        .route("/customers/{id}", get(customers::get_customer).put(customers::update_customer))
        .route("/customers/{id}/addresses", post(customers::add_address))
        .route("/customers/{id}/addresses/{addr_id}", delete(customers::delete_address))
        .route("/customers/{id}/ledger", get(customers::list_ledger))
        .route("/customers/{id}/credit-settle", post(customers::settle_credit))
        // Reservations & Waitlist
        .route("/reservations", get(reservations::list_reservations).post(reservations::create_reservation))
        .route("/reservations/availability", get(reservations::check_availability))
        .route("/reservations/{id}/status", patch(reservations::update_reservation_status))
        .route("/waitlist", get(reservations::list_waitlist).post(reservations::create_waitlist))
        .route("/waitlist/{id}/seat", post(reservations::seat_waitlist))
        .route("/waitlist/{id}", delete(reservations::delete_waitlist))
        // Reports
        .route("/reports/sales", get(reports::sales_summary))
        .route("/reports/items", get(reports::item_sales_summary))
        .route("/reports/tax", get(reports::tax_summary))
        .route("/reports/audit", get(reports::audit_report))
        .layer(CorsLayer::permissive())
        .with_state(state)
}

pub fn parse_cutoff(hhmm: &str) -> NaiveTime {
    NaiveTime::parse_from_str(hhmm, "%H:%M")
        .or_else(|_| NaiveTime::parse_from_str(hhmm, "%H:%M:%S"))
        .unwrap_or_else(|_| NaiveTime::from_hms_opt(0, 0, 0).expect("valid midnight time"))
}

pub fn compute_business_date(outlet: &OutletSettingsDto, utc_now: DateTime<Utc>) -> String {
    let cutoff = parse_cutoff(&outlet.day_cutoff_hhmm);
    business_date_for_timestamp(utc_now, outlet.tz_offset_minutes, cutoff)
        .format("%Y-%m-%d")
        .to_string()
}

pub fn find_printer_id(printers: &[PrinterConfigDto], station: &str) -> Option<String> {
    printers
        .iter()
        .find(|p| p.is_active && p.stations.iter().any(|s| s == station))
        .or_else(|| printers.iter().find(|p| p.is_active))
        .map(|p| p.id.clone())
}

pub fn next_counter(tx: &rusqlite::Transaction<'_>, key: &str) -> Result<u64, DbError> {
    tx.execute(
        "INSERT INTO counters (counter_key, last_seq) VALUES (?1, 1)
         ON CONFLICT(counter_key) DO UPDATE SET last_seq = last_seq + 1",
        rusqlite::params![key],
    )?;
    let seq: i64 = tx.query_row(
        "SELECT last_seq FROM counters WHERE counter_key = ?1",
        rusqlite::params![key],
        |r| r.get(0),
    )?;
    Ok(seq as u64)
}

pub fn extract_idempotency_key(headers: &HeaderMap) -> Option<String> {
    headers
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

pub fn lookup_idempotency(
    conn: &Connection,
    scope: &str,
    key: Option<&str>,
) -> Result<Option<String>, DbError> {
    let Some(k) = key else {
        return Ok(None);
    };
    let res = conn
        .query_row(
            "SELECT response_json FROM idempotency_keys WHERE scope = ?1 AND idempotency_key = ?2",
            rusqlite::params![scope, k],
            |r| r.get::<_, String>(0),
        )
        .optional()?;
    Ok(res)
}

pub fn store_idempotency(
    conn: &Connection,
    scope: &str,
    key: Option<&str>,
    response_json: &str,
    now_iso: &str,
) -> Result<(), DbError> {
    let Some(k) = key else {
        return Ok(());
    };
    conn.execute(
        "INSERT OR IGNORE INTO idempotency_keys (scope, idempotency_key, response_json, created_at)
         VALUES (?1, ?2, ?3, ?4)",
        rusqlite::params![scope, k, response_json, now_iso],
    )?;
    Ok(())
}

pub fn queue_outbox(
    conn: &Connection,
    event_type: &str,
    payload: serde_json::Value,
    now_iso: &str,
) -> Result<(), DbError> {
    conn.execute(
        "INSERT INTO outbox_events (id, event_type, payload, status, attempts, created_at)
         VALUES (?1, ?2, ?3, 'PENDING', 0, ?4)",
        rusqlite::params![
            new_uuid_v7().to_string(),
            event_type,
            payload.to_string(),
            now_iso
        ],
    )?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub fn record_audit_log(
    conn: &Connection,
    business_date: &str,
    kind: &str,
    reference: &str,
    actor_id: &str,
    actor_name: &str,
    approver: Option<(&str, &str)>,
    amount_minor: i64,
    reason: &str,
    occurred_at: &str,
) -> Result<(), DbError> {
    let (approver_id, approver_name) = match approver {
        Some((id, name)) => (Some(id), Some(name)),
        None => (None, None),
    };
    conn.execute(
        "INSERT INTO audit_logs (
            id, business_date, kind, reference, actor_id, actor_name,
            approver_id, approver_name, amount_minor, reason, occurred_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        rusqlite::params![
            new_uuid_v7().to_string(),
            business_date,
            kind,
            reference,
            actor_id,
            actor_name,
            approver_id,
            approver_name,
            amount_minor,
            reason,
            occurred_at
        ],
    )?;
    Ok(())
}

async fn health(State(state): State<AppState>) -> Result<Json<HealthResponse>, DbError> {
    let clock_skew_warn = state.clock_offset_ms.load(Ordering::Relaxed).abs() > 60_000;
    let resp = state
        .db
        .read(move |conn| {
            let outlet_opt = load_outlet_settings_opt(conn)?;
            let outbox_pending: i64 = conn.query_row(
                "SELECT COUNT(*) FROM outbox_events WHERE status = 'PENDING'",
                [],
                |r| r.get(0),
            )?;
            let (initialized, hub_code, outlet_id) = match outlet_opt {
                Some(outlet) => (
                    crate::db::is_initialized(conn)?,
                    Some(outlet.hub_code),
                    Uuid::parse_str(&outlet.outlet_id).ok(),
                ),
                None => (false, None, None),
            };
            Ok(HealthResponse {
                status: "ok".into(),
                initialized,
                api_version: API_VERSION.into(),
                hub_code,
                outlet_id,
                outbox_pending,
                clock_skew_warn,
            })
        })
        .await?;
    Ok(Json(resp))
}

async fn ws_floor(ws: WebSocketUpgrade, State(state): State<AppState>) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_ws(socket, state))
}

async fn handle_ws(mut socket: WebSocket, state: AppState) {
    let mut rx = state.floor_tx.subscribe();
    let initial = serde_json::json!({
        "floor_seq": state.floor_seq.load(Ordering::Relaxed),
        "topics": ["tables", "orders", "kots", "menu", "customers", "reservations", "settings"],
        "event_type": "CONNECTED",
        "payload": {}
    });
    if socket
        .send(Message::Text(initial.to_string().into()))
        .await
        .is_err()
    {
        return;
    }

    while let Ok(evt) = rx.recv().await {
        let Ok(txt) = serde_json::to_string(&evt) else {
            continue;
        };
        if socket.send(Message::Text(txt.into())).await.is_err() {
            break;
        }
    }
}
