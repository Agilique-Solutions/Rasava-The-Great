use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::Json;
use rasava_core::dto::{
    CreateStaffRequest, PermissionDescriptor, RoleDto, StaffDto, UpdateStaffRequest,
    UpsertRoleRequest,
};
use rasava_core::new_uuid_v7;
use rasava_core::permissions::{
    resolve_effective_permissions, validate_permission_tokens, Permission,
};

use crate::auth::load_auth_session;
use crate::db::{hash_secret, load_staff_with_roles, DbError};
use crate::routes::{queue_outbox, AppState};

pub async fn list_permissions(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<PermissionDescriptor>>, DbError> {
    let secret = state.jwt_secret.clone();
    let list = state
        .db
        .read(move |conn| {
            let _ = load_auth_session(conn, &headers, &secret)?;
            Ok(Permission::ALL
                .iter()
                .map(|p| PermissionDescriptor {
                    code: p.as_str().into(),
                    label: p.label().into(),
                    category: p.category().into(),
                })
                .collect())
        })
        .await?;
    Ok(Json(list))
}

pub async fn list_roles(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<RoleDto>>, DbError> {
    let secret = state.jwt_secret.clone();
    let roles = state
        .db
        .read(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::StaffManage)?;
            let mut stmt = conn.prepare(
                "SELECT id, name, description, is_system, is_super_role, permissions_json,
                        max_discount_pct, max_void_minor, updated_at
                 FROM roles ORDER BY is_system DESC, name ASC",
            )?;
            let rows = stmt
                .query_map([], |r| {
                    let perms_json: String = r.get(5)?;
                    Ok(RoleDto {
                        id: r.get(0)?,
                        name: r.get(1)?,
                        description: r.get(2)?,
                        is_system: r.get::<_, i64>(3)? != 0,
                        is_super_role: r.get::<_, i64>(4)? != 0,
                        permissions: serde_json::from_str(&perms_json).unwrap_or_default(),
                        max_discount_pct: r.get(6)?,
                        max_void_minor: r.get(7)?,
                        updated_at: r.get(8)?,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(rows)
        })
        .await?;
    Ok(Json(roles))
}

pub async fn create_role(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<UpsertRoleRequest>,
) -> Result<Json<RoleDto>, DbError> {
    let name = req.name.trim().to_string();
    if name.is_empty() {
        return Err(DbError::BadRequest("role name is required".into()));
    }
    validate_permission_tokens(&req.permissions).map_err(DbError::BadRequest)?;
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let role = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::StaffManage)?;
            let id = new_uuid_v7().to_string();
            let perms_json = serde_json::to_string(&req.permissions)?;
            conn.execute(
                "INSERT INTO roles (id, name, description, is_system, is_super_role, permissions_json, max_discount_pct, max_void_minor, updated_at)
                 VALUES (?1, ?2, ?3, 0, 0, ?4, ?5, ?6, ?7)",
                rusqlite::params![
                    id,
                    name,
                    req.description.trim(),
                    perms_json,
                    req.max_discount_pct.clamp(0.0, 100.0),
                    req.max_void_minor.max(0),
                    now
                ],
            )?;
            let dto = RoleDto {
                id,
                name,
                description: req.description.trim().to_string(),
                is_system: false,
                is_super_role: false,
                permissions: req.permissions,
                max_discount_pct: req.max_discount_pct.clamp(0.0, 100.0),
                max_void_minor: req.max_void_minor.max(0),
                updated_at: now.clone(),
            };
            queue_outbox(conn, "ROLE_UPSERT", serde_json::to_value(&dto)?, &now)?;
            Ok(dto)
        })
        .await?;
    state.emit_topics(&["settings"], "ROLE_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(role))
}

pub async fn update_role(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<UpsertRoleRequest>,
) -> Result<Json<RoleDto>, DbError> {
    let name = req.name.trim().to_string();
    if name.is_empty() {
        return Err(DbError::BadRequest("role name is required".into()));
    }
    validate_permission_tokens(&req.permissions).map_err(DbError::BadRequest)?;
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let role = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::StaffManage)?;
            let (is_system, is_super): (bool, bool) = conn
                .query_row(
                    "SELECT is_system, is_super_role FROM roles WHERE id = ?1",
                    rusqlite::params![id],
                    |r| Ok((r.get::<_, i64>(0)? != 0, r.get::<_, i64>(1)? != 0)),
                )
                .map_err(|_| DbError::NotFound("role not found".into()))?;
            if is_super {
                return Err(DbError::Forbidden(
                    "protected super role cannot be modified".into(),
                ));
            }
            let perms_json = serde_json::to_string(&req.permissions)?;
            conn.execute(
                "UPDATE roles
                 SET name = ?2, description = ?3, permissions_json = ?4, max_discount_pct = ?5, max_void_minor = ?6, updated_at = ?7
                 WHERE id = ?1",
                rusqlite::params![
                    id,
                    name,
                    req.description.trim(),
                    perms_json,
                    req.max_discount_pct.clamp(0.0, 100.0),
                    req.max_void_minor.max(0),
                    now
                ],
            )?;
            let dto = RoleDto {
                id,
                name,
                description: req.description.trim().to_string(),
                is_system,
                is_super_role: is_super,
                permissions: req.permissions,
                max_discount_pct: req.max_discount_pct.clamp(0.0, 100.0),
                max_void_minor: req.max_void_minor.max(0),
                updated_at: now.clone(),
            };
            queue_outbox(conn, "ROLE_UPSERT", serde_json::to_value(&dto)?, &now)?;
            Ok(dto)
        })
        .await?;
    state.emit_topics(&["settings"], "ROLE_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(role))
}

pub async fn delete_role(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::StaffManage)?;
            let is_system: bool = conn
                .query_row(
                    "SELECT is_system FROM roles WHERE id = ?1",
                    rusqlite::params![id],
                    |r| Ok(r.get::<_, i64>(0)? != 0),
                )
                .map_err(|_| DbError::NotFound("role not found".into()))?;
            if is_system {
                return Err(DbError::Forbidden("system role cannot be deleted".into()));
            }
            let assigned: i64 = conn.query_row(
                "SELECT COUNT(*) FROM staff WHERE role_id = ?1",
                rusqlite::params![id],
                |r| r.get(0),
            )?;
            if assigned > 0 {
                return Err(DbError::BadRequest(
                    "reassign staff members before deleting this role".into(),
                ));
            }
            conn.execute("DELETE FROM roles WHERE id = ?1", rusqlite::params![id])?;
            Ok(())
        })
        .await?;
    state.emit_topics(&["settings"], "ROLE_DELETED", None, None, serde_json::json!({}));
    Ok(Json(serde_json::json!({ "deleted": true })))
}

pub async fn list_staff(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<StaffDto>>, DbError> {
    let secret = state.jwt_secret.clone();
    let list = state
        .db
        .read(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::StaffManage)?;
            let staff = load_staff_with_roles(conn)?;
            Ok(staff
                .into_iter()
                .map(|s| StaffDto {
                    id: s.id.to_string(),
                    username: s.username,
                    name: s.name,
                    role_id: s.role_id,
                    role_name: s.role_name,
                    effective_permissions: resolve_effective_permissions(
                        s.is_super_role,
                        &s.role_permissions,
                        &s.explicit_overrides,
                    ),
                    explicit_overrides: s.explicit_overrides,
                    max_discount_pct: s.max_discount_pct,
                    max_void_minor: s.max_void_minor,
                    has_pin: s.pin_hash.is_some(),
                    is_active: s.is_active,
                    updated_at: s.updated_at,
                })
                .collect())
        })
        .await?;
    Ok(Json(list))
}

pub async fn create_staff(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<CreateStaffRequest>,
) -> Result<Json<StaffDto>, DbError> {
    if req.username.trim().is_empty() || req.name.trim().is_empty() || req.password.is_empty() {
        return Err(DbError::BadRequest(
            "username, name, and password are required".into(),
        ));
    }
    validate_permission_tokens(&req.explicit_overrides).map_err(DbError::BadRequest)?;
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let dto = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::StaffManage)?;

            let id = new_uuid_v7().to_string();
            let pw_hash = hash_secret(&req.password);
            let pin_hash = req
                .pin
                .as_deref()
                .map(str::trim)
                .filter(|p| !p.is_empty())
                .map(hash_secret);
            let overrides_json = serde_json::to_string(&req.explicit_overrides)?;

            conn.execute(
                "INSERT INTO staff (id, username, name, role_id, password_hash, pin_hash, explicit_overrides_json, is_active, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1, ?8)",
                rusqlite::params![
                    id,
                    req.username.trim(),
                    req.name.trim(),
                    req.role_id,
                    pw_hash,
                    pin_hash,
                    overrides_json,
                    now
                ],
            )?;

            let created = load_staff_with_roles(conn)?
                .into_iter()
                .find(|s| s.id.to_string() == id)
                .ok_or_else(|| DbError::NotFound("created staff not found".into()))?;
            let out = StaffDto {
                id: created.id.to_string(),
                username: created.username,
                name: created.name,
                role_id: created.role_id,
                role_name: created.role_name,
                effective_permissions: resolve_effective_permissions(
                    created.is_super_role,
                    &created.role_permissions,
                    &created.explicit_overrides,
                ),
                explicit_overrides: created.explicit_overrides,
                max_discount_pct: created.max_discount_pct,
                max_void_minor: created.max_void_minor,
                has_pin: created.pin_hash.is_some(),
                is_active: created.is_active,
                updated_at: created.updated_at,
            };
            queue_outbox(conn, "STAFF_UPSERT", serde_json::to_value(&out)?, &now)?;
            Ok(out)
        })
        .await?;
    state.emit_topics(&["settings"], "STAFF_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(dto))
}

pub async fn update_staff(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<UpdateStaffRequest>,
) -> Result<Json<StaffDto>, DbError> {
    validate_permission_tokens(&req.explicit_overrides).map_err(DbError::BadRequest)?;
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let dto = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::StaffManage)?;

            let overrides_json = serde_json::to_string(&req.explicit_overrides)?;
            let affected = conn.execute(
                "UPDATE staff
                 SET name = ?2, role_id = ?3, explicit_overrides_json = ?4, is_active = ?5, updated_at = ?6
                 WHERE id = ?1",
                rusqlite::params![
                    id,
                    req.name.trim(),
                    req.role_id,
                    overrides_json,
                    if req.is_active { 1 } else { 0 },
                    now
                ],
            )?;
            if affected == 0 {
                return Err(DbError::NotFound("staff member not found".into()));
            }
            if let Some(pw) = req.password.as_deref().filter(|s| !s.is_empty()) {
                conn.execute(
                    "UPDATE staff SET password_hash = ?2, updated_at = ?3 WHERE id = ?1",
                    rusqlite::params![id, hash_secret(pw), now],
                )?;
            }
            if let Some(pin) = req.pin.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                conn.execute(
                    "UPDATE staff SET pin_hash = ?2, updated_at = ?3 WHERE id = ?1",
                    rusqlite::params![id, hash_secret(pin), now],
                )?;
            }

            if !req.is_active {
                conn.execute("DELETE FROM sessions WHERE user_id = ?1", rusqlite::params![id])?;
            }

            let updated = load_staff_with_roles(conn)?
                .into_iter()
                .find(|s| s.id.to_string() == id)
                .ok_or_else(|| DbError::NotFound("staff member not found".into()))?;
            let out = StaffDto {
                id: updated.id.to_string(),
                username: updated.username,
                name: updated.name,
                role_id: updated.role_id,
                role_name: updated.role_name,
                effective_permissions: resolve_effective_permissions(
                    updated.is_super_role,
                    &updated.role_permissions,
                    &updated.explicit_overrides,
                ),
                explicit_overrides: updated.explicit_overrides,
                max_discount_pct: updated.max_discount_pct,
                max_void_minor: updated.max_void_minor,
                has_pin: updated.pin_hash.is_some(),
                is_active: updated.is_active,
                updated_at: updated.updated_at,
            };
            queue_outbox(conn, "STAFF_UPSERT", serde_json::to_value(&out)?, &now)?;
            Ok(out)
        })
        .await?;
    state.emit_topics(&["settings"], "STAFF_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(dto))
}
