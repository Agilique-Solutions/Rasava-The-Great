use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use argon2::{Argon2, PasswordHash, PasswordVerifier};
use axum::http::HeaderMap;
use chrono::Utc;
use jsonwebtoken::{decode, encode, DecodingKey, EncodingKey, Header, Validation};
use rasava_core::permissions::{has_permission, resolve_effective_permissions, Permission};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::db::{load_staff_by_id, load_staff_with_roles, DbError, StaffWithRole};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Claims {
    pub sub: String,
    pub role_id: String,
    pub device_id: String,
    pub exp: usize,
}

#[derive(Debug, Clone)]
pub struct AuthSession {
    pub staff: StaffWithRole,
    pub device_id: String,
    pub permissions: Vec<String>,
}

/// Sliding-window in-memory rate limiter for password login and PIN attempts.
pub struct AuthRateLimiter {
    window: Duration,
    max_failures: usize,
    failures: Mutex<HashMap<String, Vec<Instant>>>,
}

impl AuthRateLimiter {
    pub fn new(max_failures: usize, window_secs: u64) -> Self {
        Self {
            window: Duration::from_secs(window_secs),
            max_failures,
            failures: Mutex::new(HashMap::new()),
        }
    }

    pub fn check_allowed(&self, key: &str) -> Result<(), DbError> {
        let now = Instant::now();
        let mut map = self.failures.lock().expect("rate limiter mutex poisoned");
        if let Some(times) = map.get_mut(key) {
            times.retain(|t| now.duration_since(*t) < self.window);
            if times.len() >= self.max_failures {
                return Err(DbError::TooManyRequests(
                    "too many failed authentication attempts; try again shortly".into(),
                ));
            }
        }
        Ok(())
    }

    pub fn record_failure(&self, key: &str) {
        let now = Instant::now();
        let mut map = self.failures.lock().expect("rate limiter mutex poisoned");
        let entry = map.entry(key.to_string()).or_default();
        entry.retain(|t| now.duration_since(*t) < self.window);
        entry.push(now);
    }

    pub fn record_success(&self, key: &str) {
        let mut map = self.failures.lock().expect("rate limiter mutex poisoned");
        map.remove(key);
    }
}

impl AuthSession {
    pub fn has(&self, perm: Permission) -> bool {
        has_permission(
            self.staff.is_super_role,
            &self.staff.role_permissions,
            &self.staff.explicit_overrides,
            perm,
        )
    }

    pub fn require(&self, perm: Permission) -> Result<(), DbError> {
        if self.has(perm) {
            Ok(())
        } else {
            Err(DbError::Forbidden(format!(
                "missing permission '{}' (role: {})",
                perm.as_str(),
                self.staff.role_name
            )))
        }
    }
}

pub fn verify_hash(plain: &str, encoded_hash: &str) -> bool {
    let Ok(parsed) = PasswordHash::new(encoded_hash) else {
        return false;
    };
    Argon2::default()
        .verify_password(plain.as_bytes(), &parsed)
        .is_ok()
}

pub fn token_sha256(token: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(token.as_bytes());
    format!("{:x}", hasher.finalize())
}

pub fn encode_jwt(claims: &Claims, jwt_secret: &str) -> Result<String, DbError> {
    encode(
        &Header::default(),
        claims,
        &EncodingKey::from_secret(jwt_secret.as_bytes()),
    )
    .map_err(|e| DbError::BadRequest(format!("jwt error: {e}")))
}

pub fn extract_raw_bearer(headers: &HeaderMap) -> Result<&str, DbError> {
    let auth = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| DbError::Unauthorized("missing authorization header".into()))?;
    auth.strip_prefix("Bearer ")
        .ok_or_else(|| DbError::Unauthorized("invalid bearer token".into()))
}

pub fn extract_claims(headers: &HeaderMap, jwt_secret: &str) -> Result<Claims, DbError> {
    let token = extract_raw_bearer(headers)?;
    decode::<Claims>(
        token,
        &DecodingKey::from_secret(jwt_secret.as_bytes()),
        &Validation::default(),
    )
    .map(|d| d.claims)
    .map_err(|_| DbError::Unauthorized("expired or invalid token".into()))
}

/// Validates bearer JWT against non-revoked `sessions` row and performs an indexed single-staff lookup.
pub fn load_auth_session(
    conn: &Connection,
    headers: &HeaderMap,
    jwt_secret: &str,
) -> Result<AuthSession, DbError> {
    let raw_token = extract_raw_bearer(headers)?;
    let claims = extract_claims(headers, jwt_secret)?;
    let token_hash = token_sha256(raw_token);

    let expires_at: String = conn
        .query_row(
            "SELECT expires_at FROM sessions WHERE token_hash = ?1 AND user_id = ?2",
            rusqlite::params![token_hash, claims.sub],
            |r| r.get(0),
        )
        .optional()?
        .ok_or_else(|| DbError::Unauthorized("session revoked or not found".into()))?;

    let now_iso = Utc::now().to_rfc3339();
    if expires_at <= now_iso {
        return Err(DbError::Unauthorized("session expired".into()));
    }

    let staff = load_staff_by_id(conn, &claims.sub)?
        .filter(|s| s.is_active)
        .ok_or_else(|| DbError::Unauthorized("operator inactive or not found".into()))?;

    let permissions = resolve_effective_permissions(
        staff.is_super_role,
        &staff.role_permissions,
        &staff.explicit_overrides,
    );
    Ok(AuthSession {
        staff,
        device_id: claims.device_id,
        permissions,
    })
}

/// Authorizes an action either via the current session's permission OR via an on-the-spot
/// PIN override from any active staff member who holds `required` permission.
pub fn authorize_with_optional_pin(
    conn: &Connection,
    session: &AuthSession,
    required: Permission,
    override_pin: Option<&str>,
) -> Result<StaffWithRole, DbError> {
    if let Some(pin) = override_pin.map(str::trim).filter(|p| !p.is_empty()) {
        let staff_list = load_staff_with_roles(conn)?;
        let approver = staff_list
            .into_iter()
            .find(|s| {
                s.is_active
                    && s.pin_hash.as_deref().is_some_and(|h| verify_hash(pin, h))
                    && has_permission(
                        s.is_super_role,
                        &s.role_permissions,
                        &s.explicit_overrides,
                        required,
                    )
            })
            .ok_or_else(|| {
                DbError::Unauthorized(format!(
                    "invalid override PIN or missing '{}' permission",
                    required.as_str()
                ))
            })?;
        return Ok(approver);
    }

    session.require(required)?;
    Ok(session.staff.clone())
}
