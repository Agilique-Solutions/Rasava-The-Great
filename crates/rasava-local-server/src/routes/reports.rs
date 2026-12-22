use axum::extract::{Query, State};
use axum::http::HeaderMap;
use axum::Json;
use rasava_core::dto::{
    AuditEventRow, AuditReport, ChannelSalesRow, ItemSalesReport, ItemSalesRow,
    SalesSummaryReport, TaxSummaryReport, TaxSummaryRow, TenderSalesRow,
};
use rasava_core::permissions::Permission;
use serde::Deserialize;

use crate::auth::load_auth_session;
use crate::db::{load_outlet_settings, DbError};
use crate::routes::{compute_business_date, AppState};

#[derive(Debug, Deserialize)]
pub struct ReportRangeQuery {
    pub from: Option<String>,
    pub to: Option<String>,
}

fn resolve_range(query: &ReportRangeQuery, today: &str) -> (String, String) {
    let from = query
        .from
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(today)
        .to_string();
    let to = query
        .to
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(today)
        .to_string();
    (from, to)
}

pub async fn sales_summary(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<ReportRangeQuery>,
) -> Result<Json<SalesSummaryReport>, DbError> {
    let secret = state.jwt_secret.clone();
    let utc_now = state.adjusted_utc_now();

    let report = state
        .db
        .read(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::ReportsView)?;
            let outlet = load_outlet_settings(conn)?;
            let today = compute_business_date(&outlet, utc_now);
            let (from_date, to_date) = resolve_range(&query, &today);

            let orders_count: i64 = conn.query_row(
                "SELECT COUNT(*) FROM orders
                 WHERE business_date BETWEEN ?1 AND ?2 AND status != 'CANCELLED'",
                rusqlite::params![from_date, to_date],
                |r| r.get(0),
            )?;
            let discounts_minor: i64 = conn.query_row(
                "SELECT COALESCE(SUM(discount_minor), 0) FROM orders
                 WHERE business_date BETWEEN ?1 AND ?2 AND status != 'CANCELLED'",
                rusqlite::params![from_date, to_date],
                |r| r.get(0),
            )?;

            let (invoices_count, credit_notes_count, gross_sales_minor, tax_total_minor, net_sales_minor, refunds_minor): (
                i64,
                i64,
                i64,
                i64,
                i64,
                i64,
            ) = conn.query_row(
                "SELECT
                    COALESCE(SUM(CASE WHEN doc_type != 'CREDIT_NOTE' AND status != 'CANCELLED' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN doc_type = 'CREDIT_NOTE' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN doc_type != 'CREDIT_NOTE' AND status != 'CANCELLED' THEN total_minor ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN doc_type != 'CREDIT_NOTE' AND status != 'CANCELLED' THEN tax_total_minor ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN doc_type != 'CREDIT_NOTE' AND status != 'CANCELLED' THEN taxable_minor ELSE 0 END), 0),
                    COALESCE(SUM(refunded_minor), 0)
                 FROM invoices
                 WHERE business_date BETWEEN ?1 AND ?2",
                rusqlite::params![from_date, to_date],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
            )?;

            let mut ch_stmt = conn.prepare(
                "SELECT o.channel, COUNT(DISTINCT o.id), COALESCE(SUM(i.total_minor), 0)
                 FROM orders o
                 LEFT JOIN invoices i ON i.order_id = o.id AND i.doc_type != 'CREDIT_NOTE' AND i.status != 'CANCELLED'
                 WHERE o.business_date BETWEEN ?1 AND ?2 AND o.status != 'CANCELLED'
                 GROUP BY o.channel ORDER BY o.channel ASC",
            )?;
            let by_channel = ch_stmt
                .query_map(rusqlite::params![from_date, to_date], |r| {
                    Ok(ChannelSalesRow {
                        channel: r.get(0)?,
                        orders_count: r.get(1)?,
                        gross_minor: r.get(2)?,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;

            let mut pay_stmt = conn.prepare(
                "SELECT tender_type, COUNT(*), COALESCE(SUM(amount_minor), 0), COALESCE(SUM(tip_minor), 0)
                 FROM payments
                 WHERE business_date BETWEEN ?1 AND ?2 AND payment_kind = 'PAYMENT' AND status = 'CAPTURED'
                 GROUP BY tender_type ORDER BY tender_type ASC",
            )?;
            let by_tender = pay_stmt
                .query_map(rusqlite::params![from_date, to_date], |r| {
                    Ok(TenderSalesRow {
                        tender_type: r.get(0)?,
                        count: r.get(1)?,
                        amount_minor: r.get(2)?,
                        tips_minor: r.get(3)?,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;

            Ok(SalesSummaryReport {
                from_date,
                to_date,
                orders_count,
                invoices_count,
                credit_notes_count,
                refunds_minor,
                gross_sales_minor,
                discounts_minor,
                tax_total_minor,
                net_sales_minor,
                by_channel,
                by_tender,
            })
        })
        .await?;
    Ok(Json(report))
}

pub async fn item_sales_summary(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<ReportRangeQuery>,
) -> Result<Json<ItemSalesReport>, DbError> {
    let secret = state.jwt_secret.clone();
    let utc_now = state.adjusted_utc_now();

    let report = state
        .db
        .read(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::ReportsView)?;
            let outlet = load_outlet_settings(conn)?;
            let today = compute_business_date(&outlet, utc_now);
            let (from_date, to_date) = resolve_range(&query, &today);

            let mut stmt = conn.prepare(
                "SELECT oi.menu_item_id, il.item_name_snap,
                        COALESCE(SUM(il.qty_thousandths), 0) AS qty_th,
                        COALESCE(SUM(il.taxable_minor + il.tax_total_minor), 0) AS gross_minor
                 FROM invoice_lines il
                 JOIN invoices i ON i.id = il.invoice_id
                 JOIN order_items oi ON oi.id = il.order_item_id
                 WHERE i.business_date BETWEEN ?1 AND ?2
                   AND i.doc_type != 'CREDIT_NOTE'
                   AND i.status != 'CANCELLED'
                 GROUP BY oi.menu_item_id, il.item_name_snap
                 ORDER BY gross_minor DESC, il.item_name_snap ASC",
            )?;
            let rows = stmt
                .query_map(rusqlite::params![from_date, to_date], |r| {
                    Ok(ItemSalesRow {
                        menu_item_id: r.get(0)?,
                        item_name: r.get(1)?,
                        qty_thousandths: r.get(2)?,
                        gross_minor: r.get(3)?,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            let total_items_qty_th = rows.iter().map(|r| r.qty_thousandths).sum();
            let total_gross_minor = rows.iter().map(|r| r.gross_minor).sum();
            Ok(ItemSalesReport {
                from_date,
                to_date,
                total_items_qty_th,
                total_gross_minor,
                rows,
            })
        })
        .await?;
    Ok(Json(report))
}

pub async fn tax_summary(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<ReportRangeQuery>,
) -> Result<Json<TaxSummaryReport>, DbError> {
    let secret = state.jwt_secret.clone();
    let utc_now = state.adjusted_utc_now();

    let report = state
        .db
        .read(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::ReportsView)?;
            let outlet = load_outlet_settings(conn)?;
            let today = compute_business_date(&outlet, utc_now);
            let (from_date, to_date) = resolve_range(&query, &today);

            let (total_taxable_minor, total_tax_minor): (i64, i64) = conn.query_row(
                "SELECT COALESCE(SUM(taxable_minor), 0), COALESCE(SUM(tax_total_minor), 0)
                 FROM invoices
                 WHERE business_date BETWEEN ?1 AND ?2
                   AND doc_type != 'CREDIT_NOTE'
                   AND status != 'CANCELLED'",
                rusqlite::params![from_date, to_date],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;

            let mut stmt = conn.prepare(
                "SELECT itc.code, itc.name, itc.rate_bps,
                        COALESCE(SUM(itc.taxable_minor), 0),
                        COALESCE(SUM(itc.tax_amount_minor), 0)
                 FROM invoice_tax_components itc
                 JOIN invoices i ON i.id = itc.invoice_id
                 WHERE i.business_date BETWEEN ?1 AND ?2
                   AND i.doc_type != 'CREDIT_NOTE'
                   AND i.status != 'CANCELLED'
                 GROUP BY itc.code, itc.name, itc.rate_bps
                 ORDER BY itc.code ASC, itc.rate_bps ASC",
            )?;
            let rows = stmt
                .query_map(rusqlite::params![from_date, to_date], |r| {
                    Ok(TaxSummaryRow {
                        code: r.get(0)?,
                        name: r.get(1)?,
                        rate_bps: r.get(2)?,
                        taxable_minor: r.get(3)?,
                        tax_amount_minor: r.get(4)?,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;

            Ok(TaxSummaryReport {
                from_date,
                to_date,
                total_taxable_minor,
                total_tax_minor,
                rows,
            })
        })
        .await?;
    Ok(Json(report))
}

pub async fn audit_report(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<ReportRangeQuery>,
) -> Result<Json<AuditReport>, DbError> {
    let secret = state.jwt_secret.clone();
    let utc_now = state.adjusted_utc_now();

    let report = state
        .db
        .read(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::ReportsView)?;
            let outlet = load_outlet_settings(conn)?;
            let today = compute_business_date(&outlet, utc_now);
            let (from_date, to_date) = resolve_range(&query, &today);

            let mut stmt = conn.prepare(
                "SELECT kind, reference, actor_name, approver_name, amount_minor, reason, occurred_at
                 FROM audit_logs
                 WHERE business_date BETWEEN ?1 AND ?2
                 ORDER BY occurred_at DESC LIMIT 250",
            )?;
            let events = stmt
                .query_map(rusqlite::params![from_date, to_date], |r| {
                    Ok(AuditEventRow {
                        kind: r.get(0)?,
                        reference: r.get(1)?,
                        actor_name: r.get(2)?,
                        approver_name: r.get(3)?,
                        amount_minor: r.get(4)?,
                        reason: r.get(5)?,
                        occurred_at: r.get(6)?,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;

            let voided_items_count = events.iter().filter(|e| e.kind == "VOID_ITEM").count() as i64;
            let comp_items_count = events.iter().filter(|e| e.kind == "COMP_ITEM").count() as i64;
            let cancelled_orders_count =
                events.iter().filter(|e| e.kind == "CANCEL_ORDER").count() as i64;
            let credit_notes_count =
                events.iter().filter(|e| e.kind == "CREDIT_NOTE").count() as i64;
            let refunds_count = events.iter().filter(|e| e.kind == "REFUND").count() as i64;
            let total_audit_amount_minor = events.iter().map(|e| e.amount_minor).sum();

            Ok(AuditReport {
                from_date,
                to_date,
                voided_items_count,
                comp_items_count,
                cancelled_orders_count,
                credit_notes_count,
                refunds_count,
                total_audit_amount_minor,
                events,
            })
        })
        .await?;
    Ok(Json(report))
}
