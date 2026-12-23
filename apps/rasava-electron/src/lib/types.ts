export type WsConnectionStatus = 'connecting' | 'connected' | 'disconnected';

export interface CartLine {
  key: string;
  item: MenuItemDto;
  qty: number;
  note: string;
  selected_modifiers: SelectedModifierSnap[];
}

export interface TerminalConfig {
  deviceId: string;
  serverUrl: string;
  hubCode: string;
  outletName: string;
  authToken: string | null;
}

export interface DiscoveredHub {
  instanceName: string;
  hubCode: string;
  outletCode: string;
  outletName: string;
  apiVersion: string;
  initialized?: boolean;
  source?: 'mdns' | 'loopback';
  host: string;
  port: number;
  url: string;
  lastSeenAt: string;
}

export interface HealthResponse {
  status: string;
  initialized: boolean;
  api_version: string;
  hub_code: string | null;
  outlet_id: string | null;
  outbox_pending: number;
  clock_skew_warn: boolean;
}

export interface SetupStatusResponse {
  initialized: boolean;
}

export interface LoginResponse {
  token: string;
  user_id: string;
  name: string;
  username: string;
  role_id: string;
  role_name: string;
  is_super_role: boolean;
  permissions: string[];
  max_discount_pct: number;
  max_void_minor: number;
  expires_at: string;
}

export type TaxPricingMode = 'EXCLUSIVE' | 'INCLUSIVE';
export type RoundOffMode = 'NEAREST_WHOLE' | 'NEAREST_HALF' | 'NONE';

export interface TaxComponentDef {
  code: string;
  name: string;
  rate_bps: number;
  applies_interstate_only: boolean;
  applies_intrastate_only: boolean;
}

export interface TaxGroupDto {
  id: string;
  name: string;
  tax_regime: string;
  components: TaxComponentDef[];
  is_default: boolean;
}

export interface OrderChannelDto {
  code: string;
  label: string;
  requires_table: boolean;
  requires_address: boolean;
  requires_phone: boolean;
  is_active: boolean;
  display_order: number;
}

export interface PaymentMethodDto {
  code: string;
  name: string;
  is_credit: boolean;
  requires_reference: boolean;
  requires_customer: boolean;
  is_active: boolean;
  display_order: number;
}

export interface KitchenStationDto {
  code: string;
  name: string;
  display_order: number;
  is_active: boolean;
}

export interface CancellationReasonDto {
  id: string;
  reason: string;
  display_order: number;
  is_active: boolean;
}

export interface PrintProfileDto {
  id: string;
  target: string;
  receipt_layout: string;
  paper_width_mm: number;
  paper_chars_per_line: number;
  header_text: string;
  footer_text: string;
  show_tax_breakdown: boolean;
  show_customer_details: boolean;
  show_kot_item_prices: boolean;
  auto_print: boolean;
  copies: number;
}

export interface PrinterConfigDto {
  id: string;
  name: string;
  transport: string;
  ip_address: string | null;
  port: number | null;
  os_printer_name: string | null;
  paper_spec: string;
  print_profile_id: string | null;
  stations: string[];
  fallback_printer_id: string | null;
  opens_cash_drawer: boolean;
  is_active: boolean;
}

export interface AdditionalChargeDto {
  id: string;
  code: string;
  name: string;
  calc_mode: string;
  value_minor_or_bps: number;
  tax_group_id: string | null;
  applies_channels: string[];
  is_default_enabled: boolean;
  is_active: boolean;
}

export interface OutletSettingsDto {
  outlet_id: string;
  outlet_code: string;
  name: string;
  region_code: string;
  country_code: string;
  currency_code: string;
  currency_symbol: string;
  minor_unit_decimals: number;
  locale: string;
  license_label: string;
  license_no: string;
  tax_id: string;
  grievance_email: string;
  hub_code: string;
  device_code: string;
  tz_offset_minutes: number;
  day_cutoff_hhmm: string;
  fy_start_month: number;
  tax_registration_type: string;
  tax_enabled: boolean;
  tax_pricing_mode: TaxPricingMode;
  round_off_mode: RoundOffMode;
  invoice_number_template: string;
  session_ttl_hours: number;
  kds_warning_min: number;
  kds_overdue_min: number;
  default_credit_term_days: number;
  block_overdue_credit: boolean;
  printers: PrinterConfigDto[];
  print_profiles: PrintProfileDto[];
  tax_groups: TaxGroupDto[];
  channels: OrderChannelDto[];
  additional_charges: AdditionalChargeDto[];
  payment_methods: PaymentMethodDto[];
  kitchen_stations: KitchenStationDto[];
  cancellation_reasons: CancellationReasonDto[];
}

export interface InitializeOutletRequest {
  outlet_code: string;
  name: string;
  region_code: string;
  country_code: string;
  currency_code: string;
  currency_symbol: string;
  minor_unit_decimals: number;
  locale: string;
  license_label: string;
  license_no: string;
  tax_id: string;
  grievance_email: string;
  hub_code: string;
  device_code: string;
  tz_offset_minutes: number;
  day_cutoff_hhmm: string;
  fy_start_month: number;
  tax_registration_type: string;
  tax_enabled: boolean;
  tax_pricing_mode: TaxPricingMode;
  round_off_mode: RoundOffMode;
  invoice_number_template: string;
  session_ttl_hours: number;
  kds_warning_min: number;
  kds_overdue_min: number;
  default_credit_term_days: number;
  block_overdue_credit: boolean;
  owner: {
    username: string;
    name: string;
    password: string;
    pin: string | null;
  };
  tax_groups: Array<Omit<TaxGroupDto, 'id'>>;
  channels: OrderChannelDto[];
  payment_methods: PaymentMethodDto[];
  kitchen_stations: KitchenStationDto[];
  cancellation_reasons: Array<Omit<CancellationReasonDto, 'id'>>;
  print_profiles: Array<Omit<PrintProfileDto, 'id'>>;
}

export interface TableSummary {
  id: string;
  section_id: string;
  zone_name: string;
  table_code: string;
  capacity: number;
  status: string;
  version: number;
  active_order_id: string | null;
  active_order_number: string | null;
  current_pax: number | null;
  guest_name: string | null;
  guest_phone: string | null;
  captain_name: string | null;
  merged_into_table_id: string | null;
  merged_into_table_code: string | null;
  merged_table_codes: string[];
  opened_at: string | null;
  running_total_minor: number;
}

export interface ModifierOptionDto {
  id: string;
  name: string;
  price_delta_minor: number;
  is_default: boolean;
}

export interface ModifierGroupDto {
  id: string;
  name: string;
  selection_type: 'SINGLE' | 'MULTIPLE' | string;
  is_required: boolean;
  min_select: number;
  max_select: number;
  options: ModifierOptionDto[];
}

export interface ChannelPriceOverride {
  channel_code: string;
  price_minor: number;
}

export interface SelectedModifierSnap {
  group_name: string;
  option_name: string;
  price_delta_minor: number;
}

export interface MenuCategoryDto {
  id: string;
  name: string;
  display_order: number;
  is_active: boolean;
}

export interface MenuItemDto {
  id: string;
  category_id: string;
  category_name: string;
  name: string;
  short_code: string | null;
  dietary_type: string;
  description: string | null;
  tax_code: string;
  tax_group_id: string | null;
  tax_regime: string;
  tax_rate_bps: number;
  base_price_minor: number;
  kitchen_station: string;
  is_available: boolean;
  is_active: boolean;
  modifiers?: ModifierGroupDto[];
  channel_prices?: ChannelPriceOverride[];
}

export interface FloorSectionDto {
  id: string;
  name: string;
  display_order: number;
}

export interface TaxComponentAmount {
  code: string;
  name: string;
  rate_bps: number;
  taxable_minor: number;
  amount_minor: number;
}

export type InvoiceDocType = 'TAX_INVOICE' | 'CREDIT_NOTE' | 'BILL_OF_SUPPLY';
export type SupplyType = 'B2C' | 'B2B';

export interface AppliedChargeView {
  charge_id: string;
  code: string;
  name: string;
  amount_minor: number;
  tax_minor: number;
  invoiced_amount_minor?: number;
  invoiced_tax_minor?: number;
}

export interface OrderItemView {
  id: string;
  menu_item_id: string;
  name: string;
  tax_code: string;
  tax_regime: string;
  tax_rate_bps: number;
  kitchen_station: string;
  qty_thousandths: number;
  invoiced_qty_th: number;
  unit_price_minor: number;
  discount_minor: number;
  is_complimentary: boolean;
  complimentary_reason: string | null;
  seat_number: number | null;
  selected_modifiers: SelectedModifierSnap[];
  note: string | null;
  kot_status: string;
  void_reason: string | null;
}

export interface OrderInvoiceSummary {
  id: string;
  doc_type: string;
  invoice_number: string;
  split_label: string | null;
  split_group_id?: string | null;
  taxable_minor: number;
  tax_total_minor: number;
  round_off_minor: number;
  total_minor: number;
  paid_minor: number;
  refunded_minor: number;
  status: string;
  reprint_count: number;
  issued_at: string;
  tax_breakdown: TaxComponentAmount[];
}

export interface OrderDetailView {
  id: string;
  order_number: string;
  business_date: string;
  table_id: string | null;
  table_code: string | null;
  channel: string;
  status: string;
  delivery_dispatch_status: string | null;
  version: number;
  pax: number | null;
  customer_id: string | null;
  guest_name: string | null;
  guest_phone: string | null;
  delivery_address: string | null;
  notes: string | null;
  discount_minor: number;
  opened_at: string;
  items: OrderItemView[];
  kots: KdsTicketView[];
  invoices: OrderInvoiceSummary[];
  applied_charges: AppliedChargeView[];
  preview_subtotal_minor: number;
  preview_discount_minor?: number;
  preview_tax_minor: number;
  preview_charges_minor: number;
  preview_round_off_minor?: number;
  preview_total_minor: number;
  preview_tax_breakdown: TaxComponentAmount[];
  invoiced_total_minor?: number;
  paid_total_minor?: number;
  unpaid_invoices_due_minor?: number;
  balance_due_minor?: number;
}

export interface SettleOrderResponse {
  order_id: string;
  order_status: string;
  settled_invoice_ids: string[];
  primary_invoice_id: string | null;
  total_settled_minor: number;
}

export interface InvoiceReceiptLineDto {
  item_name: string;
  tax_code: string;
  qty_thousandths: number;
  taxable_minor: number;
  tax_total_minor: number;
  components: TaxComponentAmount[];
}

export interface InvoiceReceiptDto {
  is_proforma: boolean;
  invoice_id: string | null;
  invoice_number: string;
  doc_type: string;
  split_label?: string | null;
  invoice_date: string;
  issued_at: string;
  supply_type: string;
  buyer_tax_id: string | null;
  outlet_name: string;
  license_label: string;
  license_no: string;
  tax_id: string;
  currency_code: string;
  currency_symbol: string;
  minor_unit_decimals: number;
  order_number: string;
  table_code: string | null;
  channel: string;
  taxable_minor: number;
  tax_total_minor: number;
  round_off_minor: number;
  total_minor: number;
  paid_minor: number;
  tendered_minor?: number;
  reprint_count: number;
  header_text: string;
  footer_text: string;
  show_tax_breakdown: boolean;
  show_customer_details: boolean;
  receipt_layout: string;
  tax_breakdown: TaxComponentAmount[];
  lines: InvoiceReceiptLineDto[];
}

export interface InvoiceLineSplitInput {
  order_item_id: string;
  qty_thousandths?: number | null;
}

export type BatchSplitMode =
  | { mode: 'EQUAL'; parts: number }
  | { mode: 'PERCENTAGES'; bps_shares: number[] }
  | { mode: 'AMOUNTS'; minor_shares: number[] }
  | { mode: 'ITEMS'; groups: InvoiceLineSplitInput[][] };

export interface SplitInvoicePreviewPart {
  label: string;
  taxable_minor: number;
  tax_total_minor: number;
  round_off_minor: number;
  total_minor: number;
  tax_breakdown: TaxComponentAmount[];
}

export interface SplitPreviewResponse {
  parts: SplitInvoicePreviewPart[];
  combined_total_minor: number;
}

export interface CreateInvoiceResponse {
  invoice_id: string;
  invoice_number: string;
  taxable_minor: number;
  tax_total_minor: number;
  round_off_minor: number;
  total_minor: number;
  tax_breakdown: TaxComponentAmount[];
}

export interface BatchSplitInvoicesResponse {
  invoices: CreateInvoiceResponse[];
}

export interface CustomerAddressDto {
  id: string;
  label: string;
  address_line: string;
  is_default: boolean;
}

export interface CustomerDto {
  id: string;
  phone_e164: string | null;
  display_name: string;
  email: string | null;
  addresses: CustomerAddressDto[];
  credit_limit_minor: number;
  credit_balance_minor: number;
  is_credit_allowed: boolean;
  is_blocked: boolean;
  notes: string | null;
  updated_at: string;
}

export interface CustomerLedgerEntryDto {
  id: string;
  customer_id: string;
  entry_type: string;
  amount_minor: number;
  tender_type: string | null;
  reference_id: string | null;
  note: string | null;
  created_at: string;
}

export interface ReservationDto {
  id: string;
  guest_name: string;
  guest_phone: string;
  party_size: number;
  reserved_for: string;
  grace_extended_min: number;
  table_id: string | null;
  table_code: string | null;
  status: string;
  notes: string | null;
  created_at: string;
}

export interface ReservationAvailabilityResponse {
  available_table_ids: string[];
  available_table_codes: string[];
  suggested_table_id: string | null;
}

export interface WaitlistEntryDto {
  id: string;
  guest_name: string;
  guest_phone: string;
  party_size: number;
  quoted_wait_min: number;
  status: string;
  notes: string | null;
  created_at: string;
}

export interface SalesSummaryReport {
  from_date: string;
  to_date: string;
  orders_count: number;
  invoices_count: number;
  credit_notes_count: number;
  refunds_minor: number;
  gross_sales_minor: number;
  discounts_minor: number;
  tax_total_minor: number;
  net_sales_minor: number;
  by_channel: Array<{ channel: string; orders_count: number; gross_minor: number }>;
  by_tender: Array<{ tender_type: string; count: number; amount_minor: number; tips_minor: number }>;
}

export interface ItemSalesReport {
  from_date: string;
  to_date: string;
  total_items_qty_th: number;
  total_gross_minor: number;
  rows: Array<{ menu_item_id: string; item_name: string; qty_thousandths: number; gross_minor: number }>;
}

export interface TaxSummaryReport {
  from_date: string;
  to_date: string;
  total_taxable_minor: number;
  total_tax_minor: number;
  rows: Array<{ code: string; name: string; rate_bps: number; taxable_minor: number; tax_amount_minor: number }>;
}

export interface AuditReport {
  from_date: string;
  to_date: string;
  voided_items_count: number;
  comp_items_count: number;
  cancelled_orders_count: number;
  credit_notes_count: number;
  refunds_count: number;
  total_audit_amount_minor: number;
  events: Array<{
    kind: string;
    reference: string;
    actor_name: string;
    approver_name: string | null;
    amount_minor: number;
    reason: string;
    occurred_at: string;
  }>;
}

export interface PermissionDescriptor {
  code: string;
  label: string;
  category: string;
}

export interface RoleDto {
  id: string;
  name: string;
  description: string;
  is_system: boolean;
  is_super_role: boolean;
  permissions: string[];
  max_discount_pct: number;
  max_void_minor: number;
  updated_at: string;
}

export interface StaffDto {
  id: string;
  username: string;
  name: string;
  role_id: string;
  role_name: string;
  explicit_overrides: string[];
  effective_permissions: string[];
  max_discount_pct: number;
  max_void_minor: number;
  has_pin: boolean;
  is_active: boolean;
  updated_at: string;
}

export interface PrintJobView {
  id: string;
  printer_id: string;
  job_kind: string;
  status: string;
  attempts: number;
  last_error: string | null;
  payload: unknown;
  created_at: string;
}

export interface OrderSummaryView {
  id: string;
  order_number: string;
  business_date: string;
  table_id: string | null;
  table_code: string | null;
  channel: string;
  status: string;
  delivery_dispatch_status: string | null;
  version: number;
  guest_name: string | null;
  guest_phone: string | null;
  discount_minor: number;
  opened_at: string;
  item_count: number;
  estimated_total_minor: number;
  invoiced_total_minor: number;
  paid_minor: number;
  payment_status: string;
}

export interface KdsTicketView {
  kot_id: string;
  order_id: string;
  order_number: string;
  table_code: string | null;
  kot_number: string;
  station: string;
  kot_type: string;
  kds_status: string;
  fired_at: string;
  items: Array<{
    order_item_id: string;
    name: string;
    qty_delta_th: number;
    selected_modifiers?: SelectedModifierSnap[];
    note: string | null;
  }>;
}

export interface WsFloorEvent {
  floor_seq: number;
  topics: string[];
  event_type: string;
  order_id: string | null;
  table_id: string | null;
  payload: unknown;
}

export interface ElectronWindowState {
  isFullScreen: boolean;
  isMaximized: boolean;
  keepAwake: boolean;
}

export interface RasavaElectronBridge {
  getConfig: () => Promise<TerminalConfig>;
  saveConfig: (patch: Partial<TerminalConfig>) => Promise<TerminalConfig>;
  discoverServers: (rescan?: boolean) => Promise<DiscoveredHub[]>;
  probeServer: (
    url: string
  ) => Promise<{ ok: boolean; url?: string; health?: HealthResponse; error?: string }>;
  listOsPrinters: () => Promise<Array<{ name: string; displayName: string; isDefault: boolean }>>;
  printHtml: (args: {
    html: string;
    deviceName?: string;
    silent?: boolean;
  }) => Promise<{ ok: boolean }>;
  onMdnsUpdated: (cb: (hubs: DiscoveredHub[]) => void) => () => void;
  getWindowState: () => Promise<ElectronWindowState>;
  toggleFullscreen: () => Promise<boolean>;
  minimizeWindow?: () => Promise<void>;
  toggleMaximizeWindow?: () => Promise<boolean>;
  closeWindow?: () => Promise<void>;
  setKeepAwake: (enabled: boolean) => Promise<boolean>;
  notify: (args: { title: string; body: string }) => Promise<{ ok: boolean }>;
  sendRawEscPos: (args: {
    host: string;
    port?: number;
    bytesBase64: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  saveTextFile: (args: {
    defaultName: string;
    content: string;
    filters?: Array<{ name: string; extensions: string[] }>;
  }) => Promise<{ saved: boolean; filePath?: string }>;
  onWindowStateChanged: (cb: (state: ElectronWindowState) => void) => () => void;
  onOpenSettings: (cb: () => void) => () => void;
  onOpenServerConfig: (cb: () => void) => () => void;
}

declare global {
  interface Window {
    rasavaElectron?: RasavaElectronBridge;
  }
}
