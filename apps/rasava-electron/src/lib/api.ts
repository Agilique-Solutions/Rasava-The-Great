import type {
  AdditionalChargeDto,
  AuditReport,
  BatchSplitInvoicesResponse,
  BatchSplitMode,
  CancellationReasonDto,
  CreateInvoiceResponse,
  CustomerDto,
  CustomerLedgerEntryDto,
  DiscoveredHub,
  FloorSectionDto,
  HealthResponse,
  InitializeOutletRequest,
  InvoiceDocType,
  InvoiceLineSplitInput,
  InvoiceReceiptDto,
  ItemSalesReport,
  KdsTicketView,
  KitchenStationDto,
  LoginResponse,
  MenuCategoryDto,
  MenuItemDto,
  OrderChannelDto,
  OrderDetailView,
  OrderInvoiceSummary,
  OrderSummaryView,
  OutletSettingsDto,
  PaymentMethodDto,
  PermissionDescriptor,
  PrintJobView,
  PrintProfileDto,
  PrinterConfigDto,
  ReservationAvailabilityResponse,
  ReservationDto,
  RoleDto,
  RoundOffMode,
  SalesSummaryReport,
  SelectedModifierSnap,
  SetupStatusResponse,
  SplitPreviewResponse,
  StaffDto,
  SupplyType,
  TableSummary,
  TaxGroupDto,
  TaxPricingMode,
  TaxSummaryReport,
  TerminalConfig,
  WaitlistEntryDto,
} from '@/lib/types';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const LOCAL_CFG_KEY = 'rasava_terminal_config';

export async function getTerminalConfig(): Promise<TerminalConfig> {
  if (window.rasavaElectron) {
    return window.rasavaElectron.getConfig();
  }
  const raw = localStorage.getItem(LOCAL_CFG_KEY);
  if (raw) {
    try {
      return JSON.parse(raw) as TerminalConfig;
    } catch {
      // ignore
    }
  }
  const fallback: TerminalConfig = {
    deviceId: crypto.randomUUID(),
    serverUrl: 'http://127.0.0.1:8443',
    hubCode: '',
    outletName: '',
    authToken: null,
  };
  localStorage.setItem(LOCAL_CFG_KEY, JSON.stringify(fallback));
  return fallback;
}

export async function saveTerminalConfig(
  patch: Partial<TerminalConfig>
): Promise<TerminalConfig> {
  if (window.rasavaElectron) {
    return window.rasavaElectron.saveConfig(patch);
  }
  const next = { ...(await getTerminalConfig()), ...patch };
  localStorage.setItem(LOCAL_CFG_KEY, JSON.stringify(next));
  return next;
}

export async function discoverMdnsServers(rescan = false): Promise<DiscoveredHub[]> {
  if (window.rasavaElectron) {
    return window.rasavaElectron.discoverServers(rescan);
  }
  return [];
}

export async function probeServerUrl(
  url: string
): Promise<{ ok: boolean; url?: string; health?: HealthResponse; error?: string }> {
  if (window.rasavaElectron) {
    return window.rasavaElectron.probeServer(url);
  }
  const cleanUrl = url.trim().replace(/\/+$/, '');
  try {
    const res = await fetch(`${cleanUrl}/health`);
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const health = (await res.json()) as HealthResponse;
    return { ok: true, url: cleanUrl, health };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
  }
}

export async function apiRequest<T>(
  serverUrl: string,
  path: string,
  options: {
    method?: string;
    token?: string | null;
    body?: unknown;
    idempotencyKey?: string;
  } = {}
): Promise<T> {
  const cleanBase = serverUrl.trim().replace(/\/+$/, '');
  if (!cleanBase) {
    throw new ApiError(0, 'No server configured. Connect a Rasava Local Server first.');
  }
  const headers: Record<string, string> = {};
  if (options.token) {
    headers['Authorization'] = `Bearer ${options.token}`;
  }
  if (options.idempotencyKey) {
    headers['Idempotency-Key'] = options.idempotencyKey;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${cleanBase}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const errBody = (await res.json()) as { error?: string };
      if (errBody?.error) msg = errBody.error;
    } catch {
      // keep default HTTP status message
    }
    throw new ApiError(res.status, msg);
  }
  return (await res.json()) as T;
}

export const rasavaApi = {
  health: (serverUrl: string) => apiRequest<HealthResponse>(serverUrl, '/health'),
  setupStatus: (serverUrl: string) => apiRequest<SetupStatusResponse>(serverUrl, '/setup/status'),
  initializeOutlet: (serverUrl: string, body: InitializeOutletRequest) =>
    apiRequest<OutletSettingsDto>(serverUrl, '/setup/initialize', { method: 'POST', body }),

  login: (serverUrl: string, body: { username: string; password: string; device_id: string }) =>
    apiRequest<LoginResponse>(serverUrl, '/auth/login', {
      method: 'POST',
      body: { ...body, via_route: 'LAN' },
    }),
  pinSwitch: (serverUrl: string, body: { pin: string; device_id: string }) =>
    apiRequest<LoginResponse>(serverUrl, '/auth/pin-switch', { method: 'POST', body }),
  me: (serverUrl: string, token: string) =>
    apiRequest<LoginResponse>(serverUrl, '/auth/me', { token }),
  logout: (serverUrl: string, token: string) =>
    apiRequest<{ logged_out: boolean }>(serverUrl, '/auth/logout', { method: 'POST', token }),

  getSettings: (serverUrl: string, token: string) =>
    apiRequest<OutletSettingsDto>(serverUrl, '/settings', { token }),
  updateSettings: (
    serverUrl: string,
    token: string,
    body: {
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
    }
  ) => apiRequest<OutletSettingsDto>(serverUrl, '/settings', { method: 'PUT', token, body }),
  createBackup: (serverUrl: string, token: string) =>
    apiRequest<{ backup_path?: string; path?: string }>(serverUrl, '/admin/backup', {
      method: 'POST',
      token,
    }),

  // Tax groups, Channels, Charges, Payment Methods, Kitchen Stations, Reasons, Printers
  createTaxGroup: (serverUrl: string, token: string, body: Omit<TaxGroupDto, 'id'>) =>
    apiRequest<TaxGroupDto>(serverUrl, '/tax-groups', { method: 'POST', token, body }),
  updateTaxGroup: (serverUrl: string, token: string, id: string, body: Omit<TaxGroupDto, 'id'>) =>
    apiRequest<TaxGroupDto>(serverUrl, `/tax-groups/${id}`, { method: 'PUT', token, body }),
  deleteTaxGroup: (serverUrl: string, token: string, id: string) =>
    apiRequest<{ deleted?: boolean }>(serverUrl, `/tax-groups/${id}`, { method: 'DELETE', token }),

  updateChannel: (serverUrl: string, token: string, code: string, body: OrderChannelDto) =>
    apiRequest<OrderChannelDto>(serverUrl, `/channels/${encodeURIComponent(code)}`, {
      method: 'PUT',
      token,
      body,
    }),

  createCharge: (serverUrl: string, token: string, body: Omit<AdditionalChargeDto, 'id'>) =>
    apiRequest<AdditionalChargeDto>(serverUrl, '/charges', { method: 'POST', token, body }),
  updateCharge: (
    serverUrl: string,
    token: string,
    id: string,
    body: Omit<AdditionalChargeDto, 'id'>
  ) => apiRequest<AdditionalChargeDto>(serverUrl, `/charges/${id}`, { method: 'PUT', token, body }),
  deleteCharge: (serverUrl: string, token: string, id: string) =>
    apiRequest<{ deleted?: boolean }>(serverUrl, `/charges/${id}`, { method: 'DELETE', token }),

  createPaymentMethod: (serverUrl: string, token: string, body: PaymentMethodDto) =>
    apiRequest<PaymentMethodDto>(serverUrl, '/payment-methods', { method: 'POST', token, body }),
  updatePaymentMethod: (serverUrl: string, token: string, code: string, body: PaymentMethodDto) =>
    apiRequest<PaymentMethodDto>(serverUrl, `/payment-methods/${encodeURIComponent(code)}`, {
      method: 'PUT',
      token,
      body,
    }),
  deletePaymentMethod: (serverUrl: string, token: string, code: string) =>
    apiRequest<{ deleted?: boolean }>(
      serverUrl,
      `/payment-methods/${encodeURIComponent(code)}`,
      { method: 'DELETE', token }
    ),

  createKitchenStation: (serverUrl: string, token: string, body: KitchenStationDto) =>
    apiRequest<KitchenStationDto>(serverUrl, '/kitchen-stations', { method: 'POST', token, body }),
  updateKitchenStation: (
    serverUrl: string,
    token: string,
    code: string,
    body: KitchenStationDto
  ) =>
    apiRequest<KitchenStationDto>(serverUrl, `/kitchen-stations/${encodeURIComponent(code)}`, {
      method: 'PUT',
      token,
      body,
    }),
  deleteKitchenStation: (serverUrl: string, token: string, code: string) =>
    apiRequest<{ deleted?: boolean }>(
      serverUrl,
      `/kitchen-stations/${encodeURIComponent(code)}`,
      { method: 'DELETE', token }
    ),

  createCancellationReason: (
    serverUrl: string,
    token: string,
    body: Omit<CancellationReasonDto, 'id'>
  ) =>
    apiRequest<CancellationReasonDto>(serverUrl, '/cancellation-reasons', {
      method: 'POST',
      token,
      body,
    }),
  deleteCancellationReason: (serverUrl: string, token: string, id: string) =>
    apiRequest<{ deleted?: boolean }>(serverUrl, `/cancellation-reasons/${id}`, {
      method: 'DELETE',
      token,
    }),

  createPrintProfile: (serverUrl: string, token: string, body: Omit<PrintProfileDto, 'id'>) =>
    apiRequest<PrintProfileDto>(serverUrl, '/print-profiles', { method: 'POST', token, body }),
  createPrinter: (serverUrl: string, token: string, body: Omit<PrinterConfigDto, 'id'>) =>
    apiRequest<PrinterConfigDto>(serverUrl, '/printers', { method: 'POST', token, body }),
  deletePrinter: (serverUrl: string, token: string, id: string) =>
    apiRequest<{ deleted?: boolean }>(serverUrl, `/printers/${id}`, { method: 'DELETE', token }),
  testPrint: (serverUrl: string, token: string, id: string) =>
    apiRequest<{ queued?: boolean }>(serverUrl, `/printers/${id}/test-print`, {
      method: 'POST',
      token,
    }),
  listPrintJobs: (serverUrl: string, token: string) =>
    apiRequest<PrintJobView[]>(serverUrl, '/print-jobs', { token }),
  retryPrintJob: (serverUrl: string, token: string, id: string) =>
    apiRequest<{ requeued: boolean }>(serverUrl, `/print-jobs/${id}/retry`, {
      method: 'POST',
      token,
    }),
  retryAllFailedPrintJobs: (serverUrl: string, token: string) =>
    apiRequest<{ requeued: number }>(serverUrl, '/print-jobs/retry-failed', {
      method: 'POST',
      token,
    }),
  ackPrintJob: (
    serverUrl: string,
    token: string,
    id: string,
    body: { success: boolean; error?: string }
  ) =>
    apiRequest<{ acknowledged: boolean }>(serverUrl, `/print-jobs/${id}/ack`, {
      method: 'POST',
      token,
      body,
    }),

  // Floor sections & dining tables
  listFloorSections: (serverUrl: string, token: string) =>
    apiRequest<FloorSectionDto[]>(serverUrl, '/floor-sections', { token }),
  createFloorSection: (
    serverUrl: string,
    token: string,
    body: { name: string; display_order: number }
  ) => apiRequest<FloorSectionDto>(serverUrl, '/floor-sections', { method: 'POST', token, body }),
  updateFloorSection: (
    serverUrl: string,
    token: string,
    id: string,
    body: { name: string; display_order: number }
  ) =>
    apiRequest<FloorSectionDto>(serverUrl, `/floor-sections/${id}`, {
      method: 'PUT',
      token,
      body,
    }),
  deleteFloorSection: (serverUrl: string, token: string, id: string) =>
    apiRequest<{ deleted?: boolean }>(serverUrl, `/floor-sections/${id}`, {
      method: 'DELETE',
      token,
    }),
  listTables: (serverUrl: string, token: string) =>
    apiRequest<TableSummary[]>(serverUrl, '/tables', { token }),
  createTable: (
    serverUrl: string,
    token: string,
    body: { section_id?: string | null; zone_name: string; table_code: string; capacity: number }
  ) => apiRequest<TableSummary>(serverUrl, '/tables', { method: 'POST', token, body }),
  updateTable: (
    serverUrl: string,
    token: string,
    tableId: string,
    body: { section_id?: string | null; zone_name: string; table_code: string; capacity: number }
  ) => apiRequest<{ updated?: boolean }>(serverUrl, `/tables/${tableId}`, { method: 'PUT', token, body }),
  deleteTable: (serverUrl: string, token: string, tableId: string) =>
    apiRequest<{ deleted?: boolean }>(serverUrl, `/tables/${tableId}`, { method: 'DELETE', token }),
  seatTable: (
    serverUrl: string,
    token: string,
    tableId: string,
    body: {
      pax: number;
      guest_name?: string;
      guest_phone?: string;
      customer_id?: string;
      notes?: string;
      expected_version?: number;
    }
  ) =>
    apiRequest<{ order_id: string; order_number: string }>(
      serverUrl,
      `/tables/${tableId}/seat`,
      { method: 'POST', token, body }
    ),
  editTableParty: (
    serverUrl: string,
    token: string,
    tableId: string,
    body: {
      pax: number;
      guest_name?: string | null;
      guest_phone?: string | null;
      notes?: string | null;
      expected_version?: number;
    }
  ) =>
    apiRequest<{ updated?: boolean }>(serverUrl, `/tables/${tableId}/party`, {
      method: 'PATCH',
      token,
      body,
    }),
  transferTable: (
    serverUrl: string,
    token: string,
    tableId: string,
    body: { target_table_id: string; expected_version?: number }
  ) =>
    apiRequest<{ transferred?: boolean }>(serverUrl, `/tables/${tableId}/transfer`, {
      method: 'POST',
      token,
      body,
    }),
  mergeTables: (
    serverUrl: string,
    token: string,
    tableId: string,
    body: { secondary_table_ids: string[]; expected_version?: number }
  ) =>
    apiRequest<{ merged?: boolean }>(serverUrl, `/tables/${tableId}/merge`, {
      method: 'POST',
      token,
      body,
    }),
  unmergeTable: (serverUrl: string, token: string, tableId: string) =>
    apiRequest<{ unmerged?: boolean }>(serverUrl, `/tables/${tableId}/unmerge`, {
      method: 'POST',
      token,
    }),
  markTableServed: (serverUrl: string, token: string, tableId: string) =>
    apiRequest<{ status: string }>(serverUrl, `/tables/${tableId}/mark-served`, {
      method: 'POST',
      token,
    }),
  reopenTable: (
    serverUrl: string,
    token: string,
    tableId: string,
    body: { override_pin?: string; expected_version?: number } = {}
  ) =>
    apiRequest<{ status: string }>(serverUrl, `/tables/${tableId}/reopen`, {
      method: 'POST',
      token,
      body,
    }),
  vacateTable: (
    serverUrl: string,
    token: string,
    tableId: string,
    body?: { expected_version?: number }
  ) =>
    apiRequest<{ status: string }>(serverUrl, `/tables/${tableId}/vacate`, {
      method: 'POST',
      token,
      body,
    }),

  // Menu catalog & categories
  listCategories: (serverUrl: string, token: string) =>
    apiRequest<MenuCategoryDto[]>(serverUrl, '/menu/categories', { token }),
  createCategory: (
    serverUrl: string,
    token: string,
    body: { name: string; display_order: number; is_active: boolean }
  ) => apiRequest<MenuCategoryDto>(serverUrl, '/menu/categories', { method: 'POST', token, body }),
  updateCategory: (
    serverUrl: string,
    token: string,
    id: string,
    body: { name: string; display_order: number; is_active: boolean }
  ) =>
    apiRequest<MenuCategoryDto>(serverUrl, `/menu/categories/${id}`, {
      method: 'PUT',
      token,
      body,
    }),
  deleteCategory: (serverUrl: string, token: string, id: string) =>
    apiRequest<{ deleted?: boolean }>(serverUrl, `/menu/categories/${id}`, {
      method: 'DELETE',
      token,
    }),
  listMenu: (serverUrl: string, token: string) =>
    apiRequest<MenuItemDto[]>(serverUrl, '/menu', { token }),
  createMenuItem: (
    serverUrl: string,
    token: string,
    body: Omit<MenuItemDto, 'id' | 'category_name'>
  ) => apiRequest<MenuItemDto>(serverUrl, '/menu', { method: 'POST', token, body }),
  updateMenuItem: (
    serverUrl: string,
    token: string,
    id: string,
    body: Omit<MenuItemDto, 'id' | 'category_name'>
  ) => apiRequest<MenuItemDto>(serverUrl, `/menu/${id}`, { method: 'PUT', token, body }),
  deleteMenuItem: (serverUrl: string, token: string, id: string) =>
    apiRequest<{ deleted?: boolean }>(serverUrl, `/menu/${id}`, { method: 'DELETE', token }),
  toggleMenuAvailability: (
    serverUrl: string,
    token: string,
    id: string,
    is_available: boolean
  ) =>
    apiRequest<MenuItemDto>(serverUrl, `/menu/${id}/availability`, {
      method: 'PATCH',
      token,
      body: { is_available },
    }),

  // Orders, Local-Cart KOTs, Petpooja Split Invoices, Receipts & Settlement
  listOrders: (serverUrl: string, token: string) =>
    apiRequest<OrderSummaryView[]>(serverUrl, '/orders', { token }),
  getOrderDetail: (serverUrl: string, token: string, orderId: string) =>
    apiRequest<OrderDetailView>(serverUrl, `/orders/${orderId}`, { token }),
  createOrder: (
    serverUrl: string,
    token: string,
    body: {
      table_id?: string | null;
      channel: string;
      created_via: string;
      pax?: number | null;
      guest_name?: string | null;
      guest_phone?: string | null;
      delivery_address?: string | null;
      customer_id?: string | null;
      notes?: string | null;
      charge_ids?: string[];
    }
  ) => apiRequest<{ order_id: string; order_number: string }>(serverUrl, '/orders', { method: 'POST', token, body }),
  updateOrderGuest: (
    serverUrl: string,
    token: string,
    orderId: string,
    body: {
      pax?: number | null;
      guest_name?: string | null;
      guest_phone?: string | null;
      delivery_address?: string | null;
      customer_id?: string | null;
      notes?: string | null;
      expected_version?: number;
    }
  ) =>
    apiRequest<{ updated?: boolean }>(serverUrl, `/orders/${orderId}/guest`, {
      method: 'PATCH',
      token,
      body,
    }),
  updateDispatchStatus: (
    serverUrl: string,
    token: string,
    orderId: string,
    body: { dispatch_status: string; expected_version?: number }
  ) =>
    apiRequest<OrderDetailView>(serverUrl, `/orders/${orderId}/dispatch`, {
      method: 'PATCH',
      token,
      body,
    }),
  applyOrderCharges: (
    serverUrl: string,
    token: string,
    orderId: string,
    body: { charge_ids: string[]; expected_version?: number }
  ) =>
    apiRequest<OrderDetailView>(serverUrl, `/orders/${orderId}/charges`, {
      method: 'POST',
      token,
      body,
    }),
  fireKot: (
    serverUrl: string,
    token: string,
    orderId: string,
    body: {
      note?: string;
      cart_items: Array<{
        menu_item_id: string;
        qty_thousandths: number;
        note?: string;
        seat_number?: number;
        selected_modifiers?: SelectedModifierSnap[];
      }>;
      charge_ids?: string[];
      expected_version?: number;
    },
    idempotencyKey?: string
  ) =>
    apiRequest<{ order_id: string; order_version: number }>(
      serverUrl,
      `/orders/${orderId}/fire-kot`,
      { method: 'POST', token, body, idempotencyKey }
    ),
  applyDiscount: (
    serverUrl: string,
    token: string,
    orderId: string,
    body: { discount_minor: number; manager_pin?: string; expected_version?: number }
  ) =>
    apiRequest<OrderDetailView>(serverUrl, `/orders/${orderId}/discount`, {
      method: 'POST',
      token,
      body,
    }),
  compItem: (
    serverUrl: string,
    token: string,
    orderId: string,
    body: {
      order_item_id: string;
      is_complimentary: boolean;
      reason: string;
      manager_pin?: string;
      expected_version?: number;
    }
  ) =>
    apiRequest<OrderDetailView>(serverUrl, `/orders/${orderId}/comp-item`, {
      method: 'POST',
      token,
      body,
    }),
  voidItem: (
    serverUrl: string,
    token: string,
    orderId: string,
    body: {
      order_item_id: string;
      qty_thousandths?: number;
      void_reason: string;
      manager_pin?: string;
      expected_version?: number;
    }
  ) =>
    apiRequest<OrderDetailView>(serverUrl, `/orders/${orderId}/void-item`, {
      method: 'POST',
      token,
      body,
    }),
  cancelOrder: (
    serverUrl: string,
    token: string,
    orderId: string,
    body: { reason: string; manager_pin?: string; expected_version?: number }
  ) =>
    apiRequest<{ cancelled: boolean }>(serverUrl, `/orders/${orderId}/cancel`, {
      method: 'POST',
      token,
      body,
    }),
  reopenOrder: (
    serverUrl: string,
    token: string,
    orderId: string,
    body: { override_pin?: string; expected_version?: number } = {}
  ) =>
    apiRequest<{ status: string }>(serverUrl, `/orders/${orderId}/reopen`, {
      method: 'POST',
      token,
      body,
    }),
  settleOrder: (
    serverUrl: string,
    token: string,
    orderId: string,
    body: {
      tenders: Array<{
        tender_type: string;
        amount_minor: number;
        tendered_minor?: number;
        tip_minor: number;
        psp_ref?: string;
        idempotency_key: string;
        customer_id?: string | null;
      }>;
      doc_type?: InvoiceDocType;
      supply_type?: SupplyType;
      buyer_tax_id?: string | null;
      tax_jurisdiction_code?: string | null;
      bill_discount_minor?: number;
      expected_order_version?: number;
    }
  ) =>
    apiRequest<import('@/lib/types').SettleOrderResponse>(
      serverUrl,
      `/orders/${orderId}/settle`,
      { method: 'POST', token, body }
    ),
  createInvoice: (
    serverUrl: string,
    token: string,
    orderId: string,
    body: {
      doc_type: InvoiceDocType;
      supply_type: SupplyType;
      buyer_tax_id?: string | null;
      tax_jurisdiction_code?: string | null;
      bill_discount_minor: number;
      split_label?: string | null;
      items?: InvoiceLineSplitInput[];
      expected_order_version?: number;
    },
    idempotencyKey?: string
  ) =>
    apiRequest<CreateInvoiceResponse>(serverUrl, `/orders/${orderId}/invoice`, {
      method: 'POST',
      token,
      body,
      idempotencyKey,
    }),
  previewSplitInvoices: (
    serverUrl: string,
    token: string,
    orderId: string,
    body: {
      split: BatchSplitMode;
      doc_type: InvoiceDocType;
      supply_type: SupplyType;
      buyer_tax_id?: string | null;
      tax_jurisdiction_code?: string | null;
      split_labels?: string[];
      expected_order_version?: number;
    }
  ) =>
    apiRequest<SplitPreviewResponse>(serverUrl, `/orders/${orderId}/invoices/preview-split`, {
      method: 'POST',
      token,
      body,
    }),
  splitInvoices: (
    serverUrl: string,
    token: string,
    orderId: string,
    body: {
      split: BatchSplitMode;
      doc_type: InvoiceDocType;
      supply_type: SupplyType;
      buyer_tax_id?: string | null;
      tax_jurisdiction_code?: string | null;
      split_labels?: string[];
      expected_order_version?: number;
    },
    idempotencyKey?: string
  ) =>
    apiRequest<BatchSplitInvoicesResponse>(serverUrl, `/orders/${orderId}/invoices/split`, {
      method: 'POST',
      token,
      body,
      idempotencyKey,
    }),
  listInvoices: (serverUrl: string, token: string) =>
    apiRequest<OrderInvoiceSummary[]>(serverUrl, '/invoices', { token }),
  getOrderProforma: (serverUrl: string, token: string, orderId: string) =>
    apiRequest<InvoiceReceiptDto>(serverUrl, `/orders/${orderId}/proforma`, { token }),
  getInvoiceReceipt: (serverUrl: string, token: string, invoiceId: string, proforma = false) =>
    apiRequest<InvoiceReceiptDto>(
      serverUrl,
      `/invoices/${invoiceId}/receipt${proforma ? '?proforma=true' : ''}`,
      { token }
    ),
  recordPayments: (
    serverUrl: string,
    token: string,
    invoiceId: string,
    body: {
      tenders: Array<{
        tender_type: string;
        amount_minor: number;
        tendered_minor?: number;
        tip_minor: number;
        psp_ref?: string;
        idempotency_key: string;
        customer_id?: string | null;
      }>;
    }
  ) =>
    apiRequest<{ invoice_status: string }>(
      serverUrl,
      `/invoices/${invoiceId}/payments`,
      { method: 'POST', token, body }
    ),
  refundInvoice: (
    serverUrl: string,
    token: string,
    invoiceId: string,
    body: {
      amount_minor: number;
      tender_type: string;
      reason: string;
      manager_pin?: string;
      parent_payment_id?: string | null;
    }
  ) =>
    apiRequest<{ refunded_minor: number; status: string }>(
      serverUrl,
      `/invoices/${invoiceId}/refund`,
      { method: 'POST', token, body }
    ),
  reprintInvoice: (serverUrl: string, token: string, invoiceId: string) =>
    apiRequest<{ reprint_count: number }>(serverUrl, `/invoices/${invoiceId}/reprint`, {
      method: 'POST',
      token,
    }),
  cancelInvoice: (
    serverUrl: string,
    token: string,
    invoiceId: string,
    body: { reason?: string; manager_pin?: string; expected_order_version?: number } = {}
  ) =>
    apiRequest<{ cancelled_invoice_ids: string[] }>(
      serverUrl,
      `/invoices/${invoiceId}/cancel`,
      { method: 'POST', token, body }
    ),
  issueCreditNote: (
    serverUrl: string,
    token: string,
    invoiceId: string,
    idempotencyKey?: string
  ) =>
    apiRequest<{ credit_note_id?: string; invoice_number?: string }>(
      serverUrl,
      `/invoices/${invoiceId}/credit-note`,
      { method: 'POST', token, idempotencyKey }
    ),

  // KDS
  listKots: (serverUrl: string, token: string, status: 'ACTIVE' | 'ALL' = 'ALL') =>
    apiRequest<KdsTicketView[]>(serverUrl, `/kots?status=${status}`, { token }),
  bumpKot: (serverUrl: string, token: string, kotId: string) =>
    apiRequest<{ kds_status: string }>(serverUrl, `/kots/${kotId}/bump`, {
      method: 'POST',
      token,
    }),
  revertKot: (serverUrl: string, token: string, kotId: string) =>
    apiRequest<{ kds_status: string }>(serverUrl, `/kots/${kotId}/revert`, {
      method: 'POST',
      token,
    }),

  // Customers & Khata ledger
  listCustomers: (serverUrl: string, token: string) =>
    apiRequest<CustomerDto[]>(serverUrl, '/customers', { token }),
  createCustomer: (
    serverUrl: string,
    token: string,
    body: {
      phone_e164?: string | null;
      display_name: string;
      email?: string | null;
      addresses?: Array<{ label: string; address_line: string; is_default: boolean }>;
      credit_limit_minor: number;
      is_credit_allowed: boolean;
      is_blocked: boolean;
      notes?: string | null;
    }
  ) => apiRequest<CustomerDto>(serverUrl, '/customers', { method: 'POST', token, body }),
  updateCustomer: (
    serverUrl: string,
    token: string,
    id: string,
    body: {
      phone_e164?: string | null;
      display_name: string;
      email?: string | null;
      credit_limit_minor: number;
      is_credit_allowed: boolean;
      is_blocked: boolean;
      notes?: string | null;
    }
  ) => apiRequest<CustomerDto>(serverUrl, `/customers/${id}`, { method: 'PUT', token, body }),
  addCustomerAddress: (
    serverUrl: string,
    token: string,
    id: string,
    body: { label: string; address_line: string; is_default: boolean }
  ) => apiRequest<CustomerDto>(serverUrl, `/customers/${id}/addresses`, { method: 'POST', token, body }),
  deleteCustomerAddress: (serverUrl: string, token: string, customerId: string, addrId: string) =>
    apiRequest<{ deleted?: boolean }>(serverUrl, `/customers/${customerId}/addresses/${addrId}`, {
      method: 'DELETE',
      token,
    }),
  listCustomerLedger: (serverUrl: string, token: string, customerId: string) =>
    apiRequest<CustomerLedgerEntryDto[]>(serverUrl, `/customers/${customerId}/ledger`, { token }),
  settleCustomerCredit: (
    serverUrl: string,
    token: string,
    customerId: string,
    body: { amount_minor: number; tender_type: string; note?: string | null }
  ) =>
    apiRequest<CustomerDto>(serverUrl, `/customers/${customerId}/credit-settle`, {
      method: 'POST',
      token,
      body,
    }),

  // Reservations & Waitlist
  listReservations: (serverUrl: string, token: string) =>
    apiRequest<ReservationDto[]>(serverUrl, '/reservations', { token }),
  createReservation: (
    serverUrl: string,
    token: string,
    body: {
      guest_name: string;
      guest_phone: string;
      party_size: number;
      reserved_for: string;
      table_id?: string | null;
      notes?: string | null;
    }
  ) => apiRequest<ReservationDto>(serverUrl, '/reservations', { method: 'POST', token, body }),
  checkReservationAvailability: (
    serverUrl: string,
    token: string,
    partySize: number,
    reservedFor: string
  ) =>
    apiRequest<ReservationAvailabilityResponse>(
      serverUrl,
      `/reservations/availability?party_size=${partySize}&reserved_for=${encodeURIComponent(reservedFor)}`,
      { token }
    ),
  updateReservationStatus: (
    serverUrl: string,
    token: string,
    id: string,
    body: { status: string; table_id?: string | null; extend_grace_min?: number | null }
  ) =>
    apiRequest<ReservationDto>(serverUrl, `/reservations/${id}/status`, {
      method: 'PATCH',
      token,
      body,
    }),
  listWaitlist: (serverUrl: string, token: string) =>
    apiRequest<WaitlistEntryDto[]>(serverUrl, '/waitlist', { token }),
  createWaitlist: (
    serverUrl: string,
    token: string,
    body: {
      guest_name: string;
      guest_phone: string;
      party_size: number;
      quoted_wait_min: number;
      notes?: string | null;
    }
  ) => apiRequest<WaitlistEntryDto>(serverUrl, '/waitlist', { method: 'POST', token, body }),
  seatWaitlist: (serverUrl: string, token: string, id: string, tableId: string) =>
    apiRequest<{ order_id?: string }>(serverUrl, `/waitlist/${id}/seat`, {
      method: 'POST',
      token,
      body: { table_id: tableId },
    }),
  deleteWaitlist: (serverUrl: string, token: string, id: string) =>
    apiRequest<{ deleted?: boolean }>(serverUrl, `/waitlist/${id}`, { method: 'DELETE', token }),

  // Reports
  getSalesReport: (serverUrl: string, token: string, from?: string, to?: string) => {
    const q = new URLSearchParams();
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    const qs = q.toString();
    return apiRequest<SalesSummaryReport>(
      serverUrl,
      `/reports/sales${qs ? `?${qs}` : ''}`,
      { token }
    );
  },
  getItemsReport: (serverUrl: string, token: string, from?: string, to?: string) => {
    const q = new URLSearchParams();
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    const qs = q.toString();
    return apiRequest<ItemSalesReport>(
      serverUrl,
      `/reports/items${qs ? `?${qs}` : ''}`,
      { token }
    );
  },
  getTaxReport: (serverUrl: string, token: string, from?: string, to?: string) => {
    const q = new URLSearchParams();
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    const qs = q.toString();
    return apiRequest<TaxSummaryReport>(
      serverUrl,
      `/reports/tax${qs ? `?${qs}` : ''}`,
      { token }
    );
  },
  getAuditReport: (serverUrl: string, token: string, from?: string, to?: string) => {
    const q = new URLSearchParams();
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    const qs = q.toString();
    return apiRequest<AuditReport>(
      serverUrl,
      `/reports/audit${qs ? `?${qs}` : ''}`,
      { token }
    );
  },

  // Permissions, Custom Roles & Staff
  listPermissions: (serverUrl: string, token: string) =>
    apiRequest<PermissionDescriptor[]>(serverUrl, '/permissions', { token }),
  listRoles: (serverUrl: string, token: string) =>
    apiRequest<RoleDto[]>(serverUrl, '/roles', { token }),
  createRole: (
    serverUrl: string,
    token: string,
    body: {
      name: string;
      description: string;
      permissions: string[];
      max_discount_pct: number;
      max_void_minor: number;
    }
  ) => apiRequest<RoleDto>(serverUrl, '/roles', { method: 'POST', token, body }),
  updateRole: (
    serverUrl: string,
    token: string,
    id: string,
    body: {
      name: string;
      description: string;
      permissions: string[];
      max_discount_pct: number;
      max_void_minor: number;
    }
  ) => apiRequest<RoleDto>(serverUrl, `/roles/${id}`, { method: 'PUT', token, body }),
  deleteRole: (serverUrl: string, token: string, id: string) =>
    apiRequest<{ deleted?: boolean }>(serverUrl, `/roles/${id}`, { method: 'DELETE', token }),
  listStaff: (serverUrl: string, token: string) =>
    apiRequest<StaffDto[]>(serverUrl, '/staff', { token }),
  createStaff: (
    serverUrl: string,
    token: string,
    body: {
      username: string;
      name: string;
      role_id: string;
      password: string;
      pin?: string | null;
      explicit_overrides: string[];
    }
  ) => apiRequest<StaffDto>(serverUrl, '/staff', { method: 'POST', token, body }),
  updateStaff: (
    serverUrl: string,
    token: string,
    id: string,
    body: {
      name: string;
      role_id: string;
      password?: string | null;
      pin?: string | null;
      explicit_overrides: string[];
      is_active: boolean;
    }
  ) => apiRequest<StaffDto>(serverUrl, `/staff/${id}`, { method: 'PUT', token, body }),
};
