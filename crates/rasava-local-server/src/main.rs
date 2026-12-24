use std::path::PathBuf;
use std::sync::atomic::AtomicI64;
use std::sync::{Arc, Mutex};

use tokio::sync::{broadcast, Notify};
use tracing::info;

use rasava_local_server::auth::AuthRateLimiter;
use rasava_local_server::db::{load_outlet_settings_opt, resolve_or_create_jwt_secret, LocalDb};
use rasava_local_server::mdns::start_mdns_advertiser;
use rasava_local_server::printer::spawn_print_worker;
use rasava_local_server::routes::{build_router, AppState, API_VERSION};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt()
        .with_env_filter(std::env::var("RUST_LOG").unwrap_or_else(|_| "info".into()))
        .init();

    let port: u16 = std::env::var("RASAVA_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(8443);
    let db_path = std::env::var("RASAVA_DB_PATH")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("./data/rasava_outlet.db"));

    let db = LocalDb::open(&db_path)?;
    let (jwt_secret, outlet_opt) = db
        .write(|conn| {
            let secret = resolve_or_create_jwt_secret(conn)?;
            let outlet = load_outlet_settings_opt(conn)?;
            Ok((secret, outlet))
        })
        .await?;

    let (floor_tx, _) = broadcast::channel(256);
    let print_notify = Arc::new(Notify::new());
    spawn_print_worker(db.clone(), print_notify.clone());

    let mdns_daemon = match outlet_opt.as_ref() {
        Some(outlet) => start_mdns_advertiser(
            &outlet.hub_code,
            &outlet.outlet_code,
            &outlet.name,
            API_VERSION,
            port,
            true,
        ),
        None => start_mdns_advertiser(
            "rasava-setup",
            "SETUP",
            "Rasava Setup Hub",
            API_VERSION,
            port,
            false,
        ),
    };

    let state = AppState {
        db,
        floor_tx,
        print_notify,
        floor_seq: Arc::new(AtomicI64::new(0)),
        clock_offset_ms: Arc::new(AtomicI64::new(0)),
        jwt_secret,
        rate_limiter: Arc::new(AuthRateLimiter::new(8, 60)),
        mdns_daemon: Arc::new(Mutex::new(mdns_daemon)),
        listen_port: port,
    };

    let app = build_router(state);
    let addr = format!("0.0.0.0:{port}");
    let listener = tokio::net::TcpListener::bind(&addr).await?;
    let beacon_path = std::env::temp_dir().join("rasava-local-hub.json");
    let beacon_payload = format!("{{\"port\":{port},\"pid\":{}}}", std::process::id());
    if let Err(e) = std::fs::write(&beacon_path, beacon_payload) {
        tracing::warn!(
            "failed to write local discovery beacon {}: {e}",
            beacon_path.display()
        );
    }
    info!(
        "rasava-local-server listening on http://{addr} (db={}, initialized={})",
        db_path.display(),
        outlet_opt.is_some()
    );
    axum::serve(listener, app).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use axum::Router;
    use rasava_core::dto::{
        AddOrderItemRequest, ApplyOrderDiscountRequest, BatchSplitMode, CompItemRequest,
        CreateInvoiceRequest, CreateOrderRequest, CreateReservationRequest, CreateStaffRequest,
        CreateWaitlistRequest, FireKotCartItemInput, FireKotRequest, InitializeOutletRequest,
        InitializeOwnerInput, InvoiceLineSplitInput, LoginRequest, MergeTablesRequest,
        OrderChannelDto, PinSwitchRequest, RecordPaymentRequest, RecordPaymentsRequest,
        RefundInvoiceRequest, ReopenTableRequest, SeatTableRequest, SettleCreditRequest,
        SplitInvoicesRequest, UpdateDispatchStatusRequest, UpdateReservationStatusRequest,
        UpsertAdditionalChargeRequest, UpsertCancellationReasonRequest, UpsertCustomerAddressRequest,
        UpsertCustomerRequest, UpsertKitchenStationRequest, UpsertMenuCategoryRequest,
        UpsertMenuItemRequest, UpsertPaymentMethodRequest, UpsertPrintProfileRequest,
        UpsertRoleRequest, UpsertTaxGroupRequest, VoidItemRequest,
    };
    use rasava_core::numbering::InvoiceDocType;
    use rasava_core::tax::{RoundOffMode, SupplyType, TaxComponentDef, TaxPricingMode};
    use tempfile::tempdir;
    use uuid::Uuid;

    fn test_app() -> (tempfile::TempDir, LocalDb, Router) {
        let dir = tempdir().unwrap();
        let db = LocalDb::open(dir.path().join("test.db")).unwrap();
        let (floor_tx, _) = broadcast::channel(64);
        let state = AppState {
            db: db.clone(),
            floor_tx,
            print_notify: Arc::new(Notify::new()),
            floor_seq: Arc::new(AtomicI64::new(0)),
            clock_offset_ms: Arc::new(AtomicI64::new(0)),
            jwt_secret: "test-secret-0123456789abcdef".into(),
            rate_limiter: Arc::new(AuthRateLimiter::new(8, 60)),
            mdns_daemon: Arc::new(Mutex::new(None)),
            listen_port: 0,
        };
        (dir, db, build_router(state))
    }

    async fn call_json(
        app: &mut Router,
        method: &str,
        uri: &str,
        token: Option<&str>,
        body: Option<serde_json::Value>,
    ) -> (StatusCode, serde_json::Value) {
        call_json_with_headers(app, method, uri, token, &[], body).await
    }

    async fn call_json_with_headers(
        app: &mut Router,
        method: &str,
        uri: &str,
        token: Option<&str>,
        extra_headers: &[(&str, &str)],
        body: Option<serde_json::Value>,
    ) -> (StatusCode, serde_json::Value) {
        use std::future::poll_fn;
        use tower::Service;

        let mut builder = Request::builder().method(method).uri(uri);
        if let Some(t) = token {
            builder = builder.header("authorization", format!("Bearer {t}"));
        }
        for (k, v) in extra_headers {
            builder = builder.header(*k, *v);
        }
        let req = if let Some(b) = body {
            builder
                .header("content-type", "application/json")
                .body(Body::from(b.to_string()))
                .unwrap()
        } else {
            builder.body(Body::empty()).unwrap()
        };

        poll_fn(|cx| Service::<Request<Body>>::poll_ready(app, cx))
            .await
            .unwrap();
        let resp = Service::<Request<Body>>::call(app, req).await.unwrap();
        let status = resp.status();
        let bytes = axum::body::to_bytes(resp.into_body(), 1024 * 1024)
            .await
            .unwrap();
        let json: serde_json::Value =
            serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null);
        (status, json)
    }

    async fn setup_and_login_owner(app: &mut Router) -> (String, String, Uuid) {
        let init_req = InitializeOutletRequest {
            outlet_code: "N01".into(),
            name: "Test Kitchen".into(),
            region_code: "27".into(),
            country_code: "IN".into(),
            currency_code: "INR".into(),
            currency_symbol: "₹".into(),
            minor_unit_decimals: 2,
            locale: "en-IN".into(),
            license_label: "FSSAI".into(),
            license_no: "11524001000123".into(),
            tax_id: "27AABCR1234F1Z5".into(),
            grievance_email: "care@rasava.in".into(),
            hub_code: "HUB-N01-TEST".into(),
            device_code: "1".into(),
            tz_offset_minutes: 330,
            day_cutoff_hhmm: "04:00".into(),
            fy_start_month: 4,
            tax_registration_type: "REGULAR".into(),
            tax_enabled: true,
            tax_pricing_mode: TaxPricingMode::Exclusive,
            round_off_mode: RoundOffMode::NearestWhole,
            invoice_number_template: "{FY}{OUTLET}{DOC}{DEV}/{SEQ6}".into(),
            session_ttl_hours: 14,
            kds_warning_min: 10,
            kds_overdue_min: 20,
            default_credit_term_days: 7,
            block_overdue_credit: true,
            owner: InitializeOwnerInput {
                username: "owner".into(),
                name: "Outlet Owner".into(),
                password: "owner123".into(),
                pin: Some("1234".into()),
            },
            tax_groups: vec![UpsertTaxGroupRequest {
                name: "GST 5%".into(),
                tax_regime: "GST".into(),
                components: vec![
                    TaxComponentDef {
                        code: "CGST".into(),
                        name: "Central GST".into(),
                        rate_bps: 250,
                        applies_interstate_only: false,
                        applies_intrastate_only: true,
                    },
                    TaxComponentDef {
                        code: "SGST".into(),
                        name: "State GST".into(),
                        rate_bps: 250,
                        applies_interstate_only: false,
                        applies_intrastate_only: true,
                    },
                    TaxComponentDef {
                        code: "IGST".into(),
                        name: "Integrated GST".into(),
                        rate_bps: 500,
                        applies_interstate_only: true,
                        applies_intrastate_only: false,
                    },
                ],
                is_default: true,
            }],
            channels: vec![
                OrderChannelDto {
                    code: "DINE_IN".into(),
                    label: "Dine-In".into(),
                    requires_table: true,
                    requires_address: false,
                    requires_phone: false,
                    is_active: true,
                    display_order: 1,
                },
                OrderChannelDto {
                    code: "DELIVERY".into(),
                    label: "Delivery".into(),
                    requires_table: false,
                    requires_address: true,
                    requires_phone: true,
                    is_active: true,
                    display_order: 2,
                },
            ],
            payment_methods: vec![
                UpsertPaymentMethodRequest {
                    code: "CASH".into(),
                    name: "Cash".into(),
                    is_credit: false,
                    requires_reference: false,
                    requires_customer: false,
                    is_active: true,
                    display_order: 1,
                },
                UpsertPaymentMethodRequest {
                    code: "UPI_STATIC_REF".into(),
                    name: "UPI".into(),
                    is_credit: false,
                    requires_reference: false,
                    requires_customer: false,
                    is_active: true,
                    display_order: 2,
                },
                UpsertPaymentMethodRequest {
                    code: "KHATA".into(),
                    name: "Khata Credit".into(),
                    is_credit: true,
                    requires_reference: false,
                    requires_customer: true,
                    is_active: true,
                    display_order: 3,
                },
            ],
            kitchen_stations: vec![
                UpsertKitchenStationRequest {
                    code: "MAIN".into(),
                    name: "Main Kitchen".into(),
                    display_order: 1,
                    is_active: true,
                },
                UpsertKitchenStationRequest {
                    code: "TANDOOR".into(),
                    name: "Tandoor".into(),
                    display_order: 2,
                    is_active: true,
                },
            ],
            cancellation_reasons: vec![UpsertCancellationReasonRequest {
                reason: "Guest changed mind".into(),
                display_order: 1,
                is_active: true,
            }],
            print_profiles: vec![UpsertPrintProfileRequest {
                target: "BILL".into(),
                receipt_layout: "standard".into(),
                paper_width_mm: 80,
                paper_chars_per_line: 42,
                header_text: "TEST KITCHEN".into(),
                footer_text: "Thank you!".into(),
                show_tax_breakdown: true,
                show_customer_details: true,
                show_kot_item_prices: false,
                auto_print: true,
                copies: 1,
            }],
        };

        let (st, setup) = call_json(
            app,
            "POST",
            "/setup/initialize",
            None,
            Some(serde_json::to_value(init_req).unwrap()),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "setup failed: {setup}");
        let gst5_id = setup["tax_groups"][0]["id"].as_str().unwrap().to_string();

        let device_id = Uuid::now_v7();
        let (st, login) = call_json(
            app,
            "POST",
            "/auth/login",
            None,
            Some(
                serde_json::to_value(LoginRequest {
                    username: "owner".into(),
                    password: "owner123".into(),
                    device_id,
                    via_route: "LAN".into(),
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        (login["token"].as_str().unwrap().to_string(), gst5_id, device_id)
    }

    async fn create_demo_catalog_and_tables(
        app: &mut Router,
        token: &str,
        gst5_id: &str,
    ) -> (Uuid, Uuid, Uuid) {
        let (st, cat) = call_json(
            app,
            "POST",
            "/menu/categories",
            Some(token),
            Some(
                serde_json::to_value(UpsertMenuCategoryRequest {
                    name: "Mains".into(),
                    display_order: 1,
                    is_active: true,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let cat_id = cat["id"].as_str().unwrap().to_string();

        let (st, dal) = call_json(
            app,
            "POST",
            "/menu",
            Some(token),
            Some(
                serde_json::to_value(UpsertMenuItemRequest {
                    category_id: cat_id.clone(),
                    name: "Dal Makhani".into(),
                    short_code: Some("101".into()),
                    dietary_type: "VEG".into(),
                    description: None,
                    tax_code: "9963".into(),
                    tax_group_id: Some(gst5_id.to_string()),
                    tax_regime: "GST".into(),
                    tax_rate_bps: 500,
                    base_price_minor: 32_000,
                    kitchen_station: "MAIN".into(),
                    is_available: true,
                    is_active: true,
                    modifiers: vec![],
                    channel_prices: vec![],
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let dal_id = Uuid::parse_str(dal["id"].as_str().unwrap()).unwrap();

        let (st, paneer) = call_json(
            app,
            "POST",
            "/menu",
            Some(token),
            Some(
                serde_json::to_value(UpsertMenuItemRequest {
                    category_id: cat_id,
                    name: "Paneer Tikka".into(),
                    short_code: Some("102".into()),
                    dietary_type: "VEG".into(),
                    description: None,
                    tax_code: "9963".into(),
                    tax_group_id: Some(gst5_id.to_string()),
                    tax_regime: "GST".into(),
                    tax_rate_bps: 500,
                    base_price_minor: 34_000,
                    kitchen_station: "TANDOOR".into(),
                    is_available: true,
                    is_active: true,
                    modifiers: vec![],
                    channel_prices: vec![],
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let paneer_id = Uuid::parse_str(paneer["id"].as_str().unwrap()).unwrap();

        let (st, tbl) = call_json(
            app,
            "POST",
            "/tables",
            Some(token),
            Some(serde_json::json!({
                "zone_name": "MAIN",
                "table_code": "T1",
                "capacity": 4
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let t1_id = Uuid::parse_str(tbl["id"].as_str().unwrap()).unwrap();

        (dal_id, paneer_id, t1_id)
    }

    #[tokio::test]
    async fn empty_db_starts_uninitialized_and_setup_guards_reinitialization() {
        let (_dir, _db, mut app) = test_app();

        let (st, health) = call_json(&mut app, "GET", "/health", None, None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(health["initialized"], false);

        let (st, status) = call_json(&mut app, "GET", "/setup/status", None, None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(status["initialized"], false);

        let (_token, _, _) = setup_and_login_owner(&mut app).await;

        let (st, health2) = call_json(&mut app, "GET", "/health", None, None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(health2["initialized"], true);
        assert_eq!(health2["hub_code"], "HUB-N01-TEST");

        // Second initialization attempt must return 409 Conflict
        let (st, _) = call_json(
            &mut app,
            "POST",
            "/setup/initialize",
            None,
            Some(serde_json::json!({
                "outlet_code": "N02",
                "name": "Duplicate",
                "region_code": "27",
                "country_code": "IN",
                "currency_code": "INR",
                "currency_symbol": "₹",
                "minor_unit_decimals": 2,
                "locale": "en-IN",
                "license_label": "FSSAI",
                "license_no": "",
                "tax_id": "",
                "grievance_email": "",
                "hub_code": "HUB-2",
                "device_code": "1",
                "tz_offset_minutes": 330,
                "day_cutoff_hhmm": "04:00",
                "fy_start_month": 4,
                "tax_registration_type": "REGULAR",
                "tax_enabled": true,
                "tax_pricing_mode": "EXCLUSIVE",
                "round_off_mode": "NEAREST_WHOLE",
                "invoice_number_template": "{FY}{OUTLET}{DOC}{DEV}/{SEQ6}",
                "session_ttl_hours": 14,
                "kds_warning_min": 10,
                "kds_overdue_min": 20,
                "default_credit_term_days": 7,
                "block_overdue_credit": true,
                "owner": { "username": "o2", "name": "O2", "password": "pw", "pin": null }
            })),
        )
        .await;
        assert_eq!(st, StatusCode::CONFLICT);
    }

    #[tokio::test]
    async fn end_to_end_rbac_petpooja_qty_split_partial_void_comp_and_reports() {
        let (_dir, _db, mut app) = test_app();
        let (owner_token, gst5_id, device_id) = setup_and_login_owner(&mut app).await;
        let (dal_id, paneer_id, t1_id) =
            create_demo_catalog_and_tables(&mut app, &owner_token, &gst5_id).await;

        // Custom Role + Waiter Staff (PIN 1111)
        let (st, captain_role) = call_json(
            &mut app,
            "POST",
            "/roles",
            Some(&owner_token),
            Some(
                serde_json::to_value(UpsertRoleRequest {
                    name: "Captain".into(),
                    description: "Table orders".into(),
                    permissions: vec!["pos.order".into(), "kds.manage".into()],
                    max_discount_pct: 0.0,
                    max_void_minor: 0,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let (st, _) = call_json(
            &mut app,
            "POST",
            "/staff",
            Some(&owner_token),
            Some(
                serde_json::to_value(CreateStaffRequest {
                    username: "waiter1".into(),
                    name: "Waiter One".into(),
                    role_id: captain_role["id"].as_str().unwrap().to_string(),
                    password: "w123".into(),
                    pin: Some("1111".into()),
                    explicit_overrides: vec![],
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        let (st, w_login) = call_json(
            &mut app,
            "POST",
            "/auth/pin-switch",
            None,
            Some(serde_json::to_value(PinSwitchRequest { pin: "1111".into(), device_id }).unwrap()),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let waiter_token = w_login["token"].as_str().unwrap().to_string();

        // Verify Captain cannot create roles
        let (st, _) = call_json(
            &mut app,
            "POST",
            "/roles",
            Some(&waiter_token),
            Some(
                serde_json::to_value(UpsertRoleRequest {
                    name: "Illegal".into(),
                    description: "".into(),
                    permissions: vec!["*".into()],
                    max_discount_pct: 0.0,
                    max_void_minor: 0,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::FORBIDDEN);

        // Customer with Credit Limit + Address
        let (st, cust) = call_json(
            &mut app,
            "POST",
            "/customers",
            Some(&owner_token),
            Some(
                serde_json::to_value(UpsertCustomerRequest {
                    phone_e164: Some("+919876543210".into()),
                    display_name: "Aarav Mehta".into(),
                    email: None,
                    addresses: vec![UpsertCustomerAddressRequest {
                        label: "Home".into(),
                        address_line: "Bandra West".into(),
                        is_default: true,
                    }],
                    credit_limit_minor: 100_000,
                    is_credit_allowed: true,
                    is_blocked: false,
                    notes: None,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let customer_id = Uuid::parse_str(cust["id"].as_str().unwrap()).unwrap();

        // Create Order with Idempotency-Key
        let (st, ord1) = call_json_with_headers(
            &mut app,
            "POST",
            "/orders",
            Some(&waiter_token),
            &[("Idempotency-Key", "idem-ord-1")],
            Some(
                serde_json::to_value(CreateOrderRequest {
                    table_id: Some(t1_id),
                    channel: "DINE_IN".into(),
                    created_via: "LAN".into(),
                    pax: Some(2),
                    guest_name: Some("Aarav Mehta".into()),
                    guest_phone: Some("+919876543210".into()),
                    delivery_address: None,
                    customer_id: Some(customer_id),
                    notes: None,
                    charge_ids: vec![],
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let (st, ord_dup) = call_json_with_headers(
            &mut app,
            "POST",
            "/orders",
            Some(&waiter_token),
            &[("Idempotency-Key", "idem-ord-1")],
            Some(
                serde_json::to_value(CreateOrderRequest {
                    table_id: Some(t1_id),
                    channel: "DINE_IN".into(),
                    created_via: "LAN".into(),
                    pax: Some(2),
                    guest_name: None,
                    guest_phone: None,
                    delivery_address: None,
                    customer_id: None,
                    notes: None,
                    charge_ids: vec![],
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(ord_dup["order_id"], ord1["order_id"]);
        let order_id = Uuid::parse_str(ord1["order_id"].as_str().unwrap()).unwrap();

        // Fire KOT with 2x Dal Makhani (320 each) + 1x Paneer Tikka (340) + Seat numbers
        let (st, fire) = call_json(
            &mut app,
            "POST",
            &format!("/orders/{order_id}/fire-kot"),
            Some(&waiter_token),
            Some(
                serde_json::to_value(FireKotRequest {
                    note: Some("Less spicy".into()),
                    cart_items: vec![
                        FireKotCartItemInput {
                            menu_item_id: dal_id,
                            qty_thousandths: 2000,
                            note: None,
                            seat_number: Some(1),
                            selected_modifiers: vec![],
                        },
                        FireKotCartItemInput {
                            menu_item_id: paneer_id,
                            qty_thousandths: 1000,
                            note: None,
                            seat_number: Some(2),
                            selected_modifiers: vec![],
                        },
                    ],
                    charge_ids: vec![],
                    expected_version: Some(1),
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "fire err: {fire}");
        assert_eq!(fire["kots"].as_array().unwrap().len(), 2);

        // Stale optimistic version must fail with 409 Conflict
        let (st, _) = call_json(
            &mut app,
            "POST",
            &format!("/orders/{order_id}/items"),
            Some(&waiter_token),
            Some(
                serde_json::to_value(AddOrderItemRequest {
                    menu_item_id: dal_id,
                    qty_thousandths: 1000,
                    note: None,
                    seat_number: None,
                    selected_modifiers: vec![],
                    expected_version: Some(1), // now version 2!
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::CONFLICT);

        // KDS Bump & Revert test
        let kot_id = fire["kots"][0]["kot_id"].as_str().unwrap();
        let (st, b1) = call_json(&mut app, "POST", &format!("/kots/{kot_id}/bump"), Some(&waiter_token), None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(b1["kds_status"], "READY");
        let (st, r1) = call_json(&mut app, "POST", &format!("/kots/{kot_id}/revert"), Some(&waiter_token), None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(r1["kds_status"], "PENDING");

        let (_, detail) = call_json(&mut app, "GET", &format!("/orders/{order_id}"), Some(&owner_token), None).await;
        let items = detail["items"].as_array().unwrap();
        let dal_item_id = Uuid::parse_str(
            items.iter().find(|i| i["name"] == "Dal Makhani").unwrap()["id"].as_str().unwrap(),
        )
        .unwrap();
        let paneer_item_id = Uuid::parse_str(
            items.iter().find(|i| i["name"] == "Paneer Tikka").unwrap()["id"].as_str().unwrap(),
        )
        .unwrap();

        // Partial Void: void 1 of 2 Dal Makhani using Owner PIN override (1234)
        let (st, void_resp) = call_json(
            &mut app,
            "POST",
            &format!("/orders/{order_id}/void-item"),
            Some(&waiter_token),
            Some(
                serde_json::to_value(VoidItemRequest {
                    order_item_id: dal_item_id,
                    qty_thousandths: Some(1000),
                    void_reason: "Guest reduced order".into(),
                    manager_pin: Some("1234".into()),
                    expected_version: None,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "partial void err: {void_resp}");
        assert_eq!(void_resp["remaining_qty_th"], 1000);

        // Complimentary Item Toggle on Paneer, then un-comp so both items bill
        let (st, _) = call_json(
            &mut app,
            "POST",
            &format!("/orders/{order_id}/comp-item"),
            Some(&owner_token),
            Some(
                serde_json::to_value(CompItemRequest {
                    order_item_id: paneer_item_id,
                    is_complimentary: true,
                    reason: "Chef courtesy".into(),
                    manager_pin: None,
                    expected_version: None,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let (st, _) = call_json(
            &mut app,
            "POST",
            &format!("/orders/{order_id}/comp-item"),
            Some(&owner_token),
            Some(
                serde_json::to_value(CompItemRequest {
                    order_item_id: paneer_item_id,
                    is_complimentary: false,
                    reason: "Undo comp".into(),
                    manager_pin: None,
                    expected_version: None,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        // Proforma Receipt Preview (without issuing an invoice!)
        let (st, proforma) = call_json(
            &mut app,
            "GET",
            &format!("/invoices/{order_id}/receipt?proforma=true"),
            Some(&owner_token),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK, "proforma err: {proforma}");
        assert_eq!(proforma["is_proforma"], true);
        // 320 + 340 = 660 + 5% (33) = 693.00 -> 69300 minor
        assert_eq!(proforma["total_minor"], 69_300);

        // Petpooja Split Preview (Equal 2 ways -> 34650 + 34650 = 69300)
        let split_req = SplitInvoicesRequest {
            split: BatchSplitMode::Equal { parts: 2 },
            doc_type: InvoiceDocType::TaxInvoice,
            supply_type: SupplyType::B2c,
            buyer_tax_id: None,
            tax_jurisdiction_code: None,
            split_labels: vec!["Guest A".into(), "Guest B".into()],
            expected_order_version: None,
        };
        let (st, preview) = call_json(
            &mut app,
            "POST",
            &format!("/orders/{order_id}/invoices/preview-split"),
            Some(&owner_token),
            Some(serde_json::to_value(&split_req).unwrap()),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(preview["combined_total_minor"], 69_300);
        assert_eq!(preview["parts"].as_array().unwrap().len(), 2);

        // Also test quantity-level item split: 1x Dal (336.00) vs 1x Paneer (357.00)
        let (st, inv1) = call_json(
            &mut app,
            "POST",
            &format!("/orders/{order_id}/invoice"),
            Some(&owner_token),
            Some(
                serde_json::to_value(CreateInvoiceRequest {
                    doc_type: InvoiceDocType::TaxInvoice,
                    supply_type: SupplyType::B2c,
                    buyer_tax_id: None,
                    tax_jurisdiction_code: None,
                    bill_discount_minor: 0,
                    split_label: Some("Seat 1".into()),
                    items: vec![InvoiceLineSplitInput {
                        order_item_id: dal_item_id,
                        qty_thousandths: Some(1000),
                    }],
                    expected_order_version: None,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(inv1["total_minor"], 33_600);

        let (st, inv2) = call_json(
            &mut app,
            "POST",
            &format!("/orders/{order_id}/invoice"),
            Some(&owner_token),
            Some(
                serde_json::to_value(CreateInvoiceRequest {
                    doc_type: InvoiceDocType::TaxInvoice,
                    supply_type: SupplyType::B2c,
                    buyer_tax_id: None,
                    tax_jurisdiction_code: None,
                    bill_discount_minor: 0,
                    split_label: Some("Seat 2".into()),
                    items: vec![],
                    expected_order_version: None,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(inv2["total_minor"], 35_700);

        // Multi-tender payment on inv1 (UPI + KHATA), then partial refund of UPI on inv1
        let inv1_id = inv1["invoice_id"].as_str().unwrap();
        let inv2_id = inv2["invoice_id"].as_str().unwrap();

        let (st, p1) = call_json(
            &mut app,
            "POST",
            &format!("/invoices/{inv1_id}/payments"),
            Some(&owner_token),
            Some(
                serde_json::to_value(RecordPaymentsRequest {
                    tenders: vec![
                        RecordPaymentRequest {
                            tender_type: "UPI_STATIC_REF".into(),
                            amount_minor: 20_000,
                            tendered_minor: None,
                            tip_minor: 0,
                            psp_ref: Some("UPI-REF-1".into()),
                            idempotency_key: "pay-1-upi".into(),
                            customer_id: None,
                        },
                        RecordPaymentRequest {
                            tender_type: "KHATA".into(),
                            amount_minor: 13_600,
                            tendered_minor: None,
                            tip_minor: 0,
                            psp_ref: None,
                            idempotency_key: "pay-1-khata".into(),
                            customer_id: Some(customer_id),
                        },
                    ],
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(p1["invoice_status"], "PAID");

        // Refund 5,000 minor on inv1 via UPI
        let (st, ref_resp) = call_json(
            &mut app,
            "POST",
            &format!("/invoices/{inv1_id}/refund"),
            Some(&owner_token),
            Some(
                serde_json::to_value(RefundInvoiceRequest {
                    amount_minor: 5_000,
                    tender_type: "UPI_STATIC_REF".into(),
                    reason: "Service goodwill".into(),
                    manager_pin: None,
                    parent_payment_id: None,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(ref_resp["status"], "PARTIALLY_REFUNDED");
        assert_eq!(ref_resp["refunded_minor"], 5_000);

        // Settle inv2 in cash -> closes order & vacates table
        let (st, p2) = call_json(
            &mut app,
            "POST",
            &format!("/invoices/{inv2_id}/payments"),
            Some(&owner_token),
            Some(
                serde_json::to_value(RecordPaymentsRequest {
                    tenders: vec![RecordPaymentRequest {
                        tender_type: "CASH".into(),
                        amount_minor: 35_700,
                        tendered_minor: None,
                        tip_minor: 0,
                        psp_ref: None,
                        idempotency_key: "pay-2-cash".into(),
                        customer_id: None,
                    }],
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(p2["invoice_status"], "PAID");

        // Settle Customer Credit Balance
        let (st, cust_settled) = call_json(
            &mut app,
            "POST",
            &format!("/customers/{customer_id}/credit-settle"),
            Some(&owner_token),
            Some(
                serde_json::to_value(SettleCreditRequest {
                    amount_minor: 13_600,
                    tender_type: "CASH".into(),
                    note: Some("Cleared balance".into()),
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(cust_settled["credit_balance_minor"], 0);

        // Verify Sales, Item Mix, Tax (no double taxable!) and Audit reports
        let (st, sales) = call_json(&mut app, "GET", "/reports/sales", Some(&owner_token), None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(sales["gross_sales_minor"], 69_300);
        assert_eq!(sales["refunds_minor"], 5_000);

        let (st, item_rep) = call_json(&mut app, "GET", "/reports/items", Some(&owner_token), None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(item_rep["rows"].as_array().unwrap().len(), 2);

        let (st, tax_rep) = call_json(&mut app, "GET", "/reports/tax", Some(&owner_token), None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(tax_rep["total_taxable_minor"], 66_000);
        assert_eq!(tax_rep["total_tax_minor"], 3_300);
        assert_eq!(tax_rep["rows"][0]["taxable_minor"], 66_000);

        let (st, audit) = call_json(&mut app, "GET", "/reports/audit", Some(&owner_token), None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(audit["voided_items_count"], 1);
        assert_eq!(audit["refunds_count"], 1);
    }

    #[tokio::test]
    async fn auth_logout_revocation_and_pin_rate_limiting() {
        let (_dir, _db, mut app) = test_app();
        let (token, _, device_id) = setup_and_login_owner(&mut app).await;

        let (st, _) = call_json(&mut app, "GET", "/auth/me", Some(&token), None).await;
        assert_eq!(st, StatusCode::OK);

        let (st, _) = call_json(&mut app, "POST", "/auth/logout", Some(&token), None).await;
        assert_eq!(st, StatusCode::OK);

        let (st, _) = call_json(&mut app, "GET", "/auth/me", Some(&token), None).await;
        assert_eq!(st, StatusCode::UNAUTHORIZED);

        for _ in 0..8 {
            let (st, _) = call_json(
                &mut app,
                "POST",
                "/auth/pin-switch",
                None,
                Some(serde_json::to_value(PinSwitchRequest { pin: "9999".into(), device_id }).unwrap()),
            )
            .await;
            assert_eq!(st, StatusCode::UNAUTHORIZED);
        }
        let (st, _) = call_json(
            &mut app,
            "POST",
            "/auth/pin-switch",
            None,
            Some(serde_json::to_value(PinSwitchRequest { pin: "9999".into(), device_id }).unwrap()),
        )
        .await;
        assert_eq!(st, StatusCode::TOO_MANY_REQUESTS);
    }

    #[tokio::test]
    async fn charges_equal_batch_split_credit_note_and_dispatch_flow() {
        let (_dir, _db, mut app) = test_app();
        let (token, gst5_id, _) = setup_and_login_owner(&mut app).await;
        let (dal_id, paneer_id, _) = create_demo_catalog_and_tables(&mut app, &token, &gst5_id).await;

        // Packaging Charge 20.00 + GST 5% on Delivery
        let (st, _) = call_json(
            &mut app,
            "POST",
            "/charges",
            Some(&token),
            Some(
                serde_json::to_value(UpsertAdditionalChargeRequest {
                    code: "PKG".into(),
                    name: "Packaging Fee".into(),
                    calc_mode: "FIXED".into(),
                    value_minor_or_bps: 2_000,
                    tax_group_id: Some(gst5_id.clone()),
                    applies_channels: vec!["DELIVERY".into()],
                    is_default_enabled: true,
                    is_active: true,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        let (_, cust) = call_json(
            &mut app,
            "POST",
            "/customers",
            Some(&token),
            Some(
                serde_json::to_value(UpsertCustomerRequest {
                    phone_e164: Some("+919000011111".into()),
                    display_name: "Priya Sharma".into(),
                    email: None,
                    addresses: vec![],
                    credit_limit_minor: 200_000,
                    is_credit_allowed: true,
                    is_blocked: false,
                    notes: None,
                })
                .unwrap(),
            ),
        )
        .await;
        let cust_id = Uuid::parse_str(cust["id"].as_str().unwrap()).unwrap();

        let (st, ord) = call_json(
            &mut app,
            "POST",
            "/orders",
            Some(&token),
            Some(
                serde_json::to_value(CreateOrderRequest {
                    table_id: None,
                    channel: "DELIVERY".into(),
                    created_via: "LAN".into(),
                    pax: None,
                    guest_name: Some("Priya Sharma".into()),
                    guest_phone: Some("+919000011111".into()),
                    delivery_address: Some("Indiranagar".into()),
                    customer_id: Some(cust_id),
                    notes: None,
                    charge_ids: vec![],
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let order_id = Uuid::parse_str(ord["order_id"].as_str().unwrap()).unwrap();

        // Update dispatch status
        let (st, disp) = call_json(
            &mut app,
            "PATCH",
            &format!("/orders/{order_id}/dispatch"),
            Some(&token),
            Some(
                serde_json::to_value(UpdateDispatchStatusRequest {
                    dispatch_status: "DISPATCHED".into(),
                    expected_version: None,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(disp["dispatch_status"], "DISPATCHED");

        let (st, _) = call_json(
            &mut app,
            "POST",
            &format!("/orders/{order_id}/fire-kot"),
            Some(&token),
            Some(
                serde_json::to_value(FireKotRequest {
                    note: None,
                    cart_items: vec![
                        FireKotCartItemInput {
                            menu_item_id: dal_id,
                            qty_thousandths: 1000,
                            note: None,
                            seat_number: None,
                            selected_modifiers: vec![],
                        },
                        FireKotCartItemInput {
                            menu_item_id: paneer_id,
                            qty_thousandths: 1000,
                            note: None,
                            seat_number: None,
                            selected_modifiers: vec![],
                        },
                    ],
                    charge_ids: vec![],
                    expected_version: None,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        // Apply Rs 20 discount -> subtotal 640 + 20 pkg = 660 + 5% (33) = 693.00 -> 69300
        let (st, _) = call_json(
            &mut app,
            "POST",
            &format!("/orders/{order_id}/discount"),
            Some(&token),
            Some(
                serde_json::to_value(ApplyOrderDiscountRequest {
                    discount_minor: 2_000,
                    manager_pin: None,
                    expected_version: None,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        // Petpooja Equal 2-way batch split!
        let (st, split) = call_json(
            &mut app,
            "POST",
            &format!("/orders/{order_id}/invoices/split"),
            Some(&token),
            Some(
                serde_json::to_value(SplitInvoicesRequest {
                    split: BatchSplitMode::Equal { parts: 2 },
                    doc_type: InvoiceDocType::TaxInvoice,
                    supply_type: SupplyType::B2c,
                    buyer_tax_id: None,
                    tax_jurisdiction_code: None,
                    split_labels: vec!["Share 1".into(), "Share 2".into()],
                    expected_order_version: None,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "split err: {split}");
        let invs = split["invoices"].as_array().unwrap();
        assert_eq!(invs.len(), 2);
        let sum_total: i64 = invs.iter().map(|i| i["total_minor"].as_i64().unwrap()).sum();
        assert_eq!(sum_total, 69_300);

        // Verify tax report includes charge tax accurately (660.00 taxable -> 33.01 line-rounded tax)
        let (st, tax_rep) = call_json(&mut app, "GET", "/reports/tax", Some(&token), None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(tax_rep["total_taxable_minor"], 66_000);
        assert_eq!(tax_rep["total_tax_minor"], 3_301);

        // Pay inv 0 on KHATA, then Credit Note -> balance returns to 0
        let inv0_id = invs[0]["invoice_id"].as_str().unwrap();
        let inv0_tot = invs[0]["total_minor"].as_i64().unwrap();
        let (st, _) = call_json(
            &mut app,
            "POST",
            &format!("/invoices/{inv0_id}/payments"),
            Some(&token),
            Some(
                serde_json::to_value(RecordPaymentsRequest {
                    tenders: vec![RecordPaymentRequest {
                        tender_type: "KHATA".into(),
                        amount_minor: inv0_tot,
                        tendered_minor: None,
                        tip_minor: 0,
                        psp_ref: None,
                        idempotency_key: "split-khata-1".into(),
                        customer_id: Some(cust_id),
                    }],
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        // Both split invoices carry proportional item lines; after credit note on inv0, split inv1 still reconciles cleanly
        let (st, cn) = call_json(
            &mut app,
            "POST",
            &format!("/invoices/{inv0_id}/credit-note"),
            Some(&token),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK, "credit note err: {cn}");

        let (st, cust_after) =
            call_json(&mut app, "GET", &format!("/customers/{cust_id}"), Some(&token), None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(cust_after["credit_balance_minor"], 0);

        let inv1_tot = invs[1]["total_minor"].as_i64().unwrap();
        let (st, sales_after_cn) = call_json(&mut app, "GET", "/reports/sales", Some(&token), None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(sales_after_cn["gross_sales_minor"], inv1_tot);
        assert_eq!(sales_after_cn["credit_notes_count"], 1);
    }

    #[tokio::test]
    async fn table_lifecycle_reservations_and_online_backup() {
        let (_dir, _db, mut app) = test_app();
        let (token, gst5_id, _) = setup_and_login_owner(&mut app).await;
        let (dal_id, _, t1_id) = create_demo_catalog_and_tables(&mut app, &token, &gst5_id).await;

        let (st, t2) = call_json(
            &mut app,
            "POST",
            "/tables",
            Some(&token),
            Some(serde_json::json!({
                "zone_name": "MAIN",
                "table_code": "T2",
                "capacity": 6
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let t2_id = Uuid::parse_str(t2["id"].as_str().unwrap()).unwrap();

        // Seat T1, fire, bill -> vacate blocked until settled
        let (st, seated) = call_json(
            &mut app,
            "POST",
            &format!("/tables/{t1_id}/seat"),
            Some(&token),
            Some(
                serde_json::to_value(SeatTableRequest {
                    pax: 4,
                    guest_name: Some("Rohan".into()),
                    guest_phone: None,
                    customer_id: None,
                    notes: None,
                    expected_version: Some(1),
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let order_id = seated["order_id"].as_str().unwrap();

        let (st, _) = call_json(
            &mut app,
            "POST",
            &format!("/orders/{order_id}/fire-kot"),
            Some(&token),
            Some(
                serde_json::to_value(FireKotRequest {
                    note: None,
                    cart_items: vec![FireKotCartItemInput {
                        menu_item_id: dal_id,
                        qty_thousandths: 1000,
                        note: None,
                        seat_number: None,
                        selected_modifiers: vec![],
                    }],
                    charge_ids: vec![],
                    expected_version: None,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        let (st, _) = call_json(
            &mut app,
            "POST",
            &format!("/orders/{order_id}/invoice"),
            Some(&token),
            Some(
                serde_json::to_value(CreateInvoiceRequest {
                    doc_type: InvoiceDocType::TaxInvoice,
                    supply_type: SupplyType::B2c,
                    buyer_tax_id: None,
                    tax_jurisdiction_code: None,
                    bill_discount_minor: 0,
                    split_label: None,
                    items: vec![],
                    expected_order_version: None,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        let (st, _) = call_json(&mut app, "POST", &format!("/tables/{t1_id}/vacate"), Some(&token), None).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);

        // Reopen + Merge T2 + Reopen -> Reservations availability -> Waitlist -> Backup
        let (st, _) = call_json(
            &mut app,
            "POST",
            &format!("/tables/{t1_id}/reopen"),
            Some(&token),
            Some(serde_json::to_value(ReopenTableRequest { override_pin: None, expected_version: None }).unwrap()),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        let (st, _) = call_json(
            &mut app,
            "POST",
            &format!("/tables/{t1_id}/merge"),
            Some(&token),
            Some(serde_json::to_value(MergeTablesRequest { secondary_table_ids: vec![t2_id], expected_version: None }).unwrap()),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        // Merged T2 is unavailable while merged, then available once unmerged
        let (st, avail_merged) = call_json(
            &mut app,
            "GET",
            "/reservations/availability?party_size=5&reserved_for=2026-12-23T20:00:00%2B05:30",
            Some(&token),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(avail_merged["available_table_codes"], serde_json::json!([]));

        let (st, _) = call_json(
            &mut app,
            "POST",
            &format!("/tables/{t2_id}/unmerge"),
            Some(&token),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        let (st, avail) = call_json(
            &mut app,
            "GET",
            "/reservations/availability?party_size=5&reserved_for=2026-12-23T20:00:00%2B05:30",
            Some(&token),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(avail["available_table_codes"], serde_json::json!(["T2"]));

        let (st, res) = call_json(
            &mut app,
            "POST",
            "/reservations",
            Some(&token),
            Some(
                serde_json::to_value(CreateReservationRequest {
                    guest_name: "Meera Nair".into(),
                    guest_phone: "+919111122222".into(),
                    party_size: 5,
                    reserved_for: "2026-12-23T20:00:00+05:30".into(),
                    table_id: Some(t2_id),
                    notes: None,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let res_id = res["id"].as_str().unwrap();

        let (st, _) = call_json(
            &mut app,
            "PATCH",
            &format!("/reservations/{res_id}/status"),
            Some(&token),
            Some(
                serde_json::to_value(UpdateReservationStatusRequest {
                    status: "CONFIRMED".into(),
                    table_id: None,
                    extend_grace_min: Some(15),
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        let (st, wl) = call_json(
            &mut app,
            "POST",
            "/waitlist",
            Some(&token),
            Some(
                serde_json::to_value(CreateWaitlistRequest {
                    guest_name: "Walkin Family".into(),
                    guest_phone: "+919333344444".into(),
                    party_size: 3,
                    quoted_wait_min: 15,
                    notes: None,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(wl["status"], "WAITING");

        let (st, bkp) = call_json(&mut app, "POST", "/admin/backup", Some(&token), None).await;
        assert_eq!(st, StatusCode::OK);
        let path_str = bkp["backup_file"].as_str().unwrap();
        assert!(std::path::Path::new(path_str).exists());
        let _ = std::fs::remove_file(path_str);
    }

    #[tokio::test]
    async fn multi_invoice_reopen_no_double_charges_cancel_and_zero_settle() {
        let (_dir, _db, mut app) = test_app();
        let (token, gst5_id, _) = setup_and_login_owner(&mut app).await;
        let (dal_id, paneer_id, t1_id) = create_demo_catalog_and_tables(&mut app, &token, &gst5_id).await;

        // Add default-enabled Dine-In fixed Packaging charge (Rs 20)
        let (st, _) = call_json(
            &mut app,
            "POST",
            "/charges",
            Some(&token),
            Some(
                serde_json::to_value(UpsertAdditionalChargeRequest {
                    code: "SVC_FLAT".into(),
                    name: "Table Fee".into(),
                    calc_mode: "FIXED".into(),
                    value_minor_or_bps: 2_000,
                    tax_group_id: Some(gst5_id.clone()),
                    applies_channels: vec!["DINE_IN".into()],
                    is_default_enabled: true,
                    is_active: true,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        // Seat T1 & create order -> apply default DINE_IN charge, fire Dal (300 + 5% = 315) + Table Fee (20 + 5% = 21) = 336.00
        let (st, ord) = call_json(
            &mut app,
            "POST",
            "/orders",
            Some(&token),
            Some(
                serde_json::to_value(CreateOrderRequest {
                    table_id: Some(t1_id),
                    channel: "DINE_IN".into(),
                    created_via: "LAN".into(),
                    pax: Some(2),
                    guest_name: None,
                    guest_phone: None,
                    delivery_address: None,
                    customer_id: None,
                    notes: None,
                    charge_ids: vec![],
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let order_id = ord["order_id"].as_str().unwrap();

        let (st, _) = call_json(
            &mut app,
            "POST",
            &format!("/orders/{order_id}/fire-kot"),
            Some(&token),
            Some(
                serde_json::to_value(FireKotRequest {
                    note: None,
                    cart_items: vec![FireKotCartItemInput {
                        menu_item_id: dal_id,
                        qty_thousandths: 1000,
                        note: None,
                        seat_number: None,
                        selected_modifiers: vec![],
                    }],
                    charge_ids: vec![],
                    expected_version: None,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        let (st, detail_before) = call_json(&mut app, "GET", &format!("/orders/{order_id}"), Some(&token), None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(detail_before["preview_total_minor"], 35_700);
        let (st, proforma) = call_json(&mut app, "GET", &format!("/orders/{order_id}/proforma"), Some(&token), None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(proforma["is_proforma"], true);
        assert_eq!(proforma["total_minor"], 35_700);
        let dal_oi_id = Uuid::parse_str(detail_before["items"][0]["id"].as_str().unwrap()).unwrap();

        // Duplicate item inside BatchSplitMode::Items must be rejected
        let (st, dup_err) = call_json(
            &mut app,
            "POST",
            &format!("/orders/{order_id}/invoices/split"),
            Some(&token),
            Some(
                serde_json::to_value(SplitInvoicesRequest {
                    split: BatchSplitMode::Items {
                        groups: vec![
                            vec![InvoiceLineSplitInput { order_item_id: dal_oi_id, qty_thousandths: Some(1000) }],
                            vec![InvoiceLineSplitInput { order_item_id: dal_oi_id, qty_thousandths: Some(1000) }],
                        ],
                    },
                    doc_type: InvoiceDocType::TaxInvoice,
                    supply_type: SupplyType::B2c,
                    buyer_tax_id: None,
                    tax_jurisdiction_code: None,
                    split_labels: vec![],
                    expected_order_version: None,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::BAD_REQUEST, "expected dup rejection, got {dup_err}");

        // Generate Bill #1 (35,700), then cancel unpaid Bill #1 -> releases items and charges!
        let (st, inv1) = call_json(
            &mut app,
            "POST",
            &format!("/orders/{order_id}/invoice"),
            Some(&token),
            Some(
                serde_json::to_value(CreateInvoiceRequest {
                    doc_type: InvoiceDocType::TaxInvoice,
                    supply_type: SupplyType::B2c,
                    buyer_tax_id: None,
                    tax_jurisdiction_code: None,
                    bill_discount_minor: 0,
                    split_label: None,
                    items: vec![],
                    expected_order_version: None,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(inv1["total_minor"], 35_700);
        let inv1_id = inv1["invoice_id"].as_str().unwrap();

        let (st, _) = call_json(
            &mut app,
            "POST",
            &format!("/invoices/{inv1_id}/cancel"),
            Some(&token),
            Some(serde_json::json!({ "reason": "Add more items" })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        let (st, detail_reopened) = call_json(&mut app, "GET", &format!("/orders/{order_id}"), Some(&token), None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(detail_reopened["preview_total_minor"], 35_700);
        assert_eq!(detail_reopened["status"], "OPEN");

        // Generate Bill #1b (35,700), verify overpayment rejection, then reopen table:
        // Petpooja consolidation supersedes unpaid unsplit Bill #1b -> adding Paneer yields ONE consolidated 71,400 invoice!
        let (st, inv1b) = call_json(
            &mut app,
            "POST",
            &format!("/orders/{order_id}/invoice"),
            Some(&token),
            Some(
                serde_json::to_value(CreateInvoiceRequest {
                    doc_type: InvoiceDocType::TaxInvoice,
                    supply_type: SupplyType::B2c,
                    buyer_tax_id: None,
                    tax_jurisdiction_code: None,
                    bill_discount_minor: 0,
                    split_label: None,
                    items: vec![],
                    expected_order_version: None,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(inv1b["total_minor"], 35_700);

        // Overpaying inv1b must be rejected
        let inv1b_id = inv1b["invoice_id"].as_str().unwrap();
        let (st, _) = call_json(
            &mut app,
            "POST",
            &format!("/invoices/{inv1b_id}/payments"),
            Some(&token),
            Some(
                serde_json::to_value(RecordPaymentsRequest {
                    tenders: vec![RecordPaymentRequest {
                        tender_type: "CASH".into(),
                        amount_minor: 40_000,
                        tendered_minor: None,
                        tip_minor: 0,
                        psp_ref: None,
                        idempotency_key: "overpay-1".into(),
                        customer_id: None,
                    }],
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::BAD_REQUEST);

        let (st, _) = call_json(
            &mut app,
            "POST",
            &format!("/tables/{t1_id}/reopen"),
            Some(&token),
            Some(serde_json::to_value(ReopenTableRequest { override_pin: None, expected_version: None }).unwrap()),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        let (st, _) = call_json(
            &mut app,
            "POST",
            &format!("/orders/{order_id}/fire-kot"),
            Some(&token),
            Some(
                serde_json::to_value(FireKotRequest {
                    note: None,
                    cart_items: vec![FireKotCartItemInput {
                        menu_item_id: paneer_id,
                        qty_thousandths: 1000,
                        note: None,
                        seat_number: None,
                        selected_modifiers: vec![],
                    }],
                    charge_ids: vec![],
                    expected_version: None,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        let (st, detail_consolidated) = call_json(&mut app, "GET", &format!("/orders/{order_id}"), Some(&token), None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(detail_consolidated["preview_total_minor"], 71_400);

        // Atomic settle_order creates 1 consolidated invoice (71,400, single Table Fee!) and vacates table
        let (st, settled) = call_json(
            &mut app,
            "POST",
            &format!("/orders/{order_id}/settle"),
            Some(&token),
            Some(serde_json::json!({
                "tenders": [{
                    "tender_type": "CASH",
                    "amount_minor": 71400,
                    "tendered_minor": 72000,
                    "tip_minor": 0,
                    "idempotency_key": "settle-order-cash-1"
                }]
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "settle err: {settled}");
        assert_eq!(settled["order_status"], "CLOSED");
        assert_eq!(settled["total_settled_minor"], 71_400);

        // Partially paid invoice stays preserved across reopen -> Bill #2 must NOT double-charge Table Fee!
        let (st, seat2) = call_json(
            &mut app,
            "POST",
            &format!("/tables/{t1_id}/seat"),
            Some(&token),
            Some(serde_json::json!({ "pax": 2, "guest_name": "SplitTab" })),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let oid2 = seat2["order_id"].as_str().unwrap();
        let (st, _) = call_json(
            &mut app,
            "POST",
            &format!("/orders/{oid2}/fire-kot"),
            Some(&token),
            Some(
                serde_json::to_value(FireKotRequest {
                    note: None,
                    cart_items: vec![FireKotCartItemInput {
                        menu_item_id: paneer_id,
                        qty_thousandths: 1000,
                        note: None,
                        seat_number: None,
                        selected_modifiers: vec![],
                    }],
                    charge_ids: vec![],
                    expected_version: None,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let (st, inv2) = call_json(
            &mut app,
            "POST",
            &format!("/orders/{oid2}/invoice"),
            Some(&token),
            Some(
                serde_json::to_value(CreateInvoiceRequest {
                    doc_type: InvoiceDocType::TaxInvoice,
                    supply_type: SupplyType::B2c,
                    buyer_tax_id: None,
                    tax_jurisdiction_code: None,
                    bill_discount_minor: 0,
                    split_label: None,
                    items: vec![],
                    expected_order_version: None,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let inv2_id = inv2["invoice_id"].as_str().unwrap();
        let (st, _) = call_json(
            &mut app,
            "POST",
            &format!("/invoices/{inv2_id}/payments"),
            Some(&token),
            Some(
                serde_json::to_value(RecordPaymentsRequest {
                    tenders: vec![RecordPaymentRequest {
                        tender_type: "CASH".into(),
                        amount_minor: 10_000,
                        tendered_minor: None,
                        tip_minor: 0,
                        psp_ref: None,
                        idempotency_key: "partial-pay-2".into(),
                        customer_id: None,
                    }],
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let (st, _) = call_json(
            &mut app,
            "POST",
            &format!("/tables/{t1_id}/reopen"),
            Some(&token),
            Some(serde_json::to_value(ReopenTableRequest { override_pin: None, expected_version: None }).unwrap()),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let (st, _) = call_json(
            &mut app,
            "POST",
            &format!("/orders/{oid2}/fire-kot"),
            Some(&token),
            Some(
                serde_json::to_value(FireKotRequest {
                    note: None,
                    cart_items: vec![FireKotCartItemInput {
                        menu_item_id: paneer_id,
                        qty_thousandths: 1000,
                        note: None,
                        seat_number: None,
                        selected_modifiers: vec![],
                    }],
                    charge_ids: vec![],
                    expected_version: None,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let (st, d2) = call_json(&mut app, "GET", &format!("/orders/{oid2}"), Some(&token), None).await;
        assert_eq!(st, StatusCode::OK);
        // Inv2 (35,700, 10k paid => 25,700 due) preserved + supplementary Paneer (35,700, no duplicate Table Fee!)
        assert_eq!(d2["preview_total_minor"], 35_700);
        assert_eq!(d2["balance_due_minor"], 61_400);
        let (st, s2) = call_json(
            &mut app,
            "POST",
            &format!("/orders/{oid2}/settle"),
            Some(&token),
            Some(serde_json::json!({
                "tenders": [{
                    "tender_type": "CASH",
                    "amount_minor": 61400,
                    "tendered_minor": 61400,
                    "tip_minor": 0,
                    "idempotency_key": "settle-order-cash-2"
                }]
            })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "settle2 err: {s2}");
        assert_eq!(s2["order_status"], "CLOSED");
        assert_eq!(s2["total_settled_minor"], 61_400);

        let (st, tbls_after) = call_json(&mut app, "GET", "/tables", Some(&token), None).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(tbls_after[0]["status"], "VACANT");

        // Zero-amount (100% comped) order auto-settles invoice and closes takeaway order immediately
        let (st, comp_ord) = call_json(
            &mut app,
            "POST",
            "/orders",
            Some(&token),
            Some(
                serde_json::to_value(CreateOrderRequest {
                    table_id: None,
                    channel: "TAKEAWAY".into(),
                    created_via: "LAN".into(),
                    pax: None,
                    guest_name: None,
                    guest_phone: None,
                    delivery_address: None,
                    customer_id: None,
                    notes: None,
                    charge_ids: vec![],
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let comp_oid = comp_ord["order_id"].as_str().unwrap();
        let (st, _) = call_json(
            &mut app,
            "POST",
            &format!("/orders/{comp_oid}/fire-kot"),
            Some(&token),
            Some(
                serde_json::to_value(FireKotRequest {
                    note: None,
                    cart_items: vec![FireKotCartItemInput {
                        menu_item_id: dal_id,
                        qty_thousandths: 1000,
                        note: None,
                        seat_number: None,
                        selected_modifiers: vec![],
                    }],
                    charge_ids: vec![],
                    expected_version: None,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        let (st, comp_det) = call_json(&mut app, "GET", &format!("/orders/{comp_oid}"), Some(&token), None).await;
        assert_eq!(st, StatusCode::OK);
        let comp_item_id = Uuid::parse_str(comp_det["items"][0]["id"].as_str().unwrap()).unwrap();
        let (st, _) = call_json(
            &mut app,
            "POST",
            &format!("/orders/{comp_oid}/comp-item"),
            Some(&token),
            Some(
                serde_json::to_value(CompItemRequest {
                    order_item_id: comp_item_id,
                    is_complimentary: true,
                    reason: "VIP".into(),
                    manager_pin: None,
                    expected_version: None,
                })
                .unwrap(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK);

        let (st, comp_settled) = call_json(
            &mut app,
            "POST",
            &format!("/orders/{comp_oid}/settle"),
            Some(&token),
            Some(serde_json::json!({ "tenders": [] })),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "zero settle err: {comp_settled}");
        assert_eq!(comp_settled["order_status"], "CLOSED");
        assert_eq!(comp_settled["total_settled_minor"], 0);
    }
}
