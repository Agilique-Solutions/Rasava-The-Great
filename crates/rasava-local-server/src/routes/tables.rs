use std::collections::HashMap;

use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::Json;
use rasava_core::dto::{
    EditTablePartyRequest, FloorSectionDto, MergeTablesRequest, OutletSettingsDto,
    ReopenTableRequest, SeatTableRequest, TableSummary, TransferTableRequest,
    UpsertFloorSectionRequest, VacateTableRequest,
};
use rasava_core::new_uuid_v7;
use rasava_core::permissions::Permission;
use rusqlite::OptionalExtension;
use serde::Deserialize;
use uuid::Uuid;

use crate::auth::{authorize_with_optional_pin, load_auth_session};
use crate::db::{load_outlet_settings, DbError, StaffWithRole};
use crate::routes::orders::refresh_table_status_tx;
use crate::routes::{compute_business_date, next_counter, record_audit_log, AppState};

#[derive(Debug, Deserialize)]
pub struct UpsertTableRequest {
    pub section_id: Option<String>,
    pub zone_name: String,
    pub table_code: String,
    pub capacity: i64,
}

#[allow(clippy::too_many_arguments)]
pub fn seat_table_order_tx(
    tx: &rusqlite::Transaction<'_>,
    outlet: &OutletSettingsDto,
    staff: &StaffWithRole,
    table_id: &str,
    pax: i64,
    guest_name: Option<&str>,
    guest_phone: Option<&str>,
    customer_id: Option<Uuid>,
    notes: Option<&str>,
    expected_version: Option<i64>,
    business_date: &str,
    now_iso: &str,
) -> Result<(String, String, bool), DbError> {
    let (table_status, cur_version, merged_into): (String, i64, Option<String>) = tx
        .query_row(
            "SELECT status, version, merged_into_id FROM dining_tables WHERE id = ?1",
            rusqlite::params![table_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|_| DbError::NotFound("table not found".into()))?;
    if let Some(exp) = expected_version
        && cur_version != exp
    {
        return Err(DbError::Conflict(format!(
            "table version mismatch: expected {exp}, found {cur_version}"
        )));
    }
    if merged_into.is_some() {
        return Err(DbError::BadRequest(
            "cannot seat a merged child table; seat primary table instead".into(),
        ));
    }
    if table_status != "VACANT" {
        return Err(DbError::BadRequest("table is already occupied".into()));
    }

    let order_id = new_uuid_v7().to_string();
    let seq = next_counter(tx, "order_seq")?;
    let order_number = format!("ORD-{}-{:05}", outlet.outlet_code, seq);
    let (resolved_customer_id, customer_created) =
        crate::routes::customers::resolve_or_upsert_customer(
            tx,
            customer_id,
            guest_phone,
            guest_name,
            None,
            now_iso,
        )?;

    tx.execute(
        "INSERT INTO orders (
            id, business_date, table_id, customer_id, channel, created_via, order_number, pax,
            guest_name, guest_phone, notes, captain_id, captain_name, status, opened_at
         ) VALUES (?1, ?2, ?3, ?4, 'DINE_IN', 'LAN', ?5, ?6, ?7, ?8, ?9, ?10, ?11, 'OPEN', ?12)",
        rusqlite::params![
            order_id,
            business_date,
            table_id,
            resolved_customer_id,
            order_number,
            pax.max(1),
            guest_name.map(str::trim).filter(|s| !s.is_empty()),
            guest_phone.map(str::trim).filter(|s| !s.is_empty()),
            notes.map(str::trim).filter(|s| !s.is_empty()),
            staff.id.to_string(),
            staff.name,
            now_iso
        ],
    )?;
    tx.execute(
        "UPDATE dining_tables SET status = 'OCCUPIED', version = version + 1, updated_at = ?2 WHERE id = ?1",
        rusqlite::params![table_id, now_iso],
    )?;
    Ok((order_id, order_number, customer_created))
}

pub async fn list_sections(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<FloorSectionDto>>, DbError> {
    let secret = state.jwt_secret.clone();
    let sections = state
        .db
        .read(move |conn| {
            let _ = load_auth_session(conn, &headers, &secret)?;
            let mut stmt = conn.prepare(
                "SELECT id, name, display_order FROM floor_sections ORDER BY display_order ASC, name ASC",
            )?;
            let rows = stmt
                .query_map([], |r| {
                    Ok(FloorSectionDto {
                        id: r.get(0)?,
                        name: r.get(1)?,
                        display_order: r.get(2)?,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(rows)
        })
        .await?;
    Ok(Json(sections))
}

pub async fn create_section(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<UpsertFloorSectionRequest>,
) -> Result<Json<FloorSectionDto>, DbError> {
    let name = req.name.trim().to_string();
    if name.is_empty() {
        return Err(DbError::BadRequest("section name is required".into()));
    }
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let dto = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::SettingsManage)?;
            let id = new_uuid_v7().to_string();
            conn.execute(
                "INSERT INTO floor_sections (id, name, display_order, updated_at) VALUES (?1, ?2, ?3, ?4)",
                rusqlite::params![id, name, req.display_order, now],
            )?;
            Ok(FloorSectionDto {
                id,
                name,
                display_order: req.display_order,
            })
        })
        .await?;
    state.emit_topics(&["tables"], "FLOOR_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(dto))
}

pub async fn update_section(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<UpsertFloorSectionRequest>,
) -> Result<Json<FloorSectionDto>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let dto = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::SettingsManage)?;
            let name = req.name.trim().to_string();
            let affected = conn.execute(
                "UPDATE floor_sections SET name = ?2, display_order = ?3, updated_at = ?4 WHERE id = ?1",
                rusqlite::params![id, name, req.display_order, now],
            )?;
            if affected == 0 {
                return Err(DbError::NotFound("section not found".into()));
            }
            conn.execute(
                "UPDATE dining_tables SET zone_name = ?2 WHERE section_id = ?1",
                rusqlite::params![id, name],
            )?;
            Ok(FloorSectionDto {
                id,
                name,
                display_order: req.display_order,
            })
        })
        .await?;
    state.emit_topics(&["tables"], "FLOOR_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(dto))
}

pub async fn delete_section(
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
            let count: i64 = conn.query_row(
                "SELECT COUNT(*) FROM dining_tables WHERE section_id = ?1",
                rusqlite::params![id],
                |r| r.get(0),
            )?;
            if count > 0 {
                return Err(DbError::BadRequest("section still has tables".into()));
            }
            conn.execute("DELETE FROM floor_sections WHERE id = ?1", rusqlite::params![id])?;
            Ok(())
        })
        .await?;
    state.emit_topics(&["tables"], "FLOOR_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(serde_json::json!({ "deleted": true })))
}

pub async fn list_tables(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<TableSummary>>, DbError> {
    let secret = state.jwt_secret.clone();
    let tables = state
        .db
        .read(move |conn| {
            let _ = load_auth_session(conn, &headers, &secret)?;
            let mut stmt = conn.prepare(
                "SELECT t.id, t.section_id, t.zone_name, t.table_code, t.capacity, t.status, t.version,
                        t.merged_into_id, o.id, o.order_number, o.pax, o.guest_name, o.guest_phone,
                        o.captain_name, o.opened_at,
                        COALESCE((
                          SELECT SUM(CASE WHEN oi.is_complimentary = 1 THEN 0 ELSE MAX(0, ((oi.unit_price_minor * oi.qty_thousandths + 500) / 1000) - oi.discount_minor) END)
                          FROM order_items oi
                          WHERE oi.order_id = o.id AND oi.kot_status != 'VOID_AFTER_KOT'
                        ), 0) AS running_total_minor
                 FROM dining_tables t
                 LEFT JOIN orders o ON o.table_id = t.id AND o.status NOT IN ('CLOSED', 'CANCELLED')
                 ORDER BY t.zone_name ASC, t.table_code ASC",
            )?;

            let mut rows = stmt
                .query_map([], |r| {
                    Ok(TableSummary {
                        id: r.get(0)?,
                        section_id: r.get(1)?,
                        zone_name: r.get(2)?,
                        table_code: r.get(3)?,
                        capacity: r.get(4)?,
                        status: r.get(5)?,
                        version: r.get(6)?,
                        merged_into_table_id: r.get(7)?,
                        merged_into_table_code: None,
                        merged_table_codes: Vec::new(),
                        active_order_id: r.get(8)?,
                        active_order_number: r.get(9)?,
                        current_pax: r.get(10)?,
                        guest_name: r.get(11)?,
                        guest_phone: r.get(12)?,
                        captain_name: r.get(13)?,
                        opened_at: r.get(14)?,
                        running_total_minor: r.get(15)?,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;

            let code_by_id: HashMap<String, String> =
                rows.iter().map(|t| (t.id.clone(), t.table_code.clone())).collect();
            let mut children_by_parent: HashMap<String, Vec<String>> = HashMap::new();
            for row in &rows {
                if let Some(pid) = &row.merged_into_table_id {
                    children_by_parent
                        .entry(pid.clone())
                        .or_default()
                        .push(row.table_code.clone());
                }
            }
            for row in &mut rows {
                if let Some(pid) = &row.merged_into_table_id {
                    row.merged_into_table_code = code_by_id.get(pid).cloned();
                }
                if let Some(children) = children_by_parent.get(&row.id) {
                    row.merged_table_codes = children.clone();
                }
            }
            Ok(rows)
        })
        .await?;
    Ok(Json(tables))
}

pub async fn create_table(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<UpsertTableRequest>,
) -> Result<Json<serde_json::Value>, DbError> {
    let code = req.table_code.trim().to_uppercase();
    if code.is_empty() {
        return Err(DbError::BadRequest("table_code is required".into()));
    }
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let id = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::SettingsManage)?;
            let zone = req.zone_name.trim().to_uppercase();
            let section_id = if let Some(sid) = req.section_id {
                sid
            } else {
                let existing: Option<String> = conn
                    .query_row(
                        "SELECT id FROM floor_sections WHERE UPPER(name) = ?1",
                        rusqlite::params![zone],
                        |r| r.get(0),
                    )
                    .ok();
                if let Some(eid) = existing {
                    eid
                } else {
                    let nid = new_uuid_v7().to_string();
                    conn.execute(
                        "INSERT INTO floor_sections (id, name, display_order, updated_at) VALUES (?1, ?2, 10, ?3)",
                        rusqlite::params![nid, zone, now],
                    )?;
                    nid
                }
            };
            let id = new_uuid_v7().to_string();
            conn.execute(
                "INSERT INTO dining_tables (id, section_id, zone_name, table_code, capacity, status, version, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, 'VACANT', 1, ?6)",
                rusqlite::params![id, section_id, zone, code, req.capacity.max(1), now],
            )?;
            Ok(id)
        })
        .await?;
    state.emit_topics(&["tables"], "TABLE_CREATED", None, None, serde_json::json!({}));
    Ok(Json(serde_json::json!({ "id": id })))
}

pub async fn update_table(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<UpsertTableRequest>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::SettingsManage)?;
            let affected = conn.execute(
                "UPDATE dining_tables SET zone_name = ?2, table_code = ?3, capacity = ?4, version = version + 1, updated_at = ?5 WHERE id = ?1",
                rusqlite::params![
                    id,
                    req.zone_name.trim().to_uppercase(),
                    req.table_code.trim().to_uppercase(),
                    req.capacity.max(1),
                    now
                ],
            )?;
            if affected == 0 {
                return Err(DbError::NotFound("table not found".into()));
            }
            Ok(())
        })
        .await?;
    state.emit_topics(&["tables"], "TABLE_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(serde_json::json!({ "updated": true })))
}

pub async fn delete_table(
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
            let status: String = conn
                .query_row(
                    "SELECT status FROM dining_tables WHERE id = ?1",
                    rusqlite::params![id],
                    |r| r.get(0),
                )
                .map_err(|_| DbError::NotFound("table not found".into()))?;
            if status != "VACANT" {
                return Err(DbError::BadRequest(
                    "cannot delete an occupied table".into(),
                ));
            }
            conn.execute("DELETE FROM dining_tables WHERE id = ?1", rusqlite::params![id])?;
            Ok(())
        })
        .await?;
    state.emit_topics(&["tables"], "TABLE_DELETED", None, None, serde_json::json!({}));
    Ok(Json(serde_json::json!({ "deleted": true })))
}

pub async fn seat_table(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(req): Json<SeatTableRequest>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    let utc_now = state.adjusted_utc_now();
    let now_iso = utc_now.to_rfc3339();
    let table_id = id.to_string();
    let (order_id, order_number, customer_created) = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::PosOrder)?;
            let outlet = load_outlet_settings(conn)?;
            let bdate = compute_business_date(&outlet, utc_now);
            let tx = conn.transaction()?;
            let res = seat_table_order_tx(
                &tx,
                &outlet,
                &session.staff,
                &table_id,
                req.pax,
                req.guest_name.as_deref(),
                req.guest_phone.as_deref(),
                req.customer_id,
                req.notes.as_deref(),
                req.expected_version,
                &bdate,
                &now_iso,
            )?;
            tx.commit()?;
            Ok(res)
        })
        .await?;

    let order_uuid = Uuid::parse_str(&order_id).ok();
    let topics: &[&str] = if customer_created {
        &["tables", "orders", "customers"]
    } else {
        &["tables", "orders"]
    };
    state.emit_topics(
        topics,
        "TABLE_SEATED",
        order_uuid,
        Some(id),
        serde_json::json!({ "order_id": order_id, "order_number": order_number }),
    );
    Ok(Json(serde_json::json!({
        "order_id": order_id,
        "order_number": order_number
    })))
}

pub async fn transfer_table(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(from_table_id): Path<Uuid>,
    Json(req): Json<TransferTableRequest>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let from_str = from_table_id.to_string();
    let to_str = req.target_table_id.to_string();
    let order_id = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::PosOrder)?;
            let tx = conn.transaction()?;

            let (order_id, source_status, src_version, src_merged): (
                String,
                String,
                i64,
                Option<String>,
            ) = tx
                .query_row(
                    "SELECT o.id, t.status, t.version, t.merged_into_id
                     FROM orders o
                     JOIN dining_tables t ON t.id = o.table_id
                     WHERE o.table_id = ?1 AND o.status NOT IN ('CLOSED', 'CANCELLED')
                     LIMIT 1",
                    rusqlite::params![from_str],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .map_err(|_| DbError::NotFound("no active order on source table".into()))?;

            if src_merged.is_some() {
                return Err(DbError::BadRequest(
                    "cannot transfer from a merged child table".into(),
                ));
            }
            if let Some(exp) = req.expected_version
                && src_version != exp
            {
                return Err(DbError::Conflict(format!(
                    "table version mismatch: expected {exp}, found {src_version}"
                )));
            }

            let (target_status, target_merged): (String, Option<String>) = tx
                .query_row(
                    "SELECT status, merged_into_id FROM dining_tables WHERE id = ?1",
                    rusqlite::params![to_str],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .map_err(|_| DbError::NotFound("target table not found".into()))?;
            if target_merged.is_some() {
                return Err(DbError::BadRequest(
                    "cannot transfer onto a merged child table".into(),
                ));
            }
            if target_status != "VACANT" {
                return Err(DbError::BadRequest("target table is not vacant".into()));
            }

            tx.execute(
                "UPDATE orders SET table_id = ?2, version = version + 1 WHERE id = ?1",
                rusqlite::params![order_id, to_str],
            )?;
            tx.execute(
                "UPDATE dining_tables SET status = 'VACANT', version = version + 1, updated_at = ?2 WHERE id = ?1",
                rusqlite::params![from_str, now],
            )?;
            tx.execute(
                "UPDATE dining_tables SET status = ?2, version = version + 1, updated_at = ?3 WHERE id = ?1",
                rusqlite::params![to_str, source_status, now],
            )?;
            tx.execute(
                "UPDATE dining_tables SET merged_into_id = ?2 WHERE merged_into_id = ?1",
                rusqlite::params![from_str, to_str],
            )?;
            tx.commit()?;
            Ok(order_id)
        })
        .await?;

    state.emit_topics(
        &["tables", "orders"],
        "TABLE_TRANSFERRED",
        Uuid::parse_str(&order_id).ok(),
        Some(req.target_table_id),
        serde_json::json!({ "from_table_id": from_table_id, "to_table_id": req.target_table_id }),
    );
    Ok(Json(serde_json::json!({ "order_id": order_id })))
}

pub async fn merge_tables(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(primary_id): Path<Uuid>,
    Json(req): Json<MergeTablesRequest>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let primary_str = primary_id.to_string();
    state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::PosOrder)?;
            let tx = conn.transaction()?;

            let (primary_status, cur_version, primary_merged): (String, i64, Option<String>) = tx
                .query_row(
                    "SELECT status, version, merged_into_id FROM dining_tables WHERE id = ?1",
                    rusqlite::params![primary_str],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .map_err(|_| DbError::NotFound("primary table not found".into()))?;
            if let Some(exp) = req.expected_version
                && cur_version != exp
            {
                return Err(DbError::Conflict(format!(
                    "table version mismatch: expected {exp}, found {cur_version}"
                )));
            }
            if primary_merged.is_some() {
                return Err(DbError::BadRequest(
                    "merged child table cannot act as merge primary".into(),
                ));
            }
            if primary_status == "VACANT" {
                return Err(DbError::BadRequest("primary table must be occupied before merging".into()));
            }

            for sec_id in req.secondary_table_ids {
                let sec_str = sec_id.to_string();
                if sec_str == primary_str {
                    continue;
                }
                let (sec_status, sec_merged): (String, Option<String>) = tx
                    .query_row(
                        "SELECT status, merged_into_id FROM dining_tables WHERE id = ?1",
                        rusqlite::params![sec_str],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .map_err(|_| DbError::NotFound("secondary table not found".into()))?;
                if sec_status != "VACANT" || sec_merged.is_some() {
                    return Err(DbError::BadRequest(
                        "only unmerged vacant tables can be merged into an active table".into(),
                    ));
                }
                tx.execute(
                    "UPDATE dining_tables SET status = 'OCCUPIED', merged_into_id = ?2, version = version + 1, updated_at = ?3 WHERE id = ?1",
                    rusqlite::params![sec_str, primary_str, now],
                )?;
            }
            tx.execute(
                "UPDATE dining_tables SET version = version + 1, updated_at = ?2 WHERE id = ?1",
                rusqlite::params![primary_str, now],
            )?;
            tx.commit()?;
            Ok(())
        })
        .await?;

    state.emit_topics(&["tables"], "TABLES_MERGED", None, Some(primary_id), serde_json::json!({}));
    Ok(Json(serde_json::json!({ "merged": true })))
}

pub async fn unmerge_table(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let id_str = id.to_string();
    state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::PosOrder)?;
            let merged_into: Option<String> = conn
                .query_row(
                    "SELECT merged_into_id FROM dining_tables WHERE id = ?1",
                    rusqlite::params![id_str],
                    |r| r.get(0),
                )
                .map_err(|_| DbError::NotFound("table not found".into()))?;
            if merged_into.is_none() {
                return Err(DbError::BadRequest(
                    "table is not merged into another table".into(),
                ));
            }
            conn.execute(
                "UPDATE dining_tables SET status = 'VACANT', merged_into_id = NULL, version = version + 1, updated_at = ?2 WHERE id = ?1",
                rusqlite::params![id_str, now],
            )?;
            Ok(())
        })
        .await?;
    state.emit_topics(&["tables"], "TABLE_UNMERGED", None, Some(id), serde_json::json!({}));
    Ok(Json(serde_json::json!({ "unmerged": true })))
}

pub async fn mark_served(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let id_str = id.to_string();
    state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::PosOrder)?;
            let tx = conn.transaction()?;
            let (status, merged_into): (String, Option<String>) = tx
                .query_row(
                    "SELECT status, merged_into_id FROM dining_tables WHERE id = ?1",
                    rusqlite::params![id_str],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .map_err(|_| DbError::NotFound("table not found".into()))?;
            if merged_into.is_some() || !matches!(status.as_str(), "OCCUPIED" | "IN_KITCHEN") {
                return Err(DbError::BadRequest(
                    "table must be occupied or in kitchen to mark served".into(),
                ));
            }
            tx.execute(
                "UPDATE dining_tables SET status = 'SERVED', version = version + 1, updated_at = ?2 WHERE id = ?1",
                rusqlite::params![id_str, now],
            )?;
            tx.execute(
                "UPDATE kots SET kds_status = 'SERVED'
                 WHERE order_id IN (SELECT id FROM orders WHERE table_id = ?1 AND status NOT IN ('CLOSED', 'CANCELLED'))",
                rusqlite::params![id_str],
            )?;
            tx.commit()?;
            Ok(())
        })
        .await?;
    state.emit_topics(&["tables", "kots"], "TABLE_SERVED", None, Some(id), serde_json::json!({}));
    Ok(Json(serde_json::json!({ "status": "SERVED" })))
}

pub async fn reopen_table(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(req): Json<ReopenTableRequest>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    let utc_now = state.adjusted_utc_now();
    let now_iso = utc_now.to_rfc3339();
    let id_str = id.to_string();
    let next_status = state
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

            let (tbl_status, cur_ver, merged_into): (String, i64, Option<String>) = tx
                .query_row(
                    "SELECT status, version, merged_into_id FROM dining_tables WHERE id = ?1",
                    rusqlite::params![id_str],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .map_err(|_| DbError::NotFound("table not found".into()))?;
            if let Some(exp) = req.expected_version
                && cur_ver != exp
            {
                return Err(DbError::Conflict(format!(
                    "table version mismatch: expected {exp}, found {cur_ver}"
                )));
            }
            if merged_into.is_some() {
                return Err(DbError::BadRequest(
                    "cannot reopen a merged child table".into(),
                ));
            }
            if tbl_status == "VACANT" {
                return Err(DbError::BadRequest(
                    "cannot reopen a vacant table".into(),
                ));
            }

            let billed_order_ids: Vec<String> = {
                let mut stmt = tx.prepare(
                    "SELECT id FROM orders WHERE table_id = ?1 AND status = 'BILLED'",
                )?;
                stmt.query_map(rusqlite::params![id_str], |r| r.get(0))?
                    .collect::<Result<Vec<_>, _>>()?
            };
            for oid in &billed_order_ids {
                super::orders::supersede_unsplit_unpaid_invoices_in_tx(&tx, &outlet, oid, &now_iso)?;
            }
            let billed_updated = tx.execute(
                "UPDATE orders SET status = 'OPEN', version = version + 1
                 WHERE table_id = ?1 AND status = 'BILLED'",
                rusqlite::params![id_str],
            )?;
            if billed_updated == 0 && tbl_status != "BILLED" {
                return Err(DbError::BadRequest(
                    "table does not have a billed order to reopen".into(),
                ));
            }
            refresh_table_status_tx(&tx, &id_str, &now_iso)?;
            let resumed_status: String = tx.query_row(
                "SELECT status FROM dining_tables WHERE id = ?1",
                rusqlite::params![id_str],
                |r| r.get(0),
            )?;
            let approver_tuple = (approver.id != session.staff.id)
                .then_some((approver.id.to_string(), approver.name.clone()));
            record_audit_log(
                &tx,
                &bdate,
                "REOPEN_TABLE",
                &id_str,
                &session.staff.id.to_string(),
                &session.staff.name,
                approver_tuple.as_ref().map(|(i, n)| (i.as_str(), n.as_str())),
                0,
                "Table reopened after billing",
                &now_iso,
            )?;
            tx.commit()?;
            Ok(resumed_status)
        })
        .await?;
    state.emit_topics(
        &["tables", "orders"],
        "TABLE_REOPENED",
        None,
        Some(id),
        serde_json::json!({}),
    );
    Ok(Json(serde_json::json!({ "status": next_status })))
}

pub async fn vacate_table(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    body: axum::body::Bytes,
) -> Result<Json<serde_json::Value>, DbError> {
    let req: VacateTableRequest = if body.is_empty() {
        VacateTableRequest::default()
    } else {
        serde_json::from_slice(&body).unwrap_or_default()
    };
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let id_str = id.to_string();
    state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::PosOrder)?;
            let tx = conn.transaction()?;

            if let Some(exp) = req.expected_version {
                let cur_ver: i64 = tx
                    .query_row(
                        "SELECT version FROM dining_tables WHERE id = ?1",
                        rusqlite::params![id_str],
                        |r| r.get(0),
                    )
                    .map_err(|_| DbError::NotFound("table not found".into()))?;
                if cur_ver != exp {
                    return Err(DbError::Conflict(format!(
                        "table version mismatch: expected {exp}, found {cur_ver}"
                    )));
                }
            }

            let has_unpaid_items: i64 = tx.query_row(
                "SELECT COUNT(*) FROM order_items oi
                 JOIN orders o ON o.id = oi.order_id
                 WHERE o.table_id = ?1 AND o.status NOT IN ('CLOSED', 'CANCELLED')
                   AND oi.kot_status != 'VOID_AFTER_KOT'
                   AND oi.qty_thousandths > oi.invoiced_qty_th",
                rusqlite::params![id_str],
                |r| r.get(0),
            )?;
            if has_unpaid_items > 0 {
                return Err(DbError::BadRequest(
                    "table still has unbilled items; bill or cancel the order first".into(),
                ));
            }
            let has_unpaid_invoices: i64 = tx.query_row(
                "SELECT COUNT(*) FROM invoices i
                 JOIN orders o ON o.id = i.order_id
                 WHERE o.table_id = ?1 AND o.status NOT IN ('CLOSED', 'CANCELLED')
                   AND i.doc_type != 'CREDIT_NOTE'
                   AND i.status IN ('ISSUED', 'PARTIAL')",
                rusqlite::params![id_str],
                |r| r.get(0),
            )?;
            if has_unpaid_invoices > 0 {
                return Err(DbError::BadRequest(
                    "table has unpaid bills; settle payment or cancel/credit-note bills before vacating"
                        .into(),
                ));
            }

            let active_order_id: Option<String> = tx
                .query_row(
                    "SELECT id FROM orders WHERE table_id = ?1 AND status NOT IN ('CLOSED', 'CANCELLED') LIMIT 1",
                    rusqlite::params![id_str],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(oid) = active_order_id {
                let active_items: i64 = tx.query_row(
                    "SELECT COUNT(*) FROM order_items WHERE order_id = ?1 AND kot_status != 'VOID_AFTER_KOT'",
                    rusqlite::params![oid],
                    |r| r.get(0),
                )?;
                let active_invs: i64 = tx.query_row(
                    "SELECT COUNT(*) FROM invoices WHERE order_id = ?1 AND doc_type != 'CREDIT_NOTE' AND status != 'CANCELLED'",
                    rusqlite::params![oid],
                    |r| r.get(0),
                )?;
                if active_items == 0 && active_invs == 0 {
                    tx.execute(
                        "UPDATE orders SET status = 'CANCELLED', cancel_reason = 'Table vacated with no items', closed_at = ?2, version = version + 1 WHERE id = ?1",
                        rusqlite::params![oid, now],
                    )?;
                } else {
                    tx.execute(
                        "UPDATE orders SET status = 'CLOSED', closed_at = ?2, version = version + 1 WHERE id = ?1",
                        rusqlite::params![oid, now],
                    )?;
                }
            }

            tx.execute(
                "UPDATE dining_tables SET status = 'VACANT', merged_into_id = NULL, version = version + 1, updated_at = ?2
                 WHERE id = ?1 OR merged_into_id = ?1",
                rusqlite::params![id_str, now],
            )?;
            tx.commit()?;
            Ok(())
        })
        .await?;
    state.emit_topics(
        &["tables", "orders"],
        "TABLE_VACATED",
        None,
        Some(id),
        serde_json::json!({}),
    );
    Ok(Json(serde_json::json!({ "status": "VACANT" })))
}

pub async fn edit_party(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(req): Json<EditTablePartyRequest>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    let now_iso = state.adjusted_utc_now().to_rfc3339();
    let id_str = id.to_string();
    let (order_id, customer_created) = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::PosOrder)?;
            let (order_id, cur_version): (String, i64) = conn
                .query_row(
                    "SELECT id, version FROM orders WHERE table_id = ?1 AND status NOT IN ('CLOSED', 'CANCELLED') LIMIT 1",
                    rusqlite::params![id_str],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .map_err(|_| DbError::NotFound("no active order on this table".into()))?;
            if let Some(exp) = req.expected_version
                && cur_version != exp
            {
                return Err(DbError::Conflict(format!(
                    "order version mismatch: expected {exp}, found {cur_version}"
                )));
            }
            let (resolved_customer_id, customer_created) =
                crate::routes::customers::resolve_or_upsert_customer(
                    conn,
                    None,
                    req.guest_phone.as_deref(),
                    req.guest_name.as_deref(),
                    None,
                    &now_iso,
                )?;
            conn.execute(
                "UPDATE orders SET pax = ?2, guest_name = ?3, guest_phone = ?4, customer_id = ?5, notes = ?6, version = version + 1 WHERE id = ?1",
                rusqlite::params![
                    order_id,
                    req.pax.max(1),
                    req.guest_name.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                    req.guest_phone.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                    resolved_customer_id,
                    req.notes.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                ],
            )?;
            Ok((order_id, customer_created))
        })
        .await?;

    let topics: &[&str] = if customer_created {
        &["tables", "orders", "customers"]
    } else {
        &["tables", "orders"]
    };
    state.emit_topics(
        topics,
        "PARTY_UPDATED",
        Uuid::parse_str(&order_id).ok(),
        Some(id),
        serde_json::json!({}),
    );
    Ok(Json(serde_json::json!({ "updated": true, "order_id": order_id })))
}
