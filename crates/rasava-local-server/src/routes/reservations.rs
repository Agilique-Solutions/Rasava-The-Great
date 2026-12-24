use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use axum::Json;
use rasava_core::dto::{
    CreateReservationRequest, CreateWaitlistRequest, ReservationAvailabilityResponse,
    ReservationDto, UpdateReservationStatusRequest, WaitlistEntryDto,
};
use rasava_core::new_uuid_v7;
use rasava_core::permissions::Permission;
use serde::Deserialize;
use uuid::Uuid;

use crate::auth::load_auth_session;
use crate::db::{load_outlet_settings, DbError};
use crate::routes::tables::seat_table_order_tx;
use crate::routes::{compute_business_date, AppState};

#[derive(Debug, Deserialize)]
pub struct SeatWaitlistRequest {
    pub table_id: Uuid,
}

#[derive(Debug, Deserialize)]
pub struct AvailabilityQuery {
    pub party_size: Option<i64>,
    pub reserved_for: Option<String>,
}

pub async fn check_availability(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<AvailabilityQuery>,
) -> Result<Json<ReservationAvailabilityResponse>, DbError> {
    let secret = state.jwt_secret.clone();
    let party_size = query.party_size.unwrap_or(2).max(1);
    let slot_prefix = query
        .reserved_for
        .as_deref()
        .map(str::trim)
        .filter(|s| s.len() >= 13)
        .map(|s| s[..13].to_string());

    let resp = state
        .db
        .read(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::ReservationsManage)?;
            let mut stmt = conn.prepare(
                "SELECT id, table_code, capacity FROM dining_tables
                 WHERE capacity >= ?1 AND status = 'VACANT' AND merged_into_id IS NULL
                 ORDER BY capacity ASC, table_code ASC",
            )?;
            let candidates = stmt
                .query_map(rusqlite::params![party_size], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?,
                    ))
                })?
                .collect::<Result<Vec<_>, _>>()?;

            let mut available_ids = Vec::new();
            let mut available_codes = Vec::new();
            for (tid, code, _) in candidates {
                let conflicted: i64 = if let Some(ref prefix) = slot_prefix {
                    conn.query_row(
                        "SELECT COUNT(*) FROM reservations
                         WHERE table_id = ?1 AND status = 'CONFIRMED' AND substr(reserved_for, 1, 13) = ?2",
                        rusqlite::params![tid, prefix],
                        |r| r.get(0),
                    )?
                } else {
                    0
                };
                if conflicted == 0 {
                    available_ids.push(tid);
                    available_codes.push(code);
                }
            }
            let suggested_table_id = available_ids.first().cloned();
            Ok(ReservationAvailabilityResponse {
                available_table_ids: available_ids,
                available_table_codes: available_codes,
                suggested_table_id,
            })
        })
        .await?;
    Ok(Json(resp))
}

pub async fn list_reservations(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<ReservationDto>>, DbError> {
    let secret = state.jwt_secret.clone();
    let list = state
        .db
        .read(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::ReservationsManage)?;
            let mut stmt = conn.prepare(
                "SELECT r.id, r.guest_name, r.guest_phone, r.party_size, r.reserved_for,
                        r.grace_extended_min, r.table_id, t.table_code, r.status, r.notes, r.created_at
                 FROM reservations r
                 LEFT JOIN dining_tables t ON t.id = r.table_id
                 ORDER BY r.reserved_for ASC",
            )?;
            let rows = stmt
                .query_map([], |r| {
                    Ok(ReservationDto {
                        id: r.get(0)?,
                        guest_name: r.get(1)?,
                        guest_phone: r.get(2)?,
                        party_size: r.get(3)?,
                        reserved_for: r.get(4)?,
                        grace_extended_min: r.get(5)?,
                        table_id: r.get(6)?,
                        table_code: r.get(7)?,
                        status: r.get(8)?,
                        notes: r.get(9)?,
                        created_at: r.get(10)?,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(rows)
        })
        .await?;
    Ok(Json(list))
}

pub async fn create_reservation(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<CreateReservationRequest>,
) -> Result<Json<ReservationDto>, DbError> {
    if req.guest_name.trim().is_empty() || req.guest_phone.trim().is_empty() {
        return Err(DbError::BadRequest(
            "guest_name and guest_phone are required".into(),
        ));
    }
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let (dto, customer_created) = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::ReservationsManage)?;
            let id = new_uuid_v7().to_string();
            let table_id_str = req.table_id.map(|t| t.to_string());
            if let Some(tid) = &table_id_str {
                let (cap, merged): (i64, Option<String>) = conn
                    .query_row(
                        "SELECT capacity, merged_into_id FROM dining_tables WHERE id = ?1",
                        rusqlite::params![tid],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .map_err(|_| DbError::BadRequest("assigned table_id not found".into()))?;
                if merged.is_some() {
                    return Err(DbError::BadRequest(
                        "cannot assign reservation to a merged child table".into(),
                    ));
                }
                if cap < req.party_size.max(1) {
                    return Err(DbError::BadRequest(
                        "party_size exceeds assigned table capacity".into(),
                    ));
                }
            }
            conn.execute(
                "INSERT INTO reservations (id, guest_name, guest_phone, party_size, reserved_for, grace_extended_min, table_id, status, notes, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, 'CONFIRMED', ?7, ?8, ?8)",
                rusqlite::params![
                    id,
                    req.guest_name.trim(),
                    req.guest_phone.trim(),
                    req.party_size.max(1),
                    req.reserved_for,
                    table_id_str,
                    req.notes,
                    now
                ],
            )?;
            let (_, customer_created) = crate::routes::customers::resolve_or_upsert_customer(
                conn,
                None,
                Some(req.guest_phone.trim()),
                Some(req.guest_name.trim()),
                None,
                &now,
            )?;
            let table_code: Option<String> = match &table_id_str {
                Some(tid) => conn
                    .query_row(
                        "SELECT table_code FROM dining_tables WHERE id = ?1",
                        rusqlite::params![tid],
                        |r| r.get(0),
                    )
                    .ok(),
                None => None,
            };
            Ok((
                ReservationDto {
                    id,
                    guest_name: req.guest_name.trim().to_string(),
                    guest_phone: req.guest_phone.trim().to_string(),
                    party_size: req.party_size.max(1),
                    reserved_for: req.reserved_for,
                    grace_extended_min: 0,
                    table_id: table_id_str,
                    table_code,
                    status: "CONFIRMED".into(),
                    notes: req.notes,
                    created_at: now,
                },
                customer_created,
            ))
        })
        .await?;
    let topics: &[&str] = if customer_created {
        &["reservations", "customers"]
    } else {
        &["reservations"]
    };
    state.emit_topics(topics, "RESERVATION_CREATED", None, None, serde_json::json!({}));
    Ok(Json(dto))
}

pub async fn update_reservation_status(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<UpdateReservationStatusRequest>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    let utc_now = state.adjusted_utc_now();
    let now_iso = utc_now.to_rfc3339();
    let status_upper = req.status.trim().to_uppercase();
    if !matches!(
        status_upper.as_str(),
        "CONFIRMED" | "SEATED" | "CANCELLED" | "NO_SHOW"
    ) {
        return Err(DbError::BadRequest(format!(
            "invalid reservation status '{status_upper}'"
        )));
    }
    let result = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::ReservationsManage)?;
            let outlet = load_outlet_settings(conn)?;
            let bdate = compute_business_date(&outlet, utc_now);
            let tx = conn.transaction()?;

            let (guest_name, guest_phone, party_size, existing_table_id, notes, cur_status): (
                String,
                String,
                i64,
                Option<String>,
                Option<String>,
                String,
            ) = tx
                .query_row(
                    "SELECT guest_name, guest_phone, party_size, table_id, notes, status FROM reservations WHERE id = ?1",
                    rusqlite::params![id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
                )
                .map_err(|_| DbError::NotFound("reservation not found".into()))?;

            if status_upper == "SEATED" && cur_status != "CONFIRMED" {
                return Err(DbError::BadRequest(format!(
                    "cannot seat reservation in status '{cur_status}'"
                )));
            }

            let target_table_id = req.table_id.map(|t| t.to_string()).or(existing_table_id);

            let mut seated_order_id: Option<String> = None;
            let mut customer_created = false;
            if status_upper == "SEATED" {
                session.require(Permission::PosOrder)?;
                let tid = target_table_id.clone().ok_or_else(|| {
                    DbError::BadRequest("table_id is required when seating a reservation".into())
                })?;
                let (oid, _, created) = seat_table_order_tx(
                    &tx,
                    &outlet,
                    &session.staff,
                    &tid,
                    party_size,
                    Some(&guest_name),
                    Some(&guest_phone),
                    None,
                    notes.as_deref(),
                    None,
                    &bdate,
                    &now_iso,
                )?;
                seated_order_id = Some(oid);
                customer_created = created;
            }

            if let Some(extra_grace) = req.extend_grace_min {
                tx.execute(
                    "UPDATE reservations SET grace_extended_min = grace_extended_min + ?2 WHERE id = ?1",
                    rusqlite::params![id, extra_grace.max(0)],
                )?;
            }

            tx.execute(
                "UPDATE reservations SET status = ?2, table_id = COALESCE(?3, table_id), updated_at = ?4 WHERE id = ?1",
                rusqlite::params![id, status_upper, target_table_id, now_iso],
            )?;
            tx.commit()?;
            Ok((
                serde_json::json!({ "status": status_upper, "order_id": seated_order_id }),
                customer_created,
            ))
        })
        .await?;
    let (result, customer_created) = result;
    let topics: &[&str] = if customer_created {
        &["reservations", "tables", "orders", "customers"]
    } else {
        &["reservations", "tables", "orders"]
    };
    state.emit_topics(
        topics,
        "RESERVATION_UPDATED",
        None,
        None,
        serde_json::json!({}),
    );
    Ok(Json(result))
}

pub async fn list_waitlist(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<WaitlistEntryDto>>, DbError> {
    let secret = state.jwt_secret.clone();
    let list = state
        .db
        .read(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::ReservationsManage)?;
            let mut stmt = conn.prepare(
                "SELECT id, guest_name, guest_phone, party_size, quoted_wait_min, status, notes, created_at
                 FROM waitlist_entries ORDER BY created_at ASC",
            )?;
            let rows = stmt
                .query_map([], |r| {
                    Ok(WaitlistEntryDto {
                        id: r.get(0)?,
                        guest_name: r.get(1)?,
                        guest_phone: r.get(2)?,
                        party_size: r.get(3)?,
                        quoted_wait_min: r.get(4)?,
                        status: r.get(5)?,
                        notes: r.get(6)?,
                        created_at: r.get(7)?,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(rows)
        })
        .await?;
    Ok(Json(list))
}

pub async fn create_waitlist(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<CreateWaitlistRequest>,
) -> Result<Json<WaitlistEntryDto>, DbError> {
    if req.guest_name.trim().is_empty() || req.guest_phone.trim().is_empty() {
        return Err(DbError::BadRequest(
            "guest_name and guest_phone are required".into(),
        ));
    }
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let (dto, customer_created) = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::ReservationsManage)?;
            let id = new_uuid_v7().to_string();
            conn.execute(
                "INSERT INTO waitlist_entries (id, guest_name, guest_phone, party_size, quoted_wait_min, status, notes, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, 'WAITING', ?6, ?7, ?7)",
                rusqlite::params![
                    id,
                    req.guest_name.trim(),
                    req.guest_phone.trim(),
                    req.party_size.max(1),
                    req.quoted_wait_min.max(0),
                    req.notes,
                    now
                ],
            )?;
            let (_, customer_created) = crate::routes::customers::resolve_or_upsert_customer(
                conn,
                None,
                Some(req.guest_phone.trim()),
                Some(req.guest_name.trim()),
                None,
                &now,
            )?;
            Ok((
                WaitlistEntryDto {
                    id,
                    guest_name: req.guest_name.trim().to_string(),
                    guest_phone: req.guest_phone.trim().to_string(),
                    party_size: req.party_size.max(1),
                    quoted_wait_min: req.quoted_wait_min.max(0),
                    status: "WAITING".into(),
                    notes: req.notes,
                    created_at: now,
                },
                customer_created,
            ))
        })
        .await?;
    let topics: &[&str] = if customer_created {
        &["reservations", "customers"]
    } else {
        &["reservations"]
    };
    state.emit_topics(topics, "WAITLIST_CREATED", None, None, serde_json::json!({}));
    Ok(Json(dto))
}

pub async fn seat_waitlist(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<SeatWaitlistRequest>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    let utc_now = state.adjusted_utc_now();
    let now_iso = utc_now.to_rfc3339();
    let tid = req.table_id.to_string();
    let (order_id, customer_created) = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::ReservationsManage)?;
            session.require(Permission::PosOrder)?;
            let outlet = load_outlet_settings(conn)?;
            let bdate = compute_business_date(&outlet, utc_now);
            let tx = conn.transaction()?;

            let (guest_name, guest_phone, party_size, notes, wl_status): (
                String,
                String,
                i64,
                Option<String>,
                String,
            ) = tx
                .query_row(
                    "SELECT guest_name, guest_phone, party_size, notes, status FROM waitlist_entries WHERE id = ?1",
                    rusqlite::params![id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )
                .map_err(|_| DbError::NotFound("waitlist entry not found".into()))?;
            if wl_status != "WAITING" {
                return Err(DbError::BadRequest(format!(
                    "cannot seat waitlist entry in status '{wl_status}'"
                )));
            }

            let (order_id, _, customer_created) = seat_table_order_tx(
                &tx,
                &outlet,
                &session.staff,
                &tid,
                party_size,
                Some(&guest_name),
                Some(&guest_phone),
                None,
                notes.as_deref(),
                None,
                &bdate,
                &now_iso,
            )?;
            tx.execute(
                "UPDATE waitlist_entries SET status = 'SEATED', updated_at = ?2 WHERE id = ?1",
                rusqlite::params![id, now_iso],
            )?;
            tx.commit()?;
            Ok((order_id, customer_created))
        })
        .await?;
    let topics: &[&str] = if customer_created {
        &["reservations", "tables", "orders", "customers"]
    } else {
        &["reservations", "tables", "orders"]
    };
    state.emit_topics(
        topics,
        "WAITLIST_SEATED",
        Uuid::parse_str(&order_id).ok(),
        Some(req.table_id),
        serde_json::json!({}),
    );
    Ok(Json(serde_json::json!({ "order_id": order_id })))
}

pub async fn delete_waitlist(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::ReservationsManage)?;
            let affected = conn.execute("DELETE FROM waitlist_entries WHERE id = ?1", rusqlite::params![id])?;
            if affected == 0 {
                return Err(DbError::NotFound("waitlist entry not found".into()));
            }
            Ok(())
        })
        .await?;
    state.emit_topics(&["reservations"], "WAITLIST_REMOVED", None, None, serde_json::json!({}));
    Ok(Json(serde_json::json!({ "deleted": true })))
}
