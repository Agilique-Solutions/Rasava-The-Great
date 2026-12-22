use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::Json;
use rasava_core::dto::{
    ChannelPriceOverride, MenuCategoryDto, MenuItemDto, ModifierGroupDto,
    ToggleMenuAvailabilityRequest, UpsertMenuCategoryRequest, UpsertMenuItemRequest,
};
use rasava_core::new_uuid_v7;
use rasava_core::permissions::Permission;

use crate::auth::load_auth_session;
use crate::db::DbError;
use crate::routes::{queue_outbox, AppState};

pub async fn list_categories(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<MenuCategoryDto>>, DbError> {
    let secret = state.jwt_secret.clone();
    let cats = state
        .db
        .read(move |conn| {
            let _ = load_auth_session(conn, &headers, &secret)?;
            let mut stmt = conn.prepare(
                "SELECT id, name, display_order, is_active FROM menu_categories ORDER BY display_order ASC, name ASC",
            )?;
            let rows = stmt
                .query_map([], |r| {
                    Ok(MenuCategoryDto {
                        id: r.get(0)?,
                        name: r.get(1)?,
                        display_order: r.get(2)?,
                        is_active: r.get::<_, i64>(3)? != 0,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(rows)
        })
        .await?;
    Ok(Json(cats))
}

pub async fn create_category(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<UpsertMenuCategoryRequest>,
) -> Result<Json<MenuCategoryDto>, DbError> {
    let name = req.name.trim().to_string();
    if name.is_empty() {
        return Err(DbError::BadRequest("category name is required".into()));
    }
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let dto = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::MenuManage)?;
            let id = new_uuid_v7().to_string();
            conn.execute(
                "INSERT INTO menu_categories (id, name, display_order, is_active, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                rusqlite::params![
                    id,
                    name,
                    req.display_order,
                    if req.is_active { 1 } else { 0 },
                    now
                ],
            )?;
            let out = MenuCategoryDto {
                id,
                name,
                display_order: req.display_order,
                is_active: req.is_active,
            };
            queue_outbox(conn, "MENU_CATEGORY_UPSERT", serde_json::to_value(&out)?, &now)?;
            Ok(out)
        })
        .await?;
    state.emit_topics(&["menu"], "MENU_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(dto))
}

pub async fn update_category(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<UpsertMenuCategoryRequest>,
) -> Result<Json<MenuCategoryDto>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let dto = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::MenuManage)?;
            let affected = conn.execute(
                "UPDATE menu_categories SET name = ?2, display_order = ?3, is_active = ?4, updated_at = ?5 WHERE id = ?1",
                rusqlite::params![
                    id,
                    req.name.trim(),
                    req.display_order,
                    if req.is_active { 1 } else { 0 },
                    now
                ],
            )?;
            if affected == 0 {
                return Err(DbError::NotFound("menu category not found".into()));
            }
            Ok(MenuCategoryDto {
                id,
                name: req.name.trim().to_string(),
                display_order: req.display_order,
                is_active: req.is_active,
            })
        })
        .await?;
    state.emit_topics(&["menu"], "MENU_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(dto))
}

pub async fn delete_category(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::MenuManage)?;
            let count: i64 = conn.query_row(
                "SELECT COUNT(*) FROM menu_items WHERE category_id = ?1",
                rusqlite::params![id],
                |r| r.get(0),
            )?;
            if count > 0 {
                return Err(DbError::BadRequest(
                    "move or delete menu items before deleting category".into(),
                ));
            }
            conn.execute("DELETE FROM menu_categories WHERE id = ?1", rusqlite::params![id])?;
            Ok(())
        })
        .await?;
    state.emit_topics(&["menu"], "MENU_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(serde_json::json!({ "deleted": true })))
}

pub fn load_all_menu_items(conn: &rusqlite::Connection) -> Result<Vec<MenuItemDto>, DbError> {
    let mut stmt = conn.prepare(
        "SELECT m.id, m.category_id, c.name, m.name, m.short_code, m.dietary_type, m.description,
                m.tax_code, m.tax_group_id, m.tax_regime, m.tax_rate_bps, m.base_price_minor,
                m.kitchen_station, m.is_available, m.is_active, m.modifiers_json, m.channel_prices_json
         FROM menu_items m
         JOIN menu_categories c ON c.id = m.category_id
         ORDER BY c.display_order ASC, m.name ASC",
    )?;
    let rows = stmt
        .query_map([], |r| {
            let mods_json: String = r.get(15)?;
            let ch_json: String = r.get(16)?;
            let modifiers: Vec<ModifierGroupDto> = serde_json::from_str(&mods_json).unwrap_or_default();
            let channel_prices: Vec<ChannelPriceOverride> =
                serde_json::from_str(&ch_json).unwrap_or_default();
            Ok(MenuItemDto {
                id: r.get(0)?,
                category_id: r.get(1)?,
                category_name: r.get(2)?,
                name: r.get(3)?,
                short_code: r.get(4)?,
                dietary_type: r.get(5)?,
                description: r.get(6)?,
                tax_code: r.get(7)?,
                tax_group_id: r.get(8)?,
                tax_regime: r.get(9)?,
                tax_rate_bps: r.get(10)?,
                base_price_minor: r.get(11)?,
                kitchen_station: r.get(12)?,
                is_available: r.get::<_, i64>(13)? != 0,
                is_active: r.get::<_, i64>(14)? != 0,
                modifiers,
                channel_prices,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub async fn list_menu_items(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Vec<MenuItemDto>>, DbError> {
    let secret = state.jwt_secret.clone();
    let items = state
        .db
        .read(move |conn| {
            let _ = load_auth_session(conn, &headers, &secret)?;
            load_all_menu_items(conn)
        })
        .await?;
    Ok(Json(items))
}

pub async fn create_menu_item(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<UpsertMenuItemRequest>,
) -> Result<Json<MenuItemDto>, DbError> {
    if req.name.trim().is_empty() {
        return Err(DbError::BadRequest("menu item name is required".into()));
    }
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let item = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::MenuManage)?;
            let id = new_uuid_v7().to_string();
            let mods_json = serde_json::to_string(&req.modifiers)?;
            let ch_json = serde_json::to_string(&req.channel_prices)?;
            conn.execute(
                "INSERT INTO menu_items (
                    id, category_id, name, short_code, dietary_type, description, tax_code,
                    tax_group_id, tax_regime, tax_rate_bps, base_price_minor, kitchen_station,
                    is_available, is_active, modifiers_json, channel_prices_json, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
                rusqlite::params![
                    id,
                    req.category_id,
                    req.name.trim(),
                    req.short_code.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                    req.dietary_type.trim().to_uppercase(),
                    req.description,
                    req.tax_code.trim(),
                    req.tax_group_id,
                    req.tax_regime.trim().to_uppercase(),
                    req.tax_rate_bps,
                    req.base_price_minor.max(0),
                    req.kitchen_station.trim().to_uppercase(),
                    if req.is_available { 1 } else { 0 },
                    if req.is_active { 1 } else { 0 },
                    mods_json,
                    ch_json,
                    now
                ],
            )?;
            let created = load_all_menu_items(conn)?
                .into_iter()
                .find(|m| m.id == id)
                .ok_or_else(|| DbError::NotFound("created menu item not found".into()))?;
            queue_outbox(conn, "MENU_ITEM_UPSERT", serde_json::to_value(&created)?, &now)?;
            Ok(created)
        })
        .await?;
    state.emit_topics(&["menu"], "MENU_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(item))
}

pub async fn update_menu_item(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<UpsertMenuItemRequest>,
) -> Result<Json<MenuItemDto>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    let item = state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::MenuManage)?;
            let mods_json = serde_json::to_string(&req.modifiers)?;
            let ch_json = serde_json::to_string(&req.channel_prices)?;
            let affected = conn.execute(
                "UPDATE menu_items
                 SET category_id = ?2, name = ?3, short_code = ?4, dietary_type = ?5, description = ?6,
                     tax_code = ?7, tax_group_id = ?8, tax_regime = ?9, tax_rate_bps = ?10,
                     base_price_minor = ?11, kitchen_station = ?12, is_available = ?13, is_active = ?14,
                     modifiers_json = ?15, channel_prices_json = ?16, updated_at = ?17
                 WHERE id = ?1",
                rusqlite::params![
                    id,
                    req.category_id,
                    req.name.trim(),
                    req.short_code.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                    req.dietary_type.trim().to_uppercase(),
                    req.description,
                    req.tax_code.trim(),
                    req.tax_group_id,
                    req.tax_regime.trim().to_uppercase(),
                    req.tax_rate_bps,
                    req.base_price_minor.max(0),
                    req.kitchen_station.trim().to_uppercase(),
                    if req.is_available { 1 } else { 0 },
                    if req.is_active { 1 } else { 0 },
                    mods_json,
                    ch_json,
                    now
                ],
            )?;
            if affected == 0 {
                return Err(DbError::NotFound("menu item not found".into()));
            }
            let updated = load_all_menu_items(conn)?
                .into_iter()
                .find(|m| m.id == id)
                .ok_or_else(|| DbError::NotFound("menu item not found".into()))?;
            queue_outbox(conn, "MENU_ITEM_UPSERT", serde_json::to_value(&updated)?, &now)?;
            Ok(updated)
        })
        .await?;
    state.emit_topics(&["menu"], "MENU_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(item))
}

pub async fn delete_menu_item(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            session.require(Permission::MenuManage)?;
            conn.execute(
                "UPDATE menu_items SET is_active = 0 WHERE id = ?1",
                rusqlite::params![id],
            )?;
            Ok(())
        })
        .await?;
    state.emit_topics(&["menu"], "MENU_UPDATED", None, None, serde_json::json!({}));
    Ok(Json(serde_json::json!({ "deleted": true })))
}

pub async fn toggle_availability(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<ToggleMenuAvailabilityRequest>,
) -> Result<Json<serde_json::Value>, DbError> {
    let secret = state.jwt_secret.clone();
    let now = state.adjusted_utc_now().to_rfc3339();
    state
        .db
        .write(move |conn| {
            let session = load_auth_session(conn, &headers, &secret)?;
            if !session.has(Permission::MenuManage) && !session.has(Permission::PosOrder) {
                return Err(DbError::Forbidden(
                    "missing 'menu.manage' or 'pos.order' permission".into(),
                ));
            }
            let affected = conn.execute(
                "UPDATE menu_items SET is_available = ?2, updated_at = ?3 WHERE id = ?1",
                rusqlite::params![id, if req.is_available { 1 } else { 0 }, now],
            )?;
            if affected == 0 {
                return Err(DbError::NotFound("menu item not found".into()));
            }
            Ok(())
        })
        .await?;
    state.emit_topics(&["menu"], "MENU_AVAILABILITY", None, None, serde_json::json!({}));
    Ok(Json(serde_json::json!({ "is_available": req.is_available })))
}
