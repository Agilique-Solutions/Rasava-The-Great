use axum::extract::State;
use axum::http::HeaderMap;
use axum::Json;
use chrono::Duration;
use rasava_core::dto::{LoginRequest, LoginResponse, PinSwitchRequest};
use rasava_core::permissions::resolve_effective_permissions;

use crate::auth::{
    encode_jwt, extract_raw_bearer, load_auth_session, token_sha256, verify_hash, Claims,
};
use crate::db::{load_outlet_settings, load_staff_with_roles, DbError, StaffWithRole};
use crate::routes::AppState;

fn issue_session_for_staff(
    conn: &rusqlite::Connection,
    user: &StaffWithRole,
    device_id: uuid::Uuid,
    via_route: &str,
    ttl_hours: i64,
    now: chrono::DateTime<chrono::Utc>,
    jwt_secret: &str,
) -> Result<LoginResponse, DbError> {
    let _ = conn.execute(
        "DELETE FROM sessions WHERE expires_at <= ?1",
        rusqlite::params![now.to_rfc3339()],
    );

    let exp_dt = now + Duration::hours(ttl_hours.max(1));
    let claims = Claims {
        sub: user.id.to_string(),
        role_id: user.role_id.clone(),
        device_id: device_id.to_string(),
        exp: exp_dt.timestamp() as usize,
    };
    let token = encode_jwt(&claims, jwt_secret)?;
    let via = if via_route == "CLOUD_RELAY" {
        "CLOUD_RELAY"
    } else {
        "LAN"
    };

    conn.execute(
        "INSERT INTO sessions (token_hash, user_id, device_id, role_id, via_route, expires_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        rusqlite::params![
            token_sha256(&token),
            user.id.to_string(),
            device_id.to_string(),
            user.role_id,
            via,
            exp_dt.to_rfc3339()
        ],
    )?;

    let permissions = resolve_effective_permissions(
        user.is_super_role,
        &user.role_permissions,
        &user.explicit_overrides,
    );

    Ok(LoginResponse {
        token,
        user_id: user.id,
        name: user.name.clone(),
        username: user.username.clone(),
        role_id: user.role_id.clone(),
        role_name: user.role_name.clone(),
        is_super_role: user.is_super_role,
        permissions,
        max_discount_pct: user.max_discount_pct,
        max_void_minor: user.max_void_minor,
        expires_at: exp_dt.to_rfc3339(),
    })
}

pub async fn login(
    State(state): State<AppState>,
    Json(req): Json<LoginRequest>,
) -> Result<Json<LoginResponse>, DbError> {
    let rate_key = format!("login:{}", req.username.trim().to_lowercase());
    state.rate_limiter.check_allowed(&rate_key)?;

    let jwt_secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now();
    let res = state
        .db
        .write(move |conn| {
            let outlet = load_outlet_settings(conn)?;
            let staff = load_staff_with_roles(conn)?;
            let user = staff
                .into_iter()
                .find(|s| s.is_active && s.username == req.username)
                .ok_or_else(|| DbError::Unauthorized("invalid credentials".into()))?;
            if !verify_hash(&req.password, &user.password_hash) {
                return Err(DbError::Unauthorized("invalid credentials".into()));
            }
            issue_session_for_staff(
                conn,
                &user,
                req.device_id,
                &req.via_route,
                outlet.session_ttl_hours,
                now,
                &jwt_secret,
            )
        })
        .await;

    match res {
        Ok(resp) => {
            state.rate_limiter.record_success(&rate_key);
            Ok(Json(resp))
        }
        Err(err) => {
            state.rate_limiter.record_failure(&rate_key);
            Err(err)
        }
    }
}

pub async fn pin_switch(
    State(state): State<AppState>,
    Json(req): Json<PinSwitchRequest>,
) -> Result<Json<LoginResponse>, DbError> {
    let rate_key = format!("pin:{}", req.device_id);
    state.rate_limiter.check_allowed(&rate_key)?;

    let jwt_secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now();
    let res = state
        .db
        .write(move |conn| {
            let outlet = load_outlet_settings(conn)?;
            let staff = load_staff_with_roles(conn)?;
            let user = staff
                .into_iter()
                .find(|s| {
                    s.is_active && s.pin_hash.as_deref().is_some_and(|h| verify_hash(&req.pin, h))
                })
                .ok_or_else(|| DbError::Unauthorized("invalid PIN".into()))?;
            issue_session_for_staff(
                conn,
                &user,
                req.device_id,
                "LAN",
                outlet.session_ttl_hours,
                now,
                &jwt_secret,
            )
        })
        .await;

    match res {
        Ok(resp) => {
            state.rate_limiter.record_success(&rate_key);
            Ok(Json(resp))
        }
        Err(err) => {
            state.rate_limiter.record_failure(&rate_key);
            Err(err)
        }
    }
}

pub async fn logout(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, DbError> {
    let jwt_secret = state.jwt_secret.clone();
    state
        .db
        .write(move |conn| {
            let _ = load_auth_session(conn, &headers, &jwt_secret)?;
            let raw = extract_raw_bearer(&headers)?;
            conn.execute(
                "DELETE FROM sessions WHERE token_hash = ?1",
                rusqlite::params![token_sha256(raw)],
            )?;
            Ok(())
        })
        .await?;
    Ok(Json(serde_json::json!({ "logged_out": true })))
}

pub async fn me(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<LoginResponse>, DbError> {
    let jwt_secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now();
    let resp = state
        .db
        .read(move |conn| {
            let outlet = load_outlet_settings(conn)?;
            let session = load_auth_session(conn, &headers, &jwt_secret)?;
            let raw = extract_raw_bearer(&headers).unwrap_or_default().to_string();
            Ok(LoginResponse {
                token: raw,
                user_id: session.staff.id,
                name: session.staff.name,
                username: session.staff.username,
                role_id: session.staff.role_id,
                role_name: session.staff.role_name,
                is_super_role: session.staff.is_super_role,
                permissions: session.permissions,
                max_discount_pct: session.staff.max_discount_pct,
                max_void_minor: session.staff.max_void_minor,
                expires_at: (now + Duration::hours(outlet.session_ttl_hours.max(1))).to_rfc3339(),
            })
        })
        .await?;
    Ok(Json(resp))
}
