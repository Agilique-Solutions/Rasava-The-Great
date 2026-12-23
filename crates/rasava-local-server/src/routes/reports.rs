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

            // Include issued/settled invoices and any cancelled original invoice that has a corresponding
            // CREDIT_NOTE (the CREDIT_NOTE row itself carries negated amounts on its own business_date).
            // Unpaid invoices cancelled via /cancel have no CREDIT_NOTE and are excluded completely.
            let inv_scope_sql = "
                i.business_date BETWEEN ?1 AND ?2
                AND (
                    i.doc_type = 'CREDIT_NOTE'
                    OR i.status != 'CANCELLED'
                    OR EXISTS (
                        SELECT 1 FROM invoices cn
                        WHERE cn.original_invoice_id = i.id AND cn.doc_type = 'CREDIT_NOTE'
                    )
                )
            ";

            let orders_count: i64 = conn.query_row(
                &format!(
                    "SELECT COUNT(DISTINCT i.order_id) FROM invoices i WHERE i.doc_type != 'CREDIT_NOTE' AND {inv_scope_sql}"
                ),
                rusqlite::params![from_date, to_date],
                |r| r.get(0),
            )?;

            let (
                invoices_count,
                credit_notes_count,
                gross_sales_minor,
                discounts_minor,
                tax_total_minor,
                net_sales_minor,
                refunds_minor,
            ): (i64, i64, i64, i64, i64, i64, i64) = conn.query_row(
                &format!(
                    "SELECT
                        COALESCE(SUM(CASE WHEN i.doc_type != 'CREDIT_NOTE' THEN 1 ELSE 0 END), 0),
                        COALESCE(SUM(CASE WHEN i.doc_type = 'CREDIT_NOTE' THEN 1 ELSE 0 END), 0),
                        COALESCE(SUM(i.total_minor), 0),
                        COALESCE(SUM(i.bill_discount_minor), 0),
                        COALESCE(SUM(i.tax_total_minor), 0),
                        COALESCE(SUM(i.taxable_minor), 0),
                        COALESCE(SUM(CASE WHEN i.doc_type != 'CREDIT_NOTE' AND i.status != 'CANCELLED' THEN i.refunded_minor ELSE 0 END), 0)
                     FROM invoices i
                     WHERE {inv_scope_sql}"
                ),
                rusqlite::params![from_date, to_date],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                    ))
                },
            )?;

            let mut ch_stmt = conn.prepare(&format!(
                "SELECT o.channel,
                        COUNT(DISTINCT CASE WHEN i.doc_type != 'CREDIT_NOTE' THEN o.id END),
                        COALESCE(SUM(i.total_minor), 0)
                 FROM invoices i
                 JOIN orders o ON o.id = i.order_id
                 WHERE {inv_scope_sql}
                 GROUP BY o.channel ORDER BY o.channel ASC"
            ))?;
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
                "SELECT p.tender_type,
                        COUNT(CASE WHEN p.payment_kind = 'PAYMENT' AND p.status = 'CAPTURED' THEN 1 END),
                        COALESCE(SUM(CASE WHEN p.payment_kind = 'PAYMENT' AND p.status = 'CAPTURED' THEN p.amount_minor ELSE -p.amount_minor END), 0),
                        COALESCE(SUM(CASE WHEN p.payment_kind = 'PAYMENT' AND p.status = 'CAPTURED' THEN p.tip_minor ELSE 0 END), 0)
                 FROM payments p
                 JOIN invoices i ON i.id = p.invoice_id
                 WHERE p.business_date BETWEEN ?1 AND ?2
                   AND (
                       (p.payment_kind = 'PAYMENT' AND p.status = 'CAPTURED' AND i.status != 'CANCELLED')
                       OR (p.payment_kind = 'REFUND' AND i.status != 'CANCELLED')
                   )
                 GROUP BY p.tender_type
                 ORDER BY p.tender_type ASC",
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
                   AND il.line_kind = 'ITEM'
                   AND (
                       i.doc_type = 'CREDIT_NOTE'
                       OR i.status != 'CANCELLED'
                       OR EXISTS (
                           SELECT 1 FROM invoices cn
                           WHERE cn.original_invoice_id = i.id AND cn.doc_type = 'CREDIT_NOTE'
                       )
                   )
                 GROUP BY oi.menu_item_id, il.item_name_snap
                 HAVING qty_th != 0 OR gross_minor != 0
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

            let inv_scope_sql = "
                i.business_date BETWEEN ?1 AND ?2
                AND (
                    i.doc_type = 'CREDIT_NOTE'
                    OR i.status != 'CANCELLED'
                    OR EXISTS (
                        SELECT 1 FROM invoices cn
                        WHERE cn.original_invoice_id = i.id AND cn.doc_type = 'CREDIT_NOTE'
                    )
                )
            ";

            let (total_taxable_minor, total_tax_minor): (i64, i64) = conn.query_row(
                &format!(
                    "SELECT COALESCE(SUM(i.taxable_minor), 0), COALESCE(SUM(i.tax_total_minor), 0)
                     FROM invoices i
                     WHERE {inv_scope_sql}"
                ),
                rusqlite::params![from_date, to_date],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;

            let mut stmt = conn.prepare(&format!(
                "SELECT itc.code, itc.name, itc.rate_bps,
                        COALESCE(SUM(itc.taxable_minor), 0),
                        COALESCE(SUM(itc.tax_amount_minor), 0)
                 FROM invoice_tax_components itc
                 JOIN invoices i ON i.id = itc.invoice_id
                 WHERE {inv_scope_sql}
                 GROUP BY itc.code, itc.name, itc.rate_bps
                 HAVING COALESCE(SUM(itc.taxable_minor), 0) != 0 OR COALESCE(SUM(itc.tax_amount_minor), 0) != 0
                 ORDER BY itc.code ASC, itc.rate_bps ASC"
            ))?;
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

            let (
                voided_items_count,
                comp_items_count,
                cancelled_orders_count,
                credit_notes_count,
                refunds_count,
                total_audit_amount_minor,
            ): (i64, i64, i64, i64, i64, i64) = conn.query_row(
                "SELECT
                    COALESCE(SUM(CASE WHEN kind = 'VOID_ITEM' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN kind = 'COMP_ITEM' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN kind = 'CANCEL_ORDER' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN kind = 'CREDIT_NOTE' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN kind = 'REFUND' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN kind NOT IN ('REPRINT', 'REOPEN_TABLE') THEN amount_minor ELSE 0 END), 0)
                 FROM audit_logs
                 WHERE business_date BETWEEN ?1 AND ?2",
                rusqlite::params![from_date, to_date],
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
            )?;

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
