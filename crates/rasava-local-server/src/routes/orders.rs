use std::collections::BTreeMap;

use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use axum::Json;
use rasava_core::dto::{
    AddOrderItemRequest, AppliedChargeView, ApplyOrderChargesRequest, ApplyOrderDiscountRequest,
    BatchSplitInvoicesResponse, BatchSplitMode, CancelOrderRequest, CompItemRequest,
    CreateInvoiceRequest, CreateInvoiceResponse, CreateOrderRequest, FireKotRequest,
    FireKotResponse, FiredKotSummary, InvoiceLineSplitInput, InvoiceReceiptDto,
    InvoiceReceiptLineDto, OrderDetailView, OrderInvoiceSummary, OrderItemView, OrderSummaryView,
    OutletSettingsDto, RecordPaymentsRequest, RefundInvoiceRequest, SelectedModifierSnap,
    SplitInvoicePreviewPart, SplitInvoicesRequest, SplitPreviewResponse, UpdateDispatchStatusRequest,
    UpdateOrderGuestRequest, UpdateOrderItemRequest, VoidItemRequest,
};
use rasava_core::new_uuid_v7;
use rasava_core::numbering::{
    business_date_for_timestamp, fiscal_year_code, format_invoice_number_with_template,
    format_kot_number, InvoiceDocType,
};
use rasava_core::permissions::{has_permission, Permission};
use rasava_core::tax::{
    allocate_proportional, calculate_global_invoice_taxes, is_exempt_regime, split_amount_minor,
    GlobalInvoiceTaxSummary, GlobalTaxLineInput, SupplyType, TaxComponentAmount, TaxComponentDef,
};
use rusqlite::{Connection, OptionalExtension};
use serde::Deserialize;
use uuid::Uuid;

use crate::auth::{authorize_with_optional_pin, load_auth_session, verify_hash};
use crate::db::{load_outlet_settings, load_staff_with_roles, DbError};
use crate::printer::render_escpos_for_payload;
use crate::routes::kots::fetch_kots_for_query;
use crate::routes::{
    compute_business_date, extract_idempotency_key, find_printer_id, lookup_idempotency,
    next_counter, parse_cutoff, queue_outbox, record_audit_log, store_idempotency, AppState,
};

#[derive(Debug, Deserialize)]
pub struct ReceiptQuery {
    #[serde(default)]
    pub proforma: bool,
}

fn check_order_version(
    conn: &Connection,
    order_id: &str,
    expected_version: Option<i64>,
) -> Result<(), DbError> {
    let cur: i64 = conn
        .query_row(
            "SELECT version FROM orders WHERE id = ?1",
            rusqlite::params![order_id],
            |r| r.get(0),
        )
        .map_err(|_| DbError::NotFound("order not found".into()))?;
    if let Some(exp) = expected_version
        && cur != exp
    {
        return Err(DbError::Conflict(format!(
            "order version mismatch: expected {exp}, found {cur}"
        )));
    }
    Ok(())
}

fn build_tax_components_for_item(
    conn: &Connection,
    tax_group_id: Option<&str>,
    tax_regime: &str,
    rate_bps: i32,
) -> Vec<TaxComponentDef> {
    if let Some(tg_id) = tax_group_id
        && let Ok(comps_json) = conn.query_row(
            "SELECT components_json FROM tax_groups WHERE id = ?1",
            rusqlite::params![tg_id],
            |r| r.get::<_, String>(0),
        )
        && let Ok(comps) = serde_json::from_str::<Vec<TaxComponentDef>>(&comps_json)
    {
        return comps;
    }

    if is_exempt_regime(tax_regime) || rate_bps <= 0 {
        return Vec::new();
    }

    vec![TaxComponentDef {
        code: tax_regime.trim().to_uppercase(),
        name: tax_regime.trim().to_uppercase(),
        rate_bps,
        applies_interstate_only: false,
        applies_intrastate_only: false,
    }]
}

fn compute_applied_charges_with_lines(
    conn: &Connection,
    outlet: &OutletSettingsDto,
    channel: &str,
    subtotal_minor: i64,
    explicit_charge_ids: Option<&[String]>,
) -> (Vec<AppliedChargeView>, Vec<GlobalTaxLineInput>) {
    let mut views = Vec::new();
    let mut tax_lines = Vec::new();

    for ch in &outlet.additional_charges {
        if !ch.is_active {
            continue;
        }
        let selected = match explicit_charge_ids {
            Some(ids) => ids.iter().any(|id| id == &ch.id || id == &ch.code),
            None => {
                ch.is_default_enabled
                    && (ch.applies_channels.is_empty()
                        || ch.applies_channels.iter().any(|c| c == channel))
            }
        };
        if !selected {
            continue;
        }
        let amount_minor = if ch.calc_mode == "PERCENT_SUBTOTAL" {
            ((i128::from(subtotal_minor.max(0)) * i128::from(ch.value_minor_or_bps) + 5_000)
                / 10_000) as i64
        } else {
            ch.value_minor_or_bps.max(0)
        };

        let comps = if let Some(tg_id) = &ch.tax_group_id {
            build_tax_components_for_item(conn, Some(tg_id), "TAX", 0)
        } else {
            Vec::new()
        };
        let regime = if comps.is_empty() {
            "EXEMPT".to_string()
        } else {
            "CHARGE_TAX".to_string()
        };

        let line_input = GlobalTaxLineInput {
            line_id: Uuid::parse_str(&ch.id).unwrap_or_else(|_| new_uuid_v7()),
            name: ch.name.clone(),
            tax_code: ch.code.clone(),
            tax_regime: regime.clone(),
            qty_thousandths: 1000,
            line_net_minor: amount_minor,
            pricing_mode: outlet.tax_pricing_mode,
            components: comps.clone(),
            discount_eligible: false,
        };

        let tax_minor = if outlet.tax_enabled && !comps.is_empty() {
            calculate_global_invoice_taxes(
                std::slice::from_ref(&line_input),
                0,
                if outlet.tax_registration_type == "COMPOSITION" {
                    InvoiceDocType::BillOfSupply
                } else {
                    InvoiceDocType::TaxInvoice
                },
                false,
                outlet.tax_enabled,
                outlet.round_off_mode,
                outlet.minor_unit_decimals,
            )
            .map(|s| s.tax_total_minor)
            .unwrap_or(0)
        } else {
            0
        };

        views.push(AppliedChargeView {
            charge_id: ch.id.clone(),
            code: ch.code.clone(),
            name: ch.name.clone(),
            amount_minor,
            tax_minor,
        });
        tax_lines.push(line_input);
    }

    (views, tax_lines)
}

fn recompute_order_charges_in_tx(
    tx: &rusqlite::Transaction<'_>,
    outlet: &OutletSettingsDto,
    order_id: &str,
    channel: &str,
    explicit_charge_ids: Option<&[String]>,
) -> Result<(), DbError> {
    let subtotal: i64 = tx.query_row(
        "SELECT COALESCE(SUM(CASE WHEN is_complimentary = 1 THEN 0 ELSE (unit_price_minor * qty_thousandths) / 1000 - discount_minor END), 0)
         FROM order_items
         WHERE order_id = ?1 AND kot_status != 'VOID_AFTER_KOT'",
        rusqlite::params![order_id],
        |r| r.get(0),
    )?;
    let chosen_ids: Vec<String> = if let Some(ids) = explicit_charge_ids {
        ids.to_vec()
    } else {
        let existing_json: String = tx.query_row(
            "SELECT applied_charges_json FROM orders WHERE id = ?1",
            rusqlite::params![order_id],
            |r| r.get(0),
        )?;
        let existing: Vec<AppliedChargeView> =
            serde_json::from_str(&existing_json).unwrap_or_default();
        existing.into_iter().map(|c| c.charge_id).collect()
    };
    let (recomputed, _) =
        compute_applied_charges_with_lines(tx, outlet, channel, subtotal, Some(&chosen_ids));
    tx.execute(
        "UPDATE orders SET applied_charges_json = ?2 WHERE id = ?1",
        rusqlite::params![order_id, serde_json::to_string(&recomputed)?],
    )?;
    Ok(())
}

fn enqueue_print_job(
    tx: &rusqlite::Transaction<'_>,
    outlet: &OutletSettingsDto,
    station: &str,
    job_kind: &str,
    payload: serde_json::Value,
    now_iso: &str,
) -> Result<(), DbError> {
    let Some(printer_id) = find_printer_id(&outlet.printers, station) else {
        return Ok(());
    };
    let printer = outlet.printers.iter().find(|p| p.id == printer_id);
    let profile = printer
        .and_then(|p| p.print_profile_id.as_deref())
        .and_then(|pid| outlet.print_profiles.iter().find(|pp| pp.id == pid))
        .or_else(|| outlet.print_profiles.iter().find(|pp| pp.target == job_kind));
    if profile.is_some_and(|p| !p.auto_print) {
        return Ok(());
    }

    let blob = if printer.is_some_and(|p| p.transport == "TCP_9100") {
        render_escpos_for_payload(job_kind, &payload, profile, outlet)
    } else {
        Vec::new()
    };
    let copies = profile.map(|p| p.copies.max(1)).unwrap_or(1);
    for _ in 0..copies {
        tx.execute(
            "INSERT INTO print_jobs (id, printer_id, job_kind, payload_json, escpos_blob, status, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 'PENDING', ?6)",
            rusqlite::params![
                new_uuid_v7().to_string(),
                printer_id,
                job_kind,
                payload.to_string(),
                blob,
                now_iso
            ],
        )?;
    }
    Ok(())
}

struct OrderHeaderRow {
    id: String,
    order_number: String,
    business_date: String,
    table_id: Option<String>,
    table_code: Option<String>,
    channel: String,
    status: String,
    delivery_dispatch_status: Option<String>,
    version: i64,
    pax: Option<i64>,
    customer_id: Option<String>,
    guest_name: Option<String>,
    guest_phone: Option<String>,
    delivery_address: Option<String>,
    notes: Option<String>,
    charges_json: String,
    discount_minor: i64,
    opened_at: String,
}

struct StationKotLine {
    item_id: String,
    name: String,
    qty_th: i64,
    unit_price_minor: i64,
    note: Option<String>,
}

struct SplitBatchComputed {
    parts: Vec<(String, GlobalInvoiceTaxSummary, bool)>,
    doc_type: InvoiceDocType,
    tax_jurisdiction: String,
}

struct ReceiptHeaderRow {
    invoice_number: String,
    doc_type: String,
    invoice_date: String,
    issued_at: String,
    supply_type: String,
    buyer_tax_id: Option<String>,
    taxable_minor: i64,
    tax_total_minor: i64,
    round_off_minor: i64,
    total_minor: i64,
    reprint_count: i64,
    tax_breakdown_json: String,
    order_number: String,
    table_code: Option<String>,
    channel: String,
    paid_minor: i64,
}

pub fn load_order_detail_sync(conn: &Connection, order_id: &str) -> Result<OrderDetailView, DbError> {
    let outlet = load_outlet_settings(conn)?;
    let hdr = conn
        .query_row(
            "SELECT o.id, o.order_number, o.business_date, o.table_id, t.table_code, o.channel,
                    o.status, o.delivery_dispatch_status, o.version, o.pax, o.customer_id,
                    o.guest_name, o.guest_phone, o.delivery_address, o.notes,
                    o.applied_charges_json, o.discount_minor, o.opened_at
             FROM orders o
             LEFT JOIN dining_tables t ON t.id = o.table_id
             WHERE o.id = ?1",
            rusqlite::params![order_id],
            |r| {
                Ok(OrderHeaderRow {
                    id: r.get(0)?,
                    order_number: r.get(1)?,
                    business_date: r.get(2)?,
                    table_id: r.get(3)?,
                    table_code: r.get(4)?,
                    channel: r.get(5)?,
                    status: r.get(6)?,
                    delivery_dispatch_status: r.get(7)?,
                    version: r.get(8)?,
                    pax: r.get(9)?,
                    customer_id: r.get(10)?,
                    guest_name: r.get(11)?,
                    guest_phone: r.get(12)?,
                    delivery_address: r.get(13)?,
                    notes: r.get(14)?,
                    charges_json: r.get(15)?,
                    discount_minor: r.get(16)?,
                    opened_at: r.get(17)?,
                })
            },
        )
        .map_err(|_| DbError::NotFound("order not found".into()))?;

    let applied_charges: Vec<AppliedChargeView> =
        serde_json::from_str(&hdr.charges_json).unwrap_or_default();

    let mut item_stmt = conn.prepare(
        "SELECT id, menu_item_id, name_snap, tax_code_snap, tax_regime_snap, tax_rate_bps,
                tax_components_json, kitchen_station, qty_thousandths, invoiced_qty_th,
                unit_price_minor, discount_minor, is_complimentary, complimentary_reason,
                seat_number, modifiers_json, note, kot_status, void_reason
         FROM order_items
         WHERE order_id = ?1
         ORDER BY rowid ASC",
    )?;
    let raw_items = item_stmt
        .query_map(rusqlite::params![order_id], |r| {
            let comps_json: String = r.get(6)?;
            let mods_json: String = r.get(15)?;
            let comps: Vec<TaxComponentDef> =
                serde_json::from_str(&comps_json).unwrap_or_default();
            let mods: Vec<SelectedModifierSnap> =
                serde_json::from_str(&mods_json).unwrap_or_default();
            let view = OrderItemView {
                id: r.get(0)?,
                menu_item_id: r.get(1)?,
                name: r.get(2)?,
                tax_code: r.get(3)?,
                tax_regime: r.get(4)?,
                tax_rate_bps: r.get(5)?,
                kitchen_station: r.get(7)?,
                qty_thousandths: r.get(8)?,
                invoiced_qty_th: r.get(9)?,
                unit_price_minor: r.get(10)?,
                discount_minor: r.get(11)?,
                is_complimentary: r.get::<_, i64>(12)? != 0,
                complimentary_reason: r.get(13)?,
                seat_number: r.get(14)?,
                selected_modifiers: mods,
                note: r.get(16)?,
                kot_status: r.get(17)?,
                void_reason: r.get(18)?,
            };
            Ok((view, comps))
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let items: Vec<OrderItemView> = raw_items.iter().map(|(v, _)| v.clone()).collect();
    let kots = fetch_kots_for_query(conn, Some(order_id), false)?;

    let mut inv_stmt = conn.prepare(
        "SELECT i.id, i.doc_type, i.invoice_number, i.split_label, i.taxable_minor, i.tax_total_minor,
                i.round_off_minor, i.total_minor,
                COALESCE((SELECT SUM(p.amount_minor) FROM payments p WHERE p.invoice_id = i.id AND p.payment_kind = 'PAYMENT' AND p.status = 'CAPTURED'), 0),
                i.refunded_minor, i.status, i.reprint_count, i.issued_at, i.tax_breakdown_json
         FROM invoices i
         WHERE i.order_id = ?1
         ORDER BY i.issued_at ASC",
    )?;
    let invoices = inv_stmt
        .query_map(rusqlite::params![order_id], |r| {
            let bd_json: String = r.get(13)?;
            let breakdown: Vec<TaxComponentAmount> =
                serde_json::from_str(&bd_json).unwrap_or_default();
            Ok(OrderInvoiceSummary {
                id: r.get(0)?,
                doc_type: r.get(1)?,
                invoice_number: r.get(2)?,
                split_label: r.get(3)?,
                taxable_minor: r.get(4)?,
                tax_total_minor: r.get(5)?,
                round_off_minor: r.get(6)?,
                total_minor: r.get(7)?,
                paid_minor: r.get(8)?,
                refunded_minor: r.get(9)?,
                status: r.get(10)?,
                reprint_count: r.get(11)?,
                issued_at: r.get(12)?,
                tax_breakdown: breakdown,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let mut tax_inputs = Vec::new();
    for (it, comps) in &raw_items {
        if it.kot_status == "VOID_AFTER_KOT" || it.qty_thousandths <= it.invoiced_qty_th {
            continue;
        }
        let unbilled_th = it.qty_thousandths - it.invoiced_qty_th;
        let net = if it.is_complimentary {
            0
        } else {
            ((it.unit_price_minor * unbilled_th) / 1000 - it.discount_minor).max(0)
        };
        tax_inputs.push(GlobalTaxLineInput {
            line_id: Uuid::parse_str(&it.id).unwrap_or_else(|_| new_uuid_v7()),
            name: it.name.clone(),
            tax_code: it.tax_code.clone(),
            tax_regime: it.tax_regime.clone(),
            qty_thousandths: unbilled_th,
            line_net_minor: net,
            pricing_mode: outlet.tax_pricing_mode,
            components: comps.clone(),
            discount_eligible: true,
        });
    }

    let doc_type = if outlet.tax_registration_type == "COMPOSITION" {
        InvoiceDocType::BillOfSupply
    } else {
        InvoiceDocType::TaxInvoice
    };

    let (preview_subtotal_minor, preview_tax_minor, preview_total_minor, preview_tax_breakdown) =
        if tax_inputs.is_empty() {
            (0, 0, 0, Vec::new())
        } else {
            let unbilled_gross: i64 = tax_inputs.iter().map(|l| l.line_net_minor).sum();
            let clamped_disc = hdr.discount_minor.min(unbilled_gross).max(0);
            let sum = calculate_global_invoice_taxes(
                &tax_inputs,
                clamped_disc,
                doc_type,
                false,
                outlet.tax_enabled,
                outlet.round_off_mode,
                outlet.minor_unit_decimals,
            )?;
            (
                sum.taxable_minor,
                sum.tax_total_minor,
                sum.total_minor,
                sum.breakdown,
            )
        };

    let preview_charges_minor: i64 = applied_charges
        .iter()
        .map(|c| c.amount_minor + c.tax_minor)
        .sum();

    Ok(OrderDetailView {
        id: hdr.id,
        order_number: hdr.order_number,
        business_date: hdr.business_date,
        table_id: hdr.table_id,
        table_code: hdr.table_code,
        channel: hdr.channel,
        status: hdr.status,
        delivery_dispatch_status: hdr.delivery_dispatch_status,
        version: hdr.version,
        pax: hdr.pax,
        customer_id: hdr.customer_id,
        guest_name: hdr.guest_name,
        guest_phone: hdr.guest_phone,
        delivery_address: hdr.delivery_address,
        notes: hdr.notes,
        discount_minor: hdr.discount_minor,
        opened_at: hdr.opened_at,
        items,
        kots,
        invoices,
        applied_charges,
        preview_subtotal_minor,
        preview_tax_minor,
        preview_charges_minor,
        preview_total_minor: preview_total_minor + preview_charges_minor,
        preview_tax_breakdown,
    })
}

pub async fn list_orders(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<OrderSummaryView>>, DbError> {
    let secret = state.jwt_secret.clone();
    let list = state
        .db
        .read(move |conn| {
            let _ = load_auth_session(conn, &headers, &secret)?;
            let mut stmt = conn.prepare(
                "SELECT o.id, o.order_number, o.business_date, o.table_id, t.table_code,
                        o.channel, o.status, o.delivery_dispatch_status, o.version,
                        o.guest_name, o.guest_phone, o.discount_minor, o.opened_at,
                        COALESCE((SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id AND oi.kot_status != 'VOID_AFTER_KOT'), 0),
                        COALESCE((SELECT SUM(CASE WHEN oi.is_complimentary = 1 THEN 0 ELSE (oi.unit_price_minor * oi.qty_thousandths) / 1000 END) FROM order_items oi WHERE oi.order_id = o.id AND oi.kot_status != 'VOID_AFTER_KOT'), 0),
                        COALESCE((SELECT SUM(i.total_minor) FROM invoices i WHERE i.order_id = o.id AND i.doc_type != 'CREDIT_NOTE' AND i.status != 'CANCELLED'), 0),
                        COALESCE((SELECT SUM(p.amount_minor) FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.order_id = o.id AND p.payment_kind = 'PAYMENT' AND p.status = 'CAPTURED'), 0),
                        COALESCE((
                            SELECT COUNT(*) FROM payments p
                            JOIN invoices i ON i.id = p.invoice_id
                            JOIN payment_methods pm ON pm.code = p.tender_type
                            WHERE i.order_id = o.id AND pm.is_credit = 1 AND p.status = 'CAPTURED'
                        ), 0)
                 FROM orders o
                 LEFT JOIN dining_tables t ON t.id = o.table_id
                 ORDER BY o.opened_at DESC
                 LIMIT 100",
            )?;
            let rows = stmt
                .query_map([], |r| {
                    let disc: i64 = r.get(11)?;
                    let gross: i64 = r.get(14)?;
                    let invoiced_total: i64 = r.get(15)?;
                    let paid: i64 = r.get(16)?;
                    let credit_cnt: i64 = r.get(17)?;
                    let payment_status = if paid <= 0 {
                        "UNPAID"
                    } else if invoiced_total > 0 && paid >= invoiced_total {
                        if credit_cnt > 0 { "CREDIT" } else { "PAID" }
                    } else {
                        "PARTIAL"
                    };
                    Ok(OrderSummaryView {
                        id: r.get(0)?,
                        order_number: r.get(1)?,
                        business_date: r.get(2)?,
                        table_id: r.get(3)?,
                        table_code: r.get(4)?,
                        channel: r.get(5)?,
                        status: r.get(6)?,
                        delivery_dispatch_status: r.get(7)?,
                        version: r.get(8)?,
                        guest_name: r.get(9)?,
                        guest_phone: r.get(10)?,
                        discount_minor: disc,
                        opened_at: r.get(12)?,
                        item_count: r.get(13)?,
                        estimated_total_minor: (gross - disc).max(0),
                        invoiced_total_minor: invoiced_total,
                        paid_minor: paid,
                        payment_status: payment_status.into(),
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(rows)
        })
        .await?;
    Ok(Json(list))
}

pub async fn get_order_detail(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(order_id): Path<Uuid>,
) -> Result<Json<OrderDetailView>, DbError> {
    let secret = state.jwt_secret.clone();
    let detail = state
        .db
        .read(move |conn| {
            let _ = load_auth_session(conn, &headers, &secret)?;
            load_order_detail_sync(conn, &order_id.to_string())
        })
        .await?;
    Ok(Json(detail))
}

pub async fn create_order(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<CreateOrderRequest>,
) -> Result<Json<serde_json::Value>, DbError> {
    let idem_key = extract_idempotency_key(&headers);
    let secret = state.jwt_secret.clone();
    let utc_now = state.adjusted_utc_now();
    let now_iso = utc_now.to_rfc3339();

    let (response_val, cached, order_id_opt, table_uuid, order_number) = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::PosOrder)?;
            if let Some(cached_json) =
                lookup_idempotency(conn, "create_order", idem_key.as_deref())?
            {
                let v: serde_json::Value = serde_json::from_str(&cached_json)?;
                return Ok((v, true, None, None, String::new()));
            }

            let outlet = load_outlet_settings(conn)?;
            let bdate = compute_business_date(&outlet, utc_now);
            let tx = conn.transaction()?;

            let ch_upper = req.channel.trim().to_uppercase();
            if let Some(ch_cfg) = outlet.channels.iter().find(|c| c.code == ch_upper) {
                if !ch_cfg.is_active {
                    return Err(DbError::BadRequest(format!(
                        "channel '{}' is inactive",
                        ch_cfg.label
                    )));
                }
                if ch_cfg.requires_table && req.table_id.is_none() {
                    return Err(DbError::BadRequest(format!(
                        "channel '{}' requires a dining table",
                        ch_cfg.label
                    )));
                }
                if ch_cfg.requires_phone
                    && req.guest_phone.as_deref().map(str::trim).unwrap_or("").is_empty()
                {
                    return Err(DbError::BadRequest(format!(
                        "channel '{}' requires guest phone",
                        ch_cfg.label
                    )));
                }
                if ch_cfg.requires_address
                    && req
                        .delivery_address
                        .as_deref()
                        .map(str::trim)
                        .unwrap_or("")
                        .is_empty()
                {
                    return Err(DbError::BadRequest(format!(
                        "channel '{}' requires delivery address",
                        ch_cfg.label
                    )));
                }
            }

            if let Some(tid) = req.table_id {
                let status: String = tx
                    .query_row(
                        "SELECT status FROM dining_tables WHERE id = ?1",
                        rusqlite::params![tid.to_string()],
                        |r| r.get(0),
                    )
                    .map_err(|_| DbError::NotFound("table not found".into()))?;
                if status != "VACANT" {
                    return Err(DbError::BadRequest("table is already occupied".into()));
                }
                tx.execute(
                    "UPDATE dining_tables SET status = 'OCCUPIED', version = version + 1, updated_at = ?2 WHERE id = ?1",
                    rusqlite::params![tid.to_string(), now_iso],
                )?;
            }

            let order_id = new_uuid_v7();
            let seq = next_counter(&tx, "order_seq")?;
            let order_number = format!("ORD-{}-{:05}", outlet.outlet_code, seq);
            let explicit_charges = if req.charge_ids.is_empty() {
                None
            } else {
                Some(req.charge_ids.as_slice())
            };
            let (initial_charges, _) = compute_applied_charges_with_lines(
                &tx,
                &outlet,
                &ch_upper,
                0,
                explicit_charges,
            );
            let dispatch_status = if req.table_id.is_none() {
                Some("PENDING")
            } else {
                None
            };

            tx.execute(
                "INSERT INTO orders (
                    id, business_date, table_id, customer_id, channel, created_via, order_number, pax,
                    guest_name, guest_phone, delivery_address, delivery_dispatch_status, notes,
                    captain_id, captain_name, applied_charges_json, status, opened_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, 'OPEN', ?17)",
                rusqlite::params![
                    order_id.to_string(),
                    bdate,
                    req.table_id.map(|t| t.to_string()),
                    req.customer_id.map(|c| c.to_string()),
                    ch_upper,
                    req.created_via,
                    order_number,
                    req.pax,
                    req.guest_name,
                    req.guest_phone,
                    req.delivery_address,
                    dispatch_status,
                    req.notes,
                    session.staff.id.to_string(),
                    session.staff.name,
                    serde_json::to_string(&initial_charges)?,
                    now_iso
                ],
            )?;

            let resp = serde_json::json!({
                "order_id": order_id,
                "order_number": order_number
            });
            store_idempotency(
                &tx,
                "create_order",
                idem_key.as_deref(),
                &resp.to_string(),
                &now_iso,
            )?;
            tx.commit()?;
            Ok((resp, false, Some(order_id), req.table_id, order_number))
        })
        .await?;

    if !cached {
        state.emit_topics(
            &["tables", "orders"],
            "ORDER_CREATED",
            order_id_opt,
            table_uuid,
            serde_json::json!({ "order_number": order_number }),
        );
    }
    Ok(Json(response_val))
}

#[allow(clippy::too_many_arguments)]
fn insert_menu_item_line(
    tx: &rusqlite::Transaction<'_>,
    order_id: &str,
    channel: &str,
    menu_item_id: Uuid,
    qty_thousandths: i64,
    note: Option<&str>,
    seat_number: Option<i32>,
    selected_modifiers: &[SelectedModifierSnap],
    kot_status: &str,
) -> Result<String, DbError> {
    if qty_thousandths <= 0 {
        return Err(DbError::BadRequest("qty_thousandths must be > 0".into()));
    }
    let menu_id_str = menu_item_id.to_string();
    let (name, tax_code, tg_id, tax_regime, rate_bps, base_price, station, is_available, is_active, ch_prices_json): (
        String,
        String,
        Option<String>,
        String,
        i32,
        i64,
        String,
        bool,
        bool,
        String,
    ) = tx
        .query_row(
            "SELECT name, tax_code, tax_group_id, tax_regime, tax_rate_bps, base_price_minor,
                    kitchen_station, is_available, is_active, channel_prices_json
             FROM menu_items WHERE id = ?1",
            rusqlite::params![menu_id_str],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get::<_, i64>(7)? != 0,
                    r.get::<_, i64>(8)? != 0,
                    r.get(9)?,
                ))
            },
        )
        .map_err(|_| DbError::NotFound("menu item not found".into()))?;

    if !is_active || !is_available {
        return Err(DbError::BadRequest(format!(
            "menu item '{}' is out of stock or inactive",
            name
        )));
    }

    let ch_overrides: Vec<rasava_core::dto::ChannelPriceOverride> =
        serde_json::from_str(&ch_prices_json).unwrap_or_default();
    let channel_base = ch_overrides
        .into_iter()
        .find(|o| o.channel_code == channel)
        .map(|o| o.price_minor)
        .unwrap_or(base_price);

    let mod_delta: i64 = selected_modifiers.iter().map(|m| m.price_delta_minor).sum();
    let unit_price = (channel_base + mod_delta).max(0);
    let comps = build_tax_components_for_item(tx, tg_id.as_deref(), &tax_regime, rate_bps);

    let line_id = new_uuid_v7().to_string();
    tx.execute(
        "INSERT INTO order_items (
            id, order_id, menu_item_id, name_snap, tax_code_snap, tax_group_id_snap,
            tax_regime_snap, tax_rate_bps, tax_components_json, kitchen_station,
            qty_thousandths, unit_price_minor, seat_number, modifiers_json, note, kot_status
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
        rusqlite::params![
            line_id,
            order_id,
            menu_id_str,
            name,
            tax_code,
            tg_id,
            tax_regime,
            rate_bps,
            serde_json::to_string(&comps)?,
            station,
            qty_thousandths,
            unit_price,
            seat_number,
            serde_json::to_string(selected_modifiers)?,
            note.map(str::trim).filter(|s| !s.is_empty()),
            kot_status
        ],
    )?;
    Ok(line_id)
}

pub async fn add_order_item(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(order_id): Path<Uuid>,
    Json(req): Json<AddOrderItemRequest>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    let oid = order_id.to_string();
    let line_id = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::PosOrder)?;
            let tx = conn.transaction()?;
            check_order_version(&tx, &oid, req.expected_version)?;
            let (status, channel): (String, String) = tx
                .query_row(
                    "SELECT status, channel FROM orders WHERE id = ?1",
                    rusqlite::params![oid],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .map_err(|_| DbError::NotFound("order not found".into()))?;
            if matches!(status.as_str(), "CLOSED" | "CANCELLED" | "BILLED") {
                return Err(DbError::BadRequest(
                    "order is locked/closed; reopen table before adding items".into(),
                ));
            }
            let lid = insert_menu_item_line(
                &tx,
                &oid,
                &channel,
                req.menu_item_id,
                req.qty_thousandths,
                req.note.as_deref(),
                req.seat_number,
                &req.selected_modifiers,
                "DRAFT",
            )?;
            tx.execute(
                "UPDATE orders SET version = version + 1 WHERE id = ?1",
                rusqlite::params![oid],
            )?;
            tx.commit()?;
            Ok(lid)
        })
        .await?;
    state.emit_topics(
        &["orders"],
        "ORDER_ITEM_ADDED",
        Some(order_id),
        None,
        serde_json::json!({}),
    );
    Ok(Json(serde_json::json!({ "order_item_id": line_id })))
}

pub async fn update_order_item(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((order_id, item_id)): Path<(Uuid, Uuid)>,
    Json(req): Json<UpdateOrderItemRequest>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    let oid = order_id.to_string();
    state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::PosOrder)?;
            check_order_version(conn, &oid, req.expected_version)?;
            let kot_status: String = conn
                .query_row(
                    "SELECT kot_status FROM order_items WHERE id = ?1 AND order_id = ?2",
                    rusqlite::params![item_id.to_string(), oid],
                    |r| r.get(0),
                )
                .map_err(|_| DbError::NotFound("order item not found".into()))?;
            if kot_status != "DRAFT" {
                return Err(DbError::BadRequest(
                    "cannot edit item after KOT is fired; use void-item instead".into(),
                ));
            }
            if let Some(qty) = req.qty_thousandths {
                if qty <= 0 {
                    return Err(DbError::BadRequest("qty_thousandths must be > 0".into()));
                }
                conn.execute(
                    "UPDATE order_items SET qty_thousandths = ?2 WHERE id = ?1",
                    rusqlite::params![item_id.to_string(), qty],
                )?;
            }
            if let Some(note) = req.note {
                conn.execute(
                    "UPDATE order_items SET note = ?2 WHERE id = ?1",
                    rusqlite::params![item_id.to_string(), note],
                )?;
            }
            if let Some(seat) = req.seat_number {
                conn.execute(
                    "UPDATE order_items SET seat_number = ?2 WHERE id = ?1",
                    rusqlite::params![item_id.to_string(), seat],
                )?;
            }
            conn.execute(
                "UPDATE orders SET version = version + 1 WHERE id = ?1",
                rusqlite::params![oid],
            )?;
            Ok(())
        })
        .await?;
    state.emit_topics(
        &["orders"],
        "ORDER_ITEM_UPDATED",
        Some(order_id),
        None,
        serde_json::json!({}),
    );
    Ok(Json(serde_json::json!({ "updated": true })))
}

pub async fn delete_order_item(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((order_id, item_id)): Path<(Uuid, Uuid)>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::PosOrder)?;
            let kot_status: String = conn
                .query_row(
                    "SELECT kot_status FROM order_items WHERE id = ?1 AND order_id = ?2",
                    rusqlite::params![item_id.to_string(), order_id.to_string()],
                    |r| r.get(0),
                )
                .map_err(|_| DbError::NotFound("order item not found".into()))?;
            if kot_status != "DRAFT" {
                return Err(DbError::BadRequest(
                    "cannot delete fired item; use void-item instead".into(),
                ));
            }
            conn.execute(
                "DELETE FROM order_items WHERE id = ?1",
                rusqlite::params![item_id.to_string()],
            )?;
            conn.execute(
                "UPDATE orders SET version = version + 1 WHERE id = ?1",
                rusqlite::params![order_id.to_string()],
            )?;
            Ok(())
        })
        .await?;
    state.emit_topics(
        &["orders"],
        "ORDER_ITEM_DELETED",
        Some(order_id),
        None,
        serde_json::json!({}),
    );
    Ok(Json(serde_json::json!({ "deleted": true })))
}

pub async fn fire_kot(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(order_id): Path<Uuid>,
    Json(req): Json<FireKotRequest>,
) -> Result<Json<FireKotResponse>, DbError> {
    let idem_key = extract_idempotency_key(&headers);
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now();
    let now_iso = now.to_rfc3339();
    let oid = order_id.to_string();

    let (kots, order_version, table_uuid, cached) = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::PosOrder)?;

            if let Some(cached_json) =
                lookup_idempotency(conn, &format!("fire_kot:{oid}"), idem_key.as_deref())?
            {
                let resp: FireKotResponse = serde_json::from_str(&cached_json)?;
                return Ok((resp.kots, resp.order_version, None, true));
            }

            let outlet = load_outlet_settings(conn)?;
            let tx = conn.transaction()?;
            check_order_version(&tx, &oid, req.expected_version)?;

            let (order_number, table_id, table_code, status, channel): (
                String,
                Option<String>,
                Option<String>,
                String,
                String,
            ) = tx
                .query_row(
                    "SELECT o.order_number, o.table_id, t.table_code, o.status, o.channel
                     FROM orders o
                     LEFT JOIN dining_tables t ON t.id = o.table_id
                     WHERE o.id = ?1",
                    rusqlite::params![oid],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )
                .map_err(|_| DbError::NotFound("order not found".into()))?;

            if matches!(status.as_str(), "CLOSED" | "CANCELLED" | "BILLED") {
                return Err(DbError::BadRequest(
                    "order is locked/closed; reopen table before firing KOT".into(),
                ));
            }

            for cart_item in &req.cart_items {
                insert_menu_item_line(
                    &tx,
                    &oid,
                    &channel,
                    cart_item.menu_item_id,
                    cart_item.qty_thousandths,
                    cart_item.note.as_deref(),
                    cart_item.seat_number,
                    &cart_item.selected_modifiers,
                    "DRAFT",
                )?;
            }

            let mut draft_stmt = tx.prepare(
                "SELECT id, name_snap, kitchen_station, qty_thousandths, unit_price_minor, note
                 FROM order_items
                 WHERE order_id = ?1 AND kot_status = 'DRAFT'",
            )?;
            let drafts: Vec<(String, String, String, i64, i64, Option<String>)> = draft_stmt
                .query_map(rusqlite::params![oid], |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                    ))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            drop(draft_stmt);

            if drafts.is_empty() {
                return Err(DbError::BadRequest("no new items to fire to kitchen".into()));
            }

            let prior_kots: i64 = tx.query_row(
                "SELECT COUNT(*) FROM kots WHERE order_id = ?1",
                rusqlite::params![oid],
                |r| r.get(0),
            )?;
            let kot_type = if prior_kots == 0 { "NEW" } else { "ADDON" };

            let mut by_station: BTreeMap<String, Vec<StationKotLine>> = BTreeMap::new();
            for (item_id, name, station, qty_th, unit_price_minor, note) in drafts {
                by_station.entry(station).or_default().push(StationKotLine {
                    item_id,
                    name,
                    qty_th,
                    unit_price_minor,
                    note,
                });
            }

            let bdate = compute_business_date(&outlet, now);
            let dev_char = outlet.device_code.chars().next().unwrap_or('1');

            let mut fired = Vec::new();
            for (station, lines) in by_station {
                let seq = next_counter(&tx, &format!("kot:{bdate}"))?;
                let kot_number = format_kot_number(dev_char, seq, false)?;
                let kot_id = new_uuid_v7();

                tx.execute(
                    "INSERT INTO kots (id, device_id, order_id, business_date, kot_number, station, kot_type, kds_status, fired_by, fired_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'PENDING', ?8, ?9)",
                    rusqlite::params![
                        kot_id.to_string(),
                        session.device_id,
                        oid,
                        bdate,
                        kot_number,
                        station,
                        kot_type,
                        session.staff.id.to_string(),
                        now_iso
                    ],
                )?;

                let mut items_payload = Vec::new();
                for line in lines {
                    tx.execute(
                        "INSERT INTO kot_items (kot_id, order_item_id, qty_delta_th, note)
                         VALUES (?1, ?2, ?3, ?4)",
                        rusqlite::params![kot_id.to_string(), line.item_id, line.qty_th, line.note],
                    )?;
                    tx.execute(
                        "UPDATE order_items SET kot_status = 'FIRED' WHERE id = ?1",
                        rusqlite::params![line.item_id],
                    )?;
                    items_payload.push(serde_json::json!({
                        "name": line.name,
                        "qty_thousandths": line.qty_th,
                        "unit_price_minor": line.unit_price_minor,
                        "note": line.note,
                    }));
                }

                enqueue_print_job(
                    &tx,
                    &outlet,
                    &station,
                    "KOT",
                    serde_json::json!({
                        "kot_id": kot_id,
                        "kot_number": kot_number,
                        "station": station,
                        "kot_type": kot_type,
                        "order_number": order_number,
                        "table_code": table_code,
                        "order_note": req.note,
                        "items": items_payload,
                    }),
                    &now_iso,
                )?;

                fired.push(FiredKotSummary {
                    kot_id,
                    kot_number,
                    station,
                    kot_type: kot_type.into(),
                });
            }

            if let Some(tid) = &table_id {
                tx.execute(
                    "UPDATE dining_tables SET status = 'IN_KITCHEN', version = version + 1, updated_at = ?2 WHERE id = ?1",
                    rusqlite::params![tid, now_iso],
                )?;
            }

            let explicit_charges = if req.charge_ids.is_empty() {
                None
            } else {
                Some(req.charge_ids.as_slice())
            };
            recompute_order_charges_in_tx(&tx, &outlet, &oid, &channel, explicit_charges)?;

            tx.execute(
                "UPDATE orders SET version = version + 1 WHERE id = ?1",
                rusqlite::params![oid],
            )?;
            let new_version: i64 = tx.query_row(
                "SELECT version FROM orders WHERE id = ?1",
                rusqlite::params![oid],
                |r| r.get(0),
            )?;

            let resp_for_cache = FireKotResponse {
                order_id,
                order_version: new_version,
                kots: fired.clone(),
                floor_seq: 0,
            };
            store_idempotency(
                &tx,
                &format!("fire_kot:{oid}"),
                idem_key.as_deref(),
                &serde_json::to_string(&resp_for_cache)?,
                &now_iso,
            )?;

            tx.commit()?;
            let tbl_uuid = table_id.as_deref().and_then(|s| Uuid::parse_str(s).ok());
            Ok((fired, new_version, tbl_uuid, false))
        })
        .await?;

    let seq = if !cached {
        state.print_notify.notify_one();
        state.emit_topics(
            &["orders", "kots", "tables"],
            "KOT_FIRED",
            Some(order_id),
            table_uuid,
            serde_json::to_value(&kots).unwrap_or_default(),
        )
    } else {
        0
    };
    Ok(Json(FireKotResponse {
        order_id,
        order_version,
        kots,
        floor_seq: seq,
    }))
}

pub async fn apply_discount(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(order_id): Path<Uuid>,
    Json(req): Json<ApplyOrderDiscountRequest>,
) -> Result<Json<serde_json::Value>, DbError> {
    if req.discount_minor < 0 {
        return Err(DbError::BadRequest(
            "discount_minor cannot be negative".into(),
        ));
    }
    let secret = state.jwt_secret.clone();
    let utc_now = state.adjusted_utc_now();
    let now_iso = utc_now.to_rfc3339();
    let oid = order_id.to_string();
    let discount_minor = req.discount_minor;

    state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            let mut approver = authorize_with_optional_pin(
                conn,
                &session,
                Permission::PosDiscount,
                req.manager_pin.as_deref(),
            )?;
            let outlet = load_outlet_settings(conn)?;
            let bdate = compute_business_date(&outlet, utc_now);
            check_order_version(conn, &oid, req.expected_version)?;

            let gross_minor: i64 = conn.query_row(
                "SELECT COALESCE(SUM(CASE WHEN is_complimentary = 1 THEN 0 ELSE (unit_price_minor * qty_thousandths) / 1000 END), 0)
                 FROM order_items
                 WHERE order_id = ?1 AND kot_status != 'VOID_AFTER_KOT'",
                rusqlite::params![oid],
                |r| r.get(0),
            )?;
            if discount_minor > gross_minor {
                return Err(DbError::BadRequest("discount exceeds order subtotal".into()));
            }

            let pct = if gross_minor > 0 {
                (discount_minor as f64 / gross_minor as f64) * 100.0
            } else {
                0.0
            };

            if pct > approver.max_discount_pct {
                if let Some(pin) = req.manager_pin.as_deref().map(str::trim).filter(|p| !p.is_empty())
                {
                    let staff_list = load_staff_with_roles(conn)?;
                    approver = staff_list
                        .into_iter()
                        .find(|s| {
                            s.is_active
                                && s.pin_hash.as_deref().is_some_and(|h| verify_hash(pin, h))
                                && has_permission(
                                    s.is_super_role,
                                    &s.role_permissions,
                                    &s.explicit_overrides,
                                    Permission::PosDiscount,
                                )
                                && s.max_discount_pct >= pct
                        })
                        .ok_or_else(|| {
                            DbError::Forbidden(format!(
                                "discount {pct:.1}% exceeds role cap ({:.1}%)",
                                approver.max_discount_pct
                            ))
                        })?;
                } else {
                    return Err(DbError::Forbidden(format!(
                        "discount {pct:.1}% exceeds role cap ({:.1}%); override PIN required",
                        approver.max_discount_pct
                    )));
                }
            }

            let tx = conn.transaction()?;
            tx.execute(
                "UPDATE orders SET discount_minor = ?2, version = version + 1 WHERE id = ?1",
                rusqlite::params![oid, discount_minor],
            )?;
            if discount_minor > 0 {
                let approver_tuple = (approver.id != session.staff.id)
                    .then_some((approver.id.to_string(), approver.name.clone()));
                record_audit_log(
                    &tx,
                    &bdate,
                    "COMP_ITEM",
                    &oid,
                    &session.staff.id.to_string(),
                    &session.staff.name,
                    approver_tuple.as_ref().map(|(i, n)| (i.as_str(), n.as_str())),
                    discount_minor,
                    "Order-level discount applied",
                    &now_iso,
                )?;
            }
            tx.commit()?;
            Ok(())
        })
        .await?;

    state.emit_topics(
        &["orders"],
        "ORDER_DISCOUNT",
        Some(order_id),
        None,
        serde_json::json!({}),
    );
    Ok(Json(serde_json::json!({ "discount_minor": discount_minor })))
}

pub async fn comp_item(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(order_id): Path<Uuid>,
    Json(req): Json<CompItemRequest>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    let utc_now = state.adjusted_utc_now();
    let now_iso = utc_now.to_rfc3339();
    let oid = order_id.to_string();
    let item_id = req.order_item_id.to_string();

    state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            let approver = authorize_with_optional_pin(
                conn,
                &session,
                Permission::PosDiscount,
                req.manager_pin.as_deref(),
            )?;
            let outlet = load_outlet_settings(conn)?;
            let bdate = compute_business_date(&outlet, utc_now);
            let tx = conn.transaction()?;
            check_order_version(&tx, &oid, req.expected_version)?;

            let (name, qty_th, unit_price, invoiced_th, channel): (
                String,
                i64,
                i64,
                i64,
                String,
            ) = tx
                .query_row(
                    "SELECT oi.name_snap, oi.qty_thousandths, oi.unit_price_minor, oi.invoiced_qty_th, o.channel
                     FROM order_items oi
                     JOIN orders o ON o.id = oi.order_id
                     WHERE oi.id = ?1 AND oi.order_id = ?2",
                    rusqlite::params![item_id, oid],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )
                .map_err(|_| DbError::NotFound("order item not found".into()))?;
            if invoiced_th > 0 {
                return Err(DbError::BadRequest(
                    "cannot comp an already invoiced item".into(),
                ));
            }
            tx.execute(
                "UPDATE order_items SET is_complimentary = ?2, complimentary_reason = ?3 WHERE id = ?1",
                rusqlite::params![
                    item_id,
                    if req.is_complimentary { 1 } else { 0 },
                    req.reason.trim()
                ],
            )?;
            recompute_order_charges_in_tx(&tx, &outlet, &oid, &channel, None)?;
            tx.execute(
                "UPDATE orders SET version = version + 1 WHERE id = ?1",
                rusqlite::params![oid],
            )?;
            let item_val = (unit_price * qty_th) / 1000;
            let approver_tuple = (approver.id != session.staff.id)
                .then_some((approver.id.to_string(), approver.name.clone()));
            record_audit_log(
                &tx,
                &bdate,
                "COMP_ITEM",
                &name,
                &session.staff.id.to_string(),
                &session.staff.name,
                approver_tuple.as_ref().map(|(i, n)| (i.as_str(), n.as_str())),
                if req.is_complimentary { item_val } else { 0 },
                req.reason.trim(),
                &now_iso,
            )?;
            tx.commit()?;
            Ok(())
        })
        .await?;

    state.emit_topics(
        &["orders"],
        "ITEM_COMP_UPDATED",
        Some(order_id),
        None,
        serde_json::json!({}),
    );
    Ok(Json(serde_json::json!({ "is_complimentary": req.is_complimentary })))
}

pub async fn void_item(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(order_id): Path<Uuid>,
    Json(req): Json<VoidItemRequest>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now();
    let now_iso = now.to_rfc3339();
    let oid = order_id.to_string();
    let item_id = req.order_item_id.to_string();

    let (kot_number, remaining_qty_th) = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            let approver = authorize_with_optional_pin(
                conn,
                &session,
                Permission::PosVoidItem,
                req.manager_pin.as_deref(),
            )?;
            let outlet = load_outlet_settings(conn)?;
            let tx = conn.transaction()?;
            check_order_version(&tx, &oid, req.expected_version)?;

            let (name, station, qty_th, unit_price, invoiced_th, kot_status, channel, order_number, table_code): (
                String,
                String,
                i64,
                i64,
                i64,
                String,
                String,
                String,
                Option<String>,
            ) = tx
                .query_row(
                    "SELECT oi.name_snap, oi.kitchen_station, oi.qty_thousandths, oi.unit_price_minor,
                            oi.invoiced_qty_th, oi.kot_status, o.channel, o.order_number, t.table_code
                     FROM order_items oi
                     JOIN orders o ON o.id = oi.order_id
                     LEFT JOIN dining_tables t ON t.id = o.table_id
                     WHERE oi.id = ?1 AND oi.order_id = ?2",
                    rusqlite::params![item_id, oid],
                    |r| {
                        Ok((
                            r.get(0)?,
                            r.get(1)?,
                            r.get(2)?,
                            r.get(3)?,
                            r.get(4)?,
                            r.get(5)?,
                            r.get(6)?,
                            r.get(7)?,
                            r.get(8)?,
                        ))
                    },
                )
                .map_err(|_| DbError::NotFound("order item not found".into()))?;

            if kot_status == "VOID_AFTER_KOT" {
                return Err(DbError::BadRequest("item already voided".into()));
            }
            let unbilled_th = qty_th - invoiced_th;
            if unbilled_th <= 0 {
                return Err(DbError::BadRequest(
                    "all quantity is already invoiced; issue a credit note or refund instead"
                        .into(),
                ));
            }
            let void_qty_th = req.qty_thousandths.unwrap_or(unbilled_th);
            if void_qty_th <= 0 || void_qty_th > unbilled_th {
                return Err(DbError::BadRequest(format!(
                    "void qty_thousandths ({void_qty_th}) must be 1..={unbilled_th}"
                )));
            }

            let void_value = (unit_price * void_qty_th) / 1000;
            if !approver.is_super_role
                && approver.max_void_minor > 0
                && void_value > approver.max_void_minor
            {
                return Err(DbError::Forbidden(
                    "void value exceeds approver max_void_minor".into(),
                ));
            }

            let new_qty_th = qty_th - void_qty_th;
            if new_qty_th == 0 {
                tx.execute(
                    "UPDATE order_items SET kot_status = 'VOID_AFTER_KOT', void_reason = ?2, approved_by_id = ?3 WHERE id = ?1",
                    rusqlite::params![item_id, req.void_reason.trim(), approver.id.to_string()],
                )?;
            } else {
                tx.execute(
                    "UPDATE order_items SET qty_thousandths = ?2, approved_by_id = ?3 WHERE id = ?1",
                    rusqlite::params![item_id, new_qty_th, approver.id.to_string()],
                )?;
            }

            let bdate = compute_business_date(&outlet, now);
            let dev_char = outlet.device_code.chars().next().unwrap_or('1');
            let seq = next_counter(&tx, &format!("kot:{bdate}"))?;
            let kot_number = format_kot_number(dev_char, seq, false)?;
            let kot_id = new_uuid_v7().to_string();

            tx.execute(
                "INSERT INTO kots (id, device_id, order_id, business_date, kot_number, station, kot_type, kds_status, fired_by, fired_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'VOID', 'PENDING', ?7, ?8)",
                rusqlite::params![
                    kot_id,
                    session.device_id,
                    oid,
                    bdate,
                    kot_number,
                    station,
                    approver.id.to_string(),
                    now_iso
                ],
            )?;
            tx.execute(
                "INSERT INTO kot_items (kot_id, order_item_id, qty_delta_th, note)
                 VALUES (?1, ?2, ?3, ?4)",
                rusqlite::params![kot_id, item_id, void_qty_th, req.void_reason.trim()],
            )?;

            enqueue_print_job(
                &tx,
                &outlet,
                &station,
                "CANCEL_KOT",
                serde_json::json!({
                    "kot_number": kot_number,
                    "station": station,
                    "order_number": order_number,
                    "table_code": table_code,
                    "items": [{
                        "name": name,
                        "qty_thousandths": void_qty_th,
                        "note": req.void_reason.trim(),
                    }],
                }),
                &now_iso,
            )?;

            recompute_order_charges_in_tx(&tx, &outlet, &oid, &channel, None)?;
            tx.execute(
                "UPDATE orders SET version = version + 1 WHERE id = ?1",
                rusqlite::params![oid],
            )?;

            let approver_tuple = (approver.id != session.staff.id)
                .then_some((approver.id.to_string(), approver.name.clone()));
            record_audit_log(
                &tx,
                &bdate,
                "VOID_ITEM",
                &name,
                &session.staff.id.to_string(),
                &session.staff.name,
                approver_tuple.as_ref().map(|(i, n)| (i.as_str(), n.as_str())),
                void_value,
                req.void_reason.trim(),
                &now_iso,
            )?;

            tx.commit()?;
            Ok((kot_number, new_qty_th))
        })
        .await?;

    state.print_notify.notify_one();
    state.emit_topics(
        &["orders", "kots", "tables"],
        "ITEM_VOIDED",
        Some(order_id),
        None,
        serde_json::json!({
            "void_kot_number": kot_number,
            "remaining_qty_th": remaining_qty_th
        }),
    );
    Ok(Json(serde_json::json!({
        "void_kot_number": kot_number,
        "remaining_qty_th": remaining_qty_th
    })))
}

pub async fn cancel_order(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(order_id): Path<Uuid>,
    Json(req): Json<CancelOrderRequest>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    let utc_now = state.adjusted_utc_now();
    let now_iso = utc_now.to_rfc3339();
    let oid = order_id.to_string();
    let table_uuid = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            let approver = authorize_with_optional_pin(
                conn,
                &session,
                Permission::PosVoidItem,
                req.manager_pin.as_deref(),
            )?;
            let outlet = load_outlet_settings(conn)?;
            let bdate = compute_business_date(&outlet, utc_now);
            let tx = conn.transaction()?;
            check_order_version(&tx, &oid, req.expected_version)?;

            let (order_number, table_id): (String, Option<String>) = tx
                .query_row(
                    "SELECT order_number, table_id FROM orders WHERE id = ?1",
                    rusqlite::params![oid],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .map_err(|_| DbError::NotFound("order not found".into()))?;

            let active_invoices: i64 = tx.query_row(
                "SELECT COUNT(*) FROM invoices WHERE order_id = ?1 AND status != 'CANCELLED'",
                rusqlite::params![oid],
                |r| r.get(0),
            )?;
            if active_invoices > 0 {
                return Err(DbError::BadRequest(
                    "cannot cancel order with active invoices; issue credit note first".into(),
                ));
            }

            tx.execute(
                "UPDATE orders SET status = 'CANCELLED', cancel_reason = ?2, closed_at = ?3, version = version + 1 WHERE id = ?1",
                rusqlite::params![oid, req.reason.trim(), now_iso],
            )?;
            tx.execute(
                "UPDATE kots SET kds_status = 'SERVED' WHERE order_id = ?1",
                rusqlite::params![oid],
            )?;
            if let Some(tid) = &table_id {
                tx.execute(
                    "UPDATE dining_tables SET status = 'VACANT', merged_into_id = NULL, version = version + 1, updated_at = ?2 WHERE id = ?1 OR merged_into_id = ?1",
                    rusqlite::params![tid, now_iso],
                )?;
            }
            let approver_tuple = (approver.id != session.staff.id)
                .then_some((approver.id.to_string(), approver.name.clone()));
            record_audit_log(
                &tx,
                &bdate,
                "CANCEL_ORDER",
                &order_number,
                &session.staff.id.to_string(),
                &session.staff.name,
                approver_tuple.as_ref().map(|(i, n)| (i.as_str(), n.as_str())),
                0,
                req.reason.trim(),
                &now_iso,
            )?;
            tx.commit()?;
            Ok(table_id.and_then(|s| Uuid::parse_str(&s).ok()))
        })
        .await?;

    state.emit_topics(
        &["orders", "kots", "tables"],
        "ORDER_CANCELLED",
        Some(order_id),
        table_uuid,
        serde_json::json!({}),
    );
    Ok(Json(serde_json::json!({ "cancelled": true })))
}

struct UnbilledCandidate {
    id: String,
    name: String,
    tax_code: String,
    tax_regime: String,
    components: Vec<TaxComponentDef>,
    unbilled_th: i64,
    unit_price_minor: i64,
    discount_minor: i64,
    is_complimentary: bool,
}

fn load_unbilled_candidates(
    conn: &Connection,
    order_id: &str,
) -> Result<Vec<UnbilledCandidate>, DbError> {
    let mut stmt = conn.prepare(
        "SELECT id, name_snap, tax_code_snap, tax_regime_snap, tax_components_json,
                qty_thousandths - invoiced_qty_th AS unbilled_th,
                unit_price_minor, discount_minor, is_complimentary
         FROM order_items
         WHERE order_id = ?1 AND kot_status != 'VOID_AFTER_KOT' AND qty_thousandths > invoiced_qty_th",
    )?;
    let rows = stmt
        .query_map(rusqlite::params![order_id], |r| {
            let comps_json: String = r.get(4)?;
            let components: Vec<TaxComponentDef> =
                serde_json::from_str(&comps_json).unwrap_or_default();
            Ok(UnbilledCandidate {
                id: r.get(0)?,
                name: r.get(1)?,
                tax_code: r.get(2)?,
                tax_regime: r.get(3)?,
                components,
                unbilled_th: r.get(5)?,
                unit_price_minor: r.get(6)?,
                discount_minor: r.get(7)?,
                is_complimentary: r.get::<_, i64>(8)? != 0,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

fn build_selected_tax_inputs(
    candidates: &[UnbilledCandidate],
    req_items: &[InvoiceLineSplitInput],
    outlet: &OutletSettingsDto,
) -> Result<(Vec<GlobalTaxLineInput>, bool), DbError> {
    let mut inputs = Vec::new();
    let mut remaining_after_map: BTreeMap<String, i64> = candidates
        .iter()
        .map(|c| (c.id.clone(), c.unbilled_th))
        .collect();

    if req_items.is_empty() {
        for c in candidates {
            let line_net = if c.is_complimentary {
                0
            } else {
                ((c.unit_price_minor * c.unbilled_th) / 1000 - c.discount_minor).max(0)
            };
            inputs.push(GlobalTaxLineInput {
                line_id: Uuid::parse_str(&c.id).unwrap_or_else(|_| new_uuid_v7()),
                name: c.name.clone(),
                tax_code: c.tax_code.clone(),
                tax_regime: c.tax_regime.clone(),
                qty_thousandths: c.unbilled_th,
                line_net_minor: line_net,
                pricing_mode: outlet.tax_pricing_mode,
                components: c.components.clone(),
                discount_eligible: true,
            });
            remaining_after_map.insert(c.id.clone(), 0);
        }
    } else {
        for req_line in req_items {
            let item_str = req_line.order_item_id.to_string();
            let c = candidates
                .iter()
                .find(|x| x.id == item_str)
                .ok_or_else(|| {
                    DbError::BadRequest(format!("unbilled item '{}' not found", req_line.order_item_id))
                })?;
            let avail = *remaining_after_map.get(&c.id).unwrap_or(&0);
            let take_th = req_line.qty_thousandths.unwrap_or(avail);
            if take_th <= 0 || take_th > avail {
                return Err(DbError::BadRequest(format!(
                    "requested qty_thousandths ({take_th}) for '{}' exceeds remaining unbilled ({avail})",
                    c.name
                )));
            }
            remaining_after_map.insert(c.id.clone(), avail - take_th);
            let item_disc = if take_th == c.unbilled_th {
                c.discount_minor
            } else {
                (c.discount_minor * take_th) / c.unbilled_th.max(1)
            };
            let line_net = if c.is_complimentary {
                0
            } else {
                ((c.unit_price_minor * take_th) / 1000 - item_disc).max(0)
            };
            inputs.push(GlobalTaxLineInput {
                line_id: Uuid::parse_str(&c.id).unwrap_or_else(|_| new_uuid_v7()),
                name: c.name.clone(),
                tax_code: c.tax_code.clone(),
                tax_regime: c.tax_regime.clone(),
                qty_thousandths: take_th,
                line_net_minor: line_net,
                pricing_mode: outlet.tax_pricing_mode,
                components: c.components.clone(),
                discount_eligible: true,
            });
        }
    }

    if inputs.is_empty() {
        return Err(DbError::BadRequest("no unbilled items selected".into()));
    }
    let clears_all_remaining = remaining_after_map.values().all(|&rem| rem == 0);
    Ok((inputs, clears_all_remaining))
}

#[allow(clippy::too_many_arguments)]
fn persist_invoice_summary_tx(
    tx: &rusqlite::Transaction<'_>,
    outlet: &OutletSettingsDto,
    order_id: &str,
    effective_doc_type: InvoiceDocType,
    supply_type: SupplyType,
    buyer_tax_id: Option<&str>,
    tax_jurisdiction: &str,
    split_label: Option<&str>,
    summary: &GlobalInvoiceTaxSummary,
    mark_order_items: bool,
    bdate: &str,
    fy: &str,
    dev_char: char,
    now_iso: &str,
) -> Result<CreateInvoiceResponse, DbError> {
    let counter_key = format!("inv:{}:{}:{}", fy, effective_doc_type.code_char(), dev_char);
    let seq = next_counter(tx, &counter_key)?;
    let invoice_number = format_invoice_number_with_template(
        &outlet.invoice_number_template,
        fy,
        &outlet.outlet_code,
        effective_doc_type,
        dev_char,
        seq,
    )?;

    let invoice_id = new_uuid_v7();
    let supply_str = match supply_type {
        SupplyType::B2c => "B2C",
        SupplyType::B2b => "B2B",
    };

    tx.execute(
        "INSERT INTO invoices (
            id, order_id, doc_type, invoice_number, business_date, invoice_date, split_label,
            supply_type, buyer_tax_id, tax_jurisdiction_code, license_snap, taxable_minor,
            tax_total_minor, tax_breakdown_json, round_off_minor, total_minor, status, issued_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, 'ISSUED', ?17)",
        rusqlite::params![
            invoice_id.to_string(),
            order_id,
            effective_doc_type.as_db_str(),
            invoice_number,
            bdate,
            bdate,
            split_label.map(str::trim).filter(|s| !s.is_empty()),
            supply_str,
            buyer_tax_id,
            tax_jurisdiction,
            outlet.license_no,
            summary.taxable_minor,
            summary.tax_total_minor,
            serde_json::to_string(&summary.breakdown)?,
            summary.round_off_minor,
            summary.total_minor,
            now_iso
        ],
    )?;

    for line in &summary.lines {
        if !line.discount_eligible {
            continue;
        }
        tx.execute(
            "INSERT INTO invoice_lines (
                id, invoice_id, order_item_id, item_name_snap, tax_code_snap, tax_regime,
                qty_thousandths, taxable_minor, tax_total_minor, tax_components_json
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            rusqlite::params![
                new_uuid_v7().to_string(),
                invoice_id.to_string(),
                line.line_id.to_string(),
                line.name,
                line.tax_code,
                line.tax_regime,
                line.qty_thousandths,
                line.taxable_minor,
                line.tax_total_minor,
                serde_json::to_string(&line.components)?
            ],
        )?;
        if mark_order_items {
            tx.execute(
                "UPDATE order_items SET invoiced_qty_th = invoiced_qty_th + ?2 WHERE id = ?1",
                rusqlite::params![line.line_id.to_string(), line.qty_thousandths],
            )?;
        }
    }

    for comp in &summary.breakdown {
        tx.execute(
            "INSERT INTO invoice_tax_components (id, invoice_id, code, name, rate_bps, taxable_minor, tax_amount_minor)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![
                new_uuid_v7().to_string(),
                invoice_id.to_string(),
                comp.code,
                comp.name,
                comp.rate_bps,
                comp.taxable_minor,
                comp.amount_minor
            ],
        )?;
    }

    let receipt_lines: Vec<serde_json::Value> = summary
        .lines
        .iter()
        .map(|l| {
            serde_json::json!({
                "item_name": l.name,
                "qty_thousandths": l.qty_thousandths,
                "taxable_minor": l.taxable_minor,
                "tax_total_minor": l.tax_total_minor,
            })
        })
        .collect();
    enqueue_print_job(
        tx,
        outlet,
        "BILL",
        "BILL",
        serde_json::json!({
            "invoice_id": invoice_id,
            "invoice_number": invoice_number,
            "supply_type": supply_str,
            "taxable_minor": summary.taxable_minor,
            "tax_total_minor": summary.tax_total_minor,
            "round_off_minor": summary.round_off_minor,
            "total_minor": summary.total_minor,
            "tax_breakdown": summary.breakdown,
            "lines": receipt_lines,
        }),
        now_iso,
    )?;

    let resp = CreateInvoiceResponse {
        invoice_id,
        invoice_number,
        taxable_minor: summary.taxable_minor,
        tax_total_minor: summary.tax_total_minor,
        round_off_minor: summary.round_off_minor,
        total_minor: summary.total_minor,
        tax_breakdown: summary.breakdown.clone(),
    };
    queue_outbox(tx, "INVOICE_ISSUED", serde_json::to_value(&resp)?, now_iso)?;
    Ok(resp)
}

pub async fn create_invoice(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(order_id): Path<Uuid>,
    Json(req): Json<CreateInvoiceRequest>,
) -> Result<Json<CreateInvoiceResponse>, DbError> {
    if req.supply_type == SupplyType::B2b
        && req.buyer_tax_id.as_deref().map(str::trim).unwrap_or("").is_empty()
    {
        return Err(DbError::BadRequest(
            "B2B invoice requires buyer_tax_id".into(),
        ));
    }

    let idem_key = extract_idempotency_key(&headers);
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now();
    let now_iso = now.to_rfc3339();
    let oid = order_id.to_string();

    let (resp, table_uuid, cached) = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::PosSettle)?;
            if let Some(cached_json) =
                lookup_idempotency(conn, &format!("create_invoice:{oid}"), idem_key.as_deref())?
            {
                let resp: CreateInvoiceResponse = serde_json::from_str(&cached_json)?;
                return Ok((resp, None, true));
            }

            let outlet = load_outlet_settings(conn)?;
            let tx = conn.transaction()?;
            check_order_version(&tx, &oid, req.expected_order_version)?;

            let (table_id, channel, order_discount_minor, discount_invoiced_minor, applied_charges_json): (
                Option<String>,
                String,
                i64,
                i64,
                String,
            ) = tx
                .query_row(
                    "SELECT table_id, channel, discount_minor, discount_invoiced_minor, applied_charges_json
                     FROM orders WHERE id = ?1",
                    rusqlite::params![oid],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )
                .map_err(|_| DbError::NotFound("order not found".into()))?;

            let candidates = load_unbilled_candidates(&tx, &oid)?;
            let (mut tax_inputs, is_final_bill) =
                build_selected_tax_inputs(&candidates, &req.items, &outlet)?;

            let unbilled_order_discount = (order_discount_minor - discount_invoiced_minor).max(0);
            let selected_gross: i64 = tax_inputs.iter().map(|l| l.line_net_minor).sum();
            let bill_discount = if req.bill_discount_minor > 0 {
                req.bill_discount_minor.min(selected_gross)
            } else {
                unbilled_order_discount.min(selected_gross)
            };

            let effective_doc_type = if outlet.tax_registration_type == "COMPOSITION" {
                InvoiceDocType::BillOfSupply
            } else {
                req.doc_type
            };
            let pos = req
                .tax_jurisdiction_code
                .clone()
                .unwrap_or_else(|| outlet.region_code.clone());
            let is_interstate = pos != outlet.region_code;

            if is_final_bill {
                let existing_charges: Vec<AppliedChargeView> =
                    serde_json::from_str(&applied_charges_json).unwrap_or_default();
                let charge_ids: Vec<String> =
                    existing_charges.into_iter().map(|c| c.charge_id).collect();
                if !charge_ids.is_empty() {
                    let item_subtotal_after_disc = (selected_gross - bill_discount).max(0);
                    let (_, charge_lines) = compute_applied_charges_with_lines(
                        &tx,
                        &outlet,
                        &channel,
                        item_subtotal_after_disc,
                        Some(&charge_ids),
                    );
                    tax_inputs.extend(charge_lines);
                }
            }

            let summary = calculate_global_invoice_taxes(
                &tax_inputs,
                bill_discount,
                effective_doc_type,
                is_interstate,
                outlet.tax_enabled,
                outlet.round_off_mode,
                outlet.minor_unit_decimals,
            )?;

            if bill_discount > 0 && req.bill_discount_minor == 0 {
                tx.execute(
                    "UPDATE orders SET discount_invoiced_minor = discount_invoiced_minor + ?2 WHERE id = ?1",
                    rusqlite::params![oid, bill_discount],
                )?;
            }

            let cutoff = parse_cutoff(&outlet.day_cutoff_hhmm);
            let bdate_naive = business_date_for_timestamp(now, outlet.tz_offset_minutes, cutoff);
            let bdate = bdate_naive.format("%Y-%m-%d").to_string();
            let fy = fiscal_year_code(bdate_naive, outlet.fy_start_month)?;
            let dev_char = outlet.device_code.chars().next().unwrap_or('1');

            let resp = persist_invoice_summary_tx(
                &tx,
                &outlet,
                &oid,
                effective_doc_type,
                req.supply_type,
                req.buyer_tax_id.as_deref(),
                &pos,
                req.split_label.as_deref(),
                &summary,
                true,
                &bdate,
                &fy,
                dev_char,
                &now_iso,
            )?;

            if is_final_bill {
                tx.execute(
                    "UPDATE orders SET status = 'BILLED', version = version + 1 WHERE id = ?1 AND status = 'OPEN'",
                    rusqlite::params![oid],
                )?;
                if let Some(tid) = &table_id {
                    tx.execute(
                        "UPDATE dining_tables SET status = 'BILLED', version = version + 1, updated_at = ?2 WHERE id = ?1",
                        rusqlite::params![tid, now_iso],
                    )?;
                }
            } else {
                tx.execute(
                    "UPDATE orders SET version = version + 1 WHERE id = ?1",
                    rusqlite::params![oid],
                )?;
            }

            store_idempotency(
                &tx,
                &format!("create_invoice:{oid}"),
                idem_key.as_deref(),
                &serde_json::to_string(&resp)?,
                &now_iso,
            )?;
            tx.commit()?;
            let tbl_uuid = table_id.as_deref().and_then(|s| Uuid::parse_str(s).ok());
            Ok((resp, tbl_uuid, false))
        })
        .await?;

    if !cached {
        state.print_notify.notify_one();
        state.emit_topics(
            &["orders", "tables"],
            "INVOICE_ISSUED",
            Some(order_id),
            table_uuid,
            serde_json::to_value(&resp).unwrap_or_default(),
        );
    }
    Ok(Json(resp))
}

fn compute_batch_split_summaries(
    conn: &Connection,
    outlet: &OutletSettingsDto,
    order_id: &str,
    req: &SplitInvoicesRequest,
) -> Result<SplitBatchComputed, DbError> {
    let (channel, order_discount_minor, discount_invoiced_minor, applied_charges_json): (
        String,
        i64,
        i64,
        String,
    ) = conn
        .query_row(
            "SELECT channel, discount_minor, discount_invoiced_minor, applied_charges_json FROM orders WHERE id = ?1",
            rusqlite::params![order_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .map_err(|_| DbError::NotFound("order not found".into()))?;

    let candidates = load_unbilled_candidates(conn, order_id)?;
    if candidates.is_empty() {
        return Err(DbError::BadRequest("no unbilled items to split".into()));
    }

    let effective_doc_type = if outlet.tax_registration_type == "COMPOSITION" {
        InvoiceDocType::BillOfSupply
    } else {
        req.doc_type
    };
    let pos = req
        .tax_jurisdiction_code
        .clone()
        .unwrap_or_else(|| outlet.region_code.clone());
    let is_interstate = pos != outlet.region_code;
    let unbilled_disc = (order_discount_minor - discount_invoiced_minor).max(0);

    let existing_charges: Vec<AppliedChargeView> =
        serde_json::from_str(&applied_charges_json).unwrap_or_default();
    let charge_ids: Vec<String> = existing_charges.into_iter().map(|c| c.charge_id).collect();

    if let BatchSplitMode::Items { groups } = &req.split {
        if groups.is_empty() {
            return Err(DbError::BadRequest("item split requires at least one group".into()));
        }
        let mut results = Vec::with_capacity(groups.len());
        let mut rem_disc = unbilled_disc;
        for (idx, grp) in groups.iter().enumerate() {
            let (mut tax_inputs, _) = build_selected_tax_inputs(&candidates, grp, outlet)?;
            let selected_gross: i64 = tax_inputs.iter().map(|l| l.line_net_minor).sum();
            let part_disc = rem_disc.min(selected_gross);
            rem_disc -= part_disc;

            let is_last = idx + 1 == groups.len();
            if is_last && !charge_ids.is_empty() {
                let (_, charge_lines) = compute_applied_charges_with_lines(
                    conn,
                    outlet,
                    &channel,
                    (selected_gross - part_disc).max(0),
                    Some(&charge_ids),
                );
                tax_inputs.extend(charge_lines);
            }
            let sum = calculate_global_invoice_taxes(
                &tax_inputs,
                part_disc,
                effective_doc_type,
                is_interstate,
                outlet.tax_enabled,
                outlet.round_off_mode,
                outlet.minor_unit_decimals,
            )?;
            let label = req
                .split_labels
                .get(idx)
                .cloned()
                .unwrap_or_else(|| format!("Split {}", idx + 1));
            results.push((label, sum, false));
        }
        return Ok(SplitBatchComputed {
            parts: results,
            doc_type: effective_doc_type,
            tax_jurisdiction: pos,
        });
    }

    // Monetary / Share split (Equal, Percentages, Amounts): compute authoritative combined total first,
    // then allocate cleanly across N sub-invoices using largest-remainder integer math.
    let (mut full_inputs, _) = build_selected_tax_inputs(&candidates, &[], outlet)?;
    let full_gross: i64 = full_inputs.iter().map(|l| l.line_net_minor).sum();
    let applied_disc = unbilled_disc.min(full_gross);
    if !charge_ids.is_empty() {
        let (_, charge_lines) = compute_applied_charges_with_lines(
            conn,
            outlet,
            &channel,
            (full_gross - applied_disc).max(0),
            Some(&charge_ids),
        );
        full_inputs.extend(charge_lines);
    }
    let combined = calculate_global_invoice_taxes(
        &full_inputs,
        applied_disc,
        effective_doc_type,
        is_interstate,
        outlet.tax_enabled,
        outlet.round_off_mode,
        outlet.minor_unit_decimals,
    )?;

    let totals: Vec<i64> = match &req.split {
        BatchSplitMode::Equal { parts } => split_amount_minor(combined.total_minor, *parts)?,
        BatchSplitMode::Percentages { bps_shares } => {
            let sum_bps: i32 = bps_shares.iter().sum();
            if bps_shares.is_empty() || sum_bps != 10_000 {
                return Err(DbError::BadRequest(
                    "percentage split bps_shares must sum to 10000 (100%)".into(),
                ));
            }
            let weights: Vec<i64> = bps_shares.iter().map(|b| i64::from((*b).max(0))).collect();
            allocate_proportional(combined.total_minor, &weights)?
        }
        BatchSplitMode::Amounts { minor_shares } => {
            let sum_minor: i64 = minor_shares.iter().sum();
            if minor_shares.is_empty()
                || minor_shares.iter().any(|&v| v <= 0)
                || sum_minor != combined.total_minor
            {
                return Err(DbError::BadRequest(format!(
                    "amount split shares must be > 0 and sum exactly to {}",
                    combined.total_minor
                )));
            }
            minor_shares.clone()
        }
        BatchSplitMode::Items { .. } => unreachable!(),
    };

    let tax_totals = allocate_proportional(combined.tax_total_minor, &totals)?;
    let round_offs = allocate_proportional(combined.round_off_minor, &totals)?;
    let mut comp_allocs: Vec<Vec<i64>> = Vec::with_capacity(combined.breakdown.len());
    let mut comp_taxables: Vec<Vec<i64>> = Vec::with_capacity(combined.breakdown.len());
    for comp in &combined.breakdown {
        comp_allocs.push(allocate_proportional(comp.amount_minor, &totals)?);
        comp_taxables.push(allocate_proportional(comp.taxable_minor, &totals)?);
    }

    let mut out = Vec::with_capacity(totals.len());
    for idx in 0..totals.len() {
        let tot = totals[idx];
        let tax_tot = tax_totals[idx];
        let ro = round_offs[idx];
        let taxable = tot - tax_tot - ro;
        let breakdown: Vec<TaxComponentAmount> = combined
            .breakdown
            .iter()
            .enumerate()
            .map(|(c_idx, base)| TaxComponentAmount {
                code: base.code.clone(),
                name: base.name.clone(),
                rate_bps: base.rate_bps,
                taxable_minor: comp_taxables[c_idx][idx],
                amount_minor: comp_allocs[c_idx][idx],
            })
            .collect();
        let label = req
            .split_labels
            .get(idx)
            .cloned()
            .unwrap_or_else(|| format!("Split {}/{}", idx + 1, totals.len()));
        out.push((
            label,
            GlobalInvoiceTaxSummary {
                lines: if idx == 0 {
                    combined.lines.clone()
                } else {
                    Vec::new()
                },
                breakdown,
                taxable_minor: taxable,
                tax_total_minor: tax_tot,
                round_off_minor: ro,
                total_minor: tot,
            },
            idx == 0,
        ));
    }

    Ok(SplitBatchComputed {
        parts: out,
        doc_type: effective_doc_type,
        tax_jurisdiction: pos,
    })
}

pub async fn preview_split_invoices(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(order_id): Path<Uuid>,
    Json(req): Json<SplitInvoicesRequest>,
) -> Result<Json<SplitPreviewResponse>, DbError> {
    let secret = state.jwt_secret.clone();
    let oid = order_id.to_string();
    let resp = state
        .db
        .read(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::PosSettle)?;
            let outlet = load_outlet_settings(conn)?;
            let computed = compute_batch_split_summaries(conn, &outlet, &oid, &req)?;
            let preview_parts: Vec<SplitInvoicePreviewPart> = computed
                .parts
                .into_iter()
                .map(|(label, sum, _)| SplitInvoicePreviewPart {
                    label,
                    taxable_minor: sum.taxable_minor,
                    tax_total_minor: sum.tax_total_minor,
                    round_off_minor: sum.round_off_minor,
                    total_minor: sum.total_minor,
                    tax_breakdown: sum.breakdown,
                })
                .collect();
            let combined_total_minor = preview_parts.iter().map(|p| p.total_minor).sum();
            Ok(SplitPreviewResponse {
                parts: preview_parts,
                combined_total_minor,
            })
        })
        .await?;
    Ok(Json(resp))
}

pub async fn split_invoices(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(order_id): Path<Uuid>,
    Json(req): Json<SplitInvoicesRequest>,
) -> Result<Json<BatchSplitInvoicesResponse>, DbError> {
    if req.supply_type == SupplyType::B2b
        && req.buyer_tax_id.as_deref().map(str::trim).unwrap_or("").is_empty()
    {
        return Err(DbError::BadRequest(
            "B2B invoice requires buyer_tax_id".into(),
        ));
    }
    let idem_key = extract_idempotency_key(&headers);
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now();
    let now_iso = now.to_rfc3339();
    let oid = order_id.to_string();

    let (invoices, table_uuid, cached) = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::PosSettle)?;
            if let Some(cached_json) =
                lookup_idempotency(conn, &format!("split_invoices:{oid}"), idem_key.as_deref())?
            {
                let resp: BatchSplitInvoicesResponse = serde_json::from_str(&cached_json)?;
                return Ok((resp.invoices, None, true));
            }

            let outlet = load_outlet_settings(conn)?;
            let tx = conn.transaction()?;
            check_order_version(&tx, &oid, req.expected_order_version)?;
            let table_id: Option<String> = tx
                .query_row(
                    "SELECT table_id FROM orders WHERE id = ?1",
                    rusqlite::params![oid],
                    |r| r.get(0),
                )
                .map_err(|_| DbError::NotFound("order not found".into()))?;

            let computed = compute_batch_split_summaries(&tx, &outlet, &oid, &req)?;
            let parts = computed.parts;
            let effective_doc_type = computed.doc_type;
            let pos = computed.tax_jurisdiction;
            let is_share_split = !matches!(req.split, BatchSplitMode::Items { .. });

            let cutoff = parse_cutoff(&outlet.day_cutoff_hhmm);
            let bdate_naive = business_date_for_timestamp(now, outlet.tz_offset_minutes, cutoff);
            let bdate = bdate_naive.format("%Y-%m-%d").to_string();
            let fy = fiscal_year_code(bdate_naive, outlet.fy_start_month)?;
            let dev_char = outlet.device_code.chars().next().unwrap_or('1');

            let mut issued = Vec::with_capacity(parts.len());
            for (label, sum, mark_lines) in parts {
                let mark_items = if is_share_split { mark_lines } else { true };
                let inv = persist_invoice_summary_tx(
                    &tx,
                    &outlet,
                    &oid,
                    effective_doc_type,
                    req.supply_type,
                    req.buyer_tax_id.as_deref(),
                    &pos,
                    Some(&label),
                    &sum,
                    mark_items,
                    &bdate,
                    &fy,
                    dev_char,
                    &now_iso,
                )?;
                issued.push(inv);
            }

            tx.execute(
                "UPDATE orders SET discount_invoiced_minor = discount_minor WHERE id = ?1",
                rusqlite::params![oid],
            )?;

            let remaining_unbilled: i64 = tx.query_row(
                "SELECT COUNT(*) FROM order_items WHERE order_id = ?1 AND kot_status != 'VOID_AFTER_KOT' AND qty_thousandths > invoiced_qty_th",
                rusqlite::params![oid],
                |r| r.get(0),
            )?;
            if remaining_unbilled == 0 {
                tx.execute(
                    "UPDATE orders SET status = 'BILLED', version = version + 1 WHERE id = ?1 AND status = 'OPEN'",
                    rusqlite::params![oid],
                )?;
                if let Some(tid) = &table_id {
                    tx.execute(
                        "UPDATE dining_tables SET status = 'BILLED', version = version + 1, updated_at = ?2 WHERE id = ?1",
                        rusqlite::params![tid, now_iso],
                    )?;
                }
            } else {
                tx.execute(
                    "UPDATE orders SET version = version + 1 WHERE id = ?1",
                    rusqlite::params![oid],
                )?;
            }

            let resp = BatchSplitInvoicesResponse {
                invoices: issued.clone(),
            };
            store_idempotency(
                &tx,
                &format!("split_invoices:{oid}"),
                idem_key.as_deref(),
                &serde_json::to_string(&resp)?,
                &now_iso,
            )?;
            tx.commit()?;
            let tbl_uuid = table_id.as_deref().and_then(|s| Uuid::parse_str(s).ok());
            Ok((issued, tbl_uuid, false))
        })
        .await?;

    if !cached {
        state.print_notify.notify_one();
        state.emit_topics(
            &["orders", "tables"],
            "INVOICES_SPLIT",
            Some(order_id),
            table_uuid,
            serde_json::to_value(&invoices).unwrap_or_default(),
        );
    }
    Ok(Json(BatchSplitInvoicesResponse { invoices }))
}

pub async fn list_invoices(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<OrderInvoiceSummary>>, DbError> {
    let secret = state.jwt_secret.clone();
    let list = state
        .db
        .read(move |conn| {
            let _ = load_auth_session(conn, &headers, &secret)?;
            let mut stmt = conn.prepare(
                "SELECT i.id, i.doc_type, i.invoice_number, i.split_label, i.taxable_minor,
                        i.tax_total_minor, i.round_off_minor, i.total_minor,
                        COALESCE((SELECT SUM(p.amount_minor) FROM payments p WHERE p.invoice_id = i.id AND p.payment_kind = 'PAYMENT' AND p.status = 'CAPTURED'), 0),
                        i.refunded_minor, i.status, i.reprint_count, i.issued_at, i.tax_breakdown_json
                 FROM invoices i
                 ORDER BY i.issued_at DESC
                 LIMIT 100",
            )?;
            let rows = stmt
                .query_map([], |r| {
                    let bd_json: String = r.get(13)?;
                    let breakdown: Vec<TaxComponentAmount> =
                        serde_json::from_str(&bd_json).unwrap_or_default();
                    Ok(OrderInvoiceSummary {
                        id: r.get(0)?,
                        doc_type: r.get(1)?,
                        invoice_number: r.get(2)?,
                        split_label: r.get(3)?,
                        taxable_minor: r.get(4)?,
                        tax_total_minor: r.get(5)?,
                        round_off_minor: r.get(6)?,
                        total_minor: r.get(7)?,
                        paid_minor: r.get(8)?,
                        refunded_minor: r.get(9)?,
                        status: r.get(10)?,
                        reprint_count: r.get(11)?,
                        issued_at: r.get(12)?,
                        tax_breakdown: breakdown,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(rows)
        })
        .await?;
    Ok(Json(list))
}

pub async fn record_payments(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(invoice_id): Path<Uuid>,
    Json(req): Json<RecordPaymentsRequest>,
) -> Result<Json<serde_json::Value>, DbError> {
    if req.tenders.is_empty() {
        return Err(DbError::BadRequest("at least one tender is required".into()));
    }
    let secret = state.jwt_secret.clone();
    let utc_now = state.adjusted_utc_now();
    let now_iso = utc_now.to_rfc3339();
    let inv_id_str = invoice_id.to_string();

    let (invoice_status, order_id_str, table_uuid, has_credit) = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::PosSettle)?;
            let outlet = load_outlet_settings(conn)?;
            let bdate = compute_business_date(&outlet, utc_now);
            let tx = conn.transaction()?;

            let (order_id, total_minor, order_customer_id, invoice_number): (
                String,
                i64,
                Option<String>,
                String,
            ) = tx
                .query_row(
                    "SELECT i.order_id, i.total_minor, o.customer_id, i.invoice_number
                     FROM invoices i
                     JOIN orders o ON o.id = i.order_id
                     WHERE i.id = ?1",
                    rusqlite::params![inv_id_str],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .map_err(|_| DbError::NotFound("invoice not found".into()))?;

            let mut used_credit = false;
            for tender in &req.tenders {
                if tender.amount_minor <= 0 {
                    return Err(DbError::BadRequest("tender amount_minor must be > 0".into()));
                }
                let already_exists: Option<String> = tx
                    .query_row(
                        "SELECT id FROM payments WHERE idempotency_key = ?1",
                        rusqlite::params![tender.idempotency_key],
                        |r| r.get(0),
                    )
                    .optional()?;
                if already_exists.is_some() {
                    continue;
                }

                let tender_code = tender.tender_type.trim().to_uppercase();
                let pm_cfg = outlet
                    .payment_methods
                    .iter()
                    .find(|pm| pm.code == tender_code)
                    .ok_or_else(|| {
                        DbError::BadRequest(format!("unknown payment method '{tender_code}'"))
                    })?;
                if !pm_cfg.is_active {
                    return Err(DbError::BadRequest(format!(
                        "payment method '{}' is inactive",
                        pm_cfg.name
                    )));
                }
                if pm_cfg.requires_reference
                    && tender.psp_ref.as_deref().map(str::trim).unwrap_or("").is_empty()
                {
                    return Err(DbError::BadRequest(format!(
                        "payment method '{}' requires a reference number",
                        pm_cfg.name
                    )));
                }

                let cust_id = tender
                    .customer_id
                    .map(|c| c.to_string())
                    .or_else(|| order_customer_id.clone());

                if (pm_cfg.requires_customer || pm_cfg.is_credit) && cust_id.is_none() {
                    return Err(DbError::BadRequest(format!(
                        "payment method '{}' requires customer_id",
                        pm_cfg.name
                    )));
                }

                if pm_cfg.is_credit {
                    session.require(Permission::CustomersManage)?;
                    let cid = cust_id.clone().expect("checked above");
                    let (balance, limit, is_credit_allowed, is_blocked): (i64, i64, bool, bool) = tx
                        .query_row(
                            "SELECT credit_balance_minor, credit_limit_minor, is_credit_allowed, is_blocked
                             FROM customers WHERE id = ?1",
                            rusqlite::params![cid],
                            |r| {
                                Ok((
                                    r.get(0)?,
                                    r.get(1)?,
                                    r.get::<_, i64>(2)? != 0,
                                    r.get::<_, i64>(3)? != 0,
                                ))
                            },
                        )
                        .map_err(|_| DbError::NotFound("customer not found".into()))?;
                    if is_blocked || !is_credit_allowed {
                        return Err(DbError::Forbidden(
                            "customer credit account is blocked or disabled".into(),
                        ));
                    }
                    if outlet.block_overdue_credit {
                        let overdue_cnt: i64 = tx.query_row(
                            "SELECT COUNT(*) FROM orders
                             WHERE customer_id = ?1 AND credit_due_date IS NOT NULL
                               AND credit_due_date < ?2 AND id != ?3",
                            rusqlite::params![cid, bdate, order_id],
                            |r| r.get(0),
                        )?;
                        if overdue_cnt > 0 && balance > 0 {
                            return Err(DbError::Forbidden(
                                "customer has overdue credit balance; settle overdue balance first"
                                    .into(),
                            ));
                        }
                    }
                    if limit > 0 && balance + tender.amount_minor > limit {
                        return Err(DbError::BadRequest(format!(
                            "customer credit limit exceeded (balance {} + {} > limit {})",
                            balance, tender.amount_minor, limit
                        )));
                    }

                    let due_date = (utc_now
                        + chrono::Duration::days(outlet.default_credit_term_days.max(0)))
                    .format("%Y-%m-%d")
                    .to_string();
                    tx.execute(
                        "UPDATE orders SET credit_due_date = COALESCE(credit_due_date, ?2) WHERE id = ?1",
                        rusqlite::params![order_id, due_date],
                    )?;
                    tx.execute(
                        "UPDATE customers SET credit_balance_minor = credit_balance_minor + ?2, updated_at = ?3 WHERE id = ?1",
                        rusqlite::params![cid, tender.amount_minor, now_iso],
                    )?;
                    tx.execute(
                        "INSERT INTO customer_ledger (id, customer_id, entry_type, amount_minor, tender_type, reference_id, note, created_at)
                         VALUES (?1, ?2, 'DEBIT_SALE', ?3, ?4, ?5, ?6, ?7)",
                        rusqlite::params![
                            new_uuid_v7().to_string(),
                            cid,
                            tender.amount_minor,
                            tender_code,
                            invoice_number,
                            format!("Invoice {invoice_number}"),
                            now_iso
                        ],
                    )?;
                    used_credit = true;
                }

                tx.execute(
                    "INSERT INTO payments (
                        id, invoice_id, business_date, payment_kind, tender_type, amount_minor,
                        tip_minor, psp_ref, customer_id, status, idempotency_key, created_at
                     ) VALUES (?1, ?2, ?3, 'PAYMENT', ?4, ?5, ?6, ?7, ?8, 'CAPTURED', ?9, ?10)",
                    rusqlite::params![
                        new_uuid_v7().to_string(),
                        inv_id_str,
                        bdate,
                        tender_code,
                        tender.amount_minor,
                        tender.tip_minor.max(0),
                        tender.psp_ref,
                        cust_id,
                        tender.idempotency_key,
                        now_iso
                    ],
                )?;
            }

            let paid_sum: i64 = tx.query_row(
                "SELECT COALESCE(SUM(amount_minor), 0)
                 FROM payments WHERE invoice_id = ?1 AND payment_kind = 'PAYMENT' AND status = 'CAPTURED'",
                rusqlite::params![inv_id_str],
                |r| r.get(0),
            )?;
            let inv_status = if paid_sum >= total_minor {
                "PAID"
            } else if paid_sum > 0 {
                "PARTIAL"
            } else {
                "ISSUED"
            };
            tx.execute(
                "UPDATE invoices SET status = ?2 WHERE id = ?1",
                rusqlite::params![inv_id_str, inv_status],
            )?;

            let mut tbl_uuid: Option<Uuid> = None;
            if inv_status == "PAID" {
                let open_items: i64 = tx.query_row(
                    "SELECT COUNT(*) FROM order_items
                     WHERE order_id = ?1 AND kot_status != 'VOID_AFTER_KOT' AND qty_thousandths > invoiced_qty_th",
                    rusqlite::params![order_id],
                    |r| r.get(0),
                )?;
                let unpaid_invs: i64 = tx.query_row(
                    "SELECT COUNT(*) FROM invoices
                     WHERE order_id = ?1 AND doc_type != 'CREDIT_NOTE' AND status NOT IN ('PAID', 'REFUNDED', 'CANCELLED')",
                    rusqlite::params![order_id],
                    |r| r.get(0),
                )?;
                if open_items == 0 && unpaid_invs == 0 {
                    tx.execute(
                        "UPDATE orders SET status = 'CLOSED', closed_at = ?2, version = version + 1 WHERE id = ?1",
                        rusqlite::params![order_id, now_iso],
                    )?;
                    let table_id: Option<String> = tx
                        .query_row(
                            "SELECT table_id FROM orders WHERE id = ?1",
                            rusqlite::params![order_id],
                            |r| r.get(0),
                        )
                        .ok()
                        .flatten();
                    if let Some(tid) = table_id {
                        tx.execute(
                            "UPDATE dining_tables SET status = 'VACANT', merged_into_id = NULL, version = version + 1, updated_at = ?2
                             WHERE id = ?1 OR merged_into_id = ?1",
                            rusqlite::params![tid, now_iso],
                        )?;
                        tbl_uuid = Uuid::parse_str(&tid).ok();
                    }
                }
            }

            queue_outbox(
                &tx,
                "PAYMENT_CAPTURED",
                serde_json::json!({ "invoice_id": inv_id_str, "status": inv_status }),
                &now_iso,
            )?;
            tx.commit()?;
            Ok((inv_status.to_string(), order_id, tbl_uuid, used_credit))
        })
        .await?;

    let order_uuid = Uuid::parse_str(&order_id_str).ok();
    if has_credit {
        state.emit_topics(
            &["orders", "tables", "customers"],
            "PAYMENT_CAPTURED",
            order_uuid,
            table_uuid,
            serde_json::json!({ "invoice_status": invoice_status }),
        );
    } else {
        state.emit_topics(
            &["orders", "tables"],
            "PAYMENT_CAPTURED",
            order_uuid,
            table_uuid,
            serde_json::json!({ "invoice_status": invoice_status }),
        );
    }
    Ok(Json(serde_json::json!({ "invoice_status": invoice_status })))
}

pub async fn refund_invoice(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(invoice_id): Path<Uuid>,
    Json(req): Json<RefundInvoiceRequest>,
) -> Result<Json<serde_json::Value>, DbError> {
    if req.amount_minor <= 0 {
        return Err(DbError::BadRequest("refund amount_minor must be > 0".into()));
    }
    let idem_key = extract_idempotency_key(&headers);
    let secret = state.jwt_secret.clone();
    let utc_now = state.adjusted_utc_now();
    let now_iso = utc_now.to_rfc3339();
    let inv_str = invoice_id.to_string();

    let (next_status, total_refunded, cached) = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            let approver = authorize_with_optional_pin(
                conn,
                &session,
                Permission::PosRefund,
                req.manager_pin.as_deref(),
            )?;
            if let Some(cached_json) =
                lookup_idempotency(conn, &format!("refund_invoice:{inv_str}"), idem_key.as_deref())?
            {
                let v: serde_json::Value = serde_json::from_str(&cached_json)?;
                return Ok((
                    v["status"].as_str().unwrap_or("REFUNDED").to_string(),
                    v["refunded_minor"].as_i64().unwrap_or(0),
                    true,
                ));
            }

            let outlet = load_outlet_settings(conn)?;
            let bdate = compute_business_date(&outlet, utc_now);
            let tx = conn.transaction()?;

            let (inv_no, order_customer_id, refunded_minor): (String, Option<String>, i64) = tx
                .query_row(
                    "SELECT i.invoice_number, o.customer_id, i.refunded_minor
                     FROM invoices i
                     JOIN orders o ON o.id = i.order_id
                     WHERE i.id = ?1",
                    rusqlite::params![inv_str],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .map_err(|_| DbError::NotFound("invoice not found".into()))?;

            let paid_minor: i64 = tx.query_row(
                "SELECT COALESCE(SUM(amount_minor), 0)
                 FROM payments WHERE invoice_id = ?1 AND payment_kind = 'PAYMENT' AND status = 'CAPTURED'",
                rusqlite::params![inv_str],
                |r| r.get(0),
            )?;
            let refundable = paid_minor - refunded_minor;
            if req.amount_minor > refundable {
                return Err(DbError::BadRequest(format!(
                    "refund {} exceeds refundable paid amount {}",
                    req.amount_minor, refundable
                )));
            }

            let tender_code = req.tender_type.trim().to_uppercase();
            let pm_cfg = outlet
                .payment_methods
                .iter()
                .find(|pm| pm.code == tender_code)
                .ok_or_else(|| {
                    DbError::BadRequest(format!("unknown payment method '{tender_code}'"))
                })?;

            if pm_cfg.is_credit
                && let Some(cid) = order_customer_id.as_deref()
            {
                tx.execute(
                    "UPDATE customers SET credit_balance_minor = MAX(0, credit_balance_minor - ?2), updated_at = ?3 WHERE id = ?1",
                    rusqlite::params![cid, req.amount_minor, now_iso],
                )?;
                tx.execute(
                    "INSERT INTO customer_ledger (id, customer_id, entry_type, amount_minor, tender_type, reference_id, note, created_at)
                     VALUES (?1, ?2, 'ADJUSTMENT', ?3, ?4, ?5, ?6, ?7)",
                    rusqlite::params![
                        new_uuid_v7().to_string(),
                        cid,
                        req.amount_minor,
                        tender_code,
                        inv_no,
                        format!("Refund on {inv_no}: {}", req.reason.trim()),
                        now_iso
                    ],
                )?;
            }

            tx.execute(
                "INSERT INTO payments (
                    id, invoice_id, business_date, payment_kind, tender_type, amount_minor,
                    tip_minor, customer_id, status, idempotency_key, created_at
                 ) VALUES (?1, ?2, ?3, 'REFUND', ?4, ?5, 0, ?6, 'REFUNDED', ?7, ?8)",
                rusqlite::params![
                    new_uuid_v7().to_string(),
                    inv_str,
                    bdate,
                    tender_code,
                    req.amount_minor,
                    order_customer_id,
                    format!("refund-{}", new_uuid_v7()),
                    now_iso
                ],
            )?;

            let new_refunded = refunded_minor + req.amount_minor;
            let next_status = if new_refunded >= paid_minor {
                "REFUNDED"
            } else {
                "PARTIALLY_REFUNDED"
            };
            tx.execute(
                "UPDATE invoices SET refunded_minor = ?2, status = ?3 WHERE id = ?1",
                rusqlite::params![inv_str, new_refunded, next_status],
            )?;

            let approver_tuple = (approver.id != session.staff.id)
                .then_some((approver.id.to_string(), approver.name.clone()));
            record_audit_log(
                &tx,
                &bdate,
                "REFUND",
                &inv_no,
                &session.staff.id.to_string(),
                &session.staff.name,
                approver_tuple.as_ref().map(|(i, n)| (i.as_str(), n.as_str())),
                req.amount_minor,
                req.reason.trim(),
                &now_iso,
            )?;

            let out_json = serde_json::json!({
                "status": next_status,
                "refunded_minor": new_refunded
            });
            store_idempotency(
                &tx,
                &format!("refund_invoice:{inv_str}"),
                idem_key.as_deref(),
                &out_json.to_string(),
                &now_iso,
            )?;
            queue_outbox(&tx, "INVOICE_REFUNDED", out_json, &now_iso)?;
            tx.commit()?;
            Ok((next_status.to_string(), new_refunded, false))
        })
        .await?;

    if !cached {
        state.emit_topics(
            &["orders", "customers"],
            "INVOICE_REFUNDED",
            None,
            None,
            serde_json::json!({ "invoice_id": invoice_id, "refunded_minor": total_refunded }),
        );
    }
    Ok(Json(serde_json::json!({
        "status": next_status,
        "refunded_minor": total_refunded
    })))
}

pub async fn reprint_invoice(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(invoice_id): Path<Uuid>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    let utc_now = state.adjusted_utc_now();
    let now_iso = utc_now.to_rfc3339();
    let inv_str = invoice_id.to_string();

    let count = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::PosSettle)?;
            let outlet = load_outlet_settings(conn)?;
            let bdate = compute_business_date(&outlet, utc_now);
            let tx = conn.transaction()?;

            tx.execute(
                "UPDATE invoices SET reprint_count = reprint_count + 1 WHERE id = ?1",
                rusqlite::params![inv_str],
            )?;
            let (inv_no, supply_type, total, cnt, bd_json): (
                String,
                String,
                i64,
                i64,
                String,
            ) = tx
                .query_row(
                    "SELECT invoice_number, supply_type, total_minor, reprint_count, tax_breakdown_json
                     FROM invoices WHERE id = ?1",
                    rusqlite::params![inv_str],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )
                .map_err(|_| DbError::NotFound("invoice not found".into()))?;

            let breakdown: Vec<TaxComponentAmount> =
                serde_json::from_str(&bd_json).unwrap_or_default();
            enqueue_print_job(
                &tx,
                &outlet,
                "BILL",
                "BILL",
                serde_json::json!({
                    "invoice_id": inv_str,
                    "invoice_number": inv_no,
                    "supply_type": supply_type,
                    "total_minor": total,
                    "tax_breakdown": breakdown,
                    "reprint_copy": cnt,
                    "lines": [],
                }),
                &now_iso,
            )?;

            record_audit_log(
                &tx,
                &bdate,
                "REPRINT",
                &inv_no,
                &session.staff.id.to_string(),
                &session.staff.name,
                None,
                total,
                &format!("Duplicate bill copy #{cnt}"),
                &now_iso,
            )?;
            tx.commit()?;
            Ok(cnt)
        })
        .await?;

    state.print_notify.notify_one();
    state.emit_topics(
        &["orders"],
        "INVOICE_REPRINTED",
        None,
        None,
        serde_json::json!({ "reprint_count": count }),
    );
    Ok(Json(serde_json::json!({ "reprint_count": count })))
}

pub async fn issue_credit_note(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(invoice_id): Path<Uuid>,
) -> Result<Json<serde_json::Value>, DbError> {
    let idem_key = extract_idempotency_key(&headers);
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now();
    let now_iso = now.to_rfc3339();
    let orig_str = invoice_id.to_string();

    let (resp_val, cached) = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::PosRefund)?;
            if let Some(cached_json) =
                lookup_idempotency(conn, &format!("credit_note:{orig_str}"), idem_key.as_deref())?
            {
                let v: serde_json::Value = serde_json::from_str(&cached_json)?;
                return Ok((v, true));
            }

            let outlet = load_outlet_settings(conn)?;
            let tx = conn.transaction()?;

            let (
                order_id,
                orig_number,
                supply_type,
                buyer_tax_id,
                pos,
                taxable,
                tax_total,
                breakdown_json,
                round_off,
                total,
            ): (
                String,
                String,
                String,
                Option<String>,
                String,
                i64,
                i64,
                String,
                i64,
                i64,
            ) = tx
                .query_row(
                    "SELECT order_id, invoice_number, supply_type, buyer_tax_id, tax_jurisdiction_code,
                            taxable_minor, tax_total_minor, tax_breakdown_json,
                            round_off_minor, total_minor
                     FROM invoices WHERE id = ?1",
                    rusqlite::params![orig_str],
                    |r| {
                        Ok((
                            r.get(0)?,
                            r.get(1)?,
                            r.get(2)?,
                            r.get(3)?,
                            r.get(4)?,
                            r.get(5)?,
                            r.get(6)?,
                            r.get(7)?,
                            r.get(8)?,
                            r.get(9)?,
                        ))
                    },
                )
                .map_err(|_| DbError::NotFound("original invoice not found".into()))?;

            let cutoff = parse_cutoff(&outlet.day_cutoff_hhmm);
            let bdate_naive = business_date_for_timestamp(now, outlet.tz_offset_minutes, cutoff);
            let bdate = bdate_naive.format("%Y-%m-%d").to_string();
            let fy = fiscal_year_code(bdate_naive, outlet.fy_start_month)?;
            let dev_char = outlet.device_code.chars().next().unwrap_or('1');
            let seq = next_counter(&tx, &format!("inv:{}:C:{}", fy, dev_char))?;
            let cn_number = format_invoice_number_with_template(
                &outlet.invoice_number_template,
                &fy,
                &outlet.outlet_code,
                InvoiceDocType::CreditNote,
                dev_char,
                seq,
            )?;

            let cn_id = new_uuid_v7();
            tx.execute(
                "INSERT INTO invoices (
                    id, order_id, doc_type, original_invoice_id, invoice_number, business_date,
                    invoice_date, supply_type, buyer_tax_id, tax_jurisdiction_code, license_snap,
                    taxable_minor, tax_total_minor, tax_breakdown_json, round_off_minor, total_minor,
                    status, issued_at
                 ) VALUES (?1, ?2, 'CREDIT_NOTE', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, 'ISSUED', ?16)",
                rusqlite::params![
                    cn_id.to_string(),
                    order_id,
                    orig_str,
                    cn_number,
                    bdate,
                    bdate,
                    supply_type,
                    buyer_tax_id,
                    pos,
                    outlet.license_no,
                    -taxable,
                    -tax_total,
                    breakdown_json,
                    -round_off,
                    -total,
                    now_iso
                ],
            )?;
            tx.execute(
                "UPDATE invoices SET status = 'CANCELLED' WHERE id = ?1",
                rusqlite::params![orig_str],
            )?;

            // Reverse all credit-method payments tied to the cancelled invoice
            let mut credit_stmt = tx.prepare(
                "SELECT p.customer_id, p.amount_minor, p.tender_type
                 FROM payments p
                 JOIN payment_methods pm ON pm.code = p.tender_type
                 WHERE p.invoice_id = ?1 AND pm.is_credit = 1 AND p.payment_kind = 'PAYMENT'
                   AND p.status = 'CAPTURED' AND p.customer_id IS NOT NULL",
            )?;
            let credit_reversals = credit_stmt
                .query_map(rusqlite::params![orig_str], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, String>(2)?,
                    ))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            drop(credit_stmt);

            for (cid, amt, tender) in credit_reversals {
                tx.execute(
                    "UPDATE customers SET credit_balance_minor = MAX(0, credit_balance_minor - ?2), updated_at = ?3 WHERE id = ?1",
                    rusqlite::params![cid, amt, now_iso],
                )?;
                tx.execute(
                    "INSERT INTO customer_ledger (id, customer_id, entry_type, amount_minor, tender_type, reference_id, note, created_at)
                     VALUES (?1, ?2, 'ADJUSTMENT', ?3, ?4, ?5, ?6, ?7)",
                    rusqlite::params![
                        new_uuid_v7().to_string(),
                        cid,
                        amt,
                        tender,
                        cn_number,
                        format!("Credit Note {cn_number} for {orig_number}"),
                        now_iso
                    ],
                )?;
            }

            record_audit_log(
                &tx,
                &bdate,
                "CREDIT_NOTE",
                &cn_number,
                &session.staff.id.to_string(),
                &session.staff.name,
                None,
                total,
                &format!("Offsetting original invoice {orig_number}"),
                &now_iso,
            )?;
            let out_json = serde_json::json!({
                "credit_note_id": cn_id,
                "invoice_number": cn_number
            });
            store_idempotency(
                &tx,
                &format!("credit_note:{orig_str}"),
                idem_key.as_deref(),
                &out_json.to_string(),
                &now_iso,
            )?;
            queue_outbox(&tx, "CREDIT_NOTE_ISSUED", out_json.clone(), &now_iso)?;
            tx.commit()?;
            Ok((out_json, false))
        })
        .await?;

    if !cached {
        state.emit_topics(
            &["orders", "tables", "customers"],
            "CREDIT_NOTE_ISSUED",
            None,
            None,
            serde_json::json!({}),
        );
    }
    Ok(Json(resp_val))
}

pub async fn update_order_guest(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(order_id): Path<Uuid>,
    Json(req): Json<UpdateOrderGuestRequest>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    let oid = order_id.to_string();
    state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::PosOrder)?;
            check_order_version(conn, &oid, req.expected_version)?;
            conn.execute(
                "UPDATE orders
                 SET pax = COALESCE(?2, pax),
                     guest_name = ?3,
                     guest_phone = ?4,
                     delivery_address = ?5,
                     customer_id = ?6,
                     notes = ?7,
                     version = version + 1
                 WHERE id = ?1",
                rusqlite::params![
                    oid,
                    req.pax,
                    req.guest_name.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                    req.guest_phone.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                    req.delivery_address.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                    req.customer_id.map(|c| c.to_string()),
                    req.notes.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                ],
            )?;
            Ok(())
        })
        .await?;
    state.emit_topics(
        &["orders", "tables"],
        "ORDER_GUEST_UPDATED",
        Some(order_id),
        None,
        serde_json::json!({}),
    );
    Ok(Json(serde_json::json!({ "updated": true })))
}

pub async fn update_dispatch_status(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(order_id): Path<Uuid>,
    Json(req): Json<UpdateDispatchStatusRequest>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    let oid = order_id.to_string();
    let next = req.dispatch_status.trim().to_uppercase();
    if !matches!(
        next.as_str(),
        "PENDING" | "PREPARING" | "READY" | "DISPATCHED" | "DELIVERED"
    ) {
        return Err(DbError::BadRequest(format!(
            "invalid dispatch_status '{next}'"
        )));
    }
    let next_for_emit = next.clone();
    state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::PosOrder)?;
            check_order_version(conn, &oid, req.expected_version)?;
            conn.execute(
                "UPDATE orders SET delivery_dispatch_status = ?2, version = version + 1 WHERE id = ?1",
                rusqlite::params![oid, next],
            )?;
            Ok(())
        })
        .await?;
    state.emit_topics(
        &["orders"],
        "ORDER_DISPATCH_UPDATED",
        Some(order_id),
        None,
        serde_json::json!({ "dispatch_status": next_for_emit }),
    );
    Ok(Json(serde_json::json!({ "dispatch_status": next_for_emit })))
}

pub async fn apply_order_charges(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(order_id): Path<Uuid>,
    Json(req): Json<ApplyOrderChargesRequest>,
) -> Result<Json<OrderDetailView>, DbError> {
    let secret = state.jwt_secret.clone();
    let oid = order_id.to_string();
    let detail = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::PosOrder)?;
            let outlet = load_outlet_settings(conn)?;
            let tx = conn.transaction()?;
            check_order_version(&tx, &oid, req.expected_version)?;
            let channel: String = tx
                .query_row(
                    "SELECT channel FROM orders WHERE id = ?1",
                    rusqlite::params![oid],
                    |r| r.get(0),
                )
                .map_err(|_| DbError::NotFound("order not found".into()))?;
            recompute_order_charges_in_tx(&tx, &outlet, &oid, &channel, Some(&req.charge_ids))?;
            tx.execute(
                "UPDATE orders SET version = version + 1 WHERE id = ?1",
                rusqlite::params![oid],
            )?;
            tx.commit()?;
            load_order_detail_sync(conn, &oid)
        })
        .await?;
    state.emit_topics(
        &["orders"],
        "ORDER_CHARGES_UPDATED",
        Some(order_id),
        None,
        serde_json::json!({}),
    );
    Ok(Json(detail))
}

pub async fn get_invoice_receipt(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(target_id): Path<Uuid>,
    Query(query): Query<ReceiptQuery>,
) -> Result<Json<InvoiceReceiptDto>, DbError> {
    let secret = state.jwt_secret.clone();
    let id_str = target_id.to_string();
    let receipt = state
        .db
        .read(move |conn| {
            let _ = load_auth_session(conn, &headers, &secret)?;
            let outlet = load_outlet_settings(conn)?;
            let profile = outlet.print_profiles.iter().find(|p| p.target == "BILL");
            let header_text = profile.map(|p| p.header_text.clone()).unwrap_or_default();
            let footer_text = profile.map(|p| p.footer_text.clone()).unwrap_or_default();
            let show_tax_breakdown = profile.is_none_or(|p| p.show_tax_breakdown);
            let show_customer_details = profile.is_none_or(|p| p.show_customer_details);
            let receipt_layout = profile
                .map(|p| p.receipt_layout.clone())
                .unwrap_or_else(|| "standard".into());

            if query.proforma {
                let detail = load_order_detail_sync(conn, &id_str)?;
                let lines = detail
                    .items
                    .iter()
                    .filter(|i| i.kot_status != "VOID_AFTER_KOT" && i.qty_thousandths > i.invoiced_qty_th)
                    .map(|i| {
                        let rem = i.qty_thousandths - i.invoiced_qty_th;
                        let taxable = if i.is_complimentary {
                            0
                        } else {
                            ((i.unit_price_minor * rem) / 1000 - i.discount_minor).max(0)
                        };
                        InvoiceReceiptLineDto {
                            item_name: i.name.clone(),
                            tax_code: i.tax_code.clone(),
                            qty_thousandths: rem,
                            taxable_minor: taxable,
                            tax_total_minor: 0,
                            components: Vec::new(),
                        }
                    })
                    .collect();

                return Ok(InvoiceReceiptDto {
                    is_proforma: true,
                    invoice_id: None,
                    invoice_number: format!("PROFORMA-{}", detail.order_number),
                    doc_type: "PROFORMA".into(),
                    invoice_date: detail.business_date.clone(),
                    issued_at: detail.opened_at,
                    supply_type: "B2C".into(),
                    buyer_tax_id: None,
                    outlet_name: outlet.name,
                    license_label: outlet.license_label,
                    license_no: outlet.license_no,
                    tax_id: outlet.tax_id,
                    currency_code: outlet.currency_code,
                    currency_symbol: outlet.currency_symbol,
                    minor_unit_decimals: outlet.minor_unit_decimals,
                    order_number: detail.order_number,
                    table_code: detail.table_code,
                    channel: detail.channel,
                    taxable_minor: detail.preview_subtotal_minor,
                    tax_total_minor: detail.preview_tax_minor,
                    round_off_minor: 0,
                    total_minor: detail.preview_total_minor,
                    paid_minor: 0,
                    reprint_count: 0,
                    header_text,
                    footer_text,
                    show_tax_breakdown,
                    show_customer_details,
                    receipt_layout,
                    tax_breakdown: detail.preview_tax_breakdown,
                    lines,
                });
            }

            let hdr = conn
                .query_row(
                    "SELECT i.invoice_number, i.doc_type, i.invoice_date, i.issued_at,
                            i.supply_type, i.buyer_tax_id, i.taxable_minor, i.tax_total_minor,
                            i.round_off_minor, i.total_minor, i.reprint_count, i.tax_breakdown_json,
                            o.order_number, t.table_code, o.channel,
                            COALESCE((SELECT SUM(p.amount_minor) FROM payments p WHERE p.invoice_id = i.id AND p.payment_kind = 'PAYMENT' AND p.status = 'CAPTURED'), 0)
                     FROM invoices i
                     JOIN orders o ON o.id = i.order_id
                     LEFT JOIN dining_tables t ON t.id = o.table_id
                     WHERE i.id = ?1",
                    rusqlite::params![id_str],
                    |r| {
                        Ok(ReceiptHeaderRow {
                            invoice_number: r.get(0)?,
                            doc_type: r.get(1)?,
                            invoice_date: r.get(2)?,
                            issued_at: r.get(3)?,
                            supply_type: r.get(4)?,
                            buyer_tax_id: r.get(5)?,
                            taxable_minor: r.get(6)?,
                            tax_total_minor: r.get(7)?,
                            round_off_minor: r.get(8)?,
                            total_minor: r.get(9)?,
                            reprint_count: r.get(10)?,
                            tax_breakdown_json: r.get(11)?,
                            order_number: r.get(12)?,
                            table_code: r.get(13)?,
                            channel: r.get(14)?,
                            paid_minor: r.get(15)?,
                        })
                    },
                )
                .map_err(|_| DbError::NotFound("invoice not found".into()))?;

            let mut line_stmt = conn.prepare(
                "SELECT item_name_snap, tax_code_snap, qty_thousandths, taxable_minor, tax_total_minor, tax_components_json
                 FROM invoice_lines WHERE invoice_id = ?1 ORDER BY rowid ASC",
            )?;
            let lines = line_stmt
                .query_map(rusqlite::params![id_str], |r| {
                    let comps_json: String = r.get(5)?;
                    let components: Vec<TaxComponentAmount> =
                        serde_json::from_str(&comps_json).unwrap_or_default();
                    Ok(InvoiceReceiptLineDto {
                        item_name: r.get(0)?,
                        tax_code: r.get(1)?,
                        qty_thousandths: r.get(2)?,
                        taxable_minor: r.get(3)?,
                        tax_total_minor: r.get(4)?,
                        components,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;

            Ok(InvoiceReceiptDto {
                is_proforma: false,
                invoice_id: Some(id_str),
                invoice_number: hdr.invoice_number,
                doc_type: hdr.doc_type,
                invoice_date: hdr.invoice_date,
                issued_at: hdr.issued_at,
                supply_type: hdr.supply_type,
                buyer_tax_id: hdr.buyer_tax_id,
                outlet_name: outlet.name,
                license_label: outlet.license_label,
                license_no: outlet.license_no,
                tax_id: outlet.tax_id,
                currency_code: outlet.currency_code,
                currency_symbol: outlet.currency_symbol,
                minor_unit_decimals: outlet.minor_unit_decimals,
                order_number: hdr.order_number,
                table_code: hdr.table_code,
                channel: hdr.channel,
                taxable_minor: hdr.taxable_minor,
                tax_total_minor: hdr.tax_total_minor,
                round_off_minor: hdr.round_off_minor,
                total_minor: hdr.total_minor,
                paid_minor: hdr.paid_minor,
                reprint_count: hdr.reprint_count,
                header_text,
                footer_text,
                show_tax_breakdown,
                show_customer_details,
                receipt_layout,
                tax_breakdown: serde_json::from_str(&hdr.tax_breakdown_json).unwrap_or_default(),
                lines,
            })
        })
        .await?;
    Ok(Json(receipt))
}
