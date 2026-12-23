use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::numbering::InvoiceDocType;
use crate::tax::{RoundOffMode, SupplyType, TaxComponentAmount, TaxComponentDef, TaxPricingMode};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HealthResponse {
    pub status: String,
    pub initialized: bool,
    pub api_version: String,
    pub hub_code: Option<String>,
    pub outlet_id: Option<Uuid>,
    pub outbox_pending: i64,
    pub clock_skew_warn: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SetupStatusResponse {
    pub initialized: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InitializeOwnerInput {
    pub username: String,
    pub name: String,
    pub password: String,
    pub pin: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InitializeOutletRequest {
    pub outlet_code: String,
    pub name: String,
    pub region_code: String,
    pub country_code: String,
    pub currency_code: String,
    pub currency_symbol: String,
    pub minor_unit_decimals: u8,
    pub locale: String,
    pub license_label: String,
    pub license_no: String,
    pub tax_id: String,
    pub grievance_email: String,
    pub hub_code: String,
    pub device_code: String,
    pub tz_offset_minutes: i32,
    pub day_cutoff_hhmm: String,
    pub fy_start_month: u32,
    pub tax_registration_type: String,
    pub tax_enabled: bool,
    pub tax_pricing_mode: TaxPricingMode,
    pub round_off_mode: RoundOffMode,
    pub invoice_number_template: String,
    pub session_ttl_hours: i64,
    pub kds_warning_min: i64,
    pub kds_overdue_min: i64,
    pub default_credit_term_days: i64,
    pub block_overdue_credit: bool,
    pub owner: InitializeOwnerInput,
    #[serde(default)]
    pub tax_groups: Vec<UpsertTaxGroupRequest>,
    #[serde(default)]
    pub channels: Vec<OrderChannelDto>,
    #[serde(default)]
    pub payment_methods: Vec<UpsertPaymentMethodRequest>,
    #[serde(default)]
    pub kitchen_stations: Vec<UpsertKitchenStationRequest>,
    #[serde(default)]
    pub cancellation_reasons: Vec<UpsertCancellationReasonRequest>,
    #[serde(default)]
    pub print_profiles: Vec<UpsertPrintProfileRequest>,
}

// ---------------------------------------------------------------------------
// Auth, Custom Roles & Staff
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoginRequest {
    pub username: String,
    pub password: String,
    pub device_id: Uuid,
    pub via_route: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PinSwitchRequest {
    pub pin: String,
    pub device_id: Uuid,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoginResponse {
    pub token: String,
    pub user_id: Uuid,
    pub name: String,
    pub username: String,
    pub role_id: String,
    pub role_name: String,
    pub is_super_role: bool,
    pub permissions: Vec<String>,
    pub max_discount_pct: f64,
    pub max_void_minor: i64,
    pub expires_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PermissionDescriptor {
    pub code: String,
    pub label: String,
    pub category: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoleDto {
    pub id: String,
    pub name: String,
    pub description: String,
    pub is_system: bool,
    pub is_super_role: bool,
    pub permissions: Vec<String>,
    pub max_discount_pct: f64,
    pub max_void_minor: i64,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpsertRoleRequest {
    pub name: String,
    pub description: String,
    pub permissions: Vec<String>,
    pub max_discount_pct: f64,
    pub max_void_minor: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StaffDto {
    pub id: String,
    pub username: String,
    pub name: String,
    pub role_id: String,
    pub role_name: String,
    pub explicit_overrides: Vec<String>,
    pub effective_permissions: Vec<String>,
    pub max_discount_pct: f64,
    pub max_void_minor: i64,
    pub has_pin: bool,
    pub is_active: bool,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateStaffRequest {
    pub username: String,
    pub name: String,
    pub role_id: String,
    pub password: String,
    pub pin: Option<String>,
    pub explicit_overrides: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateStaffRequest {
    pub name: String,
    pub role_id: String,
    pub password: Option<String>,
    pub pin: Option<String>,
    pub explicit_overrides: Vec<String>,
    pub is_active: bool,
}

// ---------------------------------------------------------------------------
// Outlet, Global Tax Config, Channels, Charges, Payment Methods, Stations, Reasons, Printers
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaxGroupDto {
    pub id: String,
    pub name: String,
    pub tax_regime: String,
    pub components: Vec<TaxComponentDef>,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpsertTaxGroupRequest {
    pub name: String,
    pub tax_regime: String,
    pub components: Vec<TaxComponentDef>,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AdditionalChargeDto {
    pub id: String,
    pub code: String,
    pub name: String,
    pub calc_mode: String, // FIXED | PERCENT_SUBTOTAL
    pub value_minor_or_bps: i64,
    pub tax_group_id: Option<String>,
    pub applies_channels: Vec<String>,
    pub is_default_enabled: bool,
    pub is_active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpsertAdditionalChargeRequest {
    pub code: String,
    pub name: String,
    pub calc_mode: String,
    pub value_minor_or_bps: i64,
    pub tax_group_id: Option<String>,
    pub applies_channels: Vec<String>,
    pub is_default_enabled: bool,
    pub is_active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrderChannelDto {
    pub code: String,
    pub label: String,
    pub requires_table: bool,
    pub requires_address: bool,
    pub requires_phone: bool,
    pub is_active: bool,
    pub display_order: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PaymentMethodDto {
    pub code: String,
    pub name: String,
    pub is_credit: bool,
    pub requires_reference: bool,
    pub requires_customer: bool,
    pub is_active: bool,
    pub display_order: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpsertPaymentMethodRequest {
    pub code: String,
    pub name: String,
    pub is_credit: bool,
    pub requires_reference: bool,
    pub requires_customer: bool,
    pub is_active: bool,
    pub display_order: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KitchenStationDto {
    pub code: String,
    pub name: String,
    pub display_order: i64,
    pub is_active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpsertKitchenStationRequest {
    pub code: String,
    pub name: String,
    pub display_order: i64,
    pub is_active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CancellationReasonDto {
    pub id: String,
    pub reason: String,
    pub display_order: i64,
    pub is_active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpsertCancellationReasonRequest {
    pub reason: String,
    pub display_order: i64,
    pub is_active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrintProfileDto {
    pub id: String,
    pub target: String,         // BILL | KOT | CANCEL_KOT
    pub receipt_layout: String, // standard | minimal | compact | fine_dining
    pub paper_width_mm: i64,
    pub paper_chars_per_line: i64,
    pub header_text: String,
    pub footer_text: String,
    pub show_tax_breakdown: bool,
    pub show_customer_details: bool,
    pub show_kot_item_prices: bool,
    pub auto_print: bool,
    pub copies: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpsertPrintProfileRequest {
    pub target: String,
    pub receipt_layout: String,
    pub paper_width_mm: i64,
    pub paper_chars_per_line: i64,
    pub header_text: String,
    pub footer_text: String,
    pub show_tax_breakdown: bool,
    pub show_customer_details: bool,
    pub show_kot_item_prices: bool,
    pub auto_print: bool,
    pub copies: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrinterConfigDto {
    pub id: String,
    pub name: String,
    pub transport: String, // TCP_9100 | OS_SYSTEM
    pub ip_address: Option<String>,
    pub port: Option<u16>,
    pub os_printer_name: Option<String>,
    pub paper_spec: String,
    pub print_profile_id: Option<String>,
    pub stations: Vec<String>,
    pub fallback_printer_id: Option<String>,
    pub opens_cash_drawer: bool,
    pub is_active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OutletSettingsDto {
    pub outlet_id: String,
    pub outlet_code: String,
    pub name: String,
    pub region_code: String,
    pub country_code: String,
    pub currency_code: String,
    pub currency_symbol: String,
    pub minor_unit_decimals: u8,
    pub locale: String,
    pub license_label: String,
    pub license_no: String,
    pub tax_id: String,
    pub grievance_email: String,
    pub hub_code: String,
    pub device_code: String,
    pub tz_offset_minutes: i32,
    pub day_cutoff_hhmm: String,
    pub fy_start_month: u32,
    pub tax_registration_type: String,
    pub tax_enabled: bool,
    pub tax_pricing_mode: TaxPricingMode,
    pub round_off_mode: RoundOffMode,
    pub invoice_number_template: String,
    pub session_ttl_hours: i64,
    pub kds_warning_min: i64,
    pub kds_overdue_min: i64,
    pub default_credit_term_days: i64,
    pub block_overdue_credit: bool,
    pub printers: Vec<PrinterConfigDto>,
    pub print_profiles: Vec<PrintProfileDto>,
    pub tax_groups: Vec<TaxGroupDto>,
    pub channels: Vec<OrderChannelDto>,
    pub additional_charges: Vec<AdditionalChargeDto>,
    pub payment_methods: Vec<PaymentMethodDto>,
    pub kitchen_stations: Vec<KitchenStationDto>,
    pub cancellation_reasons: Vec<CancellationReasonDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateOutletSettingsRequest {
    pub name: String,
    pub region_code: String,
    pub country_code: String,
    pub currency_code: String,
    pub currency_symbol: String,
    pub minor_unit_decimals: u8,
    pub locale: String,
    pub license_label: String,
    pub license_no: String,
    pub tax_id: String,
    pub grievance_email: String,
    pub tz_offset_minutes: i32,
    pub day_cutoff_hhmm: String,
    pub fy_start_month: u32,
    pub tax_registration_type: String,
    pub tax_enabled: bool,
    pub tax_pricing_mode: TaxPricingMode,
    pub round_off_mode: RoundOffMode,
    pub invoice_number_template: String,
    pub session_ttl_hours: i64,
    pub kds_warning_min: i64,
    pub kds_overdue_min: i64,
    pub default_credit_term_days: i64,
    pub block_overdue_credit: bool,
}

// ---------------------------------------------------------------------------
// Menu Catalog (Categories, Short Codes, Dietary, Variants/Add-ons, Channels)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MenuCategoryDto {
    pub id: String,
    pub name: String,
    pub display_order: i64,
    pub is_active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpsertMenuCategoryRequest {
    pub name: String,
    pub display_order: i64,
    pub is_active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModifierOptionDto {
    pub id: String,
    pub name: String,
    pub price_delta_minor: i64,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModifierGroupDto {
    pub id: String,
    pub name: String,
    pub selection_type: String, // SINGLE | MULTIPLE
    pub is_required: bool,
    pub min_select: i64,
    pub max_select: i64,
    pub options: Vec<ModifierOptionDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChannelPriceOverride {
    pub channel_code: String,
    pub price_minor: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MenuItemDto {
    pub id: String,
    pub category_id: String,
    pub category_name: String,
    pub name: String,
    pub short_code: Option<String>,
    pub dietary_type: String, // VEG | NON_VEG | EGG | VEGAN | NA
    pub description: Option<String>,
    pub tax_code: String,
    pub tax_group_id: Option<String>,
    pub tax_regime: String,
    pub tax_rate_bps: i32,
    pub base_price_minor: i64,
    pub kitchen_station: String,
    pub is_available: bool,
    pub is_active: bool,
    pub modifiers: Vec<ModifierGroupDto>,
    pub channel_prices: Vec<ChannelPriceOverride>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpsertMenuItemRequest {
    pub category_id: String,
    pub name: String,
    pub short_code: Option<String>,
    pub dietary_type: String,
    pub description: Option<String>,
    pub tax_code: String,
    pub tax_group_id: Option<String>,
    pub tax_regime: String,
    pub tax_rate_bps: i32,
    pub base_price_minor: i64,
    pub kitchen_station: String,
    pub is_available: bool,
    pub is_active: bool,
    pub modifiers: Vec<ModifierGroupDto>,
    pub channel_prices: Vec<ChannelPriceOverride>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToggleMenuAvailabilityRequest {
    pub is_available: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SelectedModifierSnap {
    pub group_name: String,
    pub option_name: String,
    pub price_delta_minor: i64,
}

// ---------------------------------------------------------------------------
// Floor Sections & Dining Tables
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FloorSectionDto {
    pub id: String,
    pub name: String,
    pub display_order: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpsertFloorSectionRequest {
    pub name: String,
    pub display_order: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TableSummary {
    pub id: String,
    pub section_id: String,
    pub zone_name: String,
    pub table_code: String,
    pub capacity: i64,
    pub status: String, // VACANT | OCCUPIED | IN_KITCHEN | SERVED | BILLED
    pub version: i64,
    pub active_order_id: Option<String>,
    pub active_order_number: Option<String>,
    pub current_pax: Option<i64>,
    pub guest_name: Option<String>,
    pub guest_phone: Option<String>,
    pub captain_name: Option<String>,
    pub merged_into_table_id: Option<String>,
    pub merged_into_table_code: Option<String>,
    pub merged_table_codes: Vec<String>,
    pub opened_at: Option<String>,
    pub running_total_minor: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SeatTableRequest {
    pub pax: i64,
    pub guest_name: Option<String>,
    pub guest_phone: Option<String>,
    pub customer_id: Option<Uuid>,
    pub notes: Option<String>,
    pub expected_version: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransferTableRequest {
    pub target_table_id: Uuid,
    pub expected_version: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MergeTablesRequest {
    pub secondary_table_ids: Vec<Uuid>,
    pub expected_version: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReopenTableRequest {
    pub override_pin: Option<String>,
    pub expected_version: Option<i64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct VacateTableRequest {
    pub expected_version: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EditTablePartyRequest {
    pub pax: i64,
    pub guest_name: Option<String>,
    pub guest_phone: Option<String>,
    pub notes: Option<String>,
    pub expected_version: Option<i64>,
}

// ---------------------------------------------------------------------------
// Orders, Local-Cart KOTs, Comps/Voids, Petpooja 1->N Split Invoices & Multi-Tender Settlement
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateOrderRequest {
    pub table_id: Option<Uuid>,
    pub channel: String,
    pub created_via: String,
    pub pax: Option<i64>,
    pub guest_name: Option<String>,
    pub guest_phone: Option<String>,
    pub delivery_address: Option<String>,
    pub customer_id: Option<Uuid>,
    pub notes: Option<String>,
    #[serde(default)]
    pub charge_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateOrderGuestRequest {
    pub pax: Option<i64>,
    pub guest_name: Option<String>,
    pub guest_phone: Option<String>,
    pub delivery_address: Option<String>,
    pub customer_id: Option<Uuid>,
    pub notes: Option<String>,
    pub expected_version: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateDispatchStatusRequest {
    pub dispatch_status: String, // PENDING | PREPARING | READY | DISPATCHED | DELIVERED
    pub expected_version: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApplyOrderChargesRequest {
    pub charge_ids: Vec<String>,
    pub expected_version: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AddOrderItemRequest {
    pub menu_item_id: Uuid,
    pub qty_thousandths: i64,
    pub note: Option<String>,
    pub seat_number: Option<i32>,
    #[serde(default)]
    pub selected_modifiers: Vec<SelectedModifierSnap>,
    pub expected_version: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateOrderItemRequest {
    pub qty_thousandths: Option<i64>,
    pub note: Option<String>,
    pub seat_number: Option<i32>,
    pub expected_version: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApplyOrderDiscountRequest {
    pub discount_minor: i64,
    pub manager_pin: Option<String>,
    pub expected_version: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppliedChargeView {
    pub charge_id: String,
    pub code: String,
    pub name: String,
    pub amount_minor: i64,
    pub tax_minor: i64,
    #[serde(default)]
    pub invoiced_amount_minor: i64,
    #[serde(default)]
    pub invoiced_tax_minor: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrderItemView {
    pub id: String,
    pub menu_item_id: String,
    pub name: String,
    pub tax_code: String,
    pub tax_regime: String,
    pub tax_rate_bps: i32,
    pub kitchen_station: String,
    pub qty_thousandths: i64,
    pub invoiced_qty_th: i64,
    pub unit_price_minor: i64,
    pub discount_minor: i64,
    pub is_complimentary: bool,
    pub complimentary_reason: Option<String>,
    pub seat_number: Option<i32>,
    pub selected_modifiers: Vec<SelectedModifierSnap>,
    pub note: Option<String>,
    pub kot_status: String,
    pub void_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrderInvoiceSummary {
    pub id: String,
    pub doc_type: String,
    pub invoice_number: String,
    pub split_label: Option<String>,
    #[serde(default)]
    pub split_group_id: Option<String>,
    pub taxable_minor: i64,
    pub tax_total_minor: i64,
    pub round_off_minor: i64,
    pub total_minor: i64,
    pub paid_minor: i64,
    pub refunded_minor: i64,
    pub status: String,
    pub reprint_count: i64,
    pub issued_at: String,
    pub tax_breakdown: Vec<TaxComponentAmount>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrderSummaryView {
    pub id: String,
    pub order_number: String,
    pub business_date: String,
    pub table_id: Option<String>,
    pub table_code: Option<String>,
    pub channel: String,
    pub status: String,
    pub delivery_dispatch_status: Option<String>,
    pub version: i64,
    pub guest_name: Option<String>,
    pub guest_phone: Option<String>,
    pub discount_minor: i64,
    pub opened_at: String,
    pub item_count: i64,
    pub estimated_total_minor: i64,
    pub invoiced_total_minor: i64,
    pub paid_minor: i64,
    pub payment_status: String, // UNPAID | PARTIAL | PAID | CREDIT
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InvoiceReceiptLineDto {
    pub item_name: String,
    pub tax_code: String,
    pub qty_thousandths: i64,
    pub taxable_minor: i64,
    pub tax_total_minor: i64,
    pub components: Vec<TaxComponentAmount>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InvoiceReceiptDto {
    pub is_proforma: bool,
    pub invoice_id: Option<String>,
    pub invoice_number: String,
    pub doc_type: String,
    #[serde(default)]
    pub split_label: Option<String>,
    pub invoice_date: String,
    pub issued_at: String,
    pub supply_type: String,
    pub buyer_tax_id: Option<String>,
    pub outlet_name: String,
    pub license_label: String,
    pub license_no: String,
    pub tax_id: String,
    pub currency_code: String,
    pub currency_symbol: String,
    pub minor_unit_decimals: u8,
    pub order_number: String,
    pub table_code: Option<String>,
    pub channel: String,
    pub taxable_minor: i64,
    pub tax_total_minor: i64,
    pub round_off_minor: i64,
    pub total_minor: i64,
    pub paid_minor: i64,
    #[serde(default)]
    pub tendered_minor: i64,
    pub reprint_count: i64,
    pub header_text: String,
    pub footer_text: String,
    pub show_tax_breakdown: bool,
    pub show_customer_details: bool,
    pub receipt_layout: String,
    pub tax_breakdown: Vec<TaxComponentAmount>,
    pub lines: Vec<InvoiceReceiptLineDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrderDetailView {
    pub id: String,
    pub order_number: String,
    pub business_date: String,
    pub table_id: Option<String>,
    pub table_code: Option<String>,
    pub channel: String,
    pub status: String,
    pub delivery_dispatch_status: Option<String>,
    pub version: i64,
    pub pax: Option<i64>,
    pub customer_id: Option<String>,
    pub guest_name: Option<String>,
    pub guest_phone: Option<String>,
    pub delivery_address: Option<String>,
    pub notes: Option<String>,
    pub discount_minor: i64,
    pub opened_at: String,
    pub items: Vec<OrderItemView>,
    pub kots: Vec<KdsTicketView>,
    pub invoices: Vec<OrderInvoiceSummary>,
    pub applied_charges: Vec<AppliedChargeView>,
    pub preview_subtotal_minor: i64,
    #[serde(default)]
    pub preview_discount_minor: i64,
    pub preview_tax_minor: i64,
    pub preview_charges_minor: i64,
    #[serde(default)]
    pub preview_round_off_minor: i64,
    pub preview_total_minor: i64,
    pub preview_tax_breakdown: Vec<TaxComponentAmount>,
    #[serde(default)]
    pub invoiced_total_minor: i64,
    #[serde(default)]
    pub paid_total_minor: i64,
    #[serde(default)]
    pub unpaid_invoices_due_minor: i64,
    #[serde(default)]
    pub balance_due_minor: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FireKotCartItemInput {
    pub menu_item_id: Uuid,
    pub qty_thousandths: i64,
    pub note: Option<String>,
    pub seat_number: Option<i32>,
    #[serde(default)]
    pub selected_modifiers: Vec<SelectedModifierSnap>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FireKotRequest {
    pub note: Option<String>,
    #[serde(default)]
    pub cart_items: Vec<FireKotCartItemInput>,
    #[serde(default)]
    pub charge_ids: Vec<String>,
    pub expected_version: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FireKotResponse {
    pub order_id: Uuid,
    pub order_version: i64,
    pub kots: Vec<FiredKotSummary>,
    pub floor_seq: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FiredKotSummary {
    pub kot_id: Uuid,
    pub kot_number: String,
    pub station: String,
    pub kot_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KdsTicketItemView {
    pub order_item_id: String,
    pub name: String,
    pub qty_delta_th: i64,
    pub selected_modifiers: Vec<SelectedModifierSnap>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KdsTicketView {
    pub kot_id: String,
    pub order_id: String,
    pub order_number: String,
    pub table_code: Option<String>,
    pub kot_number: String,
    pub station: String,
    pub kot_type: String,
    pub kds_status: String,
    pub fired_at: String,
    pub items: Vec<KdsTicketItemView>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoidItemRequest {
    pub order_item_id: Uuid,
    /// Optional partial quantity in thousandths; omit to void the entire remaining qty.
    pub qty_thousandths: Option<i64>,
    pub void_reason: String,
    pub manager_pin: Option<String>,
    pub expected_version: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompItemRequest {
    pub order_item_id: Uuid,
    pub is_complimentary: bool,
    pub reason: String,
    pub manager_pin: Option<String>,
    pub expected_version: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CancelOrderRequest {
    pub reason: String,
    pub manager_pin: Option<String>,
    pub expected_version: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InvoiceLineSplitInput {
    pub order_item_id: Uuid,
    /// If None, invoices all remaining unbilled quantity of `order_item_id`.
    pub qty_thousandths: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateInvoiceRequest {
    pub doc_type: InvoiceDocType,
    pub supply_type: SupplyType,
    pub buyer_tax_id: Option<String>,
    pub tax_jurisdiction_code: Option<String>,
    pub bill_discount_minor: i64,
    pub split_label: Option<String>,
    /// Empty means bill all remaining unbilled quantities on the order.
    #[serde(default)]
    pub items: Vec<InvoiceLineSplitInput>,
    pub expected_order_version: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "SCREAMING_SNAKE_CASE")]
pub enum BatchSplitMode {
    Equal { parts: usize },
    Percentages { bps_shares: Vec<i32> },
    Amounts { minor_shares: Vec<i64> },
    Items { groups: Vec<Vec<InvoiceLineSplitInput>> },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SplitInvoicesRequest {
    pub split: BatchSplitMode,
    pub doc_type: InvoiceDocType,
    pub supply_type: SupplyType,
    pub buyer_tax_id: Option<String>,
    pub tax_jurisdiction_code: Option<String>,
    #[serde(default)]
    pub split_labels: Vec<String>,
    pub expected_order_version: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SplitInvoicePreviewPart {
    pub label: String,
    pub taxable_minor: i64,
    pub tax_total_minor: i64,
    pub round_off_minor: i64,
    pub total_minor: i64,
    pub tax_breakdown: Vec<TaxComponentAmount>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SplitPreviewResponse {
    pub parts: Vec<SplitInvoicePreviewPart>,
    pub combined_total_minor: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateInvoiceResponse {
    pub invoice_id: Uuid,
    pub invoice_number: String,
    pub taxable_minor: i64,
    pub tax_total_minor: i64,
    pub round_off_minor: i64,
    pub total_minor: i64,
    pub tax_breakdown: Vec<TaxComponentAmount>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchSplitInvoicesResponse {
    pub invoices: Vec<CreateInvoiceResponse>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecordPaymentRequest {
    pub tender_type: String,
    pub amount_minor: i64,
    #[serde(default)]
    pub tendered_minor: Option<i64>,
    pub tip_minor: i64,
    pub psp_ref: Option<String>,
    pub idempotency_key: String,
    pub customer_id: Option<Uuid>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecordPaymentsRequest {
    pub tenders: Vec<RecordPaymentRequest>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CancelInvoiceRequest {
    pub reason: Option<String>,
    pub manager_pin: Option<String>,
    pub expected_order_version: Option<i64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ReopenOrderRequest {
    pub override_pin: Option<String>,
    pub expected_version: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SettleOrderRequest {
    #[serde(default)]
    pub tenders: Vec<RecordPaymentRequest>,
    pub doc_type: Option<InvoiceDocType>,
    pub supply_type: Option<SupplyType>,
    pub buyer_tax_id: Option<String>,
    pub tax_jurisdiction_code: Option<String>,
    pub bill_discount_minor: Option<i64>,
    pub expected_order_version: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SettleOrderResponse {
    pub order_id: Uuid,
    pub order_status: String,
    pub settled_invoice_ids: Vec<Uuid>,
    pub primary_invoice_id: Option<Uuid>,
    pub total_settled_minor: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RefundInvoiceRequest {
    pub amount_minor: i64,
    pub tender_type: String,
    pub reason: String,
    pub manager_pin: Option<String>,
    #[serde(default)]
    pub parent_payment_id: Option<Uuid>,
}

// ---------------------------------------------------------------------------
// Customers, Addresses & Credit Accounts (Khata)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomerAddressDto {
    pub id: String,
    pub label: String,
    pub address_line: String,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpsertCustomerAddressRequest {
    pub label: String,
    pub address_line: String,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomerDto {
    pub id: String,
    pub phone_e164: Option<String>,
    pub display_name: String,
    pub email: Option<String>,
    pub addresses: Vec<CustomerAddressDto>,
    pub credit_limit_minor: i64,
    pub credit_balance_minor: i64,
    pub is_credit_allowed: bool,
    pub is_blocked: bool,
    pub notes: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpsertCustomerRequest {
    pub phone_e164: Option<String>,
    pub display_name: String,
    pub email: Option<String>,
    #[serde(default)]
    pub addresses: Vec<UpsertCustomerAddressRequest>,
    pub credit_limit_minor: i64,
    #[serde(default = "default_true")]
    pub is_credit_allowed: bool,
    #[serde(default)]
    pub is_blocked: bool,
    pub notes: Option<String>,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomerLedgerEntryDto {
    pub id: String,
    pub customer_id: String,
    pub entry_type: String, // DEBIT_SALE | CREDIT_PAYMENT | ADJUSTMENT
    pub amount_minor: i64,
    pub tender_type: Option<String>,
    pub reference_id: Option<String>,
    pub note: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SettleCreditRequest {
    pub amount_minor: i64,
    pub tender_type: String,
    pub note: Option<String>,
}

// ---------------------------------------------------------------------------
// Reservations & Waitlist
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReservationDto {
    pub id: String,
    pub guest_name: String,
    pub guest_phone: String,
    pub party_size: i64,
    pub reserved_for: String,
    pub grace_extended_min: i64,
    pub table_id: Option<String>,
    pub table_code: Option<String>,
    pub status: String, // CONFIRMED | SEATED | CANCELLED | NO_SHOW
    pub notes: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateReservationRequest {
    pub guest_name: String,
    pub guest_phone: String,
    pub party_size: i64,
    pub reserved_for: String,
    pub table_id: Option<Uuid>,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateReservationStatusRequest {
    pub status: String,
    pub table_id: Option<Uuid>,
    pub extend_grace_min: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReservationAvailabilityResponse {
    pub available_table_ids: Vec<String>,
    pub available_table_codes: Vec<String>,
    pub suggested_table_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WaitlistEntryDto {
    pub id: String,
    pub guest_name: String,
    pub guest_phone: String,
    pub party_size: i64,
    pub quoted_wait_min: i64,
    pub status: String, // WAITING | SEATED | CANCELLED | NO_SHOW
    pub notes: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateWaitlistRequest {
    pub guest_name: String,
    pub guest_phone: String,
    pub party_size: i64,
    pub quoted_wait_min: i64,
    pub notes: Option<String>,
}

// ---------------------------------------------------------------------------
// Reports (Sales, Item Mix, Tax, Audit — No Shift Logic, No Inventory Logic)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChannelSalesRow {
    pub channel: String,
    pub orders_count: i64,
    pub gross_minor: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TenderSalesRow {
    pub tender_type: String,
    pub count: i64,
    pub amount_minor: i64,
    pub tips_minor: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SalesSummaryReport {
    pub from_date: String,
    pub to_date: String,
    pub orders_count: i64,
    pub invoices_count: i64,
    pub credit_notes_count: i64,
    pub refunds_minor: i64,
    pub gross_sales_minor: i64,
    pub discounts_minor: i64,
    pub tax_total_minor: i64,
    pub net_sales_minor: i64,
    pub by_channel: Vec<ChannelSalesRow>,
    pub by_tender: Vec<TenderSalesRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ItemSalesRow {
    pub menu_item_id: String,
    pub item_name: String,
    pub qty_thousandths: i64,
    pub gross_minor: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ItemSalesReport {
    pub from_date: String,
    pub to_date: String,
    pub total_items_qty_th: i64,
    pub total_gross_minor: i64,
    pub rows: Vec<ItemSalesRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaxSummaryRow {
    pub code: String,
    pub name: String,
    pub rate_bps: i32,
    pub taxable_minor: i64,
    pub tax_amount_minor: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaxSummaryReport {
    pub from_date: String,
    pub to_date: String,
    pub total_taxable_minor: i64,
    pub total_tax_minor: i64,
    pub rows: Vec<TaxSummaryRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditEventRow {
    pub kind: String, // VOID_ITEM | CANCEL_ORDER | COMP_ITEM | CREDIT_NOTE | REFUND | REPRINT
    pub reference: String,
    pub actor_name: String,
    pub approver_name: Option<String>,
    pub amount_minor: i64,
    pub reason: String,
    pub occurred_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditReport {
    pub from_date: String,
    pub to_date: String,
    pub voided_items_count: i64,
    pub comp_items_count: i64,
    pub cancelled_orders_count: i64,
    pub credit_notes_count: i64,
    pub refunds_count: i64,
    pub total_audit_amount_minor: i64,
    pub events: Vec<AuditEventRow>,
}

// ---------------------------------------------------------------------------
// Printing & Real-Time WebSocket Events
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrintJobView {
    pub id: String,
    pub printer_id: String,
    pub job_kind: String,
    pub status: String,
    pub attempts: i64,
    pub last_error: Option<String>,
    pub payload: serde_json::Value,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AckPrintJobRequest {
    pub success: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WsFloorEvent {
    pub floor_seq: i64,
    pub topics: Vec<String>,
    pub event_type: String,
    pub order_id: Option<Uuid>,
    pub table_id: Option<Uuid>,
    pub payload: serde_json::Value,
}
