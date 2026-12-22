use std::path::PathBuf;

use chrono::Utc;
use rasava_core::dto::{
    InitializeOutletRequest, InitializeOwnerInput, OrderChannelDto,
    UpsertCancellationReasonRequest, UpsertKitchenStationRequest, UpsertPaymentMethodRequest,
    UpsertPrintProfileRequest, UpsertTaxGroupRequest,
};
use rasava_core::new_uuid_v7;
use rasava_core::tax::{RoundOffMode, TaxComponentDef, TaxPricingMode};
use rasava_local_server::db::{clear_all_data, hash_secret, load_outlet_settings, LocalDb};
use rasava_local_server::routes::settings::initialize_outlet_tx;

fn parse_args() -> (bool, PathBuf) {
    let mut clean = false;
    let mut db_path = std::env::var("RASAVA_DB_PATH")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("./data/rasava_outlet.db"));

    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--clean" => clean = true,
            "--db" => {
                if let Some(p) = args.next() {
                    db_path = PathBuf::from(p);
                }
            }
            _ => {}
        }
    }
    (clean, db_path)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let (clean, db_path) = parse_args();
    let db = LocalDb::open(&db_path)?;
    let now = Utc::now().to_rfc3339();

    db.write(move |conn| {
        if clean {
            clear_all_data(conn)?;
        }

        let gst5_comps = vec![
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
        ];
        let vat20_comps = vec![TaxComponentDef {
            code: "VAT".into(),
            name: "State Alcohol VAT".into(),
            rate_bps: 2000,
            applies_interstate_only: false,
            applies_intrastate_only: false,
        }];

        let init_req = InitializeOutletRequest {
            outlet_code: "N01".into(),
            name: "Rasava Demo Kitchen".into(),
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
            hub_code: "HUB-N01-DEMO".into(),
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
                pin: Some("9999".into()),
            },
            tax_groups: vec![
                UpsertTaxGroupRequest {
                    name: "GST 5%".into(),
                    tax_regime: "GST".into(),
                    components: gst5_comps,
                    is_default: true,
                },
                UpsertTaxGroupRequest {
                    name: "State VAT 20%".into(),
                    tax_regime: "STATE_VAT".into(),
                    components: vat20_comps,
                    is_default: false,
                },
                UpsertTaxGroupRequest {
                    name: "Exempt 0%".into(),
                    tax_regime: "EXEMPT".into(),
                    components: vec![],
                    is_default: false,
                },
            ],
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
                    code: "TAKEAWAY".into(),
                    label: "Takeaway".into(),
                    requires_table: false,
                    requires_address: false,
                    requires_phone: false,
                    is_active: true,
                    display_order: 2,
                },
                OrderChannelDto {
                    code: "DELIVERY".into(),
                    label: "Delivery".into(),
                    requires_table: false,
                    requires_address: true,
                    requires_phone: true,
                    is_active: true,
                    display_order: 3,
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
                    name: "UPI QR / Ref".into(),
                    is_credit: false,
                    requires_reference: false,
                    requires_customer: false,
                    is_active: true,
                    display_order: 2,
                },
                UpsertPaymentMethodRequest {
                    code: "CARD_EDC".into(),
                    name: "Card / EDC".into(),
                    is_credit: false,
                    requires_reference: false,
                    requires_customer: false,
                    is_active: true,
                    display_order: 3,
                },
                UpsertPaymentMethodRequest {
                    code: "KHATA".into(),
                    name: "Khata Credit".into(),
                    is_credit: true,
                    requires_reference: false,
                    requires_customer: true,
                    is_active: true,
                    display_order: 4,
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
                    name: "Tandoor & Grill".into(),
                    display_order: 2,
                    is_active: true,
                },
                UpsertKitchenStationRequest {
                    code: "BAR".into(),
                    name: "Bar & Beverages".into(),
                    display_order: 3,
                    is_active: true,
                },
            ],
            cancellation_reasons: vec![
                UpsertCancellationReasonRequest {
                    reason: "Guest changed mind".into(),
                    display_order: 1,
                    is_active: true,
                },
                UpsertCancellationReasonRequest {
                    reason: "Wrong item punched".into(),
                    display_order: 2,
                    is_active: true,
                },
                UpsertCancellationReasonRequest {
                    reason: "Kitchen out of stock".into(),
                    display_order: 3,
                    is_active: true,
                },
                UpsertCancellationReasonRequest {
                    reason: "Duplicate KOT".into(),
                    display_order: 4,
                    is_active: true,
                },
            ],
            print_profiles: vec![
                UpsertPrintProfileRequest {
                    target: "BILL".into(),
                    receipt_layout: "standard".into(),
                    paper_width_mm: 80,
                    paper_chars_per_line: 42,
                    header_text: "RASAVA DEMO KITCHEN".into(),
                    footer_text: "Thank you for dining with us!".into(),
                    show_tax_breakdown: true,
                    show_customer_details: true,
                    show_kot_item_prices: false,
                    auto_print: true,
                    copies: 1,
                },
                UpsertPrintProfileRequest {
                    target: "KOT".into(),
                    receipt_layout: "compact".into(),
                    paper_width_mm: 80,
                    paper_chars_per_line: 42,
                    header_text: "KITCHEN ORDER TICKET".into(),
                    footer_text: String::new(),
                    show_tax_breakdown: false,
                    show_customer_details: false,
                    show_kot_item_prices: false,
                    auto_print: true,
                    copies: 1,
                },
                UpsertPrintProfileRequest {
                    target: "CANCEL_KOT".into(),
                    receipt_layout: "compact".into(),
                    paper_width_mm: 80,
                    paper_chars_per_line: 42,
                    header_text: "VOID TICKET".into(),
                    footer_text: String::new(),
                    show_tax_breakdown: false,
                    show_customer_details: false,
                    show_kot_item_prices: false,
                    auto_print: true,
                    copies: 1,
                },
            ],
        };

        initialize_outlet_tx(conn, &init_req, &now)?;
        let outlet = load_outlet_settings(conn)?;
        let gst5_id = outlet
            .tax_groups
            .iter()
            .find(|g| g.name == "GST 5%")
            .map(|g| g.id.clone())
            .unwrap();
        let vat20_id = outlet
            .tax_groups
            .iter()
            .find(|g| g.name == "State VAT 20%")
            .map(|g| g.id.clone())
            .unwrap();
        let bill_profile_id = outlet
            .print_profiles
            .iter()
            .find(|p| p.target == "BILL")
            .map(|p| p.id.clone());
        let kot_profile_id = outlet
            .print_profiles
            .iter()
            .find(|p| p.target == "KOT")
            .map(|p| p.id.clone());

        let tx = conn.transaction()?;

        // Printers (insert fallback target 'prt-bill' before 'prt-kitchen')
        tx.execute(
            "INSERT INTO printers (id, name, transport, ip_address, port, paper_spec, print_profile_id, stations_json, fallback_printer_id, opens_cash_drawer, is_active, updated_at)
             VALUES ('prt-bill', 'Billing Counter', 'TCP_9100', '127.0.0.1', 19101, '80mm', ?1, ?2, NULL, 1, 1, ?3)",
            rusqlite::params![
                bill_profile_id,
                serde_json::to_string(&vec!["BILL", "BAR"])?,
                now
            ],
        )?;
        tx.execute(
            "INSERT INTO printers (id, name, transport, ip_address, port, paper_spec, print_profile_id, stations_json, fallback_printer_id, opens_cash_drawer, is_active, updated_at)
             VALUES ('prt-kitchen', 'Main Kitchen', 'TCP_9100', '127.0.0.1', 19100, '80mm', ?1, ?2, 'prt-bill', 0, 1, ?3)",
            rusqlite::params![
                kot_profile_id,
                serde_json::to_string(&vec!["MAIN", "TANDOOR"])?,
                now
            ],
        )?;

        // Starter Custom Roles + Demo Staff
        let manager_role_id = new_uuid_v7().to_string();
        let cashier_role_id = new_uuid_v7().to_string();
        let captain_role_id = new_uuid_v7().to_string();
        let kitchen_role_id = new_uuid_v7().to_string();

        tx.execute(
            "INSERT INTO roles (id, name, description, is_system, is_super_role, permissions_json, max_discount_pct, max_void_minor, updated_at)
             VALUES (?1, 'Manager', 'Full operational management', 0, 0, ?2, 25.0, 500000, ?3)",
            rusqlite::params![
                manager_role_id,
                serde_json::to_string(&vec![
                    "pos.order", "pos.settle", "pos.refund", "pos.void_item", "pos.reopen",
                    "pos.discount", "kds.manage", "menu.manage", "reports.view",
                    "settings.manage", "staff.manage", "customers.manage", "reservations.manage"
                ])?,
                now
            ],
        )?;
        tx.execute(
            "INSERT INTO roles (id, name, description, is_system, is_super_role, permissions_json, max_discount_pct, max_void_minor, updated_at)
             VALUES (?1, 'Cashier', 'Billing and settlements', 0, 0, ?2, 10.0, 0, ?3)",
            rusqlite::params![
                cashier_role_id,
                serde_json::to_string(&vec![
                    "pos.order", "pos.settle", "pos.discount", "kds.manage", "customers.manage", "reservations.manage"
                ])?,
                now
            ],
        )?;
        tx.execute(
            "INSERT INTO roles (id, name, description, is_system, is_super_role, permissions_json, max_discount_pct, max_void_minor, updated_at)
             VALUES (?1, 'Captain', 'Order taking and table service', 0, 0, ?2, 0.0, 0, ?3)",
            rusqlite::params![
                captain_role_id,
                serde_json::to_string(&vec!["pos.order", "kds.manage", "customers.manage", "reservations.manage"])?,
                now
            ],
        )?;
        tx.execute(
            "INSERT INTO roles (id, name, description, is_system, is_super_role, permissions_json, max_discount_pct, max_void_minor, updated_at)
             VALUES (?1, 'Kitchen', 'KDS display operator', 0, 0, ?2, 0.0, 0, ?3)",
            rusqlite::params![
                kitchen_role_id,
                serde_json::to_string(&vec!["kds.manage"])?,
                now
            ],
        )?;

        tx.execute(
            "INSERT INTO staff (id, username, name, role_id, password_hash, pin_hash, explicit_overrides_json, is_active, updated_at)
             VALUES (?1, 'manager', 'Floor Manager', ?2, ?3, ?4, '[]', 1, ?5)",
            rusqlite::params![
                new_uuid_v7().to_string(),
                manager_role_id,
                hash_secret("rasava123"),
                hash_secret("1234"),
                now
            ],
        )?;
        tx.execute(
            "INSERT INTO staff (id, username, name, role_id, password_hash, pin_hash, explicit_overrides_json, is_active, updated_at)
             VALUES (?1, 'waiter1', 'Waiter One', ?2, ?3, ?4, '[]', 1, ?5)",
            rusqlite::params![
                new_uuid_v7().to_string(),
                captain_role_id,
                hash_secret("waiter123"),
                hash_secret("1111"),
                now
            ],
        )?;

        // Menu Categories & Items
        let cat_mains = new_uuid_v7().to_string();
        let cat_bevs = new_uuid_v7().to_string();
        tx.execute(
            "INSERT INTO menu_categories (id, name, display_order, is_active, updated_at) VALUES (?1, 'Mains & Breads', 1, 1, ?2)",
            rusqlite::params![cat_mains, now],
        )?;
        tx.execute(
            "INSERT INTO menu_categories (id, name, display_order, is_active, updated_at) VALUES (?1, 'Beverages & Bar', 2, 1, ?2)",
            rusqlite::params![cat_bevs, now],
        )?;

        let items = [
            (&cat_mains, "Dal Makhani", "101", "VEG", "9963", &gst5_id, "GST", 500, 32_000, "MAIN"),
            (&cat_mains, "Paneer Tikka", "102", "VEG", "9963", &gst5_id, "GST", 500, 34_000, "TANDOOR"),
            (&cat_mains, "Butter Chicken", "103", "NON_VEG", "9963", &gst5_id, "GST", 500, 42_000, "MAIN"),
            (&cat_mains, "Garlic Naan", "104", "VEG", "9963", &gst5_id, "GST", 500, 8_500, "TANDOOR"),
            (&cat_bevs, "Masala Chai", "201", "VEG", "9963", &gst5_id, "GST", 500, 6_000, "MAIN"),
            (&cat_bevs, "Craft Lager Pint", "301", "VEG", "2203", &vat20_id, "STATE_VAT", 2000, 45_000, "BAR"),
        ];
        for (cat_id, name, code, diet, tax_code, tg_id, regime, rate_bps, price_minor, station) in items {
            tx.execute(
                "INSERT INTO menu_items (
                    id, category_id, name, short_code, dietary_type, tax_code, tax_group_id,
                    tax_regime, tax_rate_bps, base_price_minor, kitchen_station, is_available,
                    is_active, modifiers_json, channel_prices_json, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 1, 1, '[]', '[]', ?12)",
                rusqlite::params![
                    new_uuid_v7().to_string(),
                    cat_id,
                    name,
                    code,
                    diet,
                    tax_code,
                    tg_id,
                    regime,
                    rate_bps,
                    price_minor,
                    station,
                    now
                ],
            )?;
        }

        // Floor Sections & Dining Tables
        let sec_main = new_uuid_v7().to_string();
        let sec_bar = new_uuid_v7().to_string();
        tx.execute(
            "INSERT INTO floor_sections (id, name, display_order, updated_at) VALUES (?1, 'MAIN', 1, ?2)",
            rusqlite::params![sec_main, now],
        )?;
        tx.execute(
            "INSERT INTO floor_sections (id, name, display_order, updated_at) VALUES (?1, 'BAR', 2, ?2)",
            rusqlite::params![sec_bar, now],
        )?;

        for code in ["T1", "T2", "T3", "T4", "T5", "B1"] {
            let is_bar = code.starts_with('B');
            tx.execute(
                "INSERT INTO dining_tables (id, section_id, zone_name, table_code, capacity, status, version, updated_at)
                 VALUES (?1, ?2, ?3, ?4, 4, 'VACANT', 1, ?5)",
                rusqlite::params![
                    new_uuid_v7().to_string(),
                    if is_bar { &sec_bar } else { &sec_main },
                    if is_bar { "BAR" } else { "MAIN" },
                    code,
                    now
                ],
            )?;
        }

        tx.commit()?;
        Ok(())
    }).await?;

    println!(
        "Seeded demo outlet into {} (clean={clean}). Logins: owner/owner123, manager/rasava123, waiter1/waiter123",
        db_path.display()
    );
    Ok(())
}
