use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::Json;
use rasava_core::dto::{
    AckPrintJobRequest, AdditionalChargeDto, CancellationReasonDto, InitializeOutletRequest,
    KitchenStationDto, OrderChannelDto, OutletSettingsDto, PaymentMethodDto, PrintJobView,
    PrintProfileDto, PrinterConfigDto, SetupStatusResponse, TaxGroupDto,
    UpdateOutletSettingsRequest, UpsertAdditionalChargeRequest, UpsertCancellationReasonRequest,
    UpsertKitchenStationRequest, UpsertPaymentMethodRequest, UpsertPrintProfileRequest,
    UpsertTaxGroupRequest,
};
use rasava_core::new_uuid_v7;
use rasava_core::permissions::{has_permission, Permission};
use serde_json::Value;

use crate::auth::load_auth_session;
use crate::db::{
    hash_secret, is_initialized, load_outlet_settings, pricing_mode_str, round_off_mode_str,
    DbError,
};
use crate::mdns::refresh_mdns_advertiser;
use crate::printer::render_escpos_for_payload;
use crate::routes::{queue_outbox, AppState, API_VERSION};

pub async fn setup_status(State(state): State<AppState>) -> Result<Json<SetupStatusResponse>, DbError> {
    let initialized = state.db.read(is_initialized).await?;
    Ok(Json(SetupStatusResponse { initialized }))
}

pub fn initialize_outlet_tx(
    conn: &mut rusqlite::Connection,
    req: &InitializeOutletRequest,
    now_iso: &str,
) -> Result<OutletSettingsDto, DbError> {
    let outlet_code = req.outlet_code.trim().to_uppercase();
    if !(2..=8).contains(&outlet_code.len())
        || !outlet_code
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
    {
        return Err(DbError::BadRequest(
            "outlet_code must be 2..=8 uppercase alphanumeric characters".into(),
        ));
    }
    let dev_code = req.device_code.trim().to_uppercase();
    if dev_code.len() != 1
        || !dev_code
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
    {
        return Err(DbError::BadRequest(
            "device_code must be 1 uppercase alphanumeric character".into(),
        ));
    }
    if !(1..=12).contains(&req.fy_start_month) {
        return Err(DbError::BadRequest("fy_start_month must be 1..=12".into()));
    }
    if req.name.trim().is_empty()
        || req.owner.username.trim().is_empty()
        || req.owner.password.is_empty()
        || req.owner.name.trim().is_empty()
    {
        return Err(DbError::BadRequest(
            "outlet name and owner credentials are required".into(),
        ));
    }

    let tx = conn.transaction()?;
    let existing_outlet: i64 =
        tx.query_row("SELECT COUNT(*) FROM outlet_settings", [], |r| r.get(0))?;
    if existing_outlet > 0 {
        return Err(DbError::Conflict("outlet is already initialized".into()));
    }

    let outlet_id = new_uuid_v7().to_string();
    tx.execute(
        "INSERT INTO outlet_settings (
            id, outlet_id, outlet_code, name, region_code, country_code, currency_code,
            currency_symbol, minor_unit_decimals, locale, license_label, license_no, tax_id,
            grievance_email, hub_code, device_code, tz_offset_minutes, day_cutoff_hhmm,
            fy_start_month, tax_registration_type, tax_enabled, tax_pricing_mode, round_off_mode,
            invoice_number_template, session_ttl_hours, kds_warning_min, kds_overdue_min,
            default_credit_term_days, block_overdue_credit, updated_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30)",
        rusqlite::params![
            1_i64,
            outlet_id,
            outlet_code,
            req.name.trim(),
            req.region_code.trim(),
            req.country_code.trim().to_uppercase(),
            req.currency_code.trim().to_uppercase(),
            req.currency_symbol.trim(),
            i64::from(req.minor_unit_decimals.min(4)),
            req.locale.trim(),
            req.license_label.trim(),
            req.license_no.trim(),
            req.tax_id.trim(),
            req.grievance_email.trim(),
            req.hub_code.trim(),
            dev_code,
            req.tz_offset_minutes,
            req.day_cutoff_hhmm.trim(),
            i64::from(req.fy_start_month),
            req.tax_registration_type.trim().to_uppercase(),
            if req.tax_enabled { 1 } else { 0 },
            pricing_mode_str(req.tax_pricing_mode),
            round_off_mode_str(req.round_off_mode),
            req.invoice_number_template.trim(),
            req.session_ttl_hours.max(1),
            req.kds_warning_min.max(1),
            req.kds_overdue_min.max(1),
            req.default_credit_term_days.max(0),
            if req.block_overdue_credit { 1 } else { 0 },
            now_iso
        ],
    )?;

    for tg in &req.tax_groups {
        tx.execute(
            "INSERT INTO tax_groups (id, name, tax_regime, components_json, is_default, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            rusqlite::params![
                new_uuid_v7().to_string(),
                tg.name.trim(),
                tg.tax_regime.trim().to_uppercase(),
                serde_json::to_string(&tg.components)?,
                if tg.is_default { 1 } else { 0 },
                now_iso
            ],
        )?;
    }

    for ch in &req.channels {
        tx.execute(
            "INSERT INTO order_channels (code, label, requires_table, requires_address, requires_phone, is_active, display_order, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            rusqlite::params![
                ch.code.trim().to_uppercase(),
                ch.label.trim(),
                if ch.requires_table { 1 } else { 0 },
                if ch.requires_address { 1 } else { 0 },
                if ch.requires_phone { 1 } else { 0 },
                if ch.is_active { 1 } else { 0 },
                ch.display_order,
                now_iso
            ],
        )?;
    }

    for pm in &req.payment_methods {
        tx.execute(
            "INSERT INTO payment_methods (code, name, is_credit, requires_reference, requires_customer, is_active, display_order, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            rusqlite::params![
                pm.code.trim().to_uppercase(),
                pm.name.trim(),
                if pm.is_credit { 1 } else { 0 },
                if pm.requires_reference { 1 } else { 0 },
                if pm.requires_customer { 1 } else { 0 },
                if pm.is_active { 1 } else { 0 },
                pm.display_order,
                now_iso
            ],
        )?;
    }

    for ks in &req.kitchen_stations {
        tx.execute(
            "INSERT INTO kitchen_stations (code, name, display_order, is_active, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![
                ks.code.trim().to_uppercase(),
                ks.name.trim(),
                ks.display_order,
                if ks.is_active { 1 } else { 0 },
                now_iso
            ],
        )?;
    }

    for cr in &req.cancellation_reasons {
        tx.execute(
            "INSERT INTO cancellation_reasons (id, reason, display_order, is_active, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![
                new_uuid_v7().to_string(),
                cr.reason.trim(),
                cr.display_order,
                if cr.is_active { 1 } else { 0 },
                now_iso
            ],
        )?;
    }

    for pp in &req.print_profiles {
        tx.execute(
            "INSERT INTO print_profiles (
                id, target, receipt_layout, paper_width_mm, paper_chars_per_line,
                header_text, footer_text, show_tax_breakdown, show_customer_details,
                show_kot_item_prices, auto_print, copies, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            rusqlite::params![
                new_uuid_v7().to_string(),
                pp.target.trim().to_uppercase(),
                pp.receipt_layout.trim(),
                pp.paper_width_mm,
                pp.paper_chars_per_line.clamp(24, 64),
                pp.header_text,
                pp.footer_text,
                if pp.show_tax_breakdown { 1 } else { 0 },
                if pp.show_customer_details { 1 } else { 0 },
                if pp.show_kot_item_prices { 1 } else { 0 },
                if pp.auto_print { 1 } else { 0 },
                pp.copies.clamp(1, 5),
                now_iso
            ],
        )?;
    }

    let owner_role_id = new_uuid_v7().to_string();
    tx.execute(
        "INSERT INTO roles (id, name, description, is_system, is_super_role, permissions_json, max_discount_pct, max_void_minor, updated_at)
         VALUES (?1, 'Owner', 'Unrestricted outlet owner account', 1, 1, '[\"*\"]', 100.0, 9223372036854775807, ?2)",
        rusqlite::params![owner_role_id, now_iso],
    )?;

    let pin_hash = req
        .owner
        .pin
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(hash_secret);
    tx.execute(
        "INSERT INTO staff (id, username, name, role_id, password_hash, pin_hash, explicit_overrides_json, is_active, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, '[]', 1, ?7)",
        rusqlite::params![
            new_uuid_v7().to_string(),
            req.owner.username.trim(),
            req.owner.name.trim(),
            owner_role_id,
            hash_secret(&req.owner.password),
            pin_hash,
            now_iso
        ],
    )?;

    tx.commit()?;
    load_outlet_settings(conn)
}

pub async fn initialize_outlet(
    State(state): State<AppState>,
    Json(req): Json<InitializeOutletRequest>,
) -> Result<Json<OutletSettingsDto>, DbError> {
    let now_iso = state.adjusted_utc_now().to_rfc3339();
    let dto = state
        .db
        .write(move |conn| initialize_outlet_tx(conn, &req, &now_iso))
        .await?;

    if state.listen_port > 0 {
        refresh_mdns_advertiser(
            &state.mdns_daemon,
            &dto.hub_code,
            &dto.outlet_code,
            &dto.name,
            API_VERSION,
            state.listen_port,
            true,
        );
    }
    Ok(Json(dto))
}

pub async fn get_settings(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<OutletSettingsDto>, DbError> {
    let secret = state.jwt_secret.clone();
    let settings = state
        .db
        .read(move |conn| {
            let _ = load_auth_session(conn, &headers, &secret)?;
            load_outlet_settings(conn)
        })
        .await?;
    Ok(Json(settings))
}

pub async fn update_settings(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<UpdateOutletSettingsRequest>,
) -> Result<Json<OutletSettingsDto>, DbError> {
    if !(1..=12).contains(&req.fy_start_month) {
        return Err(DbError::BadRequest("fy_start_month must be 1..=12".into()));
    }
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let updated = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::SettingsManage)?;
            conn.execute(
                "UPDATE outlet_settings
                 SET name = ?1, region_code = ?2, country_code = ?3, currency_code = ?4,
                     currency_symbol = ?5, minor_unit_decimals = ?6, locale = ?7, license_label = ?8,
                     license_no = ?9, tax_id = ?10, grievance_email = ?11, tz_offset_minutes = ?12,
                     day_cutoff_hhmm = ?13, fy_start_month = ?14, tax_registration_type = ?15,
                     tax_enabled = ?16, tax_pricing_mode = ?17, round_off_mode = ?18,
                     invoice_number_template = ?19, session_ttl_hours = ?20, kds_warning_min = ?21,
                     kds_overdue_min = ?22, default_credit_term_days = ?23, block_overdue_credit = ?24,
                     updated_at = ?25
                 WHERE id = 1",
                rusqlite::params![
                    req.name.trim(),
                    req.region_code.trim(),
                    req.country_code.trim().to_uppercase(),
                    req.currency_code.trim().to_uppercase(),
                    req.currency_symbol.trim(),
                    i64::from(req.minor_unit_decimals.min(4)),
                    req.locale.trim(),
                    req.license_label.trim(),
                    req.license_no.trim(),
                    req.tax_id.trim(),
                    req.grievance_email.trim(),
                    req.tz_offset_minutes,
                    req.day_cutoff_hhmm.trim(),
                    i64::from(req.fy_start_month),
                    req.tax_registration_type.trim().to_uppercase(),
                    if req.tax_enabled { 1 } else { 0 },
                    pricing_mode_str(req.tax_pricing_mode),
                    round_off_mode_str(req.round_off_mode),
                    req.invoice_number_template.trim(),
                    req.session_ttl_hours.max(1),
                    req.kds_warning_min.max(1),
                    req.kds_overdue_min.max(1),
                    req.default_credit_term_days.max(0),
                    if req.block_overdue_credit { 1 } else { 0 },
                    now
                ],
            )?;
            let dto = load_outlet_settings(conn)?;
            queue_outbox(conn, "OUTLET_SETTINGS_UPDATED", serde_json::to_value(&dto)?, &now)?;
            Ok(dto)
        })
        .await?;
    if state.listen_port > 0 {
        refresh_mdns_advertiser(
            &state.mdns_daemon,
            &updated.hub_code,
            &updated.outlet_code,
            &updated.name,
            API_VERSION,
            state.listen_port,
            true,
        );
    }
    state.emit_topics(&["settings", "orders"], "SETTINGS_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(updated))
}

pub async fn create_tax_group(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<UpsertTaxGroupRequest>,
) -> Result<Json<TaxGroupDto>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let regime = req.tax_regime.trim().to_uppercase();
    let dto = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::SettingsManage)?;
            let id = new_uuid_v7().to_string();
            let comps_json = serde_json::to_string(&req.components)?;
            if req.is_default {
                conn.execute("UPDATE tax_groups SET is_default = 0", [])?;
            }
            conn.execute(
                "INSERT INTO tax_groups (id, name, tax_regime, components_json, is_default, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                rusqlite::params![
                    id,
                    req.name.trim(),
                    regime,
                    comps_json,
                    if req.is_default { 1 } else { 0 },
                    now
                ],
            )?;
            Ok(TaxGroupDto {
                id,
                name: req.name.trim().to_string(),
                tax_regime: regime,
                components: req.components,
                is_default: req.is_default,
            })
        })
        .await?;
    state.emit_topics(&["settings"], "TAX_GROUP_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(dto))
}

pub async fn update_tax_group(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<UpsertTaxGroupRequest>,
) -> Result<Json<TaxGroupDto>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let regime = req.tax_regime.trim().to_uppercase();
    let dto = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::SettingsManage)?;
            let comps_json = serde_json::to_string(&req.components)?;
            if req.is_default {
                conn.execute("UPDATE tax_groups SET is_default = 0", [])?;
            }
            let affected = conn.execute(
                "UPDATE tax_groups SET name = ?2, tax_regime = ?3, components_json = ?4, is_default = ?5, updated_at = ?6 WHERE id = ?1",
                rusqlite::params![
                    id,
                    req.name.trim(),
                    regime,
                    comps_json,
                    if req.is_default { 1 } else { 0 },
                    now
                ],
            )?;
            if affected == 0 {
                return Err(DbError::NotFound("tax group not found".into()));
            }
            Ok(TaxGroupDto {
                id,
                name: req.name.trim().to_string(),
                tax_regime: regime,
                components: req.components,
                is_default: req.is_default,
            })
        })
        .await?;
    state.emit_topics(&["settings"], "TAX_GROUP_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(dto))
}

pub async fn delete_tax_group(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::SettingsManage)?;
            conn.execute("DELETE FROM tax_groups WHERE id = ?1", rusqlite::params![id])?;
            Ok(())
        })
        .await?;
    state.emit_topics(&["settings"], "TAX_GROUP_DELETED", None, None, serde_json::json!({}));
    Ok(Json(serde_json::json!({ "deleted": true })))
}

pub async fn update_channel(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(code): Path<String>,
    Json(req): Json<OrderChannelDto>,
) -> Result<Json<OrderChannelDto>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let code = code.trim().to_uppercase();
    let dto = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::SettingsManage)?;
            conn.execute(
                "INSERT INTO order_channels (code, label, requires_table, requires_address, requires_phone, is_active, display_order, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT(code) DO UPDATE SET
                   label = excluded.label,
                   requires_table = excluded.requires_table,
                   requires_address = excluded.requires_address,
                   requires_phone = excluded.requires_phone,
                   is_active = excluded.is_active,
                   display_order = excluded.display_order,
                   updated_at = excluded.updated_at",
                rusqlite::params![
                    code,
                    req.label.trim(),
                    if req.requires_table { 1 } else { 0 },
                    if req.requires_address { 1 } else { 0 },
                    if req.requires_phone { 1 } else { 0 },
                    if req.is_active { 1 } else { 0 },
                    req.display_order,
                    now
                ],
            )?;
            Ok(OrderChannelDto { code, ..req })
        })
        .await?;
    state.emit_topics(&["settings"], "CHANNEL_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(dto))
}

pub async fn create_charge(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<UpsertAdditionalChargeRequest>,
) -> Result<Json<AdditionalChargeDto>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let dto = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::SettingsManage)?;
            let id = new_uuid_v7().to_string();
            let ch_json = serde_json::to_string(&req.applies_channels)?;
            conn.execute(
                "INSERT INTO additional_charges (id, code, name, calc_mode, value_minor_or_bps, tax_group_id, applies_channels_json, is_default_enabled, is_active, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                rusqlite::params![
                    id,
                    req.code.trim().to_uppercase(),
                    req.name.trim(),
                    req.calc_mode,
                    req.value_minor_or_bps.max(0),
                    req.tax_group_id,
                    ch_json,
                    if req.is_default_enabled { 1 } else { 0 },
                    if req.is_active { 1 } else { 0 },
                    now
                ],
            )?;
            Ok(AdditionalChargeDto {
                id,
                code: req.code.trim().to_uppercase(),
                name: req.name.trim().to_string(),
                calc_mode: req.calc_mode,
                value_minor_or_bps: req.value_minor_or_bps.max(0),
                tax_group_id: req.tax_group_id,
                applies_channels: req.applies_channels,
                is_default_enabled: req.is_default_enabled,
                is_active: req.is_active,
            })
        })
        .await?;
    state.emit_topics(&["settings"], "CHARGE_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(dto))
}

pub async fn update_charge(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<UpsertAdditionalChargeRequest>,
) -> Result<Json<AdditionalChargeDto>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let dto = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::SettingsManage)?;
            let ch_json = serde_json::to_string(&req.applies_channels)?;
            let affected = conn.execute(
                "UPDATE additional_charges
                 SET code = ?2, name = ?3, calc_mode = ?4, value_minor_or_bps = ?5,
                     tax_group_id = ?6, applies_channels_json = ?7, is_default_enabled = ?8,
                     is_active = ?9, updated_at = ?10
                 WHERE id = ?1",
                rusqlite::params![
                    id,
                    req.code.trim().to_uppercase(),
                    req.name.trim(),
                    req.calc_mode,
                    req.value_minor_or_bps.max(0),
                    req.tax_group_id,
                    ch_json,
                    if req.is_default_enabled { 1 } else { 0 },
                    if req.is_active { 1 } else { 0 },
                    now
                ],
            )?;
            if affected == 0 {
                return Err(DbError::NotFound("charge not found".into()));
            }
            Ok(AdditionalChargeDto {
                id,
                code: req.code.trim().to_uppercase(),
                name: req.name.trim().to_string(),
                calc_mode: req.calc_mode,
                value_minor_or_bps: req.value_minor_or_bps.max(0),
                tax_group_id: req.tax_group_id,
                applies_channels: req.applies_channels,
                is_default_enabled: req.is_default_enabled,
                is_active: req.is_active,
            })
        })
        .await?;
    state.emit_topics(&["settings"], "CHARGE_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(dto))
}

pub async fn delete_charge(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::SettingsManage)?;
            conn.execute("DELETE FROM additional_charges WHERE id = ?1", rusqlite::params![id])?;
            Ok(())
        })
        .await?;
    state.emit_topics(&["settings"], "CHARGE_DELETED", None, None, serde_json::json!({}));
    Ok(Json(serde_json::json!({ "deleted": true })))
}

pub async fn create_payment_method(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<UpsertPaymentMethodRequest>,
) -> Result<Json<PaymentMethodDto>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let code = req.code.trim().to_uppercase();
    if code.is_empty() || req.name.trim().is_empty() {
        return Err(DbError::BadRequest("payment method code and name are required".into()));
    }
    let dto = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::SettingsManage)?;
            conn.execute(
                "INSERT INTO payment_methods (code, name, is_credit, requires_reference, requires_customer, is_active, display_order, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                rusqlite::params![
                    code,
                    req.name.trim(),
                    if req.is_credit { 1 } else { 0 },
                    if req.requires_reference { 1 } else { 0 },
                    if req.requires_customer { 1 } else { 0 },
                    if req.is_active { 1 } else { 0 },
                    req.display_order,
                    now
                ],
            )?;
            Ok(PaymentMethodDto {
                code,
                name: req.name.trim().to_string(),
                is_credit: req.is_credit,
                requires_reference: req.requires_reference,
                requires_customer: req.requires_customer,
                is_active: req.is_active,
                display_order: req.display_order,
            })
        })
        .await?;
    state.emit_topics(&["settings"], "PAYMENT_METHOD_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(dto))
}

pub async fn update_payment_method(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(code): Path<String>,
    Json(req): Json<UpsertPaymentMethodRequest>,
) -> Result<Json<PaymentMethodDto>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let code = code.trim().to_uppercase();
    let dto = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::SettingsManage)?;
            let affected = conn.execute(
                "UPDATE payment_methods
                 SET name = ?2, is_credit = ?3, requires_reference = ?4, requires_customer = ?5,
                     is_active = ?6, display_order = ?7, updated_at = ?8
                 WHERE code = ?1",
                rusqlite::params![
                    code,
                    req.name.trim(),
                    if req.is_credit { 1 } else { 0 },
                    if req.requires_reference { 1 } else { 0 },
                    if req.requires_customer { 1 } else { 0 },
                    if req.is_active { 1 } else { 0 },
                    req.display_order,
                    now
                ],
            )?;
            if affected == 0 {
                return Err(DbError::NotFound("payment method not found".into()));
            }
            Ok(PaymentMethodDto {
                code,
                name: req.name.trim().to_string(),
                is_credit: req.is_credit,
                requires_reference: req.requires_reference,
                requires_customer: req.requires_customer,
                is_active: req.is_active,
                display_order: req.display_order,
            })
        })
        .await?;
    state.emit_topics(&["settings"], "PAYMENT_METHOD_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(dto))
}

pub async fn delete_payment_method(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(code): Path<String>,
) -> Result<Json<Value>, DbError> {
    let secret = state.jwt_secret.clone();
    let code = code.trim().to_uppercase();
    state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::SettingsManage)?;
            conn.execute("DELETE FROM payment_methods WHERE code = ?1", rusqlite::params![code])?;
            Ok(())
        })
        .await?;
    state.emit_topics(&["settings"], "PAYMENT_METHOD_DELETED", None, None, serde_json::json!({}));
    Ok(Json(serde_json::json!({ "deleted": true })))
}

pub async fn create_kitchen_station(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<UpsertKitchenStationRequest>,
) -> Result<Json<KitchenStationDto>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let code = req.code.trim().to_uppercase();
    let dto = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::SettingsManage)?;
            conn.execute(
                "INSERT INTO kitchen_stations (code, name, display_order, is_active, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                rusqlite::params![
                    code,
                    req.name.trim(),
                    req.display_order,
                    if req.is_active { 1 } else { 0 },
                    now
                ],
            )?;
            Ok(KitchenStationDto {
                code,
                name: req.name.trim().to_string(),
                display_order: req.display_order,
                is_active: req.is_active,
            })
        })
        .await?;
    state.emit_topics(&["settings"], "STATION_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(dto))
}

pub async fn update_kitchen_station(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(code): Path<String>,
    Json(req): Json<UpsertKitchenStationRequest>,
) -> Result<Json<KitchenStationDto>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let code = code.trim().to_uppercase();
    let dto = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::SettingsManage)?;
            let affected = conn.execute(
                "UPDATE kitchen_stations SET name = ?2, display_order = ?3, is_active = ?4, updated_at = ?5 WHERE code = ?1",
                rusqlite::params![
                    code,
                    req.name.trim(),
                    req.display_order,
                    if req.is_active { 1 } else { 0 },
                    now
                ],
            )?;
            if affected == 0 {
                return Err(DbError::NotFound("kitchen station not found".into()));
            }
            Ok(KitchenStationDto {
                code,
                name: req.name.trim().to_string(),
                display_order: req.display_order,
                is_active: req.is_active,
            })
        })
        .await?;
    state.emit_topics(&["settings"], "STATION_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(dto))
}

pub async fn delete_kitchen_station(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(code): Path<String>,
) -> Result<Json<Value>, DbError> {
    let secret = state.jwt_secret.clone();
    let code = code.trim().to_uppercase();
    state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::SettingsManage)?;
            conn.execute("DELETE FROM kitchen_stations WHERE code = ?1", rusqlite::params![code])?;
            Ok(())
        })
        .await?;
    state.emit_topics(&["settings"], "STATION_DELETED", None, None, serde_json::json!({}));
    Ok(Json(serde_json::json!({ "deleted": true })))
}

pub async fn create_cancellation_reason(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<UpsertCancellationReasonRequest>,
) -> Result<Json<CancellationReasonDto>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let dto = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::SettingsManage)?;
            let id = new_uuid_v7().to_string();
            conn.execute(
                "INSERT INTO cancellation_reasons (id, reason, display_order, is_active, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                rusqlite::params![
                    id,
                    req.reason.trim(),
                    req.display_order,
                    if req.is_active { 1 } else { 0 },
                    now
                ],
            )?;
            Ok(CancellationReasonDto {
                id,
                reason: req.reason.trim().to_string(),
                display_order: req.display_order,
                is_active: req.is_active,
            })
        })
        .await?;
    state.emit_topics(&["settings"], "REASON_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(dto))
}

pub async fn update_cancellation_reason(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<UpsertCancellationReasonRequest>,
) -> Result<Json<CancellationReasonDto>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let dto = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::SettingsManage)?;
            let affected = conn.execute(
                "UPDATE cancellation_reasons SET reason = ?2, display_order = ?3, is_active = ?4, updated_at = ?5 WHERE id = ?1",
                rusqlite::params![
                    id,
                    req.reason.trim(),
                    req.display_order,
                    if req.is_active { 1 } else { 0 },
                    now
                ],
            )?;
            if affected == 0 {
                return Err(DbError::NotFound("cancellation reason not found".into()));
            }
            Ok(CancellationReasonDto {
                id,
                reason: req.reason.trim().to_string(),
                display_order: req.display_order,
                is_active: req.is_active,
            })
        })
        .await?;
    state.emit_topics(&["settings"], "REASON_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(dto))
}

pub async fn delete_cancellation_reason(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<Value>, DbError> {
    let secret = state.jwt_secret.clone();
    state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::SettingsManage)?;
            conn.execute("DELETE FROM cancellation_reasons WHERE id = ?1", rusqlite::params![id])?;
            Ok(())
        })
        .await?;
    state.emit_topics(&["settings"], "REASON_DELETED", None, None, serde_json::json!({}));
    Ok(Json(serde_json::json!({ "deleted": true })))
}

pub async fn create_print_profile(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<UpsertPrintProfileRequest>,
) -> Result<Json<PrintProfileDto>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let dto = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::SettingsManage)?;
            let id = new_uuid_v7().to_string();
            let target = req.target.trim().to_uppercase();
            conn.execute(
                "INSERT INTO print_profiles (
                    id, target, receipt_layout, paper_width_mm, paper_chars_per_line,
                    header_text, footer_text, show_tax_breakdown, show_customer_details,
                    show_kot_item_prices, auto_print, copies, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                rusqlite::params![
                    id,
                    target,
                    req.receipt_layout.trim(),
                    req.paper_width_mm,
                    req.paper_chars_per_line.clamp(24, 64),
                    req.header_text,
                    req.footer_text,
                    if req.show_tax_breakdown { 1 } else { 0 },
                    if req.show_customer_details { 1 } else { 0 },
                    if req.show_kot_item_prices { 1 } else { 0 },
                    if req.auto_print { 1 } else { 0 },
                    req.copies.clamp(1, 5),
                    now
                ],
            )?;
            Ok(PrintProfileDto {
                id,
                target,
                receipt_layout: req.receipt_layout.trim().to_string(),
                paper_width_mm: req.paper_width_mm,
                paper_chars_per_line: req.paper_chars_per_line.clamp(24, 64),
                header_text: req.header_text,
                footer_text: req.footer_text,
                show_tax_breakdown: req.show_tax_breakdown,
                show_customer_details: req.show_customer_details,
                show_kot_item_prices: req.show_kot_item_prices,
                auto_print: req.auto_print,
                copies: req.copies.clamp(1, 5),
            })
        })
        .await?;
    state.emit_topics(&["settings"], "PRINT_PROFILE_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(dto))
}

pub async fn update_print_profile(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<UpsertPrintProfileRequest>,
) -> Result<Json<PrintProfileDto>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let target = req.target.trim().to_uppercase();
    let dto = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::SettingsManage)?;
            let affected = conn.execute(
                "UPDATE print_profiles
                 SET target = ?2, receipt_layout = ?3, paper_width_mm = ?4, paper_chars_per_line = ?5,
                     header_text = ?6, footer_text = ?7, show_tax_breakdown = ?8, show_customer_details = ?9,
                     show_kot_item_prices = ?10, auto_print = ?11, copies = ?12, updated_at = ?13
                 WHERE id = ?1",
                rusqlite::params![
                    id,
                    target,
                    req.receipt_layout.trim(),
                    req.paper_width_mm,
                    req.paper_chars_per_line.clamp(24, 64),
                    req.header_text,
                    req.footer_text,
                    if req.show_tax_breakdown { 1 } else { 0 },
                    if req.show_customer_details { 1 } else { 0 },
                    if req.show_kot_item_prices { 1 } else { 0 },
                    if req.auto_print { 1 } else { 0 },
                    req.copies.clamp(1, 5),
                    now
                ],
            )?;
            if affected == 0 {
                return Err(DbError::NotFound("print profile not found".into()));
            }
            Ok(PrintProfileDto {
                id,
                target,
                receipt_layout: req.receipt_layout.trim().to_string(),
                paper_width_mm: req.paper_width_mm,
                paper_chars_per_line: req.paper_chars_per_line.clamp(24, 64),
                header_text: req.header_text,
                footer_text: req.footer_text,
                show_tax_breakdown: req.show_tax_breakdown,
                show_customer_details: req.show_customer_details,
                show_kot_item_prices: req.show_kot_item_prices,
                auto_print: req.auto_print,
                copies: req.copies.clamp(1, 5),
            })
        })
        .await?;
    state.emit_topics(&["settings"], "PRINT_PROFILE_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(dto))
}

pub async fn delete_print_profile(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<Value>, DbError> {
    let secret = state.jwt_secret.clone();
    state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::SettingsManage)?;
            conn.execute("DELETE FROM print_profiles WHERE id = ?1", rusqlite::params![id])?;
            Ok(())
        })
        .await?;
    state.emit_topics(&["settings"], "PRINT_PROFILE_DELETED", None, None, serde_json::json!({}));
    Ok(Json(serde_json::json!({ "deleted": true })))
}

pub async fn create_printer(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<PrinterConfigDto>,
) -> Result<Json<PrinterConfigDto>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let dto = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::SettingsManage)?;
            let id = if req.id.trim().is_empty() {
                new_uuid_v7().to_string()
            } else {
                req.id.trim().to_string()
            };
            let st_json = serde_json::to_string(&req.stations)?;
            conn.execute(
                "INSERT INTO printers (id, name, transport, ip_address, port, os_printer_name, paper_spec, print_profile_id, stations_json, fallback_printer_id, opens_cash_drawer, is_active, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                rusqlite::params![
                    id,
                    req.name.trim(),
                    req.transport,
                    req.ip_address,
                    req.port.map(i64::from),
                    req.os_printer_name,
                    req.paper_spec,
                    req.print_profile_id,
                    st_json,
                    req.fallback_printer_id,
                    if req.opens_cash_drawer { 1 } else { 0 },
                    if req.is_active { 1 } else { 0 },
                    now
                ],
            )?;
            Ok(PrinterConfigDto { id, ..req })
        })
        .await?;
    state.emit_topics(&["settings"], "PRINTER_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(dto))
}

pub async fn update_printer(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<PrinterConfigDto>,
) -> Result<Json<PrinterConfigDto>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let dto = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::SettingsManage)?;
            let st_json = serde_json::to_string(&req.stations)?;
            let affected = conn.execute(
                "UPDATE printers
                 SET name = ?2, transport = ?3, ip_address = ?4, port = ?5, os_printer_name = ?6,
                     paper_spec = ?7, print_profile_id = ?8, stations_json = ?9, fallback_printer_id = ?10,
                     opens_cash_drawer = ?11, is_active = ?12, updated_at = ?13
                 WHERE id = ?1",
                rusqlite::params![
                    id,
                    req.name.trim(),
                    req.transport,
                    req.ip_address,
                    req.port.map(i64::from),
                    req.os_printer_name,
                    req.paper_spec,
                    req.print_profile_id,
                    st_json,
                    req.fallback_printer_id,
                    if req.opens_cash_drawer { 1 } else { 0 },
                    if req.is_active { 1 } else { 0 },
                    now
                ],
            )?;
            if affected == 0 {
                return Err(DbError::NotFound("printer not found".into()));
            }
            Ok(PrinterConfigDto { id, ..req })
        })
        .await?;
    state.emit_topics(&["settings"], "PRINTER_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(dto))
}

pub async fn delete_printer(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::SettingsManage)?;
            conn.execute("DELETE FROM printers WHERE id = ?1", rusqlite::params![id])?;
            Ok(())
        })
        .await?;
    state.emit_topics(&["settings"], "PRINTER_DELETED", None, None, serde_json::json!({}));
    Ok(Json(serde_json::json!({ "deleted": true })))
}

fn require_print_job_access(session: &crate::auth::AuthSession) -> Result<(), DbError> {
    let ok = [
        Permission::SettingsManage,
        Permission::PosOrder,
        Permission::PosSettle,
        Permission::KdsManage,
    ]
    .into_iter()
    .any(|perm| {
        has_permission(
            session.staff.is_super_role,
            &session.staff.role_permissions,
            &session.staff.explicit_overrides,
            perm,
        )
    });
    if !ok {
        return Err(DbError::Forbidden("missing print queue permission".into()));
    }
    Ok(())
}

pub async fn list_print_jobs(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<PrintJobView>>, DbError> {
    let secret = state.jwt_secret.clone();
    let jobs = state
        .db
        .read(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            require_print_job_access(&session)?;
            let mut stmt = conn.prepare(
                "SELECT id, printer_id, job_kind, status, attempts, last_error, payload_json, created_at
                 FROM print_jobs ORDER BY created_at DESC LIMIT 50",
            )?;
            let rows = stmt
                .query_map([], |r| {
                    let payload_str: String = r.get(6)?;
                    Ok(PrintJobView {
                        id: r.get(0)?,
                        printer_id: r.get(1)?,
                        job_kind: r.get(2)?,
                        status: r.get(3)?,
                        attempts: r.get(4)?,
                        last_error: r.get(5)?,
                        payload: serde_json::from_str(&payload_str).unwrap_or(Value::Null),
                        created_at: r.get(7)?,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(rows)
        })
        .await?;
    Ok(Json(jobs))
}

pub async fn retry_print_job(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(job_id): Path<String>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            require_print_job_access(&session)?;
            let updated = conn.execute(
                "UPDATE print_jobs SET status = 'PENDING', attempts = 0, last_error = NULL WHERE id = ?1",
                rusqlite::params![job_id],
            )?;
            if updated == 0 {
                return Err(DbError::NotFound("print job not found".into()));
            }
            Ok(())
        })
        .await?;
    state.print_notify.notify_one();
    state.emit_topics(&["settings", "print_jobs"], "PRINT_JOB_RETRIED", None, None, serde_json::json!({}));
    Ok(Json(serde_json::json!({ "requeued": true })))
}

pub async fn retry_all_failed_print_jobs(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    let count = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            require_print_job_access(&session)?;
            let updated = conn.execute(
                "UPDATE print_jobs SET status = 'PENDING', attempts = 0, last_error = NULL WHERE status = 'FAILED'",
                [],
            )?;
            Ok(updated)
        })
        .await?;
    state.print_notify.notify_one();
    state.emit_topics(
        &["settings", "print_jobs"],
        "PRINT_JOBS_RETRIED",
        None,
        None,
        serde_json::json!({ "requeued": count }),
    );
    Ok(Json(serde_json::json!({ "requeued": count })))
}

pub async fn ack_print_job(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(job_id): Path<String>,
    Json(req): Json<AckPrintJobRequest>,
) -> Result<Json<Value>, DbError> {
    let secret = state.jwt_secret.clone();
    state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            require_print_job_access(&session)?;
            let status = if req.success { "PRINTED" } else { "FAILED" };
            let updated = conn.execute(
                "UPDATE print_jobs SET status = ?2, attempts = attempts + 1, last_error = ?3 WHERE id = ?1",
                rusqlite::params![job_id, status, req.error],
            )?;
            if updated == 0 {
                return Err(DbError::NotFound("print job not found".into()));
            }
            Ok(())
        })
        .await?;
    state.emit_topics(&["settings", "print_jobs"], "PRINT_JOB_ACK", None, None, serde_json::json!({}));
    Ok(Json(serde_json::json!({ "acknowledged": true })))
}

pub async fn test_print(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(printer_id): Path<String>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let job_id = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::SettingsManage)?;
            let outlet = load_outlet_settings(conn)?;
            let payload = serde_json::json!({
                "message": format!("Test print for {printer_id} on hub {} at {now}", outlet.hub_code)
            });
            let blob = render_escpos_for_payload(
                "TEST",
                &payload,
                outlet.print_profiles.iter().find(|p| p.target == "BILL"),
                &outlet,
            );
            let id = new_uuid_v7().to_string();
            conn.execute(
                "INSERT INTO print_jobs (id, printer_id, job_kind, payload_json, escpos_blob, status, created_at)
                 VALUES (?1, ?2, 'BILL', ?3, ?4, 'PENDING', ?5)",
                rusqlite::params![id, printer_id, payload.to_string(), blob, now],
            )?;
            Ok(id)
        })
        .await?;
    state.print_notify.notify_one();
    Ok(Json(serde_json::json!({ "print_job_id": job_id })))
}

pub async fn create_backup(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now();
    state
        .db
        .read(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::SettingsManage)?;
            Ok(())
        })
        .await?;

    let filename = format!("rasava_backup_{}.db", now.format("%Y%m%d_%H%M%S"));
    let dest = std::path::PathBuf::from("./data/backups").join(&filename);
    state.db.backup_to_path(dest.clone()).await?;
    Ok(Json(serde_json::json!({
        "backup_file": dest.display().to_string(),
        "created_at": now.to_rfc3339()
    })))
}
