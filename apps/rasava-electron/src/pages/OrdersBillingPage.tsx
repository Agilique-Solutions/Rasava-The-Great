import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Center } from '@astryxdesign/core/Center';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Divider } from '@astryxdesign/core/Divider';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Grid } from '@astryxdesign/core/Grid';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, Layout, LayoutContent, VStack } from '@astryxdesign/core/Layout';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Selector } from '@astryxdesign/core/Selector';
import {
  paginateData,
  pixel,
  proportional,
  Table,
  useTableSortable,
  type BodyRowRenderProps,
  type TableSortState,
} from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import {
  Ban,
  CreditCard,
  ExternalLink,
  Gift,
  Pencil,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  RotateCcw,
  Scissors,
  Search,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import {
  CancelKotItemDialog,
  type CancelItemTarget,
} from '@/components/pos/CancelKotItemDialog';
import { FormDialog, ManagerPinInput } from '@/components/ui/FormDialog';
import { SidePane } from '@/components/ui/SidePane';
import { TablePagination } from '@/components/ui/TablePagination';
import { WorkspaceHeader } from '@/components/ui/WorkspaceHeader';
import { rasavaApi } from '@/lib/api';
import { formatMinor, hasPermission } from '@/lib/permissions';
import {
  getChannelLabel,
  getOrderStatusDisplay,
  getPaymentStatusDisplay,
  isCancelledInvoiceStatus,
  isVoidKotStatus,
} from '@/lib/presenters';
import { formatReceiptToHtml, printHtmlOrPopup } from '@/lib/print';
import type {
  BatchSplitMode,
  CustomerDto,
  InvoiceDocType,
  InvoiceLineSplitInput,
  InvoiceReceiptDto,
  LoginResponse,
  OrderInvoiceSummary,
  OrderItemView,
  OrderSummaryView,
  OutletSettingsDto,
  SplitPreviewResponse,
  SupplyType,
} from '@/lib/types';

type OrderTabFilter = 'all' | 'active' | 'billed' | 'settled' | 'credit' | 'cancelled';
type OrderRow = OrderSummaryView & Record<string, unknown>;

function invalidateBillingQueries(queryClient: ReturnType<typeof useQueryClient>) {
  void queryClient.invalidateQueries({ queryKey: ['orders'] });
  void queryClient.invalidateQueries({ queryKey: ['tables'] });
  void queryClient.invalidateQueries({ queryKey: ['kots'] });
  void queryClient.invalidateQueries({ queryKey: ['customers'] });
}

export function OrdersBillingPage({
  serverUrl,
  session,
  outlet,
  orders,
  selectedOrderId,
  onSelectOrderId,
  onOpenOrderInPos,
  onNewOrderInPos,
}: {
  serverUrl: string;
  session: LoginResponse;
  outlet?: OutletSettingsDto;
  orders: OrderSummaryView[];
  selectedOrderId: string | null;
  onSelectOrderId: (id: string | null) => void;
  onOpenOrderInPos?: (orderId: string) => void;
  onNewOrderInPos?: () => void;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const minorScale = 10 ** (outlet?.minor_unit_decimals ?? 2);

  const [activeTab, setActiveTab] = useState<OrderTabFilter>('all');
  const [channelFilter, setChannelFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [sort, setSort] = useState<TableSortState>([]);
  const [drawerOrderId, setDrawerOrderId] = useState<string | null>(selectedOrderId);

  // Billing controls
  const [docType, setDocType] = useState<InvoiceDocType>('TAX_INVOICE');
  const [supplyType, setSupplyType] = useState<SupplyType>('B2C');
  const [buyerTaxId, setBuyerTaxId] = useState('');
  const [discountInput, setDiscountInput] = useState('');

  // Item & order action dialogs
  const [voidTarget, setVoidTarget] = useState<CancelItemTarget | null>(null);
  const [voidError, setVoidError] = useState<string | null>(null);
  const [managerPin, setManagerPin] = useState('');

  const [isGuestEditOpen, setIsGuestEditOpen] = useState(false);
  const [guestNameEdit, setGuestNameEdit] = useState('');
  const [guestPhoneEdit, setGuestPhoneEdit] = useState('');
  const [guestAddrEdit, setGuestAddrEdit] = useState('');
  const [guestNotesEdit, setGuestNotesEdit] = useState('');

  const [compTarget, setCompTarget] = useState<OrderItemView | null>(null);
  const [compReason, setCompReason] = useState('');

  const [isCancelOpen, setIsCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');

  // Petpooja Split dialog
  const [isSplitOpen, setIsSplitOpen] = useState(false);
  const [splitMode, setSplitMode] = useState<'EQUAL' | 'PERCENTAGES' | 'AMOUNTS' | 'ITEMS'>('EQUAL');
  const [equalParts, setEqualParts] = useState<number>(2);
  const [percentSharesStr, setPercentSharesStr] = useState('50, 50');
  const [amountSharesStr, setAmountSharesStr] = useState('');
  const [splitQtyState, setSplitQtyState] = useState<
    Record<string, { bucket: number; qty: number }>
  >({});
  const [splitPreview, setSplitPreview] = useState<SplitPreviewResponse | null>(null);

  // Payment settlement dialog
  const [payInvoice, setPayInvoice] = useState<OrderInvoiceSummary | null>(null);
  const [tenders, setTenders] = useState<
    Array<{ tender_type: string; amountMajor: string; tipMajor: string; psp_ref: string; customer_id: string }>
  >([]);

  // Refund dialog
  const [refundInvoice, setRefundInvoice] = useState<OrderInvoiceSummary | null>(null);
  const [refundAmountMajor, setRefundAmountMajor] = useState('');
  const [refundTender, setRefundTender] = useState('CASH');
  const [refundReason, setRefundReason] = useState('');

  // Receipt preview dialog
  const [receiptData, setReceiptData] = useState<InvoiceReceiptDto | null>(null);

  useEffect(() => {
    setDrawerOrderId(selectedOrderId);
    setPayInvoice(null);
    setRefundInvoice(null);
    setIsSplitOpen(false);
    setSplitPreview(null);
    setReceiptData(null);
    setVoidTarget(null);
    setCompTarget(null);
    setIsCancelOpen(false);
    setManagerPin('');
  }, [selectedOrderId]);

  const activePaymentMethods = useMemo(
    () =>
      outlet?.payment_methods?.filter((m) => m.is_active) ?? [
        {
          code: 'CASH',
          name: 'Cash',
          is_credit: false,
          requires_reference: false,
          requires_customer: false,
          is_active: true,
          display_order: 1,
        },
        {
          code: 'UPI_STATIC_REF',
          name: 'UPI',
          is_credit: false,
          requires_reference: false,
          requires_customer: false,
          is_active: true,
          display_order: 2,
        },
        {
          code: 'CARD_EDC',
          name: 'Card',
          is_credit: false,
          requires_reference: false,
          requires_customer: false,
          is_active: true,
          display_order: 3,
        },
      ],
    [outlet?.payment_methods]
  );

  const openDrawer = (id: string) => {
    setDrawerOrderId(id);
    onSelectOrderId(id);
  };

  const activeCount = useMemo(
    () => orders.filter((o) => ['ACTIVE', 'IN_KITCHEN', 'SERVED'].includes(o.status)).length,
    [orders]
  );
  const billedCount = useMemo(() => orders.filter((o) => o.status === 'BILLED').length, [orders]);
  const settledCount = useMemo(() => orders.filter((o) => o.status === 'CLOSED').length, [orders]);
  const creditCount = useMemo(
    () => orders.filter((o) => o.status !== 'CANCELLED' && o.payment_status === 'CREDIT').length,
    [orders]
  );
  const cancelledCount = useMemo(
    () => orders.filter((o) => o.status === 'CANCELLED').length,
    [orders]
  );

  const availableChannels = useMemo(() => {
    const seen = new Map<string, string>();
    for (const ch of outlet?.channels ?? []) {
      seen.set(ch.code, ch.label);
    }
    for (const o of orders) {
      if (!seen.has(o.channel)) seen.set(o.channel, getChannelLabel(o.channel));
    }
    return Array.from(seen.entries()).map(([code, label]) => ({ code, label }));
  }, [orders, outlet?.channels]);

  const filteredOrders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return orders.filter((o) => {
      if (channelFilter !== 'all' && o.channel !== channelFilter) return false;
      if (activeTab === 'active' && !['ACTIVE', 'IN_KITCHEN', 'SERVED'].includes(o.status)) {
        return false;
      }
      if (activeTab === 'billed' && o.status !== 'BILLED') return false;
      if (activeTab === 'settled' && o.status !== 'CLOSED') return false;
      if (activeTab === 'credit' && (o.status === 'CANCELLED' || o.payment_status !== 'CREDIT')) {
        return false;
      }
      if (activeTab === 'cancelled' && o.status !== 'CANCELLED') return false;
      if (!q) return true;
      return (
        o.order_number.toLowerCase().includes(q) ||
        (o.table_code?.toLowerCase().includes(q) ?? false) ||
        (o.guest_name?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [activeTab, channelFilter, orders, searchQuery]);

  const sortPlugin = useTableSortable<OrderRow>({ sort, onSortChange: setSort });

  const sortedOrders = useMemo(() => {
    const activeSort = sort[0];
    if (!activeSort) return filteredOrders as OrderRow[];
    const dir = activeSort.direction === 'ascending' ? 1 : -1;
    const copy = [...filteredOrders];
    copy.sort((a, b) => {
      if (activeSort.sortKey === 'estimated_total_minor') {
        const ta = a.invoiced_total_minor || a.estimated_total_minor;
        const tb = b.invoiced_total_minor || b.estimated_total_minor;
        return (ta - tb) * dir;
      }
      if (activeSort.sortKey === 'order_number') {
        return a.order_number.localeCompare(b.order_number) * dir;
      }
      return (new Date(a.opened_at).getTime() - new Date(b.opened_at).getTime()) * dir;
    });
    return copy as OrderRow[];
  }, [filteredOrders, sort]);

  const safePage = Math.min(page, Math.max(1, Math.ceil(sortedOrders.length / pageSize)));
  const paginatedRows = useMemo(
    () => paginateData(sortedOrders, safePage, pageSize),
    [pageSize, safePage, sortedOrders]
  );

  const { data: detail, isLoading: isDetailLoading } = useQuery({
    queryKey: ['orders', 'detail', serverUrl, drawerOrderId],
    queryFn: () => rasavaApi.getOrderDetail(serverUrl, session.token, drawerOrderId!),
    enabled: Boolean(drawerOrderId),
  });

  const { data: customers = [] } = useQuery<CustomerDto[]>({
    queryKey: ['customers', serverUrl],
    queryFn: () => rasavaApi.listCustomers(serverUrl, session.token),
    enabled: Boolean(payInvoice),
  });

  const dispatchMutation = useMutation({
    mutationFn: (dispatchStatus: string) =>
      rasavaApi.updateDispatchStatus(serverUrl, session.token, detail!.id, {
        dispatch_status: dispatchStatus,
        expected_version: detail!.version,
      }),
    onSuccess: () => {
      invalidateBillingQueries(queryClient);
      toast({ body: 'Dispatch status updated' });
    },
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Update failed' }),
  });

  const chargesMutation = useMutation({
    mutationFn: (chargeIds: string[]) =>
      rasavaApi.applyOrderCharges(serverUrl, session.token, detail!.id, {
        charge_ids: chargeIds,
        expected_version: detail!.version,
      }),
    onSuccess: () => {
      invalidateBillingQueries(queryClient);
      toast({ body: 'Order charges updated' });
    },
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Failed to update charges' }),
  });

  const discountMutation = useMutation({
    mutationFn: () =>
      rasavaApi.applyDiscount(serverUrl, session.token, detail!.id, {
        discount_minor: Math.max(0, Math.round((Number(discountInput) || 0) * minorScale)),
        manager_pin: managerPin.trim() || undefined,
        expected_version: detail!.version,
      }),
    onSuccess: () => {
      invalidateBillingQueries(queryClient);
      setDiscountInput('');
      setManagerPin('');
      toast({ body: 'Discount applied' });
    },
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Failed to apply discount' }),
  });

  const voidMutation = useMutation({
    mutationFn: ({
      cancelQty,
      reason,
      managerPin: pin,
    }: {
      cancelQty: number;
      reason: string;
      managerPin?: string;
    }) =>
      rasavaApi.voidItem(serverUrl, session.token, voidTarget!.orderId, {
        order_item_id: voidTarget!.orderItemId,
        qty_thousandths: Math.round(cancelQty * 1000),
        void_reason: reason,
        manager_pin: pin,
        expected_version: voidTarget!.expectedVersion,
      }),
    onSuccess: () => {
      invalidateBillingQueries(queryClient);
      setVoidTarget(null);
      setVoidError(null);
      toast({ body: 'Item voided' });
    },
    onError: (err) => setVoidError(err instanceof Error ? err.message : 'Void failed'),
  });

  const reopenTableMutation = useMutation({
    mutationFn: () =>
      detail?.table_id
        ? rasavaApi.reopenTable(serverUrl, session.token, detail.table_id, {})
        : rasavaApi.reopenOrder(serverUrl, session.token, detail!.id, {
            expected_version: detail?.version,
          }),
    onSuccess: () => {
      invalidateBillingQueries(queryClient);
      toast({ body: 'Order reopened for editing' });
    },
    onError: (err) =>
      toast({ type: 'error', body: err instanceof Error ? err.message : 'Reopen failed' }),
  });

  const cancelInvoiceMutation = useMutation({
    mutationFn: (invoiceId: string) =>
      rasavaApi.cancelInvoice(serverUrl, session.token, invoiceId, {
        reason: 'Cancelled from Orders & Billing',
        expected_order_version: detail?.version,
      }),
    onSuccess: (res) => {
      invalidateBillingQueries(queryClient);
      const count = res.cancelled_invoice_ids.length;
      toast({
        body: `Cancelled ${count} unpaid ${count === 1 ? 'bill' : 'bills'}. Items returned to unbilled pool.`,
      });
    },
    onError: (err) =>
      toast({ type: 'error', body: err instanceof Error ? err.message : 'Cancel bill failed' }),
  });

  const updateGuestMutation = useMutation({
    mutationFn: () =>
      rasavaApi.updateOrderGuest(serverUrl, session.token, detail!.id, {
        pax: detail!.pax,
        guest_name: guestNameEdit.trim() || null,
        guest_phone: guestPhoneEdit.trim() || null,
        delivery_address: guestAddrEdit.trim() || null,
        customer_id: detail!.customer_id,
        notes: guestNotesEdit.trim() || null,
        expected_version: detail!.version,
      }),
    onSuccess: () => {
      invalidateBillingQueries(queryClient);
      setIsGuestEditOpen(false);
      toast({ body: 'Guest & order notes updated' });
    },
    onError: (err) =>
      toast({ type: 'error', body: err instanceof Error ? err.message : 'Update failed' }),
  });

  const compMutation = useMutation({
    mutationFn: () =>
      rasavaApi.compItem(serverUrl, session.token, detail!.id, {
        order_item_id: compTarget!.id,
        is_complimentary: !compTarget!.is_complimentary,
        reason: compReason.trim() || 'Complimentary adjustment',
        manager_pin: managerPin.trim() || undefined,
        expected_version: detail!.version,
      }),
    onSuccess: () => {
      invalidateBillingQueries(queryClient);
      setCompTarget(null);
      setCompReason('');
      setManagerPin('');
      toast({ body: 'Complimentary status updated' });
    },
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Comp update failed' }),
  });

  const cancelMutation = useMutation({
    mutationFn: () =>
      rasavaApi.cancelOrder(serverUrl, session.token, detail!.id, {
        reason: cancelReason.trim() || 'Order cancelled',
        manager_pin: managerPin.trim() || undefined,
        expected_version: detail!.version,
      }),
    onSuccess: () => {
      invalidateBillingQueries(queryClient);
      setIsCancelOpen(false);
      setCancelReason('');
      setManagerPin('');
      toast({ body: 'Order cancelled' });
    },
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Cancel failed' }),
  });

  const billAllMutation = useMutation({
    mutationFn: () =>
      rasavaApi.createInvoice(
        serverUrl,
        session.token,
        detail!.id,
        {
          doc_type: docType,
          supply_type: supplyType,
          buyer_tax_id: buyerTaxId.trim() || null,
          bill_discount_minor: detail!.discount_minor,
          items: [],
          expected_order_version: detail!.version,
        },
        crypto.randomUUID()
      ),
    onSuccess: (inv) => {
      invalidateBillingQueries(queryClient);
      toast({ body: `Generated ${inv.invoice_number}` });
    },
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Invoice generation failed' }),
  });

  const buildSplitPayload = (): { split: BatchSplitMode; split_labels: string[] } => {
    if (splitMode === 'EQUAL') {
      const parts = Math.max(2, Math.min(20, equalParts));
      return {
        split: { mode: 'EQUAL', parts },
        split_labels: Array.from({ length: parts }, (_, i) => `Split ${i + 1}/${parts}`),
      };
    }
    if (splitMode === 'PERCENTAGES') {
      const pcts = percentSharesStr
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => !Number.isNaN(n) && n > 0);
      return {
        split: { mode: 'PERCENTAGES', bps_shares: pcts.map((p) => Math.round(p * 100)) },
        split_labels: pcts.map((p, i) => `Split ${i + 1} (${p}%)`),
      };
    }
    if (splitMode === 'AMOUNTS') {
      const amts = amountSharesStr
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => !Number.isNaN(n) && n > 0);
      return {
        split: { mode: 'AMOUNTS', minor_shares: amts.map((a) => Math.round(a * minorScale)) },
        split_labels: amts.map((_, i) => `Split ${i + 1}`),
      };
    }
    const grouped = new Map<number, InvoiceLineSplitInput[]>();
    for (const item of detail?.items ?? []) {
      const remainingTh = item.qty_thousandths - item.invoiced_qty_th;
      if (remainingTh <= 0 || isVoidKotStatus(item.kot_status)) continue;
      const entry = splitQtyState[item.id];
      const bucket = entry?.bucket ?? 1;
      const selectedQtyTh =
        entry !== undefined
          ? Math.min(remainingTh, Math.max(0, Math.round(entry.qty * 1000)))
          : remainingTh;
      if (selectedQtyTh <= 0) continue;
      const arr = grouped.get(bucket) ?? [];
      arr.push({ order_item_id: item.id, qty_thousandths: selectedQtyTh });
      grouped.set(bucket, arr);
    }
    const entries = Array.from(grouped.entries()).sort((a, b) => a[0] - b[0]);
    return {
      split: { mode: 'ITEMS', groups: entries.map((e) => e[1]) },
      split_labels: entries.map((e) => `Split ${e[0]}`),
    };
  };

  const splitValidationError = useMemo(() => {
    if (!isSplitOpen) return null;
    if (splitMode === 'EQUAL') {
      if (equalParts < 2 || equalParts > 20) return 'Choose between 2 and 20 equal splits.';
      return null;
    }
    if (splitMode === 'PERCENTAGES') {
      const pcts = percentSharesStr
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0);
      if (pcts.length < 2) return 'Enter at least 2 percentage shares.';
      const sum = pcts.reduce((a, b) => a + b, 0);
      if (Math.abs(sum - 100) > 0.05) return `Percentages must sum to 100% (currently ${sum.toFixed(2)}%).`;
      return null;
    }
    if (splitMode === 'AMOUNTS') {
      const amts = amountSharesStr
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0);
      if (amts.length < 2) return 'Enter at least 2 positive amounts.';
      return null;
    }
    const selectedItemsCount = (detail?.items ?? []).reduce((cnt, item) => {
      const remainingTh = item.qty_thousandths - item.invoiced_qty_th;
      if (remainingTh <= 0 || isVoidKotStatus(item.kot_status)) return cnt;
      const entry = splitQtyState[item.id];
      const q = entry !== undefined ? entry.qty : remainingTh / 1000;
      return q > 0 ? cnt + 1 : cnt;
    }, 0);
    if (selectedItemsCount === 0) return 'Select at least 1 unbilled item quantity to split.';
    return null;
  }, [amountSharesStr, detail?.items, equalParts, isSplitOpen, percentSharesStr, splitMode, splitQtyState]);

  const payValidationError = useMemo(() => {
    if (!payInvoice) return null;
    const dueMinor = Math.max(0, payInvoice.total_minor - payInvoice.paid_minor);
    if (dueMinor <= 0) return null;
    const methodMap = new Map(activePaymentMethods.map((m) => [m.code, m]));
    let sumMinor = 0;
    for (const row of tenders) {
      const amt = Math.round((Number(row.amountMajor) || 0) * minorScale);
      if (amt <= 0) return 'Each tender amount must be greater than 0.';
      sumMinor += amt;
      const cfg = methodMap.get(row.tender_type);
      if (cfg?.requires_reference && !row.psp_ref.trim()) {
        return `${cfg.name} requires a Reference / Transaction ID.`;
      }
      if (cfg?.is_credit) {
        const cust = customers.find((c) => c.id === row.customer_id);
        if (!cust) return `${cfg.name} requires selecting a customer account.`;
        if (cust.is_blocked) return `${cust.display_name} is blocked from credit.`;
        if (!cust.is_credit_allowed) return `Credit is not allowed for ${cust.display_name}.`;
        if (cust.credit_limit_minor > 0 && cust.credit_balance_minor + amt > cust.credit_limit_minor) {
          return `Exceeds ${cust.display_name} credit limit.`;
        }
      }
    }
    if (sumMinor > dueMinor) {
      return 'Total tenders exceed the remaining invoice balance.';
    }
    return null;
  }, [activePaymentMethods, customers, minorScale, payInvoice, tenders]);

  const refundMaxMinor = refundInvoice
    ? Math.max(0, refundInvoice.paid_minor - refundInvoice.refunded_minor)
    : 0;
  const refundInputMinor = Math.round((Number(refundAmountMajor) || 0) * minorScale);
  const refundValidationError =
    refundInvoice && (refundInputMinor <= 0 || refundInputMinor > refundMaxMinor)
      ? `Refund amount must be between 0.01 and ${formatMinor(refundMaxMinor, outlet?.currency_symbol, outlet?.minor_unit_decimals)}.`
      : null;

  const previewSplitMutation = useMutation({
    mutationFn: () => {
      const { split, split_labels } = buildSplitPayload();
      return rasavaApi.previewSplitInvoices(serverUrl, session.token, detail!.id, {
        split,
        doc_type: docType,
        supply_type: supplyType,
        buyer_tax_id: buyerTaxId.trim() || null,
        split_labels,
        expected_order_version: detail!.version,
      });
    },
    onSuccess: (res) => setSplitPreview(res),
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Preview split failed' }),
  });

  const confirmSplitMutation = useMutation({
    mutationFn: () => {
      const { split, split_labels } = buildSplitPayload();
      return rasavaApi.splitInvoices(
        serverUrl,
        session.token,
        detail!.id,
        {
          split,
          doc_type: docType,
          supply_type: supplyType,
          buyer_tax_id: buyerTaxId.trim() || null,
          split_labels,
          expected_order_version: detail!.version,
        },
        crypto.randomUUID()
      );
    },
    onSuccess: (res) => {
      invalidateBillingQueries(queryClient);
      setIsSplitOpen(false);
      setSplitPreview(null);
      toast({ body: `Generated ${res.invoices.length} split invoices` });
    },
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Split billing failed' }),
  });

  const payMutation = useMutation({
    mutationFn: () =>
      rasavaApi.recordPayments(serverUrl, session.token, payInvoice!.id, {
        tenders: tenders.map((t) => ({
          tender_type: t.tender_type,
          amount_minor: Math.round((Number(t.amountMajor) || 0) * minorScale),
          tip_minor: Math.round((Number(t.tipMajor) || 0) * minorScale),
          psp_ref: t.psp_ref.trim() || undefined,
          idempotency_key: crypto.randomUUID(),
          customer_id: t.customer_id || null,
        })),
      }),
    onSuccess: () => {
      invalidateBillingQueries(queryClient);
      setPayInvoice(null);
      toast({ body: 'Payment recorded' });
    },
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Payment failed' }),
  });

  const refundMutation = useMutation({
    mutationFn: () =>
      rasavaApi.refundInvoice(serverUrl, session.token, refundInvoice!.id, {
        amount_minor: Math.round((Number(refundAmountMajor) || 0) * minorScale),
        tender_type: refundTender,
        reason: refundReason.trim() || 'Guest refund',
        manager_pin: managerPin.trim() || undefined,
      }),
    onSuccess: () => {
      invalidateBillingQueries(queryClient);
      setRefundInvoice(null);
      setRefundReason('');
      setManagerPin('');
      toast({ body: 'Refund processed' });
    },
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Refund failed' }),
  });

  const creditNoteMutation = useMutation({
    mutationFn: (invoiceId: string) =>
      rasavaApi.issueCreditNote(serverUrl, session.token, invoiceId, crypto.randomUUID()),
    onSuccess: (res) => {
      invalidateBillingQueries(queryClient);
      toast({ body: `Credit note issued (${res.invoice_number ?? 'CN'})` });
    },
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Credit note failed' }),
  });

  const openReceipt = async (invoiceId: string) => {
    try {
      const r = await rasavaApi.getInvoiceReceipt(serverUrl, session.token, invoiceId);
      setReceiptData(r);
    } catch (err) {
      toast({ body: err instanceof Error ? err.message : 'Failed to load receipt' });
    }
  };

  const printReceiptNow = async () => {
    if (!receiptData?.invoice_id) return;
    try {
      await rasavaApi.reprintInvoice(serverUrl, session.token, receiptData.invoice_id);
      await printHtmlOrPopup(
        formatReceiptToHtml(receiptData),
        receiptData.invoice_number
      );
      invalidateBillingQueries(queryClient);
      toast({ body: 'Receipt sent to printer' });
    } catch (err) {
      toast({ body: err instanceof Error ? err.message : 'Print failed' });
    }
  };

  const tableColumns = useMemo(
    () => [
      {
        key: 'order_number',
        header: 'Order',
        width: pixel(150),
        sortable: true,
        renderCell: (row: OrderRow) => (
          <VStack gap={0.5}>
            <Text type="body" weight="semibold" size="sm">
              {row.order_number}
            </Text>
            <Text type="supporting" color="secondary" size="xsm">
              {row.table_code ? `Table ${row.table_code}` : getChannelLabel(row.channel)}
            </Text>
          </VStack>
        ),
      },
      {
        key: 'status',
        header: 'Status',
        width: pixel(120),
        renderCell: (row: OrderRow) => {
          const disp = getOrderStatusDisplay(row.status);
          return <Badge label={disp.label} variant={disp.variant} />;
        },
      },
      {
        key: 'payment_status',
        header: 'Payment',
        width: pixel(120),
        renderCell: (row: OrderRow) => {
          const disp = getPaymentStatusDisplay(row.payment_status);
          return <Badge label={disp.label} variant={disp.variant} />;
        },
      },
      {
        key: 'guest',
        header: 'Guest',
        width: proportional(1),
        renderCell: (row: OrderRow) => (
          <Text type="body" size="sm" color="secondary" maxLines={1}>
            {row.guest_name || 'Walk-in'} ({row.item_count} items)
          </Text>
        ),
      },
      {
        key: 'opened_at',
        header: 'Time',
        width: pixel(150),
        sortable: true,
        renderCell: (row: OrderRow) => (
          <Text type="supporting" color="secondary" size="xsm">
            {row.opened_at.slice(0, 16).replace('T', ' ')}
          </Text>
        ),
      },
      {
        key: 'estimated_total_minor',
        header: 'Total',
        width: pixel(120),
        align: 'end' as const,
        sortable: true,
        renderCell: (row: OrderRow) => (
          <Text type="body" weight="bold" size="sm" hasTabularNumbers>
            {formatMinor(
              row.invoiced_total_minor || row.estimated_total_minor,
              outlet?.currency_symbol,
              outlet?.minor_unit_decimals
            )}
          </Text>
        ),
      },
      {
        key: 'actions',
        header: 'Actions',
        width: pixel(110),
        align: 'end' as const,
        renderCell: (row: OrderRow) => (
          <HStack gap={1} justify="end" vAlign="center" onClick={(e) => e.stopPropagation()}>
            <IconButton
              icon={<Icon icon={SlidersHorizontal} size="sm" />}
              label="Manage Order & Billing"
              variant="ghost"
              size="sm"
              onClick={() => openDrawer(row.id)}
            />
            {onOpenOrderInPos && !['CLOSED', 'CANCELLED'].includes(row.status) && (
              <IconButton
                icon={<Icon icon={ExternalLink} size="sm" />}
                label="Open in POS"
                variant="ghost"
                size="sm"
                onClick={() => onOpenOrderInPos(row.id)}
              />
            )}
          </HStack>
        ),
      },
    ],
    [onOpenOrderInPos, outlet?.currency_symbol, outlet?.minor_unit_decimals]
  );

  const tablePlugins = useMemo(
    () => ({
      sort: sortPlugin,
      rowClick: {
        rowModel: 'flat' as const,
        transformBodyRow: (props: BodyRowRenderProps, item: OrderRow): BodyRowRenderProps => ({
          ...props,
          htmlProps: {
            ...props.htmlProps,
            tabIndex: 0,
            onClick: () => openDrawer(item.id),
            style: { ...props.htmlProps?.style, cursor: 'pointer' },
          },
        }),
      },
    }),
    [sortPlugin]
  );

  const unbilledCount = useMemo(
    () =>
      (detail?.items ?? []).filter(
        (it) => !isVoidKotStatus(it.kot_status) && it.qty_thousandths > it.invoiced_qty_th
      ).length,
    [detail?.items]
  );

  return (
    <>
      <Layout
        height="fill"
        header={
          <WorkspaceHeader
            title="Orders"
            endContent={
              <HStack gap={2} vAlign="center">
                <TextInput
                  label="Search orders"
                  isLabelHidden
                  value={searchQuery}
                  onChange={(val) => {
                    setSearchQuery(val);
                    setPage(1);
                  }}
                  placeholder="Search order, table, guest..."
                  startIcon={Search}
                  hasClear
                  size="sm"
                  width={220}
                  autoComplete="off"
                />
                {onNewOrderInPos && (
                  <Button
                    label="New Order in POS"
                    variant="primary"
                    size="sm"
                    icon={<Icon icon={Plus} size="sm" />}
                    onClick={onNewOrderInPos}
                  />
                )}
              </HStack>
            }
          />
        }
        content={
          <LayoutContent padding={4} isScrollable>
            <VStack gap={4} width="100%">
              <HStack gap={2} vAlign="center" justify="between" width="100%" wrap="wrap">
                <SegmentedControl
                  label="Order Status"
                  value={activeTab}
                  onChange={(v) => {
                    setActiveTab(v as OrderTabFilter);
                    setPage(1);
                  }}
                  size="sm"
                >
                  <SegmentedControlItem label={`All (${orders.length})`} value="all" />
                  <SegmentedControlItem label={`Dining (${activeCount})`} value="active" />
                  <SegmentedControlItem label={`Billed (${billedCount})`} value="billed" />
                  <SegmentedControlItem label={`Settled (${settledCount})`} value="settled" />
                  <SegmentedControlItem label={`Credit (${creditCount})`} value="credit" />
                  <SegmentedControlItem label={`Cancelled (${cancelledCount})`} value="cancelled" />
                </SegmentedControl>

                <Selector
                  label="Channel"
                  isLabelHidden
                  size="sm"
                  width={170}
                  value={channelFilter}
                  onChange={(v) => {
                    setChannelFilter(v);
                    setPage(1);
                  }}
                  options={[
                    { value: 'all', label: 'All Channels' },
                    ...availableChannels.map((c) => ({ value: c.code, label: c.label })),
                  ]}
                />
              </HStack>

              {sortedOrders.length === 0 ? (
                <Center axis="both" width="100%" minHeight="320px">
                  <EmptyState
                    icon={<Icon icon={Receipt} size="md" />}
                    title="No orders match filter"
                    description="Seat a dining table or create a takeaway/delivery order."
                    isCompact
                  />
                </Center>
              ) : (
                <Card padding={0} width="100%">
                  <Table
                    aria-label="Orders"
                    columns={tableColumns}
                    data={paginatedRows}
                    idKey="id"
                    plugins={tablePlugins}
                    density="compact"
                  />
                </Card>
              )}
            </VStack>
          </LayoutContent>
        }
        footer={
          sortedOrders.length > 0 ? (
            <TablePagination
              page={safePage}
              pageSize={pageSize}
              totalItems={sortedOrders.length}
              onPageChange={setPage}
              onPageSizeChange={(n) => {
                setPageSize(n);
                setPage(1);
              }}
            />
          ) : undefined
        }
      />

      {/* Order Detail + Petpooja 1->N Split Billing SidePane */}
      <SidePane
        isOpen={Boolean(drawerOrderId)}
        onOpenChange={(open) => {
          if (!open) {
            setDrawerOrderId(null);
            onSelectOrderId(null);
            setPayInvoice(null);
            setRefundInvoice(null);
            setIsSplitOpen(false);
            setSplitPreview(null);
            setReceiptData(null);
          }
        }}
        width={680}
        title={detail ? `${detail.order_number}` : 'Order Details'}
        subtitle={
          detail
            ? `${detail.table_code ? `Table ${detail.table_code}` : getChannelLabel(detail.channel)} · ${detail.guest_name || 'Walk-in'}`
            : undefined
        }
      >
        {isDetailLoading || !detail ? (
          <Center padding={6}>
            <Text type="supporting" color="secondary">
              Loading order details...
            </Text>
          </Center>
        ) : (
          <VStack gap={4} width="100%">
            <HStack justify="between" vAlign="center" wrap="wrap" gap={2} width="100%">
              <HStack gap={2} vAlign="center">
                <Badge label={detail.status} variant={getOrderStatusDisplay(detail.status).variant} />
                {!detail.table_id && detail.status !== 'CANCELLED' && (
                  <Selector
                    label="Dispatch Status"
                    isLabelHidden
                    size="sm"
                    width={160}
                    options={['PENDING', 'PREPARING', 'READY', 'DISPATCHED', 'DELIVERED'].map((s) => ({
                      value: s,
                      label: s,
                    }))}
                    value={detail.delivery_dispatch_status ?? 'PENDING'}
                    onChange={(val) => dispatchMutation.mutate(val)}
                  />
                )}
              </HStack>
              <HStack gap={2} vAlign="center" wrap="wrap">
                {detail.status === 'BILLED' && hasPermission(session, 'pos.reopen') && (
                  <Button
                    label={detail.table_id ? 'Reopen Table' : 'Reopen Order'}
                    variant="secondary"
                    size="sm"
                    icon={<Icon icon={RotateCcw} size="sm" />}
                    isLoading={reopenTableMutation.isPending}
                    onClick={() => reopenTableMutation.mutate()}
                  />
                )}
                {detail.status !== 'CANCELLED' && detail.status !== 'CLOSED' && (
                  <>
                    <Button
                      label="Edit Guest / Note"
                      variant="secondary"
                      size="sm"
                      icon={<Icon icon={Pencil} size="sm" />}
                      onClick={() => {
                        setGuestNameEdit(detail.guest_name ?? '');
                        setGuestPhoneEdit(detail.guest_phone ?? '');
                        setGuestAddrEdit(detail.delivery_address ?? '');
                        setGuestNotesEdit(detail.notes ?? '');
                        setIsGuestEditOpen(true);
                      }}
                    />
                    <Button
                      label="Cancel Order"
                      variant="destructive"
                      size="sm"
                      icon={<Icon icon={Ban} size="sm" />}
                      onClick={() => setIsCancelOpen(true)}
                    />
                  </>
                )}
              </HStack>
            </HStack>

            <Card variant="muted" padding={3} elevation="none" width="100%">
              <VStack gap={2} width="100%">
                <Text type="body" size="sm" weight="semibold">
                  Order Items & Kitchen Status ({detail.items.length})
                </Text>
                {detail.items.map((item) => {
                  const remaining = (item.qty_thousandths - item.invoiced_qty_th) / 1000;
                  const qtyNum = item.qty_thousandths / 1000;
                  const isVoided = isVoidKotStatus(item.kot_status);
                  return (
                    <HStack key={item.id} justify="between" vAlign="center" gap={2} wrap="wrap" width="100%">
                      <VStack gap={0.5} style={{ minWidth: 180, flex: 1 }}>
                        <HStack gap={1.5} vAlign="center" wrap="wrap">
                          <Text type="body" size="sm" weight="semibold">
                            {qtyNum}x {item.name}
                          </Text>
                          {!isVoided && (
                            <Badge
                              label={item.kot_status}
                              variant={item.kot_status === 'SERVED' ? 'success' : 'neutral'}
                            />
                          )}
                          {item.is_complimentary && <Badge label="COMP" variant="success" />}
                          {isVoided && <Badge label="VOIDED" variant="error" />}
                          {remaining > 0 && !isVoided && (
                            <Badge label={`${remaining} unbilled`} variant="warning" />
                          )}
                        </HStack>
                        {item.selected_modifiers.length > 0 && (
                          <Text type="supporting" color="secondary" size="xsm">
                            + {item.selected_modifiers.map((m) => m.option_name).join(', ')}
                          </Text>
                        )}
                        {item.note && (
                          <Text type="supporting" color="secondary" size="xsm">
                            Note: {item.note}
                          </Text>
                        )}
                        <Text type="label" color="secondary">
                          {formatMinor(
                            item.unit_price_minor,
                            outlet?.currency_symbol,
                            outlet?.minor_unit_decimals
                          )}{' '}
                          · {item.kitchen_station} · Tax {item.tax_code}
                        </Text>
                      </VStack>
                      {!isVoided && remaining > 0 && (
                        <HStack gap={1}>
                          {hasPermission(session, 'pos.discount') && (
                            <Button
                              label={item.is_complimentary ? 'Uncomp' : 'Comp'}
                              variant="ghost"
                              size="sm"
                              icon={<Icon icon={Gift} size="sm" />}
                              onClick={() => {
                                setCompTarget(item);
                                setCompReason('');
                              }}
                            />
                          )}
                          {hasPermission(session, 'pos.void_item') && (
                            <Button
                              label="Void"
                              variant="ghost"
                              size="sm"
                              icon={<Icon icon={Trash2} size="sm" />}
                              onClick={() => {
                                setVoidError(null);
                                setVoidTarget({
                                  orderId: detail.id,
                                  orderItemId: item.id,
                                  itemName: item.name,
                                  maxQty: remaining,
                                  kotStatus: item.kot_status,
                                  expectedVersion: detail.version,
                                });
                              }}
                            />
                          )}
                        </HStack>
                      )}
                    </HStack>
                  );
                })}
              </VStack>
            </Card>

            {outlet && outlet.additional_charges.length > 0 && (
              <VStack gap={2} width="100%">
                <Text type="body" size="sm" weight="semibold">
                  Additional Charges
                </Text>
                <HStack gap={3} wrap="wrap">
                  {outlet.additional_charges
                    .filter((c) => c.is_active)
                    .map((charge) => {
                      const enabled = detail.applied_charges.some((ac) => ac.charge_id === charge.id);
                      return (
                        <CheckboxInput
                          key={charge.id}
                          label={charge.name}
                          value={enabled}
                          isDisabled={detail.status !== 'OPEN'}
                          onChange={(checked) => {
                            const currentIds = detail.applied_charges.map((c) => c.charge_id);
                            const nextIds = checked
                              ? [...currentIds, charge.id]
                              : currentIds.filter((id) => id !== charge.id);
                            chargesMutation.mutate(nextIds);
                          }}
                        />
                      );
                    })}
                </HStack>
              </VStack>
            )}

            <Grid columns={{ minWidth: 160, max: 2, repeat: 'fit' }} gap={2} align="end" width="100%">
              <TextInput
                label={`Bill Discount (${outlet?.currency_symbol ?? ''})`}
                placeholder={String(detail.discount_minor / minorScale)}
                value={discountInput}
                onChange={setDiscountInput}
                isDisabled={detail.status !== 'OPEN'}
                size="sm"
                width="100%"
              />
              <Button
                label="Apply Discount"
                variant="secondary"
                size="sm"
                isDisabled={detail.status !== 'OPEN' || !hasPermission(session, 'pos.discount')}
                isLoading={discountMutation.isPending}
                onClick={() => discountMutation.mutate()}
              />
            </Grid>

            <Card variant="muted" padding={3} elevation="none" width="100%">
              <VStack gap={1} width="100%">
                <HStack justify="between" width="100%">
                  <Text type="body" size="sm" color="secondary">
                    Subtotal (pre-tax)
                  </Text>
                  <Text type="body" size="sm" hasTabularNumbers>
                    {formatMinor(
                      detail.preview_subtotal_minor,
                      outlet?.currency_symbol,
                      outlet?.minor_unit_decimals
                    )}
                  </Text>
                </HStack>
                <HStack justify="between" width="100%">
                  <Text type="body" size="sm" color="secondary">
                    Charges & Tax
                  </Text>
                  <Text type="body" size="sm" hasTabularNumbers>
                    {formatMinor(
                      detail.preview_charges_minor + detail.preview_tax_minor,
                      outlet?.currency_symbol,
                      outlet?.minor_unit_decimals
                    )}
                  </Text>
                </HStack>
                <Divider />
                <HStack justify="between" width="100%">
                  <Text type="body" weight="bold">
                    Estimated Total
                  </Text>
                  <Text type="body" weight="bold" hasTabularNumbers>
                    {formatMinor(
                      detail.preview_total_minor,
                      outlet?.currency_symbol,
                      outlet?.minor_unit_decimals
                    )}
                  </Text>
                </HStack>
              </VStack>
            </Card>

            {unbilledCount > 0 && hasPermission(session, 'pos.settle') && (
              <Card variant="muted" padding={3} elevation="none" width="100%">
                <VStack gap={3} width="100%">
                  <Grid columns={{ minWidth: 140, max: 3, repeat: 'fit' }} gap={2} width="100%">
                    <Selector
                      label="Document Type"
                      size="sm"
                      options={[
                        { value: 'TAX_INVOICE', label: 'Tax Invoice' },
                        { value: 'BILL_OF_SUPPLY', label: 'Bill of Supply' },
                      ]}
                      value={docType}
                      onChange={(v) => setDocType(v as InvoiceDocType)}
                      width="100%"
                    />
                    <Selector
                      label="Supply Type"
                      size="sm"
                      options={[
                        { value: 'B2C', label: 'B2C' },
                        { value: 'B2B', label: 'B2B' },
                      ]}
                      value={supplyType}
                      onChange={(v) => setSupplyType(v as SupplyType)}
                      width="100%"
                    />
                    {supplyType === 'B2B' && (
                      <TextInput
                        label="Buyer Tax ID"
                        size="sm"
                        placeholder="GSTIN / VAT ID"
                        value={buyerTaxId}
                        onChange={setBuyerTaxId}
                        width="100%"
                      />
                    )}
                  </Grid>
                  <HStack gap={2} wrap="wrap" width="100%">
                    <Button
                      label="Generate Full Bill"
                      variant="primary"
                      size="sm"
                      icon={<Icon icon={Receipt} size="sm" />}
                      isLoading={billAllMutation.isPending}
                      onClick={() => billAllMutation.mutate()}
                    />
                    <Button
                      label="Split Bill (Petpooja)"
                      variant="secondary"
                      size="sm"
                      icon={<Icon icon={Scissors} size="sm" />}
                      onClick={() => {
                        const nextQtyState: Record<string, { bucket: number; qty: number }> = {};
                        detail.items
                          .filter(
                            (it) =>
                              !isVoidKotStatus(it.kot_status) &&
                              it.qty_thousandths > it.invoiced_qty_th
                          )
                          .forEach((it, idx) => {
                            nextQtyState[it.id] = {
                              bucket: (idx % 2) + 1,
                              qty: Number(
                                ((it.qty_thousandths - it.invoiced_qty_th) / 1000).toFixed(3)
                              ),
                            };
                          });
                        setSplitQtyState(nextQtyState);
                        setSplitPreview(null);
                        setIsSplitOpen(true);
                      }}
                    />
                  </HStack>
                </VStack>
              </Card>
            )}

            <VStack gap={3} width="100%">
              <Text type="body" size="sm" weight="semibold">
                Invoices & Multi-Tender Settlement ({detail.invoices.length})
              </Text>
              {detail.invoices.map((inv) => {
                const isCancelled = isCancelledInvoiceStatus(inv.status);
                const isCreditNote = inv.doc_type === 'CREDIT_NOTE';
                const dueMinor =
                  isCreditNote || isCancelled ? 0 : Math.max(0, inv.total_minor - inv.paid_minor);
                const maxRefundable =
                  isCreditNote || isCancelled
                    ? 0
                    : Math.max(0, inv.paid_minor - inv.refunded_minor);
                const canCancelUnpaid =
                  !isCreditNote &&
                  !isCancelled &&
                  inv.status === 'ISSUED' &&
                  inv.paid_minor === 0 &&
                  (hasPermission(session, 'pos.void_item') ||
                    hasPermission(session, 'pos.reopen'));
                return (
                  <Card key={inv.id} variant="muted" padding={3} elevation="none" width="100%">
                    <VStack gap={2} width="100%">
                      <HStack justify="between" vAlign="center" wrap="wrap" gap={2} width="100%">
                        <HStack gap={1.5} vAlign="center">
                          <Text type="body" weight="bold" size="sm">
                            {inv.invoice_number}
                          </Text>
                          {isCreditNote && <Badge label="CREDIT NOTE" variant="info" />}
                          {inv.split_label && <Badge label={inv.split_label} variant="info" />}
                          <Badge
                            label={inv.status}
                            variant={
                              isCancelled
                                ? 'error'
                                : inv.status === 'PAID'
                                  ? 'success'
                                  : 'warning'
                            }
                          />
                        </HStack>
                        <Text type="body" weight="bold" size="sm" hasTabularNumbers>
                          {formatMinor(inv.total_minor, outlet?.currency_symbol, outlet?.minor_unit_decimals)}
                        </Text>
                      </HStack>
                      <Text type="supporting" color="secondary" size="xsm">
                        Paid: {formatMinor(inv.paid_minor, outlet?.currency_symbol, outlet?.minor_unit_decimals)} · Due:{' '}
                        {formatMinor(dueMinor, outlet?.currency_symbol, outlet?.minor_unit_decimals)}
                        {inv.refunded_minor > 0
                          ? ` · Refunded: ${formatMinor(inv.refunded_minor, outlet?.currency_symbol, outlet?.minor_unit_decimals)}`
                          : ''}{' '}
                        · Prints: {inv.reprint_count}
                      </Text>
                      <HStack gap={1.5} wrap="wrap">
                        {dueMinor > 0 && hasPermission(session, 'pos.settle') && (
                          <Button
                            label="Settle Payment"
                            variant="primary"
                            size="sm"
                            icon={<Icon icon={CreditCard} size="sm" />}
                            onClick={() => {
                              setPayInvoice(inv);
                              setTenders([
                                {
                                  tender_type: activePaymentMethods[0]?.code ?? 'CASH',
                                  amountMajor: (dueMinor / minorScale).toFixed(
                                    outlet?.minor_unit_decimals ?? 2
                                  ),
                                  tipMajor: '0',
                                  psp_ref: '',
                                  customer_id: detail.customer_id ?? '',
                                },
                              ]);
                            }}
                          />
                        )}
                        <Button
                          label="Receipt"
                          variant="secondary"
                          size="sm"
                          icon={<Icon icon={Printer} size="sm" />}
                          onClick={() => void openReceipt(inv.id)}
                        />
                        {canCancelUnpaid && (
                          <Button
                            label="Cancel Unpaid Bill"
                            variant="ghost"
                            size="sm"
                            icon={<Icon icon={Ban} size="sm" />}
                            isLoading={cancelInvoiceMutation.isPending}
                            onClick={() => cancelInvoiceMutation.mutate(inv.id)}
                          />
                        )}
                        {maxRefundable > 0 && hasPermission(session, 'pos.refund') && (
                          <>
                            <Button
                              label="Refund"
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                setRefundInvoice(inv);
                                setRefundAmountMajor(
                                  (maxRefundable / minorScale).toFixed(
                                    outlet?.minor_unit_decimals ?? 2
                                  )
                                );
                                setRefundTender(activePaymentMethods[0]?.code ?? 'CASH');
                                setRefundReason('');
                                setManagerPin('');
                              }}
                            />
                            <Button
                              label="Credit Note"
                              variant="ghost"
                              size="sm"
                              onClick={() => creditNoteMutation.mutate(inv.id)}
                            />
                          </>
                        )}
                      </HStack>
                    </VStack>
                  </Card>
                );
              })}
            </VStack>
          </VStack>
        )}
      </SidePane>

      {/* Split Modal */}
      <FormDialog
        isOpen={isSplitOpen}
        onClose={() => {
          setIsSplitOpen(false);
          setSplitPreview(null);
        }}
        width={600}
        title="Split Order Into Multiple Invoices"
        subtitle="Equal, Percentage, Amount, or Item-by-Item splitting with live tax preview."
        submitLabel="Create Split Invoices"
        isSubmitDisabled={Boolean(splitValidationError)}
        isSubmitting={confirmSplitMutation.isPending}
        onSubmit={() => confirmSplitMutation.mutate()}
      >
        <SegmentedControl
          value={splitMode}
          onChange={(v) => {
            setSplitMode(v as 'EQUAL' | 'PERCENTAGES' | 'AMOUNTS' | 'ITEMS');
            setSplitPreview(null);
          }}
          label="Split Mode"
          layout="fill"
        >
          <SegmentedControlItem value="EQUAL" label="Equal" />
          <SegmentedControlItem value="PERCENTAGES" label="Percent %" />
          <SegmentedControlItem value="AMOUNTS" label="Amounts" />
          <SegmentedControlItem value="ITEMS" label="By Item" />
        </SegmentedControl>

        {splitMode === 'EQUAL' && (
          <NumberInput
            label="Number of Equal Invoices"
            value={equalParts}
            min={2}
            max={20}
            onChange={(v) => {
              setEqualParts(v ?? 2);
              setSplitPreview(null);
            }}
            width="100%"
          />
        )}
        {splitMode === 'PERCENTAGES' && (
          <TextInput
            label="Percentage Shares (comma-separated, sums to 100)"
            placeholder="50, 50"
            value={percentSharesStr}
            onChange={(v) => {
              setPercentSharesStr(v);
              setSplitPreview(null);
            }}
            width="100%"
          />
        )}
        {splitMode === 'AMOUNTS' && (
          <TextInput
            label={`Amount Shares (${outlet?.currency_symbol ?? ''})`}
            placeholder="500, 350"
            value={amountSharesStr}
            onChange={(v) => {
              setAmountSharesStr(v);
              setSplitPreview(null);
            }}
            width="100%"
          />
        )}
        {splitMode === 'ITEMS' && (
          <VStack gap={2} width="100%">
            {(detail?.items ?? [])
              .filter(
                (i) => !isVoidKotStatus(i.kot_status) && i.qty_thousandths > i.invoiced_qty_th
              )
              .map((item) => {
                const maxQty = Number(
                  ((item.qty_thousandths - item.invoiced_qty_th) / 1000).toFixed(3)
                );
                const cur = splitQtyState[item.id] ?? { bucket: 1, qty: maxQty };
                return (
                  <HStack key={item.id} justify="between" vAlign="center" gap={2} width="100%">
                    <Text type="body" size="sm" style={{ flex: 1 }}>
                      {item.name} (max {maxQty})
                    </Text>
                    <NumberInput
                      label="Qty"
                      isLabelHidden
                      value={cur.qty}
                      min={0}
                      max={maxQty}
                      step={1}
                      onChange={(v) => {
                        setSplitQtyState((prev) => ({
                          ...prev,
                          [item.id]: {
                            bucket: prev[item.id]?.bucket ?? 1,
                            qty: Math.min(maxQty, Math.max(0, v ?? 0)),
                          },
                        }));
                        setSplitPreview(null);
                      }}
                      width={86}
                    />
                    <NumberInput
                      label="Split #"
                      isLabelHidden
                      value={cur.bucket}
                      min={1}
                      max={8}
                      onChange={(v) => {
                        setSplitQtyState((prev) => ({
                          ...prev,
                          [item.id]: {
                            bucket: Math.max(1, Math.min(8, v ?? 1)),
                            qty: prev[item.id]?.qty ?? maxQty,
                          },
                        }));
                        setSplitPreview(null);
                      }}
                      width={80}
                    />
                  </HStack>
                );
              })}
          </VStack>
        )}

        {splitValidationError && (
          <Banner status="warning" container="section" title={splitValidationError} />
        )}

        <Button
          label="Preview Split Tax Breakdown"
          variant="secondary"
          size="sm"
          icon={<Icon icon={RefreshCw} size="sm" />}
          isDisabled={Boolean(splitValidationError)}
          isLoading={previewSplitMutation.isPending}
          onClick={() => previewSplitMutation.mutate()}
        />

        {splitPreview &&
          splitPreview.parts.map((part) => (
            <Card key={part.label} variant="muted" padding={3} elevation="none" width="100%">
              <HStack justify="between" vAlign="center" width="100%">
                <VStack gap={0.5}>
                  <Text type="body" size="sm" weight="semibold">
                    {part.label}
                  </Text>
                  <Text type="label" color="secondary">
                    Taxable {formatMinor(part.taxable_minor, outlet?.currency_symbol, outlet?.minor_unit_decimals)} + Tax{' '}
                    {formatMinor(part.tax_total_minor, outlet?.currency_symbol, outlet?.minor_unit_decimals)}
                  </Text>
                </VStack>
                <Text type="body" weight="bold">
                  {formatMinor(part.total_minor, outlet?.currency_symbol, outlet?.minor_unit_decimals)}
                </Text>
              </HStack>
            </Card>
          ))}
      </FormDialog>

      {/* Settle Payment Dialog */}
      <FormDialog
        isOpen={Boolean(payInvoice)}
        onClose={() => setPayInvoice(null)}
        width={540}
        title={`Settle ${payInvoice?.invoice_number ?? ''}`}
        subtitle={`Total ${formatMinor(payInvoice?.total_minor ?? 0, outlet?.currency_symbol, outlet?.minor_unit_decimals)} · Due ${formatMinor(payInvoice ? Math.max(0, payInvoice.total_minor - payInvoice.paid_minor) : 0, outlet?.currency_symbol, outlet?.minor_unit_decimals)}`}
        submitLabel="Confirm Payment"
        isSubmitDisabled={Boolean(payValidationError)}
        isSubmitting={payMutation.isPending}
        onSubmit={() => payMutation.mutate()}
      >
        {payValidationError && (
          <Banner status="warning" container="section" title={payValidationError} />
        )}
        {tenders.map((row, idx) => (
          <Card key={idx} variant="muted" padding={3} elevation="none" width="100%">
            <VStack gap={2} width="100%">
              <Grid columns={{ minWidth: 130, max: 3, repeat: 'fit' }} gap={2} width="100%">
                <Selector
                  label="Method"
                  options={activePaymentMethods.map((m) => ({ value: m.code, label: m.name }))}
                  value={row.tender_type}
                  onChange={(v) =>
                    setTenders((prev) =>
                      prev.map((r, i) => (i === idx ? { ...r, tender_type: v } : r))
                    )
                  }
                  width="100%"
                />
                <TextInput
                  label="Amount"
                  value={row.amountMajor}
                  onChange={(v) =>
                    setTenders((prev) =>
                      prev.map((r, i) => (i === idx ? { ...r, amountMajor: v } : r))
                    )
                  }
                  width="100%"
                />
                <TextInput
                  label="Tip"
                  value={row.tipMajor}
                  onChange={(v) =>
                    setTenders((prev) =>
                      prev.map((r, i) => (i === idx ? { ...r, tipMajor: v } : r))
                    )
                  }
                  width="100%"
                />
              </Grid>
              <Grid columns={{ minWidth: 180, max: 2, repeat: 'fit' }} gap={2} width="100%">
                <TextInput
                  label="Reference / Txn ID"
                  placeholder="Optional"
                  value={row.psp_ref}
                  onChange={(v) =>
                    setTenders((prev) =>
                      prev.map((r, i) => (i === idx ? { ...r, psp_ref: v } : r))
                    )
                  }
                  width="100%"
                />
                <Selector
                  label="Customer (Credit/Khata)"
                  placeholder="Optional"
                  options={customers.map((c) => ({
                    value: c.id,
                    label: `${c.display_name} (${c.phone_e164 ?? 'no phone'})`,
                  }))}
                  value={row.customer_id || undefined}
                  onChange={(v) =>
                    setTenders((prev) =>
                      prev.map((r, i) => (i === idx ? { ...r, customer_id: v } : r))
                    )
                  }
                  width="100%"
                />
              </Grid>
            </VStack>
          </Card>
        ))}
        <Button
          label="Add Another Tender"
          variant="ghost"
          size="sm"
          icon={<Icon icon={Plus} size="sm" />}
          onClick={() =>
            setTenders((prev) => [
              ...prev,
              {
                tender_type: activePaymentMethods[1]?.code ?? activePaymentMethods[0]?.code ?? 'CASH',
                amountMajor: '0',
                tipMajor: '0',
                psp_ref: '',
                customer_id: '',
              },
            ])
          }
        />
      </FormDialog>

      <CancelKotItemDialog
        target={voidTarget}
        reasons={outlet?.cancellation_reasons.map((r) => r.reason)}
        isLoading={voidMutation.isPending}
        errorMessage={voidError}
        onClose={() => {
          setVoidTarget(null);
          setVoidError(null);
        }}
        onConfirm={(payload) => voidMutation.mutate(payload)}
      />

      <FormDialog
        isOpen={isGuestEditOpen}
        onClose={() => setIsGuestEditOpen(false)}
        title="Edit Guest & Order Notes"
        submitLabel="Save Changes"
        isSubmitting={updateGuestMutation.isPending}
        onSubmit={() => updateGuestMutation.mutate()}
      >
        <TextInput label="Guest Name" value={guestNameEdit} onChange={setGuestNameEdit} width="100%" />
        <TextInput label="Guest Phone" value={guestPhoneEdit} onChange={setGuestPhoneEdit} width="100%" />
        <TextInput
          label="Delivery Address"
          value={guestAddrEdit}
          onChange={setGuestAddrEdit}
          width="100%"
        />
        <TextInput label="Kitchen / Order Note" value={guestNotesEdit} onChange={setGuestNotesEdit} width="100%" />
      </FormDialog>

      <FormDialog
        isOpen={Boolean(compTarget)}
        onClose={() => {
          setCompTarget(null);
          setManagerPin('');
        }}
        title={`Complimentary: ${compTarget?.name ?? ''}`}
        submitLabel="Confirm"
        isSubmitting={compMutation.isPending}
        onSubmit={() => compMutation.mutate()}
      >
        <TextInput label="Reason" value={compReason} onChange={setCompReason} width="100%" />
        <ManagerPinInput value={managerPin} onChange={setManagerPin} />
      </FormDialog>

      <FormDialog
        isOpen={isCancelOpen}
        onClose={() => {
          setIsCancelOpen(false);
          setManagerPin('');
        }}
        title="Cancel Entire Order"
        submitLabel="Cancel Order"
        submitVariant="destructive"
        isSubmitting={cancelMutation.isPending}
        onSubmit={() => cancelMutation.mutate()}
      >
        <TextInput label="Cancellation Reason" value={cancelReason} onChange={setCancelReason} width="100%" />
        <ManagerPinInput value={managerPin} onChange={setManagerPin} />
      </FormDialog>

      <FormDialog
        isOpen={Boolean(refundInvoice)}
        onClose={() => {
          setRefundInvoice(null);
          setManagerPin('');
        }}
        title={`Refund ${refundInvoice?.invoice_number ?? ''}`}
        submitLabel="Issue Refund"
        submitVariant="destructive"
        isSubmitDisabled={Boolean(refundValidationError)}
        isSubmitting={refundMutation.isPending}
        onSubmit={() => refundMutation.mutate()}
      >
        {refundValidationError && (
          <Banner status="warning" container="section" title={refundValidationError} />
        )}
        <TextInput label="Refund Amount" value={refundAmountMajor} onChange={setRefundAmountMajor} width="100%" />
        <Selector
          label="Refund Method"
          options={activePaymentMethods.map((m) => ({ value: m.code, label: m.name }))}
          value={refundTender}
          onChange={setRefundTender}
          width="100%"
        />
        <TextInput label="Reason" value={refundReason} onChange={setRefundReason} width="100%" />
        <ManagerPinInput value={managerPin} onChange={setManagerPin} />
      </FormDialog>

      <FormDialog
        isOpen={Boolean(receiptData)}
        onClose={() => setReceiptData(null)}
        title={receiptData?.invoice_number ?? 'Receipt'}
        subtitle={`${receiptData?.doc_type ?? ''} · ${receiptData?.invoice_date ?? ''}`}
        submitLabel="Print Receipt"
        submitIcon={<Icon icon={Printer} size="sm" />}
        onSubmit={() => void printReceiptNow()}
      >
        {receiptData && (
          <VStack gap={2} width="100%">
            <Text type="body" weight="bold">
              {receiptData.outlet_name}
            </Text>
            <Text type="label" color="secondary">
              {receiptData.tax_id} · {receiptData.license_label}: {receiptData.license_no}
            </Text>
            <Divider />
            {receiptData.lines.map((l, idx) => (
              <HStack key={idx} justify="between" width="100%">
                <Text type="body" size="sm">
                  {l.qty_thousandths / 1000}x {l.item_name}
                </Text>
                <Text type="body" size="sm" hasTabularNumbers>
                  {formatMinor(
                    l.taxable_minor + l.tax_total_minor,
                    receiptData.currency_symbol,
                    receiptData.minor_unit_decimals
                  )}
                </Text>
              </HStack>
            ))}
            <Divider />
            {receiptData.tax_breakdown.map((tb) => (
              <HStack key={tb.code} justify="between" width="100%">
                <Text type="label" color="secondary">
                  {tb.name} ({(tb.rate_bps / 100).toFixed(2)}%)
                </Text>
                <Text type="label" hasTabularNumbers>
                  {formatMinor(tb.amount_minor, receiptData.currency_symbol, receiptData.minor_unit_decimals)}
                </Text>
              </HStack>
            ))}
            <HStack justify="between" width="100%">
              <Text type="body" weight="bold">
                Grand Total
              </Text>
              <Text type="body" weight="bold" hasTabularNumbers>
                {formatMinor(receiptData.total_minor, receiptData.currency_symbol, receiptData.minor_unit_decimals)}
              </Text>
            </HStack>
          </VStack>
        )}
      </FormDialog>
    </>
  );
}
