use std::collections::BTreeMap;

use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use axum::Json;
use rasava_core::dto::{
    AddOrderItemRequest, AppliedChargeView, ApplyOrderChargesRequest, ApplyOrderDiscountRequest,
    BatchSplitInvoicesResponse, BatchSplitMode, CancelInvoiceRequest, CancelOrderRequest,
    CompItemRequest, CreateInvoiceRequest, CreateInvoiceResponse, CreateOrderRequest,
    FireKotRequest, FireKotResponse, FiredKotSummary, InvoiceLineSplitInput, InvoiceReceiptDto,
    InvoiceReceiptLineDto, OrderDetailView, OrderInvoiceSummary, OrderItemView, OrderSummaryView,
    OutletSettingsDto, RecordPaymentsRequest, RefundInvoiceRequest, ReopenOrderRequest,
    SelectedModifierSnap, SettleOrderRequest, SettleOrderResponse, SplitInvoicePreviewPart,
    SplitInvoicesRequest, SplitPreviewResponse, UpdateDispatchStatusRequest,
    UpdateOrderGuestRequest, UpdateOrderItemRequest, VoidItemRequest,
};
use rasava_core::new_uuid_v7;
use rasava_core::numbering::{
    business_date_for_timestamp, fiscal_year_code, format_invoice_number_with_template,
    format_kot_number, InvoiceDocType,
};
use rasava_core::permissions::{has_permission, Permission};
use rasava_core::tax::{
    allocate_proportional, calculate_global_invoice_taxes, is_exempt_regime, line_amount_minor,
    split_amount_minor, GlobalInvoiceTaxSummary, GlobalTaxLineInput, GlobalTaxLineOutput,
    SupplyType, TaxComponentAmount, TaxComponentDef,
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
    previous_invoiced: Option<&[AppliedChargeView]>,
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
        let target_minor = if ch.calc_mode == "PERCENT_SUBTOTAL" {
            ((i128::from(subtotal_minor.max(0)) * i128::from(ch.value_minor_or_bps) + 5_000)
                / 10_000) as i64
        } else {
            ch.value_minor_or_bps.max(0)
        };

        let prev = previous_invoiced.and_then(|list| {
            list.iter()
                .find(|p| p.charge_id == ch.id || p.code == ch.code)
        });
        let invoiced_amount_minor = prev.map(|p| p.invoiced_amount_minor).unwrap_or(0);
        let invoiced_tax_minor = prev.map(|p| p.invoiced_tax_minor).unwrap_or(0);
        let remaining_minor = (target_minor - invoiced_amount_minor).max(0);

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

        let target_line_input = GlobalTaxLineInput {
            line_id: Uuid::parse_str(&ch.id).unwrap_or_else(|_| new_uuid_v7()),
            name: ch.name.clone(),
            tax_code: ch.code.clone(),
            tax_regime: regime.clone(),
            qty_thousandths: 1000,
            line_net_minor: target_minor,
            pricing_mode: outlet.tax_pricing_mode,
            components: comps.clone(),
            discount_eligible: false,
        };

        let target_tax_minor = if outlet.tax_enabled && !comps.is_empty() {
            calculate_global_invoice_taxes(
                std::slice::from_ref(&target_line_input),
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
            amount_minor: target_minor,
            tax_minor: target_tax_minor,
            invoiced_amount_minor,
            invoiced_tax_minor,
        });

        if remaining_minor > 0 {
            tax_lines.push(GlobalTaxLineInput {
                line_id: Uuid::parse_str(&ch.id).unwrap_or_else(|_| new_uuid_v7()),
                name: ch.name.clone(),
                tax_code: ch.code.clone(),
                tax_regime: regime,
                qty_thousandths: 1000,
                line_net_minor: remaining_minor,
                pricing_mode: outlet.tax_pricing_mode,
                components: comps,
                discount_eligible: false,
            });
        }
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
    let items_gross: i64 = {
        let mut stmt = tx.prepare(
            "SELECT unit_price_minor, qty_thousandths, discount_minor, is_complimentary
             FROM order_items
             WHERE order_id = ?1 AND kot_status != 'VOID_AFTER_KOT'",
        )?;
        let rows = stmt
            .query_map(rusqlite::params![order_id], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, i64>(3)? != 0,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        rows.into_iter()
            .filter(|(_, _, _, comp)| !comp)
            .map(|(price, qty, disc, _)| (line_amount_minor(price, qty) - disc).max(0))
            .sum()
    };

    let (order_disc, existing_json): (i64, String) = tx.query_row(
        "SELECT discount_minor, applied_charges_json FROM orders WHERE id = ?1",
        rusqlite::params![order_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let existing: Vec<AppliedChargeView> =
        serde_json::from_str(&existing_json).unwrap_or_default();

    let chosen_ids: Vec<String> = if let Some(ids) = explicit_charge_ids {
        for prev in &existing {
            if prev.invoiced_amount_minor > 0
                && !ids.iter().any(|id| id == &prev.charge_id || id == &prev.code)
            {
                return Err(DbError::BadRequest(format!(
                    "cannot remove charge '{}' because it has already been billed",
                    prev.name
                )));
            }
        }
        ids.to_vec()
    } else {
        existing.iter().map(|c| c.charge_id.clone()).collect()
    };

    let post_discount_subtotal = (items_gross - order_disc).max(0);
    let (recomputed, _) = compute_applied_charges_with_lines(
        tx,
        outlet,
        channel,
        post_discount_subtotal,
        Some(&chosen_ids),
        Some(&existing),
    );
    tx.execute(
        "UPDATE orders SET applied_charges_json = ?2 WHERE id = ?1",
        rusqlite::params![order_id, serde_json::to_string(&recomputed)?],
    )?;
    Ok(())
}

pub fn refresh_table_status_tx(
    tx: &rusqlite::Transaction<'_>,
    table_id: &str,
    now_iso: &str,
) -> Result<(), DbError> {
    let active_order: Option<(String, String)> = tx
        .query_row(
            "SELECT id, status FROM orders
             WHERE table_id = ?1 AND status NOT IN ('CLOSED', 'CANCELLED')
             LIMIT 1",
            rusqlite::params![table_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;

    let next_status = match active_order {
        None => "VACANT",
        Some((_, ref status)) if status == "BILLED" => "BILLED",
        Some((ref order_id, _)) => {
            let pending_or_ready: i64 = tx.query_row(
                "SELECT COUNT(*) FROM kots
                 WHERE order_id = ?1 AND kot_type != 'VOID' AND kds_status IN ('PENDING', 'READY')",
                rusqlite::params![order_id],
                |r| r.get(0),
            )?;
            if pending_or_ready > 0 {
                "IN_KITCHEN"
            } else {
                let total_kots: i64 = tx.query_row(
                    "SELECT COUNT(*) FROM kots WHERE order_id = ?1 AND kot_type != 'VOID'",
                    rusqlite::params![order_id],
                    |r| r.get(0),
                )?;
                if total_kots > 0 {
                    "SERVED"
                } else {
                    "OCCUPIED"
                }
            }
        }
    };

    tx.execute(
        "UPDATE dining_tables SET status = ?2, version = version + 1, updated_at = ?3 WHERE id = ?1",
        rusqlite::params![table_id, next_status, now_iso],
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
    discount_invoiced_minor: i64,
    opened_at: String,
}

struct StationKotLine {
    item_id: String,
    name: String,
    qty_th: i64,
    unit_price_minor: i64,
    note: Option<String>,
}

struct SplitPartComputed {
    label: String,
    summary: GlobalInvoiceTaxSummary,
    bill_discount_minor: i64,
}

struct SplitBatchComputed {
    parts: Vec<SplitPartComputed>,
    doc_type: InvoiceDocType,
    tax_jurisdiction: String,
    total_order_discount_applied: i64,
    billed_item_allocations: Vec<(String, i64, i64)>,
}

struct ReceiptHeaderRow {
    invoice_number: String,
    doc_type: String,
    split_label: Option<String>,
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
    tendered_minor: i64,
}

pub fn load_order_detail_sync(conn: &Connection, order_id: &str) -> Result<OrderDetailView, DbError> {
    let outlet = load_outlet_settings(conn)?;
    let hdr = conn
        .query_row(
            "SELECT o.id, o.order_number, o.business_date, o.table_id, t.table_code, o.channel,
                    o.status, o.delivery_dispatch_status, o.version, o.pax, o.customer_id,
                    o.guest_name, o.guest_phone, o.delivery_address, o.notes,
                    o.applied_charges_json, o.discount_minor, o.discount_invoiced_minor, o.opened_at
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
                    discount_invoiced_minor: r.get(17)?,
                    opened_at: r.get(18)?,
                })
            },
        )
        .map_err(|_| DbError::NotFound("order not found".into()))?;

    let saved_charges: Vec<AppliedChargeView> =
        serde_json::from_str(&hdr.charges_json).unwrap_or_default();

    let mut item_stmt = conn.prepare(
        "SELECT id, menu_item_id, name_snap, tax_code_snap, tax_regime_snap, tax_rate_bps,
                tax_components_json, kitchen_station, qty_thousandths, invoiced_qty_th,
                unit_price_minor, discount_minor, invoiced_discount_minor, is_complimentary,
                complimentary_reason, seat_number, modifiers_json, note, kot_status, void_reason
         FROM order_items
         WHERE order_id = ?1
         ORDER BY rowid ASC",
    )?;
    let raw_items = item_stmt
        .query_map(rusqlite::params![order_id], |r| {
            let comps_json: String = r.get(6)?;
            let mods_json: String = r.get(16)?;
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
                is_complimentary: r.get::<_, i64>(13)? != 0,
                complimentary_reason: r.get(14)?,
                seat_number: r.get(15)?,
                selected_modifiers: mods,
                note: r.get(17)?,
                kot_status: r.get(18)?,
                void_reason: r.get(19)?,
            };
            let invoiced_disc: i64 = r.get(12)?;
            Ok((view, comps, invoiced_disc))
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let items: Vec<OrderItemView> = raw_items.iter().map(|(v, _, _)| v.clone()).collect();
    let kots = fetch_kots_for_query(conn, Some(order_id), false)?;

    let mut inv_stmt = conn.prepare(
        "SELECT i.id, i.doc_type, i.invoice_number, i.split_label, i.split_group_id,
                i.taxable_minor, i.tax_total_minor, i.round_off_minor, i.total_minor,
                COALESCE((SELECT SUM(p.amount_minor) FROM payments p WHERE p.invoice_id = i.id AND p.payment_kind = 'PAYMENT' AND p.status = 'CAPTURED'), 0),
                i.refunded_minor, i.status, i.reprint_count, i.issued_at, i.tax_breakdown_json
         FROM invoices i
         WHERE i.order_id = ?1
         ORDER BY i.issued_at ASC",
    )?;
    let invoices = inv_stmt
        .query_map(rusqlite::params![order_id], |r| {
            let bd_json: String = r.get(14)?;
            let breakdown: Vec<TaxComponentAmount> =
                serde_json::from_str(&bd_json).unwrap_or_default();
            Ok(OrderInvoiceSummary {
                id: r.get(0)?,
                doc_type: r.get(1)?,
                invoice_number: r.get(2)?,
                split_label: r.get(3)?,
                split_group_id: r.get(4)?,
                taxable_minor: r.get(5)?,
                tax_total_minor: r.get(6)?,
                round_off_minor: r.get(7)?,
                total_minor: r.get(8)?,
                paid_minor: r.get(9)?,
                refunded_minor: r.get(10)?,
                status: r.get(11)?,
                reprint_count: r.get(12)?,
                issued_at: r.get(13)?,
                tax_breakdown: breakdown,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let mut all_active_gross = 0_i64;
    let mut tax_inputs = Vec::new();
    for (it, comps, invoiced_disc) in &raw_items {
        if it.kot_status == "VOID_AFTER_KOT" {
            continue;
        }
        if !it.is_complimentary {
            all_active_gross +=
                (line_amount_minor(it.unit_price_minor, it.qty_thousandths) - it.discount_minor)
                    .max(0);
        }
        if it.qty_thousandths <= it.invoiced_qty_th {
            continue;
        }
        let unbilled_th = it.qty_thousandths - it.invoiced_qty_th;
        let rem_item_disc = (it.discount_minor - *invoiced_disc).max(0);
        let net = if it.is_complimentary {
            0
        } else {
            (line_amount_minor(it.unit_price_minor, unbilled_th) - rem_item_disc).max(0)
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

    let charge_ids: Vec<String> = saved_charges.iter().map(|c| c.charge_id.clone()).collect();
    let order_net_after_disc = (all_active_gross - hdr.discount_minor).max(0);
    let (applied_charges, unbilled_charge_lines) = compute_applied_charges_with_lines(
        conn,
        &outlet,
        &hdr.channel,
        order_net_after_disc,
        Some(&charge_ids),
        Some(&saved_charges),
    );

    let doc_type = if outlet.tax_registration_type == "COMPOSITION" {
        InvoiceDocType::BillOfSupply
    } else {
        InvoiceDocType::TaxInvoice
    };

    let (
        preview_subtotal_minor,
        preview_discount_minor,
        preview_charges_minor,
        preview_tax_minor,
        preview_round_off_minor,
        preview_total_minor,
        preview_tax_breakdown,
    ) = if tax_inputs.is_empty() {
        (0, 0, 0, 0, 0, 0, Vec::new())
    } else {
        let unbilled_gross: i64 = tax_inputs.iter().map(|l| l.line_net_minor).sum();
        let rem_order_disc = (hdr.discount_minor - hdr.discount_invoiced_minor)
            .max(0)
            .min(unbilled_gross);
        tax_inputs.extend(unbilled_charge_lines);
        let sum = calculate_global_invoice_taxes(
            &tax_inputs,
            rem_order_disc,
            doc_type,
            false,
            outlet.tax_enabled,
            outlet.round_off_mode,
            outlet.minor_unit_decimals,
        )?;
        let item_sub: i64 = sum
            .lines
            .iter()
            .filter(|l| l.discount_eligible)
            .map(|l| l.taxable_minor)
            .sum();
        let ch_sub: i64 = sum
            .lines
            .iter()
            .filter(|l| !l.discount_eligible)
            .map(|l| l.taxable_minor)
            .sum();
        (
            item_sub,
            rem_order_disc,
            ch_sub,
            sum.tax_total_minor,
            sum.round_off_minor,
            sum.total_minor,
            sum.breakdown,
        )
    };

    let active_invoices: Vec<&OrderInvoiceSummary> = invoices
        .iter()
        .filter(|i| i.doc_type != "CREDIT_NOTE" && i.status != "CANCELLED")
        .collect();
    let invoiced_total_minor: i64 = active_invoices.iter().map(|i| i.total_minor).sum();
    let paid_total_minor: i64 = active_invoices
        .iter()
        .map(|i| (i.paid_minor - i.refunded_minor).max(0))
        .sum();
    let unpaid_invoices_due_minor: i64 = active_invoices
        .iter()
        .filter(|i| i.status == "ISSUED" || i.status == "PARTIAL")
        .map(|i| (i.total_minor - i.paid_minor).max(0))
        .sum();
    let balance_due_minor = unpaid_invoices_due_minor + preview_total_minor;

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
        preview_discount_minor,
        preview_tax_minor,
        preview_charges_minor,
        preview_round_off_minor,
        preview_total_minor,
        preview_tax_breakdown,
        invoiced_total_minor,
        paid_total_minor,
        unpaid_invoices_due_minor,
        balance_due_minor,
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
                        COALESCE((SELECT SUM(CASE WHEN oi.is_complimentary = 1 THEN 0 ELSE ((oi.unit_price_minor * oi.qty_thousandths + 500) / 1000) - oi.discount_minor END) FROM order_items oi WHERE oi.order_id = o.id AND oi.kot_status != 'VOID_AFTER_KOT'), 0),
                        COALESCE((SELECT SUM(i.total_minor) FROM invoices i WHERE i.order_id = o.id AND i.doc_type != 'CREDIT_NOTE' AND i.status != 'CANCELLED'), 0),
                        COALESCE((SELECT SUM(p.amount_minor) FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.order_id = o.id AND i.doc_type != 'CREDIT_NOTE' AND i.status != 'CANCELLED' AND p.payment_kind = 'PAYMENT' AND p.status = 'CAPTURED'), 0)
                        - COALESCE((SELECT SUM(i.refunded_minor) FROM invoices i WHERE i.order_id = o.id AND i.doc_type != 'CREDIT_NOTE' AND i.status != 'CANCELLED'), 0),
                        COALESCE((
                            SELECT COUNT(*) FROM payments p
                            JOIN invoices i ON i.id = p.invoice_id
                            JOIN payment_methods pm ON pm.code = p.tender_type
                            WHERE i.order_id = o.id AND i.doc_type != 'CREDIT_NOTE' AND i.status != 'CANCELLED' AND pm.is_credit = 1 AND p.status = 'CAPTURED'
                        ), 0),
                        o.applied_charges_json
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
                    let paid: i64 = r.get::<_, i64>(16)?.max(0);
                    let credit_cnt: i64 = r.get(17)?;
                    let charges_json: String = r.get(18)?;
                    let charges: Vec<AppliedChargeView> =
                        serde_json::from_str(&charges_json).unwrap_or_default();
                    let charges_est: i64 = charges.iter().map(|c| c.amount_minor + c.tax_minor).sum();
                    let payment_status = if paid <= 0 {
                        if invoiced_total > 0 && credit_cnt > 0 {
                            "CREDIT"
                        } else {
                            "UNPAID"
                        }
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
                        estimated_total_minor: invoiced_total.max((gross - disc + charges_est).max(0)),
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

    let (response_val, cached, order_id_opt, table_uuid, order_number, customer_created) = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::PosOrder)?;
            if let Some(cached_json) =
                lookup_idempotency(conn, "create_order", idem_key.as_deref())?
            {
                let v: serde_json::Value = serde_json::from_str(&cached_json)?;
                return Ok((v, true, None, None, String::new(), false));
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
                let (status, merged_into): (String, Option<String>) = tx
                    .query_row(
                        "SELECT status, merged_into_id FROM dining_tables WHERE id = ?1",
                        rusqlite::params![tid.to_string()],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .map_err(|_| DbError::NotFound("table not found".into()))?;
                if merged_into.is_some() {
                    return Err(DbError::BadRequest(
                        "cannot seat a merged child table".into(),
                    ));
                }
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
                None,
            );
            let dispatch_status = if req.table_id.is_none() {
                Some("PENDING")
            } else {
                None
            };

            let (resolved_customer_id, customer_created) =
                crate::routes::customers::resolve_or_upsert_customer(
                    &tx,
                    req.customer_id,
                    req.guest_phone.as_deref(),
                    req.guest_name.as_deref(),
                    req.delivery_address.as_deref(),
                    &now_iso,
                )?;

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
                    resolved_customer_id,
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
            Ok((
                resp,
                false,
                Some(order_id),
                req.table_id,
                order_number,
                customer_created,
            ))
        })
        .await?;

    if !cached {
        let topics: &[&str] = if customer_created {
            &["tables", "orders", "customers"]
        } else {
            &["tables", "orders"]
        };
        state.emit_topics(
            topics,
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
            let tx = conn.transaction()?;
            check_order_version(&tx, &oid, req.expected_version)?;
            let order_status: String = tx
                .query_row(
                    "SELECT status FROM orders WHERE id = ?1",
                    rusqlite::params![oid],
                    |r| r.get(0),
                )
                .map_err(|_| DbError::NotFound("order not found".into()))?;
            if order_status != "OPEN" {
                return Err(DbError::BadRequest(
                    "order is locked/closed; reopen before modifying items".into(),
                ));
            }
            let kot_status: String = tx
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
                tx.execute(
                    "UPDATE order_items SET qty_thousandths = ?2 WHERE id = ?1",
                    rusqlite::params![item_id.to_string(), qty],
                )?;
            }
            if let Some(note) = req.note {
                tx.execute(
                    "UPDATE order_items SET note = ?2 WHERE id = ?1",
                    rusqlite::params![item_id.to_string(), note],
                )?;
            }
            if let Some(seat) = req.seat_number {
                tx.execute(
                    "UPDATE order_items SET seat_number = ?2 WHERE id = ?1",
                    rusqlite::params![item_id.to_string(), seat],
                )?;
            }
            tx.execute(
                "UPDATE orders SET version = version + 1 WHERE id = ?1",
                rusqlite::params![oid],
            )?;
            tx.commit()?;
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
            let oid = order_id.to_string();
            let tx = conn.transaction()?;
            let order_status: String = tx
                .query_row(
                    "SELECT status FROM orders WHERE id = ?1",
                    rusqlite::params![oid],
                    |r| r.get(0),
                )
                .map_err(|_| DbError::NotFound("order not found".into()))?;
            if order_status != "OPEN" {
                return Err(DbError::BadRequest(
                    "order is locked/closed; reopen before deleting items".into(),
                ));
            }
            let kot_status: String = tx
                .query_row(
                    "SELECT kot_status FROM order_items WHERE id = ?1 AND order_id = ?2",
                    rusqlite::params![item_id.to_string(), oid],
                    |r| r.get(0),
                )
                .map_err(|_| DbError::NotFound("order item not found".into()))?;
            if kot_status != "DRAFT" {
                return Err(DbError::BadRequest(
                    "cannot delete fired item; use void-item instead".into(),
                ));
            }
            tx.execute(
                "DELETE FROM order_items WHERE id = ?1",
                rusqlite::params![item_id.to_string()],
            )?;
            tx.execute(
                "UPDATE orders SET version = version + 1 WHERE id = ?1",
                rusqlite::params![oid],
            )?;
            tx.commit()?;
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
            let tx = conn.transaction()?;
            check_order_version(&tx, &oid, req.expected_version)?;

            let (status, channel, discount_invoiced): (String, String, i64) = tx
                .query_row(
                    "SELECT status, channel, discount_invoiced_minor FROM orders WHERE id = ?1",
                    rusqlite::params![oid],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .map_err(|_| DbError::NotFound("order not found".into()))?;
            if status != "OPEN" {
                return Err(DbError::BadRequest(
                    "order is locked/closed; reopen before changing discount".into(),
                ));
            }
            if discount_minor < discount_invoiced {
                return Err(DbError::BadRequest(format!(
                    "discount ({discount_minor}) cannot be less than already invoiced discount ({discount_invoiced})"
                )));
            }

            let gross_minor: i64 = {
                let mut stmt = tx.prepare(
                    "SELECT unit_price_minor, qty_thousandths, discount_minor, is_complimentary
                     FROM order_items
                     WHERE order_id = ?1 AND kot_status != 'VOID_AFTER_KOT'",
                )?;
                let rows = stmt
                    .query_map(rusqlite::params![oid], |r| {
                        Ok((
                            r.get::<_, i64>(0)?,
                            r.get::<_, i64>(1)?,
                            r.get::<_, i64>(2)?,
                            r.get::<_, i64>(3)? != 0,
                        ))
                    })?
                    .collect::<Result<Vec<_>, _>>()?;
                rows.into_iter()
                    .filter(|(_, _, _, comp)| !comp)
                    .map(|(p, q, d, _)| (line_amount_minor(p, q) - d).max(0))
                    .sum()
            };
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
                    let staff_list = load_staff_with_roles(&tx)?;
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

            tx.execute(
                "UPDATE orders SET discount_minor = ?2, version = version + 1 WHERE id = ?1",
                rusqlite::params![oid, discount_minor],
            )?;
            recompute_order_charges_in_tx(&tx, &outlet, &oid, &channel, None)?;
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

            let (name, qty_th, unit_price, invoiced_th, channel, order_status): (
                String,
                i64,
                i64,
                i64,
                String,
                String,
            ) = tx
                .query_row(
                    "SELECT oi.name_snap, oi.qty_thousandths, oi.unit_price_minor, oi.invoiced_qty_th, o.channel, o.status
                     FROM order_items oi
                     JOIN orders o ON o.id = oi.order_id
                     WHERE oi.id = ?1 AND oi.order_id = ?2",
                    rusqlite::params![item_id, oid],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
                )
                .map_err(|_| DbError::NotFound("order item not found".into()))?;
            if order_status != "OPEN" {
                return Err(DbError::BadRequest(
                    "order is locked/closed; reopen before comping items".into(),
                ));
            }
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
            let item_val = line_amount_minor(unit_price, qty_th);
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

            let (name, station, qty_th, unit_price, invoiced_th, kot_status, channel, order_number, table_code, order_status): (
                String,
                String,
                i64,
                i64,
                i64,
                String,
                String,
                String,
                Option<String>,
                String,
            ) = tx
                .query_row(
                    "SELECT oi.name_snap, oi.kitchen_station, oi.qty_thousandths, oi.unit_price_minor,
                            oi.invoiced_qty_th, oi.kot_status, o.channel, o.order_number, t.table_code, o.status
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
                            r.get(9)?,
                        ))
                    },
                )
                .map_err(|_| DbError::NotFound("order item not found".into()))?;

            if order_status != "OPEN" {
                return Err(DbError::BadRequest(
                    "order is locked/closed; reopen before voiding items".into(),
                ));
            }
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

            let void_value = line_amount_minor(unit_price, void_qty_th);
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
    rem_discount_minor: i64,
    is_complimentary: bool,
}

fn load_unbilled_candidates(
    conn: &Connection,
    order_id: &str,
) -> Result<Vec<UnbilledCandidate>, DbError> {
    let mut stmt = conn.prepare(
        "SELECT id, name_snap, tax_code_snap, tax_regime_snap, tax_components_json,
                qty_thousandths - invoiced_qty_th AS unbilled_th,
                unit_price_minor, MAX(0, discount_minor - invoiced_discount_minor) AS rem_disc,
                is_complimentary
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
                rem_discount_minor: r.get(7)?,
                is_complimentary: r.get::<_, i64>(8)? != 0,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

#[allow(clippy::type_complexity)]
fn build_selected_tax_inputs(
    candidates: &[UnbilledCandidate],
    req_items: &[InvoiceLineSplitInput],
    allow_empty_means_all: bool,
    remaining_qty_map: &mut BTreeMap<String, i64>,
    remaining_disc_map: &mut BTreeMap<String, i64>,
    outlet: &OutletSettingsDto,
) -> Result<(Vec<GlobalTaxLineInput>, BTreeMap<String, (i64, i64)>), DbError> {
    let mut inputs = Vec::new();
    let mut consumed: BTreeMap<String, (i64, i64)> = BTreeMap::new();

    if req_items.is_empty() {
        if !allow_empty_means_all {
            return Err(DbError::BadRequest(
                "each item-split group must contain at least one item".into(),
            ));
        }
        for c in candidates {
            let avail_qty = *remaining_qty_map.get(&c.id).unwrap_or(&0);
            if avail_qty <= 0 {
                continue;
            }
            let avail_disc = *remaining_disc_map.get(&c.id).unwrap_or(&0);
            let line_net = if c.is_complimentary {
                0
            } else {
                (line_amount_minor(c.unit_price_minor, avail_qty) - avail_disc).max(0)
            };
            inputs.push(GlobalTaxLineInput {
                line_id: Uuid::parse_str(&c.id).unwrap_or_else(|_| new_uuid_v7()),
                name: c.name.clone(),
                tax_code: c.tax_code.clone(),
                tax_regime: c.tax_regime.clone(),
                qty_thousandths: avail_qty,
                line_net_minor: line_net,
                pricing_mode: outlet.tax_pricing_mode,
                components: c.components.clone(),
                discount_eligible: true,
            });
            remaining_qty_map.insert(c.id.clone(), 0);
            remaining_disc_map.insert(c.id.clone(), 0);
            consumed.insert(c.id.clone(), (avail_qty, avail_disc));
        }
    } else {
        for req_line in req_items {
            let item_str = req_line.order_item_id.to_string();
            let c = candidates
                .iter()
                .find(|x| x.id == item_str)
                .ok_or_else(|| {
                    DbError::BadRequest(format!(
                        "unbilled item '{}' not found",
                        req_line.order_item_id
                    ))
                })?;
            let avail_qty = *remaining_qty_map.get(&c.id).unwrap_or(&0);
            let take_th = req_line.qty_thousandths.unwrap_or(avail_qty);
            if take_th <= 0 || take_th > avail_qty {
                return Err(DbError::BadRequest(format!(
                    "requested qty_thousandths ({take_th}) for '{}' exceeds remaining unbilled ({avail_qty})",
                    c.name
                )));
            }
            let avail_disc = *remaining_disc_map.get(&c.id).unwrap_or(&0);
            let item_disc = if take_th == avail_qty {
                avail_disc
            } else {
                ((i128::from(avail_disc) * i128::from(take_th)) / i128::from(avail_qty.max(1)))
                    as i64
            };
            remaining_qty_map.insert(c.id.clone(), avail_qty - take_th);
            remaining_disc_map.insert(c.id.clone(), (avail_disc - item_disc).max(0));
            let entry = consumed.entry(c.id.clone()).or_insert((0, 0));
            entry.0 += take_th;
            entry.1 += item_disc;

            let line_net = if c.is_complimentary {
                0
            } else {
                (line_amount_minor(c.unit_price_minor, take_th) - item_disc).max(0)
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
    Ok((inputs, consumed))
}

fn finalize_order_billing_state_tx(
    tx: &rusqlite::Transaction<'_>,
    order_id: &str,
    table_id: Option<&str>,
    now_iso: &str,
) -> Result<(), DbError> {
    let open_items: i64 = tx.query_row(
        "SELECT COUNT(*) FROM order_items
         WHERE order_id = ?1 AND kot_status != 'VOID_AFTER_KOT' AND qty_thousandths > invoiced_qty_th",
        rusqlite::params![order_id],
        |r| r.get(0),
    )?;
    let unpaid_invs: i64 = tx.query_row(
        "SELECT COUNT(*) FROM invoices
         WHERE order_id = ?1 AND doc_type != 'CREDIT_NOTE' AND status IN ('ISSUED', 'PARTIAL')",
        rusqlite::params![order_id],
        |r| r.get(0),
    )?;

    if open_items == 0 && unpaid_invs == 0 {
        tx.execute(
            "UPDATE orders SET status = 'CLOSED', closed_at = COALESCE(closed_at, ?2), version = version + 1 WHERE id = ?1",
            rusqlite::params![order_id, now_iso],
        )?;
        if let Some(tid) = table_id {
            tx.execute(
                "UPDATE dining_tables SET status = 'VACANT', merged_into_id = NULL, version = version + 1, updated_at = ?2
                 WHERE id = ?1 OR merged_into_id = ?1",
                rusqlite::params![tid, now_iso],
            )?;
        }
    } else if open_items == 0 {
        tx.execute(
            "UPDATE orders SET status = 'BILLED', version = version + 1 WHERE id = ?1 AND status = 'OPEN'",
            rusqlite::params![order_id],
        )?;
        if let Some(tid) = table_id {
            tx.execute(
                "UPDATE dining_tables SET status = 'BILLED', version = version + 1, updated_at = ?2 WHERE id = ?1",
                rusqlite::params![tid, now_iso],
            )?;
        }
    } else {
        tx.execute(
            "UPDATE orders SET version = version + 1 WHERE id = ?1",
            rusqlite::params![order_id],
        )?;
        if let Some(tid) = table_id {
            refresh_table_status_tx(tx, tid, now_iso)?;
        }
    }
    Ok(())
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
    split_group_id: Option<&str>,
    bill_discount_minor: i64,
    summary: &GlobalInvoiceTaxSummary,
    mark_order_items: bool,
    consumed_items: Option<&BTreeMap<String, (i64, i64)>>,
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
    let initial_status = if summary.total_minor == 0 {
        "PAID"
    } else {
        "ISSUED"
    };

    tx.execute(
        "INSERT INTO invoices (
            id, order_id, doc_type, invoice_number, business_date, invoice_date, split_label,
            split_group_id, supply_type, buyer_tax_id, tax_jurisdiction_code, license_snap,
            taxable_minor, bill_discount_minor, tax_total_minor, tax_breakdown_json,
            round_off_minor, total_minor, status, issued_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20)",
        rusqlite::params![
            invoice_id.to_string(),
            order_id,
            effective_doc_type.as_db_str(),
            invoice_number,
            bdate,
            bdate,
            split_label.map(str::trim).filter(|s| !s.is_empty()),
            split_group_id,
            supply_str,
            buyer_tax_id,
            tax_jurisdiction,
            outlet.license_no,
            summary.taxable_minor,
            bill_discount_minor,
            summary.tax_total_minor,
            serde_json::to_string(&summary.breakdown)?,
            summary.round_off_minor,
            summary.total_minor,
            initial_status,
            now_iso
        ],
    )?;

    let mut charge_deltas: BTreeMap<String, (i64, i64)> = BTreeMap::new();
    for line in &summary.lines {
        let line_id_str = line.line_id.to_string();
        if line.discount_eligible {
            tx.execute(
                "INSERT INTO invoice_lines (
                    id, invoice_id, line_kind, order_item_id, charge_id, item_name_snap,
                    tax_code_snap, tax_regime, qty_thousandths, taxable_minor, tax_total_minor,
                    line_total_minor, tax_components_json
                 ) VALUES (?1, ?2, 'ITEM', ?3, NULL, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                rusqlite::params![
                    new_uuid_v7().to_string(),
                    invoice_id.to_string(),
                    line_id_str,
                    line.name,
                    line.tax_code,
                    line.tax_regime,
                    line.qty_thousandths,
                    line.taxable_minor,
                    line.tax_total_minor,
                    line.line_total_minor,
                    serde_json::to_string(&line.components)?
                ],
            )?;
        } else {
            tx.execute(
                "INSERT INTO invoice_lines (
                    id, invoice_id, line_kind, order_item_id, charge_id, item_name_snap,
                    tax_code_snap, tax_regime, qty_thousandths, taxable_minor, tax_total_minor,
                    line_total_minor, tax_components_json
                 ) VALUES (?1, ?2, 'CHARGE', NULL, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                rusqlite::params![
                    new_uuid_v7().to_string(),
                    invoice_id.to_string(),
                    line_id_str,
                    line.name,
                    line.tax_code,
                    line.tax_regime,
                    line.qty_thousandths,
                    line.taxable_minor,
                    line.tax_total_minor,
                    line.line_total_minor,
                    serde_json::to_string(&line.components)?
                ],
            )?;
            let billed_net = if outlet.tax_pricing_mode == rasava_core::tax::TaxPricingMode::Inclusive
            {
                line.line_total_minor
            } else {
                line.taxable_minor
            };
            let entry = charge_deltas.entry(line_id_str).or_insert((0, 0));
            entry.0 += billed_net;
            entry.1 += line.tax_total_minor;
        }
    }

    if mark_order_items && let Some(item_map) = consumed_items {
        for (item_id_str, (qty_th, disc_used)) in item_map {
            tx.execute(
                "UPDATE order_items
                 SET invoiced_qty_th = invoiced_qty_th + ?2,
                     invoiced_discount_minor = invoiced_discount_minor + ?3
                 WHERE id = ?1",
                rusqlite::params![item_id_str, qty_th, disc_used],
            )?;
        }
    }

    if !charge_deltas.is_empty() {
        let charges_json: String = tx.query_row(
            "SELECT applied_charges_json FROM orders WHERE id = ?1",
            rusqlite::params![order_id],
            |r| r.get(0),
        )?;
        let mut charges: Vec<AppliedChargeView> =
            serde_json::from_str(&charges_json).unwrap_or_default();
        for ch in &mut charges {
            if let Some((amt_d, tax_d)) = charge_deltas.get(&ch.charge_id) {
                ch.invoiced_amount_minor += *amt_d;
                ch.invoiced_tax_minor += *tax_d;
            }
        }
        tx.execute(
            "UPDATE orders SET applied_charges_json = ?2 WHERE id = ?1",
            rusqlite::params![order_id, serde_json::to_string(&charges)?],
        )?;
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
            "split_label": split_label,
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

            let (
                order_status,
                table_id,
                channel,
                order_discount_minor,
                discount_invoiced_minor,
                applied_charges_json,
            ): (String, Option<String>, String, i64, i64, String) = tx
                .query_row(
                    "SELECT status, table_id, channel, discount_minor, discount_invoiced_minor, applied_charges_json
                     FROM orders WHERE id = ?1",
                    rusqlite::params![oid],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
                )
                .map_err(|_| DbError::NotFound("order not found".into()))?;
            if matches!(order_status.as_str(), "CLOSED" | "CANCELLED") {
                return Err(DbError::BadRequest(format!(
                    "cannot create invoice for {order_status} order"
                )));
            }

            let candidates = load_unbilled_candidates(&tx, &oid)?;
            let mut qty_map: BTreeMap<String, i64> = candidates
                .iter()
                .map(|c| (c.id.clone(), c.unbilled_th))
                .collect();
            let mut disc_map: BTreeMap<String, i64> = candidates
                .iter()
                .map(|c| (c.id.clone(), c.rem_discount_minor))
                .collect();

            let (mut tax_inputs, consumed_items) = build_selected_tax_inputs(
                &candidates,
                &req.items,
                true,
                &mut qty_map,
                &mut disc_map,
                &outlet,
            )?;
            let is_final_bill = qty_map.values().all(|&rem| rem == 0);

            let unbilled_order_discount = (order_discount_minor - discount_invoiced_minor).max(0);
            let selected_gross: i64 = tax_inputs.iter().map(|l| l.line_net_minor).sum();
            let bill_discount = if req.bill_discount_minor > 0 {
                req.bill_discount_minor
                    .min(unbilled_order_discount)
                    .min(selected_gross)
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
                    existing_charges.iter().map(|c| c.charge_id.clone()).collect();
                if !charge_ids.is_empty() {
                    let order_active_gross: i64 = {
                        let mut stmt = tx.prepare(
                            "SELECT unit_price_minor, qty_thousandths, discount_minor, is_complimentary
                             FROM order_items WHERE order_id = ?1 AND kot_status != 'VOID_AFTER_KOT'",
                        )?;
                        let rows = stmt
                            .query_map(rusqlite::params![oid], |r| {
                                Ok((
                                    r.get::<_, i64>(0)?,
                                    r.get::<_, i64>(1)?,
                                    r.get::<_, i64>(2)?,
                                    r.get::<_, i64>(3)? != 0,
                                ))
                            })?
                            .collect::<Result<Vec<_>, _>>()?;
                        rows.into_iter()
                            .filter(|(_, _, _, comp)| !comp)
                            .map(|(p, q, d, _)| (line_amount_minor(p, q) - d).max(0))
                            .sum()
                    };
                    let order_net_after_disc = (order_active_gross - order_discount_minor).max(0);
                    let (updated_views, charge_lines) = compute_applied_charges_with_lines(
                        &tx,
                        &outlet,
                        &channel,
                        order_net_after_disc,
                        Some(&charge_ids),
                        Some(&existing_charges),
                    );
                    tx.execute(
                        "UPDATE orders SET applied_charges_json = ?2 WHERE id = ?1",
                        rusqlite::params![oid, serde_json::to_string(&updated_views)?],
                    )?;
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

            if bill_discount > 0 {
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
                None,
                bill_discount,
                &summary,
                true,
                Some(&consumed_items),
                &bdate,
                &fy,
                dev_char,
                &now_iso,
            )?;

            finalize_order_billing_state_tx(&tx, &oid, table_id.as_deref(), &now_iso)?;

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
    let (
        order_status,
        channel,
        order_discount_minor,
        discount_invoiced_minor,
        applied_charges_json,
    ): (String, String, i64, i64, String) = conn
        .query_row(
            "SELECT status, channel, discount_minor, discount_invoiced_minor, applied_charges_json
             FROM orders WHERE id = ?1",
            rusqlite::params![order_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .map_err(|_| DbError::NotFound("order not found".into()))?;
    if matches!(order_status.as_str(), "CLOSED" | "CANCELLED") {
        return Err(DbError::BadRequest(format!(
            "cannot split invoices for {order_status} order"
        )));
    }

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
    let charge_ids: Vec<String> = existing_charges
        .iter()
        .map(|c| c.charge_id.clone())
        .collect();

    let order_active_gross: i64 = {
        let mut stmt = conn.prepare(
            "SELECT unit_price_minor, qty_thousandths, discount_minor, is_complimentary
             FROM order_items WHERE order_id = ?1 AND kot_status != 'VOID_AFTER_KOT'",
        )?;
        let rows = stmt
            .query_map(rusqlite::params![order_id], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, i64>(3)? != 0,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        rows.into_iter()
            .filter(|(_, _, _, comp)| !comp)
            .map(|(p, q, d, _)| (line_amount_minor(p, q) - d).max(0))
            .sum()
    };
    let order_net_after_disc = (order_active_gross - order_discount_minor).max(0);

    let mut qty_map: BTreeMap<String, i64> = candidates
        .iter()
        .map(|c| (c.id.clone(), c.unbilled_th))
        .collect();
    let mut disc_map: BTreeMap<String, i64> = candidates
        .iter()
        .map(|c| (c.id.clone(), c.rem_discount_minor))
        .collect();

    if let BatchSplitMode::Items { groups } = &req.split {
        if groups.is_empty() {
            return Err(DbError::BadRequest(
                "item split requires at least one group".into(),
            ));
        }

        let mut group_inputs: Vec<(Vec<GlobalTaxLineInput>, i64)> = Vec::with_capacity(groups.len());
        let mut total_consumed: BTreeMap<String, (i64, i64)> = BTreeMap::new();
        let mut rem_disc = unbilled_disc;
        let mut total_order_discount_applied = 0_i64;

        for grp in groups {
            let (tax_inputs, consumed) = build_selected_tax_inputs(
                &candidates,
                grp,
                false,
                &mut qty_map,
                &mut disc_map,
                outlet,
            )?;
            for (k, (q, d)) in consumed {
                let entry = total_consumed.entry(k).or_insert((0, 0));
                entry.0 += q;
                entry.1 += d;
            }
            let selected_gross: i64 = tax_inputs.iter().map(|l| l.line_net_minor).sum();
            let part_disc = rem_disc.min(selected_gross);
            rem_disc -= part_disc;
            total_order_discount_applied += part_disc;
            group_inputs.push((tax_inputs, part_disc));
        }

        let clears_all_remaining = qty_map.values().all(|&rem| rem == 0);
        if clears_all_remaining && !charge_ids.is_empty() {
            let (_, charge_lines) = compute_applied_charges_with_lines(
                conn,
                outlet,
                &channel,
                order_net_after_disc,
                Some(&charge_ids),
                Some(&existing_charges),
            );
            if let Some(last) = group_inputs.last_mut() {
                last.0.extend(charge_lines);
            }
        }

        let mut parts = Vec::with_capacity(group_inputs.len());
        for (idx, (tax_inputs, part_disc)) in group_inputs.into_iter().enumerate() {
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
            parts.push(SplitPartComputed {
                label,
                summary: sum,
                bill_discount_minor: part_disc,
            });
        }

        return Ok(SplitBatchComputed {
            parts,
            doc_type: effective_doc_type,
            tax_jurisdiction: pos,
            total_order_discount_applied,
            billed_item_allocations: total_consumed
                .into_iter()
                .map(|(k, (q, d))| (k, q, d))
                .collect(),
        });
    }

    // Monetary / Share split (Equal, Percentages, Amounts): compute authoritative combined total first,
    // then allocate both totals AND every item/charge line proportionally across all N invoices.
    let (mut full_inputs, total_consumed) = build_selected_tax_inputs(
        &candidates,
        &[],
        true,
        &mut qty_map,
        &mut disc_map,
        outlet,
    )?;
    let full_gross: i64 = full_inputs.iter().map(|l| l.line_net_minor).sum();
    let applied_disc = unbilled_disc.min(full_gross);
    if !charge_ids.is_empty() {
        let (_, charge_lines) = compute_applied_charges_with_lines(
            conn,
            outlet,
            &channel,
            order_net_after_disc,
            Some(&charge_ids),
            Some(&existing_charges),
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

    let n_parts = totals.len();
    let disc_shares = allocate_proportional(applied_disc, &totals)?;

    let mut per_line_allocs: Vec<Vec<GlobalTaxLineOutput>> = vec![Vec::new(); n_parts];
    for base_line in &combined.lines {
        let qtys = allocate_proportional(base_line.qty_thousandths, &totals)?;
        let prorated_discs = allocate_proportional(base_line.prorated_discount_minor, &totals)?;
        let taxables = allocate_proportional(base_line.taxable_minor, &totals)?;
        let taxes = allocate_proportional(base_line.tax_total_minor, &totals)?;
        let comp_taxables: Vec<Vec<i64>> = base_line
            .components
            .iter()
            .map(|c| allocate_proportional(c.taxable_minor, &totals))
            .collect::<Result<Vec<_>, _>>()?;
        let comp_amts: Vec<Vec<i64>> = base_line
            .components
            .iter()
            .map(|c| allocate_proportional(c.amount_minor, &totals))
            .collect::<Result<Vec<_>, _>>()?;

        for idx in 0..n_parts {
            let comps = base_line
                .components
                .iter()
                .enumerate()
                .map(|(c_idx, c)| TaxComponentAmount {
                    code: c.code.clone(),
                    name: c.name.clone(),
                    rate_bps: c.rate_bps,
                    taxable_minor: comp_taxables[c_idx][idx],
                    amount_minor: comp_amts[c_idx][idx],
                })
                .collect();
            per_line_allocs[idx].push(GlobalTaxLineOutput {
                line_id: base_line.line_id,
                name: base_line.name.clone(),
                tax_code: base_line.tax_code.clone(),
                tax_regime: base_line.tax_regime.clone(),
                qty_thousandths: qtys[idx],
                discount_eligible: base_line.discount_eligible,
                prorated_discount_minor: prorated_discs[idx],
                taxable_minor: taxables[idx],
                tax_total_minor: taxes[idx],
                components: comps,
                line_total_minor: taxables[idx] + taxes[idx],
            });
        }
    }

    let mut comp_allocs: Vec<Vec<i64>> = Vec::with_capacity(combined.breakdown.len());
    let mut comp_taxables: Vec<Vec<i64>> = Vec::with_capacity(combined.breakdown.len());
    for comp in &combined.breakdown {
        comp_allocs.push(allocate_proportional(comp.amount_minor, &totals)?);
        comp_taxables.push(allocate_proportional(comp.taxable_minor, &totals)?);
    }

    let mut out = Vec::with_capacity(n_parts);
    for idx in 0..n_parts {
        let tot = totals[idx];
        let lines_for_part = std::mem::take(&mut per_line_allocs[idx]);
        let taxable: i64 = lines_for_part.iter().map(|l| l.taxable_minor).sum();
        let tax_tot: i64 = lines_for_part.iter().map(|l| l.tax_total_minor).sum();
        let ro = tot - taxable - tax_tot;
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
            .unwrap_or_else(|| format!("Split {}/{}", idx + 1, n_parts));
        out.push(SplitPartComputed {
            label,
            summary: GlobalInvoiceTaxSummary {
                lines: lines_for_part,
                breakdown,
                taxable_minor: taxable,
                tax_total_minor: tax_tot,
                round_off_minor: ro,
                total_minor: tot,
            },
            bill_discount_minor: disc_shares[idx],
        });
    }

    Ok(SplitBatchComputed {
        parts: out,
        doc_type: effective_doc_type,
        tax_jurisdiction: pos,
        total_order_discount_applied: applied_disc,
        billed_item_allocations: total_consumed
            .into_iter()
            .map(|(k, (q, d))| (k, q, d))
            .collect(),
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
                .map(|part| SplitInvoicePreviewPart {
                    label: part.label,
                    taxable_minor: part.summary.taxable_minor,
                    tax_total_minor: part.summary.tax_total_minor,
                    round_off_minor: part.summary.round_off_minor,
                    total_minor: part.summary.total_minor,
                    tax_breakdown: part.summary.breakdown,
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
            let is_share_split = !matches!(req.split, BatchSplitMode::Items { .. });
            let split_group_id = if is_share_split {
                Some(new_uuid_v7().to_string())
            } else {
                None
            };

            let cutoff = parse_cutoff(&outlet.day_cutoff_hhmm);
            let bdate_naive = business_date_for_timestamp(now, outlet.tz_offset_minutes, cutoff);
            let bdate = bdate_naive.format("%Y-%m-%d").to_string();
            let fy = fiscal_year_code(bdate_naive, outlet.fy_start_month)?;
            let dev_char = outlet.device_code.chars().next().unwrap_or('1');

            let mut issued = Vec::with_capacity(computed.parts.len());
            for part in computed.parts {
                let inv = persist_invoice_summary_tx(
                    &tx,
                    &outlet,
                    &oid,
                    computed.doc_type,
                    req.supply_type,
                    req.buyer_tax_id.as_deref(),
                    &computed.tax_jurisdiction,
                    Some(&part.label),
                    split_group_id.as_deref(),
                    part.bill_discount_minor,
                    &part.summary,
                    false,
                    None,
                    &bdate,
                    &fy,
                    dev_char,
                    &now_iso,
                )?;
                issued.push(inv);
            }

            for (item_id_str, qty_th, disc_used) in computed.billed_item_allocations {
                tx.execute(
                    "UPDATE order_items
                     SET invoiced_qty_th = invoiced_qty_th + ?2,
                         invoiced_discount_minor = invoiced_discount_minor + ?3
                     WHERE id = ?1",
                    rusqlite::params![item_id_str, qty_th, disc_used],
                )?;
            }

            if computed.total_order_discount_applied > 0 {
                tx.execute(
                    "UPDATE orders SET discount_invoiced_minor = discount_invoiced_minor + ?2 WHERE id = ?1",
                    rusqlite::params![oid, computed.total_order_discount_applied],
                )?;
            }

            finalize_order_billing_state_tx(&tx, &oid, table_id.as_deref(), &now_iso)?;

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
                "SELECT i.id, i.doc_type, i.invoice_number, i.split_label, i.split_group_id,
                        i.taxable_minor, i.tax_total_minor, i.round_off_minor, i.total_minor,
                        COALESCE((SELECT SUM(p.amount_minor) FROM payments p WHERE p.invoice_id = i.id AND p.payment_kind = 'PAYMENT' AND p.status = 'CAPTURED'), 0),
                        i.refunded_minor, i.status, i.reprint_count, i.issued_at, i.tax_breakdown_json
                 FROM invoices i
                 ORDER BY i.issued_at DESC
                 LIMIT 100",
            )?;
            let rows = stmt
                .query_map([], |r| {
                    let bd_json: String = r.get(14)?;
                    let breakdown: Vec<TaxComponentAmount> =
                        serde_json::from_str(&bd_json).unwrap_or_default();
                    Ok(OrderInvoiceSummary {
                        id: r.get(0)?,
                        doc_type: r.get(1)?,
                        invoice_number: r.get(2)?,
                        split_label: r.get(3)?,
                        split_group_id: r.get(4)?,
                        taxable_minor: r.get(5)?,
                        tax_total_minor: r.get(6)?,
                        round_off_minor: r.get(7)?,
                        total_minor: r.get(8)?,
                        paid_minor: r.get(9)?,
                        refunded_minor: r.get(10)?,
                        status: r.get(11)?,
                        reprint_count: r.get(12)?,
                        issued_at: r.get(13)?,
                        tax_breakdown: breakdown,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(rows)
        })
        .await?;
    Ok(Json(list))
}

#[allow(clippy::too_many_arguments)]
fn apply_tenders_to_invoice_tx(
    tx: &rusqlite::Transaction<'_>,
    outlet: &OutletSettingsDto,
    session: &crate::auth::AuthSession,
    inv_id_str: &str,
    tenders: &[rasava_core::dto::RecordPaymentRequest],
    utc_now: chrono::DateTime<chrono::Utc>,
    bdate: &str,
    now_iso: &str,
) -> Result<(String, String, bool), DbError> {
    let (doc_type, status, order_id, total_minor, order_customer_id, invoice_number): (
        String,
        String,
        String,
        i64,
        Option<String>,
        String,
    ) = tx
        .query_row(
            "SELECT i.doc_type, i.status, i.order_id, i.total_minor, o.customer_id, i.invoice_number
             FROM invoices i
             JOIN orders o ON o.id = i.order_id
             WHERE i.id = ?1",
            rusqlite::params![inv_id_str],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            },
        )
        .map_err(|_| DbError::NotFound("invoice not found".into()))?;

    if doc_type == "CREDIT_NOTE" {
        return Err(DbError::BadRequest(
            "cannot record payments against a credit note".into(),
        ));
    }
    if matches!(
        status.as_str(),
        "CANCELLED" | "PAID" | "REFUNDED" | "PARTIALLY_REFUNDED"
    ) {
        return Err(DbError::BadRequest(format!(
            "cannot record payment on {status} invoice"
        )));
    }

    let paid_before: i64 = tx.query_row(
        "SELECT COALESCE(SUM(amount_minor), 0)
         FROM payments WHERE invoice_id = ?1 AND payment_kind = 'PAYMENT' AND status = 'CAPTURED'",
        rusqlite::params![inv_id_str],
        |r| r.get(0),
    )?;
    let remaining_due = (total_minor - paid_before).max(0);

    let mut fresh_tenders = Vec::new();
    for tender in tenders {
        if tender.amount_minor <= 0 {
            return Err(DbError::BadRequest("tender amount_minor must be > 0".into()));
        }
        if let Some(tendered) = tender.tendered_minor
            && tendered < tender.amount_minor
        {
            return Err(DbError::BadRequest(
                "tendered_minor cannot be less than amount_minor".into(),
            ));
        }
        let already_exists: Option<String> = tx
            .query_row(
                "SELECT id FROM payments WHERE idempotency_key = ?1",
                rusqlite::params![tender.idempotency_key],
                |r| r.get(0),
            )
            .optional()?;
        if already_exists.is_none() {
            fresh_tenders.push(tender);
        }
    }

    let new_sum: i64 = fresh_tenders.iter().map(|t| t.amount_minor).sum();
    if new_sum > remaining_due {
        return Err(DbError::BadRequest(format!(
            "payment total ({new_sum}) exceeds remaining invoice balance ({remaining_due})"
        )));
    }

    let mut used_credit = false;
    for tender in fresh_tenders {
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
            if outlet.block_overdue_credit && balance > 0 {
                let overdue_cnt: i64 = tx.query_row(
                    "SELECT COUNT(*) FROM orders
                     WHERE customer_id = ?1 AND credit_due_date IS NOT NULL
                       AND credit_due_date < ?2 AND id != ?3",
                    rusqlite::params![cid, bdate, order_id],
                    |r| r.get(0),
                )?;
                if overdue_cnt > 0 {
                    return Err(DbError::Forbidden(
                        "customer has overdue credit balance; settle overdue balance first".into(),
                    ));
                }
            }
            if limit > 0 && balance + tender.amount_minor > limit {
                return Err(DbError::BadRequest(format!(
                    "customer credit limit exceeded (balance {} + {} > limit {})",
                    balance, tender.amount_minor, limit
                )));
            }

            let due_date = (utc_now + chrono::Duration::days(outlet.default_credit_term_days.max(0)))
                .format("%Y-%m-%d")
                .to_string();
            tx.execute(
                "UPDATE orders
                 SET customer_id = COALESCE(customer_id, ?2),
                     credit_due_date = COALESCE(credit_due_date, ?3)
                 WHERE id = ?1",
                rusqlite::params![order_id, cid, due_date],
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

        let tendered_val = tender.tendered_minor.unwrap_or(tender.amount_minor);
        tx.execute(
            "INSERT INTO payments (
                id, invoice_id, business_date, payment_kind, tender_type, amount_minor,
                tendered_minor, tip_minor, psp_ref, customer_id, status, idempotency_key, created_at
             ) VALUES (?1, ?2, ?3, 'PAYMENT', ?4, ?5, ?6, ?7, ?8, ?9, 'CAPTURED', ?10, ?11)",
            rusqlite::params![
                new_uuid_v7().to_string(),
                inv_id_str,
                bdate,
                tender_code,
                tender.amount_minor,
                tendered_val,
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

    Ok((inv_status.to_string(), order_id, used_credit))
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

            let (inv_status, order_id, used_credit) = apply_tenders_to_invoice_tx(
                &tx,
                &outlet,
                &session,
                &inv_id_str,
                &req.tenders,
                utc_now,
                &bdate,
                &now_iso,
            )?;

            let table_id: Option<String> = tx
                .query_row(
                    "SELECT table_id FROM orders WHERE id = ?1",
                    rusqlite::params![order_id],
                    |r| r.get(0),
                )
                .ok()
                .flatten();

            if inv_status == "PAID" {
                finalize_order_billing_state_tx(&tx, &order_id, table_id.as_deref(), &now_iso)?;
            } else {
                tx.execute(
                    "UPDATE orders SET version = version + 1 WHERE id = ?1",
                    rusqlite::params![order_id],
                )?;
            }

            queue_outbox(
                &tx,
                "PAYMENT_CAPTURED",
                serde_json::json!({ "invoice_id": inv_id_str, "status": inv_status }),
                &now_iso,
            )?;
            tx.commit()?;
            let tbl_uuid = table_id.as_deref().and_then(|s| Uuid::parse_str(s).ok());
            Ok((inv_status, order_id, tbl_uuid, used_credit))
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

pub async fn settle_order(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(order_id): Path<Uuid>,
    Json(req): Json<SettleOrderRequest>,
) -> Result<Json<SettleOrderResponse>, DbError> {
    if let Some(SupplyType::B2b) = req.supply_type
        && req.buyer_tax_id.as_deref().map(str::trim).unwrap_or("").is_empty()
    {
        return Err(DbError::BadRequest(
            "B2B invoice requires buyer_tax_id".into(),
        ));
    }

    let secret = state.jwt_secret.clone();
    let utc_now = state.adjusted_utc_now();
    let now_iso = utc_now.to_rfc3339();
    let oid = order_id.to_string();

    let (resp, table_uuid, used_credit) = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::PosSettle)?;
            let outlet = load_outlet_settings(conn)?;
            let cutoff = parse_cutoff(&outlet.day_cutoff_hhmm);
            let bdate_naive = business_date_for_timestamp(utc_now, outlet.tz_offset_minutes, cutoff);
            let bdate = bdate_naive.format("%Y-%m-%d").to_string();
            let fy = fiscal_year_code(bdate_naive, outlet.fy_start_month)?;
            let dev_char = outlet.device_code.chars().next().unwrap_or('1');

            let tx = conn.transaction()?;
            check_order_version(&tx, &oid, req.expected_order_version)?;

            let (
                order_status,
                table_id,
                channel,
                order_discount_minor,
                discount_invoiced_minor,
                applied_charges_json,
            ): (String, Option<String>, String, i64, i64, String) = tx
                .query_row(
                    "SELECT status, table_id, channel, discount_minor, discount_invoiced_minor, applied_charges_json
                     FROM orders WHERE id = ?1",
                    rusqlite::params![oid],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
                )
                .map_err(|_| DbError::NotFound("order not found".into()))?;
            if matches!(order_status.as_str(), "CLOSED" | "CANCELLED") {
                return Err(DbError::BadRequest(format!(
                    "cannot settle {order_status} order"
                )));
            }

            let candidates = load_unbilled_candidates(&tx, &oid)?;
            if !candidates.is_empty() {
                let mut qty_map: BTreeMap<String, i64> = candidates
                    .iter()
                    .map(|c| (c.id.clone(), c.unbilled_th))
                    .collect();
                let mut disc_map: BTreeMap<String, i64> = candidates
                    .iter()
                    .map(|c| (c.id.clone(), c.rem_discount_minor))
                    .collect();

                let (mut tax_inputs, consumed_items) = build_selected_tax_inputs(
                    &candidates,
                    &[],
                    true,
                    &mut qty_map,
                    &mut disc_map,
                    &outlet,
                )?;
                let unbilled_order_discount =
                    (order_discount_minor - discount_invoiced_minor).max(0);
                let selected_gross: i64 = tax_inputs.iter().map(|l| l.line_net_minor).sum();
                let bill_discount = match req.bill_discount_minor {
                    Some(d) if d > 0 => d.min(unbilled_order_discount).min(selected_gross),
                    _ => unbilled_order_discount.min(selected_gross),
                };

                let effective_doc_type = if outlet.tax_registration_type == "COMPOSITION" {
                    InvoiceDocType::BillOfSupply
                } else {
                    req.doc_type.unwrap_or(InvoiceDocType::TaxInvoice)
                };
                let supply_type = req.supply_type.unwrap_or(SupplyType::B2c);
                let pos = req
                    .tax_jurisdiction_code
                    .clone()
                    .unwrap_or_else(|| outlet.region_code.clone());
                let is_interstate = pos != outlet.region_code;

                let existing_charges: Vec<AppliedChargeView> =
                    serde_json::from_str(&applied_charges_json).unwrap_or_default();
                let charge_ids: Vec<String> =
                    existing_charges.iter().map(|c| c.charge_id.clone()).collect();
                if !charge_ids.is_empty() {
                    let order_active_gross: i64 = {
                        let mut stmt = tx.prepare(
                            "SELECT unit_price_minor, qty_thousandths, discount_minor, is_complimentary
                             FROM order_items WHERE order_id = ?1 AND kot_status != 'VOID_AFTER_KOT'",
                        )?;
                        let rows = stmt
                            .query_map(rusqlite::params![oid], |r| {
                                Ok((
                                    r.get::<_, i64>(0)?,
                                    r.get::<_, i64>(1)?,
                                    r.get::<_, i64>(2)?,
                                    r.get::<_, i64>(3)? != 0,
                                ))
                            })?
                            .collect::<Result<Vec<_>, _>>()?;
                        rows.into_iter()
                            .filter(|(_, _, _, comp)| !comp)
                            .map(|(p, q, d, _)| (line_amount_minor(p, q) - d).max(0))
                            .sum()
                    };
                    let order_net_after_disc = (order_active_gross - order_discount_minor).max(0);
                    let (updated_views, charge_lines) = compute_applied_charges_with_lines(
                        &tx,
                        &outlet,
                        &channel,
                        order_net_after_disc,
                        Some(&charge_ids),
                        Some(&existing_charges),
                    );
                    tx.execute(
                        "UPDATE orders SET applied_charges_json = ?2 WHERE id = ?1",
                        rusqlite::params![oid, serde_json::to_string(&updated_views)?],
                    )?;
                    tax_inputs.extend(charge_lines);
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
                if bill_discount > 0 {
                    tx.execute(
                        "UPDATE orders SET discount_invoiced_minor = discount_invoiced_minor + ?2 WHERE id = ?1",
                        rusqlite::params![oid, bill_discount],
                    )?;
                }

                let _ = persist_invoice_summary_tx(
                    &tx,
                    &outlet,
                    &oid,
                    effective_doc_type,
                    supply_type,
                    req.buyer_tax_id.as_deref(),
                    &pos,
                    None,
                    None,
                    bill_discount,
                    &summary,
                    true,
                    Some(&consumed_items),
                    &bdate,
                    &fy,
                    dev_char,
                    &now_iso,
                )?;
            }

            let open_invs: Vec<(String, i64)> = {
                let mut stmt = tx.prepare(
                    "SELECT i.id,
                            MAX(0, i.total_minor - COALESCE((SELECT SUM(p.amount_minor) FROM payments p WHERE p.invoice_id = i.id AND p.payment_kind = 'PAYMENT' AND p.status = 'CAPTURED'), 0)) AS due
                     FROM invoices i
                     WHERE i.order_id = ?1 AND i.doc_type != 'CREDIT_NOTE' AND i.status IN ('ISSUED', 'PARTIAL')
                     ORDER BY i.issued_at ASC",
                )?;
                stmt
                    .query_map(rusqlite::params![oid], |r| Ok((r.get(0)?, r.get(1)?)))?
                    .collect::<Result<Vec<_>, _>>()?
            };

            let total_due: i64 = open_invs.iter().map(|(_, due)| *due).sum();
            let req_total: i64 = req.tenders.iter().map(|t| t.amount_minor).sum();
            if total_due > 0 && req_total != total_due {
                return Err(DbError::BadRequest(format!(
                    "settlement tenders total ({req_total}) must equal remaining order balance ({total_due})"
                )));
            }

            let mut tender_queue: Vec<(usize, rasava_core::dto::RecordPaymentRequest)> =
                req.tenders.iter().cloned().enumerate().collect();
            let mut used_credit = false;
            let mut settled_ids = Vec::new();
            let mut q_idx = 0_usize;

            for (inv_id_str, mut inv_due) in open_invs {
                if inv_due <= 0 {
                    tx.execute(
                        "UPDATE invoices SET status = 'PAID' WHERE id = ?1",
                        rusqlite::params![inv_id_str],
                    )?;
                    if let Ok(u) = Uuid::parse_str(&inv_id_str) {
                        settled_ids.push(u);
                    }
                    continue;
                }

                let mut inv_tenders = Vec::new();
                while inv_due > 0 && q_idx < tender_queue.len() {
                    let take = inv_due.min(tender_queue[q_idx].1.amount_minor);
                    let src = &mut tender_queue[q_idx].1;
                    let orig_amt = src.amount_minor;
                    let orig_tendered = src.tendered_minor.unwrap_or(orig_amt);
                    let extra_change = (orig_tendered - orig_amt).max(0);
                    let is_exhausting_src = take == orig_amt;
                    let slice_tip = if is_exhausting_src { src.tip_minor } else { 0 };
                    let slice_tendered = if is_exhausting_src {
                        take + extra_change
                    } else {
                        take
                    };

                    let mut slice = src.clone();
                    slice.amount_minor = take;
                    slice.tendered_minor = Some(slice_tendered);
                    slice.tip_minor = slice_tip;
                    slice.idempotency_key = format!("{}:{}", src.idempotency_key, inv_id_str);
                    inv_tenders.push(slice);

                    src.amount_minor -= take;
                    if let Some(ref mut tm) = src.tendered_minor {
                        *tm = (*tm - slice_tendered).max(0);
                    }
                    inv_due -= take;
                    if src.amount_minor == 0 {
                        q_idx += 1;
                    }
                }

                let (_, _, cr) = apply_tenders_to_invoice_tx(
                    &tx,
                    &outlet,
                    &session,
                    &inv_id_str,
                    &inv_tenders,
                    utc_now,
                    &bdate,
                    &now_iso,
                )?;
                used_credit |= cr;
                if let Ok(u) = Uuid::parse_str(&inv_id_str) {
                    settled_ids.push(u);
                }
            }

            finalize_order_billing_state_tx(&tx, &oid, table_id.as_deref(), &now_iso)?;
            let next_order_status: String = tx.query_row(
                "SELECT status FROM orders WHERE id = ?1",
                rusqlite::params![oid],
                |r| r.get(0),
            )?;
            let primary_invoice_id = settled_ids.first().copied().or_else(|| {
                tx.query_row(
                    "SELECT id FROM invoices WHERE order_id = ?1 AND doc_type != 'CREDIT_NOTE' AND status != 'CANCELLED' ORDER BY issued_at DESC LIMIT 1",
                    rusqlite::params![oid],
                    |r| r.get::<_, String>(0),
                )
                .ok()
                .and_then(|s| Uuid::parse_str(&s).ok())
            });

            queue_outbox(
                &tx,
                "ORDER_SETTLED",
                serde_json::json!({ "order_id": oid, "total_settled_minor": total_due }),
                &now_iso,
            )?;
            tx.commit()?;
            let tbl_uuid = table_id.as_deref().and_then(|s| Uuid::parse_str(s).ok());
            Ok((
                SettleOrderResponse {
                    order_id,
                    order_status: next_order_status,
                    settled_invoice_ids: settled_ids,
                    primary_invoice_id,
                    total_settled_minor: total_due,
                },
                tbl_uuid,
                used_credit,
            ))
        })
        .await?;

    state.print_notify.notify_one();
    if used_credit {
        state.emit_topics(
            &["orders", "tables", "customers"],
            "ORDER_SETTLED",
            Some(order_id),
            table_uuid,
            serde_json::to_value(&resp).unwrap_or_default(),
        );
    } else {
        state.emit_topics(
            &["orders", "tables"],
            "ORDER_SETTLED",
            Some(order_id),
            table_uuid,
            serde_json::to_value(&resp).unwrap_or_default(),
        );
    }
    Ok(Json(resp))
}

pub(crate) fn cancel_invoice_in_tx(
    tx: &rusqlite::Transaction<'_>,
    outlet: &OutletSettingsDto,
    inv_str: &str,
    expected_order_version: Option<i64>,
    now_iso: &str,
) -> Result<(String, Vec<String>, i64), DbError> {
    let (order_id, doc_type, status, split_group_id, inv_number): (
        String,
        String,
        String,
        Option<String>,
        String,
    ) = tx
        .query_row(
            "SELECT order_id, doc_type, status, split_group_id, invoice_number
             FROM invoices WHERE id = ?1",
            rusqlite::params![inv_str],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .map_err(|_| DbError::NotFound("invoice not found".into()))?;
    check_order_version(tx, &order_id, expected_order_version)?;

    if doc_type == "CREDIT_NOTE" {
        return Err(DbError::BadRequest(
            "cannot cancel a credit note".into(),
        ));
    }
    if status == "CANCELLED" {
        return Err(DbError::BadRequest("invoice is already cancelled".into()));
    }

    let target_invoices: Vec<(String, String, i64, i64, i64, i64, String)> =
        if let Some(ref gid) = split_group_id {
            let mut stmt = tx.prepare(
                "SELECT i.id, i.status, i.bill_discount_minor, i.refunded_minor, i.total_minor,
                        COALESCE((SELECT SUM(p.amount_minor) FROM payments p WHERE p.invoice_id = i.id AND p.payment_kind = 'PAYMENT' AND p.status = 'CAPTURED'), 0),
                        i.invoice_number
                 FROM invoices i WHERE i.split_group_id = ?1 AND i.status != 'CANCELLED'",
            )?;
            stmt
                .query_map(rusqlite::params![gid], |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                    ))
                })?
                .collect::<Result<Vec<_>, _>>()?
        } else {
            let paid_m: i64 = tx.query_row(
                "SELECT COALESCE(SUM(amount_minor), 0) FROM payments WHERE invoice_id = ?1 AND payment_kind = 'PAYMENT' AND status = 'CAPTURED'",
                rusqlite::params![inv_str],
                |r| r.get(0),
            )?;
            let (bd, rf, tot): (i64, i64, i64) = tx.query_row(
                "SELECT bill_discount_minor, refunded_minor, total_minor FROM invoices WHERE id = ?1",
                rusqlite::params![inv_str],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )?;
            vec![(inv_str.to_string(), status, bd, rf, tot, paid_m, inv_number)]
        };

    for (_, st, _, rf, _, paid_m, no) in &target_invoices {
        if *paid_m > 0 || *rf > 0 || st != "ISSUED" {
            return Err(DbError::BadRequest(format!(
                "invoice {no} has payments or is {st}; issue a refund or credit note instead"
            )));
        }
    }

    let mut item_restore: BTreeMap<String, i64> = BTreeMap::new();
    let mut charge_restore: BTreeMap<String, (i64, i64)> = BTreeMap::new();
    let mut total_disc_restore = 0_i64;
    let mut total_amt_cancelled = 0_i64;
    let mut cancelled_ids = Vec::with_capacity(target_invoices.len());

    for (cid, _, bd, _, tot, _, _) in &target_invoices {
        total_disc_restore += *bd;
        total_amt_cancelled += *tot;
        let mut l_stmt = tx.prepare(
            "SELECT line_kind, order_item_id, charge_id, qty_thousandths, taxable_minor, tax_total_minor, line_total_minor
             FROM invoice_lines WHERE invoice_id = ?1",
        )?;
        let lines = l_stmt
            .query_map(rusqlite::params![cid], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, i64>(4)?,
                    r.get::<_, i64>(5)?,
                    r.get::<_, i64>(6)?,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        drop(l_stmt);

        for (kind, oi_id, ch_id, qty_th, taxable, tax_tot, line_tot) in lines {
            if kind == "ITEM"
                && let Some(item_id) = oi_id
            {
                *item_restore.entry(item_id).or_insert(0) += qty_th;
            } else if kind == "CHARGE"
                && let Some(charge_id) = ch_id
            {
                let ch_net =
                    if outlet.tax_pricing_mode == rasava_core::tax::TaxPricingMode::Inclusive {
                        line_tot
                    } else {
                        taxable
                    };
                let e = charge_restore.entry(charge_id).or_insert((0, 0));
                e.0 += ch_net;
                e.1 += tax_tot;
            }
        }

        tx.execute(
            "UPDATE invoices SET status = 'CANCELLED' WHERE id = ?1",
            rusqlite::params![cid],
        )?;
        cancelled_ids.push(cid.clone());
    }

    for (oi_id, qty_dec) in item_restore {
        let (cur_invoiced_th, cur_invoiced_disc): (i64, i64) = tx
            .query_row(
                "SELECT invoiced_qty_th, invoiced_discount_minor FROM order_items WHERE id = ?1",
                rusqlite::params![oi_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap_or((0, 0));
        let next_th = (cur_invoiced_th - qty_dec).max(0);
        let next_disc = if next_th == 0 {
            0
        } else if cur_invoiced_th > 0 {
            ((i128::from(cur_invoiced_disc) * i128::from(next_th))
                / i128::from(cur_invoiced_th)) as i64
        } else {
            0
        };
        tx.execute(
            "UPDATE order_items SET invoiced_qty_th = ?2, invoiced_discount_minor = ?3 WHERE id = ?1",
            rusqlite::params![oi_id, next_th, next_disc],
        )?;
    }

    if !charge_restore.is_empty() {
        let charges_json: String = tx.query_row(
            "SELECT applied_charges_json FROM orders WHERE id = ?1",
            rusqlite::params![order_id],
            |r| r.get(0),
        )?;
        let mut charges: Vec<AppliedChargeView> =
            serde_json::from_str(&charges_json).unwrap_or_default();
        for ch in &mut charges {
            if let Some((amt_d, tax_d)) = charge_restore.get(&ch.charge_id) {
                ch.invoiced_amount_minor = (ch.invoiced_amount_minor - *amt_d).max(0);
                ch.invoiced_tax_minor = (ch.invoiced_tax_minor - *tax_d).max(0);
            }
        }
        tx.execute(
            "UPDATE orders SET applied_charges_json = ?2 WHERE id = ?1",
            rusqlite::params![order_id, serde_json::to_string(&charges)?],
        )?;
    }

    tx.execute(
        "UPDATE orders
         SET status = 'OPEN',
             closed_at = NULL,
             discount_invoiced_minor = MAX(0, discount_invoiced_minor - ?2),
             version = version + 1
         WHERE id = ?1 AND status != 'CANCELLED'",
        rusqlite::params![order_id, total_disc_restore],
    )?;

    if let Some(tid) = tx
        .query_row(
            "SELECT table_id FROM orders WHERE id = ?1",
            rusqlite::params![order_id],
            |r| r.get::<_, Option<String>>(0),
        )
        .ok()
        .flatten()
    {
        refresh_table_status_tx(tx, &tid, now_iso)?;
    }

    Ok((order_id, cancelled_ids, total_amt_cancelled))
}

/// Petpooja-style clean reopen consolidation: any unsplit (`split_group_id IS NULL`),
/// completely unpaid (`paid_minor == 0 && refunded_minor == 0`) pre-settlement invoice
/// on the order is superseded cleanly when reopening so re-billing generates ONE unified bill.
/// Paid, partially-paid, and explicit split invoices remain untouched.
pub(crate) fn supersede_unsplit_unpaid_invoices_in_tx(
    tx: &rusqlite::Transaction<'_>,
    outlet: &OutletSettingsDto,
    order_id: &str,
    now_iso: &str,
) -> Result<Vec<String>, DbError> {
    let unpaid_unsplit_ids: Vec<String> = {
        let mut stmt = tx.prepare(
            "SELECT i.id
             FROM invoices i
             WHERE i.order_id = ?1
               AND i.doc_type != 'CREDIT_NOTE'
               AND i.status = 'ISSUED'
               AND i.split_group_id IS NULL
               AND i.refunded_minor = 0
               AND COALESCE((SELECT SUM(p.amount_minor) FROM payments p WHERE p.invoice_id = i.id AND p.payment_kind = 'PAYMENT' AND p.status = 'CAPTURED'), 0) = 0",
        )?;
        stmt.query_map(rusqlite::params![order_id], |r| r.get(0))?
            .collect::<Result<Vec<_>, _>>()?
    };
    let mut cancelled = Vec::new();
    for inv_id in unpaid_unsplit_ids {
        let (_, ids, _) = cancel_invoice_in_tx(tx, outlet, &inv_id, None, now_iso)?;
        cancelled.extend(ids);
    }
    Ok(cancelled)
}

pub async fn cancel_invoice(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(invoice_id): Path<Uuid>,
    Json(req): Json<CancelInvoiceRequest>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    let utc_now = state.adjusted_utc_now();
    let now_iso = utc_now.to_rfc3339();
    let inv_str = invoice_id.to_string();

    let (order_id_str, cancelled_ids, table_uuid) = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            let approver = if has_permission(
                session.staff.is_super_role,
                &session.staff.role_permissions,
                &session.staff.explicit_overrides,
                Permission::PosVoidItem,
            ) {
                session.staff.clone()
            } else {
                authorize_with_optional_pin(
                    conn,
                    &session,
                    Permission::PosReopen,
                    req.manager_pin.as_deref(),
                )?
            };
            let outlet = load_outlet_settings(conn)?;
            let bdate = compute_business_date(&outlet, utc_now);
            let tx = conn.transaction()?;

            let (order_id, cancelled_ids, total_amt_cancelled) = cancel_invoice_in_tx(
                &tx,
                &outlet,
                &inv_str,
                req.expected_order_version,
                &now_iso,
            )?;

            let approver_tuple = (approver.id != session.staff.id)
                .then_some((approver.id.to_string(), approver.name.clone()));
            record_audit_log(
                &tx,
                &bdate,
                "VOID_ITEM",
                &cancelled_ids.join(","),
                &session.staff.id.to_string(),
                &session.staff.name,
                approver_tuple.as_ref().map(|(i, n)| (i.as_str(), n.as_str())),
                total_amt_cancelled,
                req.reason
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("Cancelled unpaid invoice"),
                &now_iso,
            )?;

            let table_id: Option<String> = tx
                .query_row(
                    "SELECT table_id FROM orders WHERE id = ?1",
                    rusqlite::params![order_id],
                    |r| r.get(0),
                )
                .ok()
                .flatten();
            tx.commit()?;
            let tbl_uuid = table_id.as_deref().and_then(|s| Uuid::parse_str(s).ok());
            Ok((order_id, cancelled_ids, tbl_uuid))
        })
        .await?;

    state.emit_topics(
        &["orders", "tables"],
        "INVOICE_CANCELLED",
        Uuid::parse_str(&order_id_str).ok(),
        table_uuid,
        serde_json::json!({ "cancelled_invoice_ids": cancelled_ids }),
    );
    Ok(Json(serde_json::json!({ "cancelled_invoice_ids": cancelled_ids })))
}

pub async fn reopen_order(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(order_id): Path<Uuid>,
    Json(req): Json<ReopenOrderRequest>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    let utc_now = state.adjusted_utc_now();
    let now_iso = utc_now.to_rfc3339();
    let oid = order_id.to_string();

    let (table_uuid, superseded_ids) = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            let approver = authorize_with_optional_pin(
                conn,
                &session,
                Permission::PosReopen,
                req.override_pin.as_deref(),
            )?;
            let outlet = load_outlet_settings(conn)?;
            let bdate = compute_business_date(&outlet, utc_now);
            let tx = conn.transaction()?;
            check_order_version(&tx, &oid, req.expected_version)?;

            let (status, order_number, table_id): (String, String, Option<String>) = tx
                .query_row(
                    "SELECT status, order_number, table_id FROM orders WHERE id = ?1",
                    rusqlite::params![oid],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .map_err(|_| DbError::NotFound("order not found".into()))?;
            if status != "BILLED" {
                return Err(DbError::BadRequest(format!(
                    "cannot reopen order in status '{status}' (only BILLED orders can be reopened)"
                )));
            }

            let superseded =
                supersede_unsplit_unpaid_invoices_in_tx(&tx, &outlet, &oid, &now_iso)?;
            tx.execute(
                "UPDATE orders SET status = 'OPEN', version = version + 1 WHERE id = ?1",
                rusqlite::params![oid],
            )?;
            if let Some(tid) = &table_id {
                refresh_table_status_tx(&tx, tid, &now_iso)?;
            }

            let approver_tuple = (approver.id != session.staff.id)
                .then_some((approver.id.to_string(), approver.name.clone()));
            record_audit_log(
                &tx,
                &bdate,
                "REOPEN_TABLE",
                &order_number,
                &session.staff.id.to_string(),
                &session.staff.name,
                approver_tuple.as_ref().map(|(i, n)| (i.as_str(), n.as_str())),
                0,
                "Order reopened after billing",
                &now_iso,
            )?;
            tx.commit()?;
            Ok((table_id.and_then(|s| Uuid::parse_str(&s).ok()), superseded))
        })
        .await?;

    state.emit_topics(
        &["orders", "tables"],
        "ORDER_REOPENED",
        Some(order_id),
        table_uuid,
        serde_json::json!({ "superseded_invoice_ids": superseded_ids }),
    );
    Ok(Json(serde_json::json!({
        "status": "OPEN",
        "superseded_invoice_ids": superseded_ids
    })))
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

            let (inv_no, doc_type, inv_status, order_id, order_customer_id, refunded_minor): (
                String,
                String,
                String,
                String,
                Option<String>,
                i64,
            ) = tx
                .query_row(
                    "SELECT i.invoice_number, i.doc_type, i.status, i.order_id, o.customer_id, i.refunded_minor
                     FROM invoices i
                     JOIN orders o ON o.id = i.order_id
                     WHERE i.id = ?1",
                    rusqlite::params![inv_str],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
                )
                .map_err(|_| DbError::NotFound("invoice not found".into()))?;

            if doc_type == "CREDIT_NOTE" || inv_status == "CANCELLED" {
                return Err(DbError::BadRequest(
                    "cannot refund a cancelled invoice or credit note".into(),
                ));
            }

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

            let mut resolved_customer_id = order_customer_id.clone();
            if let Some(parent_id) = req.parent_payment_id {
                let pid_str = parent_id.to_string();
                let (p_amt, p_tender, p_cust): (i64, String, Option<String>) = tx
                    .query_row(
                        "SELECT amount_minor, tender_type, customer_id
                         FROM payments
                         WHERE id = ?1 AND invoice_id = ?2 AND payment_kind = 'PAYMENT' AND status = 'CAPTURED'",
                        rusqlite::params![pid_str, inv_str],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                    )
                    .map_err(|_| DbError::NotFound("parent payment not found on invoice".into()))?;
                if p_tender != tender_code {
                    return Err(DbError::BadRequest(
                        "refund tender_type does not match parent payment".into(),
                    ));
                }
                let prev_child_refunded: i64 = tx.query_row(
                    "SELECT COALESCE(SUM(amount_minor), 0) FROM payments WHERE parent_payment_id = ?1 AND payment_kind = 'REFUND'",
                    rusqlite::params![pid_str],
                    |r| r.get(0),
                )?;
                if req.amount_minor > (p_amt - prev_child_refunded) {
                    return Err(DbError::BadRequest(
                        "refund exceeds remaining refundable amount on parent payment".into(),
                    ));
                }
                if p_cust.is_some() {
                    resolved_customer_id = p_cust;
                }
            } else if pm_cfg.is_credit {
                let (credit_paid, credit_cust): (i64, Option<String>) = tx.query_row(
                    "SELECT COALESCE(SUM(amount_minor), 0), MAX(customer_id)
                     FROM payments
                     WHERE invoice_id = ?1 AND tender_type = ?2 AND payment_kind = 'PAYMENT' AND status = 'CAPTURED'",
                    rusqlite::params![inv_str, tender_code],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?;
                let credit_refunded: i64 = tx.query_row(
                    "SELECT COALESCE(SUM(amount_minor), 0)
                     FROM payments
                     WHERE invoice_id = ?1 AND tender_type = ?2 AND payment_kind = 'REFUND'",
                    rusqlite::params![inv_str, tender_code],
                    |r| r.get(0),
                )?;
                if req.amount_minor > (credit_paid - credit_refunded) {
                    return Err(DbError::BadRequest(format!(
                        "credit refund ({}) exceeds net credit paid ({}) on this invoice",
                        req.amount_minor,
                        credit_paid - credit_refunded
                    )));
                }
                if credit_cust.is_some() {
                    resolved_customer_id = credit_cust;
                }
            }

            if pm_cfg.is_credit
                && let Some(cid) = resolved_customer_id.as_deref()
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
                let new_bal: i64 = tx
                    .query_row(
                        "SELECT credit_balance_minor FROM customers WHERE id = ?1",
                        rusqlite::params![cid],
                        |r| r.get(0),
                    )
                    .unwrap_or(0);
                if new_bal == 0 {
                    tx.execute(
                        "UPDATE orders SET credit_due_date = NULL WHERE customer_id = ?1",
                        rusqlite::params![cid],
                    )?;
                }
            }

            tx.execute(
                "INSERT INTO payments (
                    id, invoice_id, business_date, payment_kind, tender_type, amount_minor,
                    tendered_minor, tip_minor, customer_id, parent_payment_id, status, idempotency_key, created_at
                 ) VALUES (?1, ?2, ?3, 'REFUND', ?4, ?5, ?5, 0, ?6, ?7, 'REFUNDED', ?8, ?9)",
                rusqlite::params![
                    new_uuid_v7().to_string(),
                    inv_str,
                    bdate,
                    tender_code,
                    req.amount_minor,
                    resolved_customer_id,
                    req.parent_payment_id.map(|p| p.to_string()),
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
            tx.execute(
                "UPDATE orders SET version = version + 1 WHERE id = ?1",
                rusqlite::params![order_id],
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
            struct ReprintRow {
                inv_no: String,
                split_label: Option<String>,
                supply_type: String,
                taxable_minor: i64,
                tax_total_minor: i64,
                round_off_minor: i64,
                total: i64,
                cnt: i64,
                bd_json: String,
                order_number: String,
                table_code: Option<String>,
            }
            let row = tx
                .query_row(
                    "SELECT i.invoice_number, i.split_label, i.supply_type, i.taxable_minor,
                            i.tax_total_minor, i.round_off_minor, i.total_minor, i.reprint_count,
                            i.tax_breakdown_json, o.order_number, t.table_code
                     FROM invoices i
                     JOIN orders o ON o.id = i.order_id
                     LEFT JOIN dining_tables t ON t.id = o.table_id
                     WHERE i.id = ?1",
                    rusqlite::params![inv_str],
                    |r| {
                        Ok(ReprintRow {
                            inv_no: r.get(0)?,
                            split_label: r.get(1)?,
                            supply_type: r.get(2)?,
                            taxable_minor: r.get(3)?,
                            tax_total_minor: r.get(4)?,
                            round_off_minor: r.get(5)?,
                            total: r.get(6)?,
                            cnt: r.get(7)?,
                            bd_json: r.get(8)?,
                            order_number: r.get(9)?,
                            table_code: r.get(10)?,
                        })
                    },
                )
                .map_err(|_| DbError::NotFound("invoice not found".into()))?;
            let (
                inv_no,
                split_label,
                supply_type,
                taxable_minor,
                tax_total_minor,
                round_off_minor,
                total,
                cnt,
                bd_json,
                order_number,
                table_code,
            ) = (
                row.inv_no,
                row.split_label,
                row.supply_type,
                row.taxable_minor,
                row.tax_total_minor,
                row.round_off_minor,
                row.total,
                row.cnt,
                row.bd_json,
                row.order_number,
                row.table_code,
            );

            let mut line_stmt = tx.prepare(
                "SELECT item_name_snap, qty_thousandths, taxable_minor, tax_total_minor
                 FROM invoice_lines WHERE invoice_id = ?1 ORDER BY rowid ASC",
            )?;
            let receipt_lines: Vec<serde_json::Value> = line_stmt
                .query_map(rusqlite::params![inv_str], |r| {
                    Ok(serde_json::json!({
                        "item_name": r.get::<_, String>(0)?,
                        "qty_thousandths": r.get::<_, i64>(1)?,
                        "taxable_minor": r.get::<_, i64>(2)?,
                        "tax_total_minor": r.get::<_, i64>(3)?,
                    }))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            drop(line_stmt);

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
                    "split_label": split_label,
                    "order_number": order_number,
                    "table_code": table_code,
                    "supply_type": supply_type,
                    "taxable_minor": taxable_minor,
                    "tax_total_minor": tax_total_minor,
                    "round_off_minor": round_off_minor,
                    "total_minor": total,
                    "tax_breakdown": breakdown,
                    "reprint_copy": cnt,
                    "lines": receipt_lines,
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

            struct CreditNoteOrigRow {
                order_id: String,
                orig_doc_type: String,
                orig_status: String,
                orig_number: String,
                supply_type: String,
                buyer_tax_id: Option<String>,
                pos: String,
                taxable: i64,
                bill_discount: i64,
                tax_total: i64,
                breakdown_json: String,
                round_off: i64,
                total: i64,
            }
            let orig = tx
                .query_row(
                    "SELECT order_id, doc_type, status, invoice_number, supply_type, buyer_tax_id,
                            tax_jurisdiction_code, taxable_minor, bill_discount_minor,
                            tax_total_minor, tax_breakdown_json, round_off_minor, total_minor
                     FROM invoices WHERE id = ?1",
                    rusqlite::params![orig_str],
                    |r| {
                        Ok(CreditNoteOrigRow {
                            order_id: r.get(0)?,
                            orig_doc_type: r.get(1)?,
                            orig_status: r.get(2)?,
                            orig_number: r.get(3)?,
                            supply_type: r.get(4)?,
                            buyer_tax_id: r.get(5)?,
                            pos: r.get(6)?,
                            taxable: r.get(7)?,
                            bill_discount: r.get(8)?,
                            tax_total: r.get(9)?,
                            breakdown_json: r.get(10)?,
                            round_off: r.get(11)?,
                            total: r.get(12)?,
                        })
                    },
                )
                .map_err(|_| DbError::NotFound("original invoice not found".into()))?;
            let (
                order_id,
                orig_doc_type,
                orig_status,
                orig_number,
                supply_type,
                buyer_tax_id,
                pos,
                taxable,
                bill_discount,
                tax_total,
                breakdown_json,
                round_off,
                total,
            ) = (
                orig.order_id,
                orig.orig_doc_type,
                orig.orig_status,
                orig.orig_number,
                orig.supply_type,
                orig.buyer_tax_id,
                orig.pos,
                orig.taxable,
                orig.bill_discount,
                orig.tax_total,
                orig.breakdown_json,
                orig.round_off,
                orig.total,
            );

            if orig_doc_type == "CREDIT_NOTE" || orig_status == "CANCELLED" {
                return Err(DbError::BadRequest(
                    "cannot issue credit note on cancelled invoice or credit note".into(),
                ));
            }
            let paid_minor: i64 = tx.query_row(
                "SELECT COALESCE(SUM(amount_minor), 0)
                 FROM payments WHERE invoice_id = ?1 AND payment_kind = 'PAYMENT' AND status = 'CAPTURED'",
                rusqlite::params![orig_str],
                |r| r.get(0),
            )?;
            if paid_minor <= 0 {
                return Err(DbError::BadRequest(
                    "use cancel-invoice to void an unpaid invoice instead of credit note".into(),
                ));
            }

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

            let orig_breakdown: Vec<TaxComponentAmount> =
                serde_json::from_str(&breakdown_json).unwrap_or_default();
            let neg_breakdown: Vec<TaxComponentAmount> = orig_breakdown
                .into_iter()
                .map(|mut c| {
                    c.taxable_minor = -c.taxable_minor;
                    c.amount_minor = -c.amount_minor;
                    c
                })
                .collect();

            let cn_id = new_uuid_v7();
            tx.execute(
                "INSERT INTO invoices (
                    id, order_id, doc_type, original_invoice_id, invoice_number, business_date,
                    invoice_date, supply_type, buyer_tax_id, tax_jurisdiction_code, license_snap,
                    taxable_minor, bill_discount_minor, tax_total_minor, tax_breakdown_json,
                    round_off_minor, total_minor, status, issued_at
                 ) VALUES (?1, ?2, 'CREDIT_NOTE', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, 'ISSUED', ?17)",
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
                    -bill_discount,
                    -tax_total,
                    serde_json::to_string(&neg_breakdown)?,
                    -round_off,
                    -total,
                    now_iso
                ],
            )?;

            // Negated invoice_lines for item & tax reconciliation across business dates
            let mut lines_stmt = tx.prepare(
                "SELECT line_kind, order_item_id, charge_id, item_name_snap, tax_code_snap,
                        tax_regime, qty_thousandths, taxable_minor, tax_total_minor,
                        line_total_minor, tax_components_json
                 FROM invoice_lines WHERE invoice_id = ?1",
            )?;
            let orig_lines = lines_stmt
                .query_map(rusqlite::params![orig_str], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, Option<String>>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, i64>(6)?,
                        r.get::<_, i64>(7)?,
                        r.get::<_, i64>(8)?,
                        r.get::<_, i64>(9)?,
                        r.get::<_, String>(10)?,
                    ))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            drop(lines_stmt);

            for (kind, oi_id, ch_id, name, tcode, regime, qty, taxb, taxt, ltot, cjson) in
                orig_lines
            {
                let comps: Vec<TaxComponentAmount> =
                    serde_json::from_str(&cjson).unwrap_or_default();
                let neg_comps: Vec<TaxComponentAmount> = comps
                    .into_iter()
                    .map(|mut c| {
                        c.taxable_minor = -c.taxable_minor;
                        c.amount_minor = -c.amount_minor;
                        c
                    })
                    .collect();
                tx.execute(
                    "INSERT INTO invoice_lines (
                        id, invoice_id, line_kind, order_item_id, charge_id, item_name_snap,
                        tax_code_snap, tax_regime, qty_thousandths, taxable_minor, tax_total_minor,
                        line_total_minor, tax_components_json
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                    rusqlite::params![
                        new_uuid_v7().to_string(),
                        cn_id.to_string(),
                        kind,
                        oi_id,
                        ch_id,
                        name,
                        tcode,
                        regime,
                        -qty,
                        -taxb,
                        -taxt,
                        -ltot,
                        serde_json::to_string(&neg_comps)?
                    ],
                )?;
            }

            let mut comp_stmt = tx.prepare(
                "SELECT code, name, rate_bps, taxable_minor, tax_amount_minor
                 FROM invoice_tax_components WHERE invoice_id = ?1",
            )?;
            let orig_comps = comp_stmt
                .query_map(rusqlite::params![orig_str], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i32>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, i64>(4)?,
                    ))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            drop(comp_stmt);
            for (code, name, bps, taxb, amt) in orig_comps {
                tx.execute(
                    "INSERT INTO invoice_tax_components (id, invoice_id, code, name, rate_bps, taxable_minor, tax_amount_minor)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    rusqlite::params![
                        new_uuid_v7().to_string(),
                        cn_id.to_string(),
                        code,
                        name,
                        bps,
                        -taxb,
                        -amt
                    ],
                )?;
            }

            tx.execute(
                "UPDATE invoices SET status = 'CANCELLED' WHERE id = ?1",
                rusqlite::params![orig_str],
            )?;

            // Reverse all credit-method payments tied to the cancelled invoice before marking REFUNDED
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
                let new_bal: i64 = tx
                    .query_row(
                        "SELECT credit_balance_minor FROM customers WHERE id = ?1",
                        rusqlite::params![cid],
                        |r| r.get(0),
                    )
                    .unwrap_or(0);
                if new_bal == 0 {
                    tx.execute(
                        "UPDATE orders SET credit_due_date = NULL WHERE customer_id = ?1",
                        rusqlite::params![cid],
                    )?;
                }
            }

            tx.execute(
                "UPDATE payments SET status = 'REFUNDED' WHERE invoice_id = ?1 AND payment_kind = 'PAYMENT' AND status = 'CAPTURED'",
                rusqlite::params![orig_str],
            )?;
            tx.execute(
                "UPDATE orders SET version = version + 1 WHERE id = ?1",
                rusqlite::params![order_id],
            )?;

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
    let now_iso = state.adjusted_utc_now().to_rfc3339();
    let oid = order_id.to_string();
    let customer_created = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::PosOrder)?;
            check_order_version(conn, &oid, req.expected_version)?;
            let (resolved_customer_id, customer_created) =
                crate::routes::customers::resolve_or_upsert_customer(
                    conn,
                    req.customer_id,
                    req.guest_phone.as_deref(),
                    req.guest_name.as_deref(),
                    req.delivery_address.as_deref(),
                    &now_iso,
                )?;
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
                    resolved_customer_id,
                    req.notes.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                ],
            )?;
            Ok(customer_created)
        })
        .await?;
    let topics: &[&str] = if customer_created {
        &["orders", "tables", "customers"]
    } else {
        &["orders", "tables"]
    };
    state.emit_topics(
        topics,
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
            let (status, channel): (String, String) = tx
                .query_row(
                    "SELECT status, channel FROM orders WHERE id = ?1",
                    rusqlite::params![oid],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .map_err(|_| DbError::NotFound("order not found".into()))?;
            if status != "OPEN" {
                return Err(DbError::BadRequest(
                    "order is locked/closed; reopen before changing charges".into(),
                ));
            }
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

pub async fn get_order_proforma(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(order_id): Path<Uuid>,
) -> Result<Json<InvoiceReceiptDto>, DbError> {
    get_invoice_receipt(
        State(state),
        headers,
        Path(order_id),
        Query(ReceiptQuery { proforma: true }),
    )
    .await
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
                let mut lines: Vec<InvoiceReceiptLineDto> = detail
                    .items
                    .iter()
                    .filter(|i| i.kot_status != "VOID_AFTER_KOT" && i.qty_thousandths > i.invoiced_qty_th)
                    .map(|i| {
                        let rem = i.qty_thousandths - i.invoiced_qty_th;
                        let taxable = if i.is_complimentary {
                            0
                        } else {
                            line_amount_minor(i.unit_price_minor, rem).max(0)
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
                for ch in &detail.applied_charges {
                    let rem_ch = (ch.amount_minor - ch.invoiced_amount_minor).max(0);
                    let rem_tax = (ch.tax_minor - ch.invoiced_tax_minor).max(0);
                    if rem_ch > 0 {
                        lines.push(InvoiceReceiptLineDto {
                            item_name: ch.name.clone(),
                            tax_code: ch.code.clone(),
                            qty_thousandths: 1000,
                            taxable_minor: rem_ch,
                            tax_total_minor: rem_tax,
                            components: Vec::new(),
                        });
                    }
                }

                return Ok(InvoiceReceiptDto {
                    is_proforma: true,
                    invoice_id: None,
                    invoice_number: format!("PROFORMA-{}", detail.order_number),
                    doc_type: "PROFORMA".into(),
                    split_label: None,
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
                    taxable_minor: detail.preview_subtotal_minor + detail.preview_charges_minor,
                    tax_total_minor: detail.preview_tax_minor,
                    round_off_minor: detail.preview_round_off_minor,
                    total_minor: detail.preview_total_minor,
                    paid_minor: 0,
                    tendered_minor: 0,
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
                    "SELECT i.invoice_number, i.doc_type, i.split_label, i.invoice_date, i.issued_at,
                            i.supply_type, i.buyer_tax_id, i.taxable_minor, i.tax_total_minor,
                            i.round_off_minor, i.total_minor, i.reprint_count, i.tax_breakdown_json,
                            o.order_number, t.table_code, o.channel,
                            COALESCE((SELECT SUM(p.amount_minor) FROM payments p WHERE p.invoice_id = i.id AND p.payment_kind = 'PAYMENT' AND p.status = 'CAPTURED'), 0),
                            COALESCE((SELECT SUM(CASE WHEN p.tendered_minor > 0 THEN p.tendered_minor ELSE p.amount_minor END) FROM payments p WHERE p.invoice_id = i.id AND p.payment_kind = 'PAYMENT' AND p.status = 'CAPTURED'), 0)
                     FROM invoices i
                     JOIN orders o ON o.id = i.order_id
                     LEFT JOIN dining_tables t ON t.id = o.table_id
                     WHERE i.id = ?1",
                    rusqlite::params![id_str],
                    |r| {
                        Ok(ReceiptHeaderRow {
                            invoice_number: r.get(0)?,
                            doc_type: r.get(1)?,
                            split_label: r.get(2)?,
                            invoice_date: r.get(3)?,
                            issued_at: r.get(4)?,
                            supply_type: r.get(5)?,
                            buyer_tax_id: r.get(6)?,
                            taxable_minor: r.get(7)?,
                            tax_total_minor: r.get(8)?,
                            round_off_minor: r.get(9)?,
                            total_minor: r.get(10)?,
                            reprint_count: r.get(11)?,
                            tax_breakdown_json: r.get(12)?,
                            order_number: r.get(13)?,
                            table_code: r.get(14)?,
                            channel: r.get(15)?,
                            paid_minor: r.get(16)?,
                            tendered_minor: r.get(17)?,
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
                split_label: hdr.split_label,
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
                tendered_minor: hdr.tendered_minor,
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
