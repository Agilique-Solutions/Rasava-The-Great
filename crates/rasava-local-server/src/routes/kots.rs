use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use axum::Json;
use rasava_core::dto::{KdsTicketItemView, KdsTicketView, SelectedModifierSnap};
use rasava_core::permissions::Permission;
use rusqlite::Connection;
use serde::Deserialize;

use crate::auth::load_auth_session;
use crate::db::DbError;
use crate::routes::AppState;

pub fn fetch_kots_for_query(
    conn: &Connection,
    order_filter: Option<&str>,
    active_only: bool,
) -> Result<Vec<KdsTicketView>, DbError> {
    fetch_kots_filtered(conn, order_filter, if active_only { Some("ACTIVE") } else { None })
}

fn fetch_kots_filtered(
    conn: &Connection,
    order_filter: Option<&str>,
    status_filter: Option<&str>,
) -> Result<Vec<KdsTicketView>, DbError> {
    let mut sql = String::from(
        "SELECT k.id, k.order_id, o.order_number, t.table_code, k.kot_number,
                k.station, k.kot_type, k.kds_status, k.fired_at
         FROM kots k
         JOIN orders o ON o.id = k.order_id
         LEFT JOIN dining_tables t ON t.id = o.table_id
         WHERE 1=1",
    );
    if order_filter.is_some() {
        sql.push_str(" AND k.order_id = ?1");
    } else {
        match status_filter {
            Some("ACTIVE") => sql.push_str(" AND k.kds_status IN ('PENDING', 'READY')"),
            Some("PENDING") => sql.push_str(" AND k.kds_status = 'PENDING'"),
            Some("READY") => sql.push_str(" AND k.kds_status = 'READY'"),
            Some("SERVED") => sql.push_str(" AND k.kds_status = 'SERVED'"),
            _ => {}
        }
    }
    sql.push_str(" ORDER BY k.fired_at ASC");

    let mut stmt = conn.prepare(&sql)?;
    let kots = if let Some(oid) = order_filter {
        stmt.query_map(rusqlite::params![oid], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
                r.get::<_, String>(8)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?
    } else {
        stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
                r.get::<_, String>(8)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?
    };

    let mut item_stmt = conn.prepare(
        "SELECT ki.order_item_id, oi.name_snap, ki.qty_delta_th, oi.modifiers_json, ki.note
         FROM kot_items ki
         JOIN order_items oi ON oi.id = ki.order_item_id
         WHERE ki.kot_id = ?1",
    )?;

    let mut out = Vec::with_capacity(kots.len());
    for (
        kot_id,
        order_id,
        order_number,
        table_code,
        kot_number,
        station,
        kot_type,
        kds_status,
        fired_at,
    ) in kots
    {
        let items = item_stmt
            .query_map(rusqlite::params![kot_id], |r| {
                let mods_json: String = r.get(3)?;
                let selected_modifiers: Vec<SelectedModifierSnap> =
                    serde_json::from_str(&mods_json).unwrap_or_default();
                Ok(KdsTicketItemView {
                    order_item_id: r.get(0)?,
                    name: r.get(1)?,
                    qty_delta_th: r.get(2)?,
                    selected_modifiers,
                    note: r.get(4)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        out.push(KdsTicketView {
            kot_id,
            order_id,
            order_number,
            table_code,
            kot_number,
            station,
            kot_type,
            kds_status,
            fired_at,
            items,
        });
    }
    Ok(out)
}

#[derive(Debug, Deserialize, Default)]
pub struct ListKotsQuery {
    pub status: Option<String>,
}

pub async fn list_kots(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<ListKotsQuery>,
) -> Result<Json<Vec<KdsTicketView>>, DbError> {
    let secret = state.jwt_secret.clone();
    let status_mode = match query
        .status
        .as_deref()
        .map(str::trim)
        .map(str::to_ascii_uppercase)
        .as_deref()
    {
        Some("ALL") => None,
        Some("PENDING") => Some("PENDING"),
        Some("READY") => Some("READY"),
        Some("SERVED") => Some("SERVED"),
        _ => Some("ACTIVE"),
    };
    let list = state
        .db
        .read(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::KdsManage)?;
            fetch_kots_filtered(conn, None, status_mode)
        })
        .await?;
    Ok(Json(list))
}

pub async fn bump_kot(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(kot_id): Path<String>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let kot_id_for_emit = kot_id.clone();
    let (next_status, order_id) = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::KdsManage)?;
            let tx = conn.transaction()?;

            let (current, order_id, order_status): (String, String, String) = tx
                .query_row(
                    "SELECT k.kds_status, k.order_id, o.status
                     FROM kots k
                     JOIN orders o ON o.id = k.order_id
                     WHERE k.id = ?1",
                    rusqlite::params![kot_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .map_err(|_| DbError::NotFound("kot not found".into()))?;
            if matches!(order_status.as_str(), "CLOSED" | "CANCELLED") {
                return Err(DbError::BadRequest(format!(
                    "cannot revert KOT on {order_status} order"
                )));
            }

            let next = match current.as_str() {
                "PENDING" => "READY",
                "READY" => "SERVED",
                _ => "SERVED",
            };
            tx.execute(
                "UPDATE kots SET kds_status = ?2 WHERE id = ?1",
                rusqlite::params![kot_id, next],
            )?;

            if next == "SERVED" {
                let remaining_pending: i64 = tx.query_row(
                    "SELECT COUNT(*) FROM kots WHERE order_id = ?1 AND kds_status IN ('PENDING', 'READY')",
                    rusqlite::params![order_id],
                    |r| r.get(0),
                )?;
                if remaining_pending == 0 {
                    tx.execute(
                        "UPDATE dining_tables SET status = 'SERVED', version = version + 1, updated_at = ?2
                         WHERE id = (SELECT table_id FROM orders WHERE id = ?1)
                           AND status = 'IN_KITCHEN'",
                        rusqlite::params![order_id, now],
                    )?;
                }
            }
            tx.commit()?;
            Ok((next.to_string(), order_id))
        })
        .await?;

    state.emit_topics(
        &["kots", "tables", "orders"],
        "KOT_BUMPED",
        uuid::Uuid::parse_str(&order_id).ok(),
        None,
        serde_json::json!({ "kot_id": kot_id_for_emit, "kds_status": next_status }),
    );
    Ok(Json(serde_json::json!({ "kds_status": next_status })))
}

pub async fn revert_kot(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(kot_id): Path<String>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let kot_id_for_emit = kot_id.clone();
    let (prev_status, order_id) = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::KdsManage)?;
            let tx = conn.transaction()?;

            let (current, order_id, order_status): (String, String, String) = tx
                .query_row(
                    "SELECT k.kds_status, k.order_id, o.status
                     FROM kots k
                     JOIN orders o ON o.id = k.order_id
                     WHERE k.id = ?1",
                    rusqlite::params![kot_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .map_err(|_| DbError::NotFound("kot not found".into()))?;
            if matches!(order_status.as_str(), "CLOSED" | "CANCELLED") {
                return Err(DbError::BadRequest(format!(
                    "cannot revert KOT on {order_status} order"
                )));
            }

            let prev = match current.as_str() {
                "SERVED" => "READY",
                "READY" => "PENDING",
                _ => "PENDING",
            };
            tx.execute(
                "UPDATE kots SET kds_status = ?2 WHERE id = ?1",
                rusqlite::params![kot_id, prev],
            )?;
            tx.execute(
                "UPDATE dining_tables SET status = 'IN_KITCHEN', version = version + 1, updated_at = ?2
                 WHERE id = (SELECT table_id FROM orders WHERE id = ?1) AND status = 'SERVED'",
                rusqlite::params![order_id, now],
            )?;
            tx.commit()?;
            Ok((prev.to_string(), order_id))
        })
        .await?;

    state.emit_topics(
        &["kots", "tables", "orders"],
        "KOT_REVERTED",
        uuid::Uuid::parse_str(&order_id).ok(),
        None,
        serde_json::json!({ "kot_id": kot_id_for_emit, "kds_status": prev_status }),
    );
    Ok(Json(serde_json::json!({ "kds_status": prev_status })))
}
