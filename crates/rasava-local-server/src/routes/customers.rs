use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::Json;
use rasava_core::dto::{
    CustomerAddressDto, CustomerDto, CustomerLedgerEntryDto, SettleCreditRequest,
    UpsertCustomerAddressRequest, UpsertCustomerRequest,
};
use rasava_core::new_uuid_v7;
use rasava_core::permissions::Permission;
use rusqlite::{Connection, OptionalExtension};
use uuid::Uuid;

use crate::auth::load_auth_session;
use crate::db::DbError;
use crate::routes::{queue_outbox, AppState};

fn phone_digits(raw: &str) -> String {
    raw.chars().filter(|c| c.is_ascii_digit()).collect()
}

fn phones_match(a: &str, b: &str) -> bool {
    let da = phone_digits(a);
    let db = phone_digits(b);
    if da.len() < 7 || db.len() < 7 {
        return false;
    }
    if da == db {
        return true;
    }
    da.len() >= 10 && db.len() >= 10 && da[da.len() - 10..] == db[db.len() - 10..]
}

/// Resolves an existing customer by explicit ID or normalized phone, or inserts a new
/// customer record when a valid phone (>= 7 digits) and non-empty name are provided.
/// Returns `(customer_id, created)`.
pub fn resolve_or_upsert_customer(
    conn: &Connection,
    explicit_id: Option<Uuid>,
    guest_phone: Option<&str>,
    guest_name: Option<&str>,
    delivery_address: Option<&str>,
    now_iso: &str,
) -> Result<(Option<String>, bool), DbError> {
    if let Some(uid) = explicit_id {
        return Ok((Some(uid.to_string()), false));
    }
    let Some(phone) = guest_phone.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok((None, false));
    };
    if phone_digits(phone).len() < 7 {
        return Ok((None, false));
    }

    // ponytail: scans non-null phones; add normalized phone column + index past ~10k customers
    {
        let mut stmt = conn.prepare(
            "SELECT id, phone_e164 FROM customers WHERE phone_e164 IS NOT NULL",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let cid: String = row.get(0)?;
            let existing_phone: String = row.get(1)?;
            if existing_phone.trim() == phone || phones_match(&existing_phone, phone) {
                return Ok((Some(cid), false));
            }
        }
    }

    let Some(name) = guest_name.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok((None, false));
    };
    let new_id = new_uuid_v7().to_string();
    conn.execute(
        "INSERT INTO customers (id, phone_e164, display_name, credit_limit_minor, credit_balance_minor, is_credit_allowed, is_blocked, updated_at)
         VALUES (?1, ?2, ?3, 0, 0, 1, 0, ?4)",
        rusqlite::params![new_id, phone, name, now_iso],
    )?;
    if let Some(addr) = delivery_address.map(str::trim).filter(|s| !s.is_empty()) {
        conn.execute(
            "INSERT INTO customer_addresses (id, customer_id, label, address_line, is_default, updated_at)
             VALUES (?1, ?2, 'Default', ?3, 1, ?4)",
            rusqlite::params![new_uuid_v7().to_string(), new_id, addr, now_iso],
        )?;
    }
    let out = load_customer_by_id(conn, &new_id)?;
    queue_outbox(conn, "CUSTOMER_UPSERT", serde_json::to_value(&out)?, now_iso)?;
    Ok((Some(new_id), true))
}

fn load_customer_addresses(
    conn: &Connection,
    customer_id: &str,
) -> Result<Vec<CustomerAddressDto>, DbError> {
    let mut stmt = conn.prepare(
        "SELECT id, label, address_line, is_default
         FROM customer_addresses
         WHERE customer_id = ?1
         ORDER BY is_default DESC, label ASC",
    )?;
    let rows = stmt
        .query_map(rusqlite::params![customer_id], |r| {
            Ok(CustomerAddressDto {
                id: r.get(0)?,
                label: r.get(1)?,
                address_line: r.get(2)?,
                is_default: r.get::<_, i64>(3)? != 0,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

fn load_customer_by_id(conn: &Connection, id: &str) -> Result<CustomerDto, DbError> {
    let mut base = conn
        .query_row(
            "SELECT id, phone_e164, display_name, email, credit_limit_minor,
                    credit_balance_minor, is_credit_allowed, is_blocked, notes, updated_at
             FROM customers WHERE id = ?1",
            rusqlite::params![id],
            |r| {
                Ok(CustomerDto {
                    id: r.get(0)?,
                    phone_e164: r.get(1)?,
                    display_name: r.get(2)?,
                    email: r.get(3)?,
                    addresses: Vec::new(),
                    credit_limit_minor: r.get(4)?,
                    credit_balance_minor: r.get(5)?,
                    is_credit_allowed: r.get::<_, i64>(6)? != 0,
                    is_blocked: r.get::<_, i64>(7)? != 0,
                    notes: r.get(8)?,
                    updated_at: r.get(9)?,
                })
            },
        )
        .map_err(|_| DbError::NotFound("customer not found".into()))?;
    base.addresses = load_customer_addresses(conn, &base.id)?;
    Ok(base)
}

pub async fn list_customers(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<CustomerDto>>, DbError> {
    let secret = state.jwt_secret.clone();
    let list = state
        .db
        .read(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::CustomersManage)?;
            let mut stmt = conn.prepare(
                "SELECT id FROM customers ORDER BY display_name ASC",
            )?;
            let ids = stmt
                .query_map([], |r| r.get::<_, String>(0))?
                .collect::<Result<Vec<_>, _>>()?;
            let mut out = Vec::with_capacity(ids.len());
            for cid in ids {
                out.push(load_customer_by_id(conn, &cid)?);
            }
            Ok(out)
        })
        .await?;
    Ok(Json(list))
}

pub async fn get_customer(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<CustomerDto>, DbError> {
    let secret = state.jwt_secret.clone();
    let customer = state
        .db
        .read(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::CustomersManage)?;
            load_customer_by_id(conn, &id)
        })
        .await?;
    Ok(Json(customer))
}

pub async fn create_customer(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<UpsertCustomerRequest>,
) -> Result<Json<CustomerDto>, DbError> {
    if req.display_name.trim().is_empty() {
        return Err(DbError::BadRequest("display_name is required".into()));
    }
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let dto = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::CustomersManage)?;
            let tx = conn.transaction()?;
            let id = new_uuid_v7().to_string();
            let phone = req
                .phone_e164
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            tx.execute(
                "INSERT INTO customers (id, phone_e164, display_name, email, credit_limit_minor, credit_balance_minor, is_credit_allowed, is_blocked, notes, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, ?7, ?8, ?9)",
                rusqlite::params![
                    id,
                    phone,
                    req.display_name.trim(),
                    req.email.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                    req.credit_limit_minor.max(0),
                    if req.is_credit_allowed { 1 } else { 0 },
                    if req.is_blocked { 1 } else { 0 },
                    req.notes,
                    now
                ],
            )?;
            for addr in &req.addresses {
                tx.execute(
                    "INSERT INTO customer_addresses (id, customer_id, label, address_line, is_default, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    rusqlite::params![
                        new_uuid_v7().to_string(),
                        id,
                        addr.label.trim(),
                        addr.address_line.trim(),
                        if addr.is_default { 1 } else { 0 },
                        now
                    ],
                )?;
            }
            let out = load_customer_by_id(&tx, &id)?;
            queue_outbox(&tx, "CUSTOMER_UPSERT", serde_json::to_value(&out)?, &now)?;
            tx.commit()?;
            Ok(out)
        })
        .await?;
    state.emit_topics(&["customers"], "CUSTOMER_CREATED", None, None, serde_json::json!({}));
    Ok(Json(dto))
}

pub async fn update_customer(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<UpsertCustomerRequest>,
) -> Result<Json<CustomerDto>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let dto = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::CustomersManage)?;
            let tx = conn.transaction()?;
            let phone = req
                .phone_e164
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let affected = tx.execute(
                "UPDATE customers
                 SET phone_e164 = ?2, display_name = ?3, email = ?4, credit_limit_minor = ?5,
                     is_credit_allowed = ?6, is_blocked = ?7, notes = ?8, updated_at = ?9
                 WHERE id = ?1",
                rusqlite::params![
                    id,
                    phone,
                    req.display_name.trim(),
                    req.email.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                    req.credit_limit_minor.max(0),
                    if req.is_credit_allowed { 1 } else { 0 },
                    if req.is_blocked { 1 } else { 0 },
                    req.notes,
                    now
                ],
            )?;
            if affected == 0 {
                return Err(DbError::NotFound("customer not found".into()));
            }
            if !req.addresses.is_empty() {
                tx.execute(
                    "DELETE FROM customer_addresses WHERE customer_id = ?1",
                    rusqlite::params![id],
                )?;
                for addr in &req.addresses {
                    tx.execute(
                        "INSERT INTO customer_addresses (id, customer_id, label, address_line, is_default, updated_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                        rusqlite::params![
                            new_uuid_v7().to_string(),
                            id,
                            addr.label.trim(),
                            addr.address_line.trim(),
                            if addr.is_default { 1 } else { 0 },
                            now
                        ],
                    )?;
                }
            }
            let updated = load_customer_by_id(&tx, &id)?;
            queue_outbox(&tx, "CUSTOMER_UPSERT", serde_json::to_value(&updated)?, &now)?;
            tx.commit()?;
            Ok(updated)
        })
        .await?;
    state.emit_topics(&["customers"], "CUSTOMER_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(dto))
}

pub async fn add_address(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<UpsertCustomerAddressRequest>,
) -> Result<Json<CustomerAddressDto>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let dto = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::CustomersManage)?;
            let exists: Option<String> = conn
                .query_row(
                    "SELECT id FROM customers WHERE id = ?1",
                    rusqlite::params![id],
                    |r| r.get(0),
                )
                .optional()?;
            if exists.is_none() {
                return Err(DbError::NotFound("customer not found".into()));
            }
            if req.is_default {
                conn.execute(
                    "UPDATE customer_addresses SET is_default = 0 WHERE customer_id = ?1",
                    rusqlite::params![id],
                )?;
            }
            let addr_id = new_uuid_v7().to_string();
            conn.execute(
                "INSERT INTO customer_addresses (id, customer_id, label, address_line, is_default, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                rusqlite::params![
                    addr_id,
                    id,
                    req.label.trim(),
                    req.address_line.trim(),
                    if req.is_default { 1 } else { 0 },
                    now
                ],
            )?;
            Ok(CustomerAddressDto {
                id: addr_id,
                label: req.label.trim().to_string(),
                address_line: req.address_line.trim().to_string(),
                is_default: req.is_default,
            })
        })
        .await?;
    state.emit_topics(&["customers"], "CUSTOMER_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(dto))
}

pub async fn delete_address(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, addr_id)): Path<(String, String)>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::CustomersManage)?;
            let affected = conn.execute(
                "DELETE FROM customer_addresses WHERE id = ?1 AND customer_id = ?2",
                rusqlite::params![addr_id, id],
            )?;
            if affected == 0 {
                return Err(DbError::NotFound("customer address not found".into()));
            }
            Ok(())
        })
        .await?;
    state.emit_topics(&["customers"], "CUSTOMER_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(serde_json::json!({ "deleted": true })))
}

pub async fn list_ledger(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<Vec<CustomerLedgerEntryDto>>, DbError> {
    let secret = state.jwt_secret.clone();
    let entries = state
        .db
        .read(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::CustomersManage)?;
            let mut stmt = conn.prepare(
                "SELECT id, customer_id, entry_type, amount_minor, tender_type, reference_id, note, created_at
                 FROM customer_ledger
                 WHERE customer_id = ?1
                 ORDER BY created_at DESC LIMIT 100",
            )?;
            let rows = stmt
                .query_map(rusqlite::params![id], |r| {
                    Ok(CustomerLedgerEntryDto {
                        id: r.get(0)?,
                        customer_id: r.get(1)?,
                        entry_type: r.get(2)?,
                        amount_minor: r.get(3)?,
                        tender_type: r.get(4)?,
                        reference_id: r.get(5)?,
                        note: r.get(6)?,
                        created_at: r.get(7)?,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(rows)
        })
        .await?;
    Ok(Json(entries))
}

pub async fn settle_credit(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<SettleCreditRequest>,
) -> Result<Json<CustomerDto>, DbError> {
    if req.amount_minor <= 0 {
        return Err(DbError::BadRequest("amount_minor must be > 0".into()));
    }
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let tender = req.tender_type.trim().to_uppercase();
    let customer = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::CustomersManage)?;
            session.require(Permission::PosSettle)?;
            let tx = conn.transaction()?;

            let pm_active: Option<(bool, bool)> = tx
                .query_row(
                    "SELECT is_active, is_credit FROM payment_methods WHERE code = ?1",
                    rusqlite::params![tender],
                    |r| Ok((r.get::<_, i64>(0)? != 0, r.get::<_, i64>(1)? != 0)),
                )
                .optional()?;
            let Some((is_active, is_credit)) = pm_active else {
                return Err(DbError::BadRequest(format!(
                    "unknown payment method '{tender}'"
                )));
            };
            if !is_active || is_credit {
                return Err(DbError::BadRequest(
                    "credit settlement requires an active non-credit payment method".into(),
                ));
            }

            let current_balance: i64 = tx
                .query_row(
                    "SELECT credit_balance_minor FROM customers WHERE id = ?1",
                    rusqlite::params![id],
                    |r| r.get(0),
                )
                .map_err(|_| DbError::NotFound("customer not found".into()))?;
            if current_balance <= 0 {
                return Err(DbError::BadRequest(
                    "customer has no outstanding credit balance to settle".into(),
                ));
            }
            if req.amount_minor > current_balance {
                return Err(DbError::BadRequest(format!(
                    "settlement amount ({}) exceeds outstanding credit balance ({})",
                    req.amount_minor, current_balance
                )));
            }

            tx.execute(
                "UPDATE customers
                 SET credit_balance_minor = credit_balance_minor - ?2, updated_at = ?3
                 WHERE id = ?1",
                rusqlite::params![id, req.amount_minor, now],
            )?;
            tx.execute(
                "INSERT INTO customer_ledger (id, customer_id, entry_type, amount_minor, tender_type, note, created_at)
                 VALUES (?1, ?2, 'CREDIT_PAYMENT', ?3, ?4, ?5, ?6)",
                rusqlite::params![
                    new_uuid_v7().to_string(),
                    id,
                    req.amount_minor,
                    tender,
                    req.note,
                    now
                ],
            )?;
            if current_balance == req.amount_minor {
                tx.execute(
                    "UPDATE orders SET credit_due_date = NULL WHERE customer_id = ?1",
                    rusqlite::params![id],
                )?;
            }
            let updated = load_customer_by_id(&tx, &id)?;
            queue_outbox(&tx, "CREDIT_SETTLEMENT", serde_json::to_value(&updated)?, &now)?;
            tx.commit()?;
            Ok(updated)
        })
        .await?;
    state.emit_topics(&["customers"], "CREDIT_SETTLED", None, None, serde_json::json!({}));
    Ok(Json(customer))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(include_str!("../../migrations/001_init.sql"))
            .unwrap();
        conn
    }

    #[test]
    fn resolve_or_upsert_matches_phone_and_creates_once() {
        let conn = test_conn();
        let now = "2026-12-24T12:00:00Z";

        // Too-short phone or missing name creates nothing
        assert_eq!(
            resolve_or_upsert_customer(&conn, None, Some("12345"), Some("Short"), None, now)
                .unwrap(),
            (None, false)
        );
        assert_eq!(
            resolve_or_upsert_customer(&conn, None, Some("9876543210"), Some("  "), None, now)
                .unwrap(),
            (None, false)
        );

        // New valid phone + name creates customer + default address
        let (cid, created) = resolve_or_upsert_customer(
            &conn,
            None,
            Some("+91 98765 43210"),
            Some("Asha Rao"),
            Some("12 MG Road"),
            now,
        )
        .unwrap();
        assert!(created);
        let cid = cid.unwrap();

        // Returning customer entered with bare 10 digits resolves to same ID without overwriting name
        let (cid2, created2) = resolve_or_upsert_customer(
            &conn,
            None,
            Some("9876543210"),
            Some("Asha"),
            None,
            now,
        )
        .unwrap();
        assert!(!created2);
        assert_eq!(cid2.as_deref(), Some(cid.as_str()));

        let loaded = load_customer_by_id(&conn, &cid).unwrap();
        assert_eq!(loaded.display_name, "Asha Rao");
        assert_eq!(loaded.addresses.len(), 1);
        assert_eq!(loaded.addresses[0].address_line, "12 MG Road");
    }
}
