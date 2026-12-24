import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Center } from '@astryxdesign/core/Center';
import { Divider } from '@astryxdesign/core/Divider';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import {
  HStack,
  Layout,
  LayoutContent,
  LayoutFooter,
  LayoutHeader,
  LayoutPanel,
  StackItem,
  VStack,
} from '@astryxdesign/core/Layout';
import { List, ListItem } from '@astryxdesign/core/List';
import { Link } from '@astryxdesign/core/Link';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { Popover } from '@astryxdesign/core/Popover';
import type { ResizableProps, ResizableRegion } from '@astryxdesign/core/Resizable';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import {
  Ban,
  ChevronDown,
  CreditCard,
  FileText,
  Flame,
  Gift,
  Minus,
  Percent,
  Plus,
  Printer,
  Receipt,
  RotateCcw,
  Scissors,
  StickyNote,
  UserPlus,
  X,
} from 'lucide-react';
import { BillBreakdownSection } from '@/components/pos/BillBreakdownSection';
import { DietaryIcon } from '@/components/ui/DietaryIcon';
import { formatMinor } from '@/lib/permissions';
import {
  findCustomerByPhone,
  getChannelLabel,
  isCancelledInvoiceStatus,
  isVoidKotStatus,
} from '@/lib/presenters';
import { lineAmountMinor } from '@/lib/pricing';
import type {
  CartLine,
  CustomerDto,
  MenuItemDto,
  OrderChannelDto,
  OrderDetailView,
  OrderInvoiceSummary,
  OrderItemView,
  OutletSettingsDto,
  TableSummary,
  TaxComponentAmount,
} from '@/lib/types';

function formatLineKitchenStatus(status: string): string {
  const s = status.toUpperCase();
  if (s === 'PENDING') return 'Pending';
  if (s === 'PREPARING' || s === 'IN_KITCHEN') return 'In Kitchen';
  if (s === 'READY') return 'Ready';
  if (s === 'SERVED') return 'Served';
  return status;
}

export interface OrderBillingPanelProps {
  channel: string;
  channelConfig?: OrderChannelDto | null;
  table: TableSummary | null;
  outlet?: OutletSettingsDto;
  menuItems: MenuItemDto[];
  customers: CustomerDto[];
  orderDetail?: OrderDetailView | null;
  stagedLines: CartLine[];
  stagedTotalMinor: number;
  selectedChargeIds: string[];
  onChangeChargeIds: (nextIds: string[]) => void;
  isUpdatingCharges?: boolean;
  isBilledLocked?: boolean;
  onReopenTable?: () => void;
  isReopening?: boolean;
  guestPhone: string;
  onChangeGuestPhone: (val: string) => void;
  guestName: string;
  onChangeGuestName: (val: string) => void;
  deliveryAddress: string;
  onChangeDeliveryAddress: (val: string) => void;
  onSelectCustomer?: (customer: CustomerDto | null) => void;
  kitchenNotes: string;
  onChangeKitchenNotes: (val: string) => void;
  onSaveOrderDetails?: () => void;
  isSavingDetails?: boolean;
  resolveItemPrice: (item: MenuItemDto) => number;
  onUpdateStagedQty: (lineKey: string, delta: number) => void;
  onUpdateStagedLineNote: (lineKey: string, note: string) => void;
  onClearStaged: () => void;
  onCustomizeLine: (item: MenuItemDto, line: CartLine) => void;
  onIncrementFiredItem: (item: OrderItemView) => void;
  onCancelFiredItem: (item: OrderItemView) => void;
  onFireKot: () => void;
  isFiringKot: boolean;
  onOpenSettleDialog: () => void;
  isSettling: boolean;
  onGenerateBill?: () => void;
  isGeneratingBill?: boolean;
  onOpenSplitDialog?: () => void;
  onSettleInvoice?: (invoice: OrderInvoiceSummary) => void;
  onPrintBill?: () => void;
  hasPrintableInvoice?: boolean;
  onPrintProforma?: () => void;
  canApplyDiscount?: boolean;
  onApplyDiscount?: (payload: { discountMinor: number; managerPin?: string }) => void;
  isApplyingDiscount?: boolean;
  onCompItem?: (payload: {
    item: OrderItemView;
    isComplimentary: boolean;
    reason: string;
    managerPin?: string;
  }) => void;
  isCompingItem?: boolean;
  onPrintInvoice?: (invoiceId: string) => void;
  onCancelInvoice?: (invoiceId: string) => void;
  cancellingInvoiceId?: string | null;
  canCancelInvoice?: boolean;
  unbilledSubtotalMinor?: number;
  unbilledDiscountMinor?: number;
  unbilledChargesMinor?: number;
  unbilledTaxMinor?: number;
  unbilledRoundOffMinor?: number;
  unbilledTaxBreakdown?: TaxComponentAmount[];
  payableTotalMinor?: number;
  onPlaceUnpaidOrder?: () => void;
  isPlacingUnpaid?: boolean;
  onClose?: () => void;
  resizable?: ResizableProps | ResizableRegion;
}

export const OrderBillingPanel = memo(function OrderBillingPanel({
  channel,
  channelConfig,
  table,
  outlet,
  menuItems,
  customers,
  orderDetail,
  stagedLines,
  stagedTotalMinor,
  selectedChargeIds,
  onChangeChargeIds,
  isUpdatingCharges = false,
  isBilledLocked = false,
  onReopenTable,
  isReopening = false,
  guestPhone,
  onChangeGuestPhone,
  guestName,
  onChangeGuestName,
  deliveryAddress,
  onChangeDeliveryAddress,
  onSelectCustomer,
  kitchenNotes,
  onChangeKitchenNotes,
  onSaveOrderDetails,
  isSavingDetails = false,
  resolveItemPrice,
  onUpdateStagedQty,
  onUpdateStagedLineNote,
  onClearStaged,
  onCustomizeLine,
  onIncrementFiredItem,
  onCancelFiredItem,
  onFireKot,
  isFiringKot,
  onOpenSettleDialog,
  isSettling,
  onGenerateBill,
  isGeneratingBill = false,
  onOpenSplitDialog,
  onSettleInvoice,
  onPrintBill,
  hasPrintableInvoice = false,
  onPrintProforma,
  canApplyDiscount = false,
  onApplyDiscount,
  isApplyingDiscount = false,
  onCompItem,
  isCompingItem = false,
  onPrintInvoice,
  onCancelInvoice,
  cancellingInvoiceId = null,
  canCancelInvoice = false,
  unbilledSubtotalMinor,
  unbilledDiscountMinor,
  unbilledChargesMinor,
  unbilledTaxMinor,
  unbilledRoundOffMinor,
  unbilledTaxBreakdown,
  payableTotalMinor,
  onPlaceUnpaidOrder,
  isPlacingUnpaid = false,
  onClose,
  resizable,
}: OrderBillingPanelProps) {
  const [isGuestOpen, setIsGuestOpen] = useState(false);
  const [customerLookupQuery, setCustomerLookupQuery] = useState('');
  const [matchedCustomer, setMatchedCustomer] = useState<CustomerDto | null>(null);
  const [isOrderNoteOpen, setIsOrderNoteOpen] = useState(false);
  const [isDiscountOpen, setIsDiscountOpen] = useState(false);
  const [discountMode, setDiscountMode] = useState<'PERCENT' | 'FIXED'>('PERCENT');
  const [discountValue, setDiscountValue] = useState<number | undefined>(undefined);
  const [discountPin, setDiscountPin] = useState('');
  const [compingLineKey, setCompingLineKey] = useState<string | null>(null);
  const [compReason, setCompReason] = useState('');
  const [compPin, setCompPin] = useState('');

  useEffect(() => {
    if (orderDetail?.customer_id) {
      setMatchedCustomer(customers.find((c) => c.id === orderDetail.customer_id) ?? null);
    } else {
      setMatchedCustomer(findCustomerByPhone(customers, guestPhone));
    }
  }, [customers, orderDetail?.id, orderDetail?.customer_id]);
  const [editingNoteLineKey, setEditingNoteLineKey] = useState<string | null>(null);
  const [itemNoteDraft, setItemNoteDraft] = useState('');
  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(() => new Set());

  const sym = outlet?.currency_symbol;
  const dec = outlet?.minor_unit_decimals;

  const toggleSection = useCallback((key: string) => {
    setCollapsedSections((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const menuItemById = useMemo(
    () => new Map(menuItems.map((m) => [m.id, m])),
    [menuItems]
  );

  const activeFiredItems = useMemo(
    () =>
      (orderDetail?.items ?? []).filter(
        (it) => !isVoidKotStatus(it.kot_status) && it.qty_thousandths > 0
      ),
    [orderDetail?.items]
  );

  const firedItemById = useMemo(
    () => new Map(activeFiredItems.map((it) => [it.id, it])),
    [activeFiredItems]
  );

  const kotGroups = useMemo(() => {
    const kots = orderDetail?.kots ?? [];
    if (kots.length > 0) {
      const remainingThByItem = new Map<string, number>(
        activeFiredItems.map((it) => [it.id, it.qty_thousandths])
      );
      const groups: Array<{
        kotId: string;
        kotNumber: string;
        kdsStatus: string;
        items: Array<{ line: OrderItemView; allocTh: number; ticketQty: number }>;
      }> = [];
      for (const k of kots) {
        const mapped: Array<{ line: OrderItemView; allocTh: number; ticketQty: number }> = [];
        for (const ki of k.items) {
          const line = firedItemById.get(ki.order_item_id);
          if (!line) continue;
          const remTh = remainingThByItem.get(line.id) ?? 0;
          const allocTh = Math.min(remTh, Math.max(0, ki.qty_delta_th));
          if (allocTh > 0) {
            remainingThByItem.set(line.id, remTh - allocTh);
            mapped.push({
              line,
              allocTh,
              ticketQty: Number((allocTh / 1000).toFixed(3)),
            });
          }
        }
        if (mapped.length > 0) {
          groups.push({
            kotId: k.kot_id,
            kotNumber: k.kot_number,
            kdsStatus: k.kds_status,
            items: mapped,
          });
        }
      }
      const leftover = activeFiredItems.filter(
        (it) => (remainingThByItem.get(it.id) ?? 0) > 0
      );
      if (leftover.length > 0) {
        groups.push({
          kotId: 'fired-rest',
          kotNumber: 'FIRED',
          kdsStatus: 'PENDING',
          items: leftover.map((line) => {
            const allocTh = remainingThByItem.get(line.id) ?? line.qty_thousandths;
            return {
              line,
              allocTh,
              ticketQty: Number((allocTh / 1000).toFixed(3)),
            };
          }),
        });
      }
      return groups;
    }
    if (activeFiredItems.length > 0) {
      return [
        {
          kotId: 'fired-all',
          kotNumber: 'FIRED',
          kdsStatus: 'PENDING',
          items: activeFiredItems.map((line) => ({
            line,
            allocTh: line.qty_thousandths,
            ticketQty: Number((line.qty_thousandths / 1000).toFixed(3)),
          })),
        },
      ];
    }
    return [];
  }, [activeFiredItems, firedItemById, orderDetail?.kots]);

  const customerMatches = useMemo(() => {
    const q = customerLookupQuery.trim().toLowerCase();
    if (q.length < 2) return [];
    return customers
      .filter(
        (c) =>
          c.display_name.toLowerCase().includes(q) ||
          (c.phone_e164 ?? '').toLowerCase().includes(q)
      )
      .slice(0, 5);
  }, [customerLookupQuery, customers]);

  const isDineIn = channelConfig ? channelConfig.requires_table : channel === 'DINE_IN';
  const requiresAddress = channelConfig ? channelConfig.requires_address : channel === 'DELIVERY';
  const requiresPhone = channelConfig ? channelConfig.requires_phone : channel === 'DELIVERY';
  const channelLabel = channelConfig?.label ?? getChannelLabel(channel);

  const stagedQty = stagedLines.reduce((sum, l) => sum + l.qty, 0);
  const hasAnyItems = activeFiredItems.length > 0 || stagedLines.length > 0;
  const hasGuestInfo = Boolean(guestName.trim() || guestPhone.trim() || deliveryAddress.trim());
  const hasOrderNote = Boolean(kitchenNotes.trim());

  const mergedSuffix = table?.merged_into_table_code
    ? ` (Joined ${table.merged_into_table_code})`
    : table?.merged_table_codes && table.merged_table_codes.length > 0
      ? ` (+ ${table.merged_table_codes.join(', ')})`
      : '';

  const headerTitle =
    isDineIn && table
      ? `Table ${table.table_code}${mergedSuffix} · ${table.current_pax ?? table.capacity} Pax`
      : orderDetail
        ? `${channelLabel} · ${orderDetail.order_number}`
        : `${channelLabel} · New Order`;

  const headerSubtitle = [guestName.trim(), guestPhone.trim()].filter(Boolean).join(' · ');

  const firedSubtotalMinor = unbilledSubtotalMinor ?? orderDetail?.preview_subtotal_minor ?? 0;
  const discountMinor =
    unbilledDiscountMinor ??
    orderDetail?.preview_discount_minor ??
    orderDetail?.discount_minor ??
    0;
  const chargesMinor = unbilledChargesMinor ?? orderDetail?.preview_charges_minor ?? 0;
  const taxMinor = unbilledTaxMinor ?? orderDetail?.preview_tax_minor ?? 0;
  const roundOffMinor =
    unbilledRoundOffMinor ?? orderDetail?.preview_round_off_minor ?? 0;
  const taxBreakdown: TaxComponentAmount[] =
    unbilledTaxBreakdown ?? orderDetail?.preview_tax_breakdown ?? [];
  const grandTotalMinor =
    payableTotalMinor ??
    (orderDetail?.unpaid_invoices_due_minor ?? 0) +
      (orderDetail?.preview_total_minor ?? 0) +
      stagedTotalMinor;
  const activeInvoices = useMemo(
    () =>
      (orderDetail?.invoices ?? []).filter(
        (inv) => inv.doc_type !== 'CREDIT_NOTE' && !isCancelledInvoiceStatus(inv.status)
      ),
    [orderDetail?.invoices]
  );
  const hasUnbilledContent = firedSubtotalMinor > 0 || stagedLines.length > 0;
  const showBillsSection =
    activeInvoices.length > 1 ||
    activeInvoices.some((inv) => Boolean(inv.split_label)) ||
    (activeInvoices.length === 1 && (hasUnbilledContent || activeInvoices[0]!.paid_minor > 0));
  const isBusy =
    isFiringKot ||
    isGeneratingBill ||
    isSettling ||
    isPlacingUnpaid ||
    isReopening ||
    isApplyingDiscount ||
    isCompingItem ||
    Boolean(cancellingInvoiceId);
  const scale = 10 ** (dec ?? 2);
  const hasFiredUnbilled = activeFiredItems.some(
    (it) => it.qty_thousandths > it.invoiced_qty_th
  );

  const renderSectionHeader = (
    sectionKey: string,
    title: string,
    hasTopBorder: boolean,
    trailingAction?: React.ReactNode
  ) => {
    const isCollapsed = collapsedSections.has(sectionKey);
    return (
      <HStack
        justify="between"
        vAlign="center"
        width="100%"
        paddingInline={3}
        paddingBlock={1.5}
        style={{
          backgroundColor: 'var(--color-background-muted)',
          borderBottom: '1px solid var(--color-border)',
          borderTop: hasTopBorder ? '1px solid var(--color-border)' : undefined,
          cursor: 'pointer',
        }}
        onClick={() => toggleSection(sectionKey)}
      >
        <Text type="label" size="xsm" color="secondary" weight="semibold">
          {title}
        </Text>
        <HStack gap={2} vAlign="center" onClick={(e) => e.stopPropagation()}>
          {trailingAction}
          <HStack
            vAlign="center"
            style={{
              transform: isCollapsed ? 'rotate(-90deg)' : 'rotate(0deg)',
              transition: 'transform 150ms ease',
            }}
            onClick={() => toggleSection(sectionKey)}
          >
            <Icon icon={ChevronDown} size="xsm" color="secondary" />
          </HStack>
        </HStack>
      </HStack>
    );
  };

  const renderStagedList = () => (
    <List density="compact" edge="padded" hasDividers>
      {stagedLines.map((entry) => {
        const menuItem = menuItemById.get(entry.item.id) ?? entry.item;
        const unitTotal =
          resolveItemPrice(menuItem) +
          entry.selected_modifiers.reduce((sum, m) => sum + m.price_delta_minor, 0);
        const canCustomize = Boolean(menuItem.modifiers && menuItem.modifiers.length > 0);
        const modText = entry.selected_modifiers.map((m) => m.option_name).join(', ');

        return (
          <ListItem
            key={entry.key}
            itemKey={entry.key}
            label={
              <HStack gap={1.5} vAlign="start" width="100%">
                <DietaryIcon type={menuItem.dietary_type} size={14} />
                <StackItem size="fill">
                  <VStack gap={0} width="100%">
                    <Text type="body" weight="medium" size="sm" maxLines={2}>
                      {menuItem.name}
                    </Text>
                    {!menuItem.is_available && (
                      <Text
                        type="supporting"
                        size="xsm"
                        weight="medium"
                        style={{ color: 'var(--color-text-error)' }}
                      >
                        Out of stock
                      </Text>
                    )}
                    {modText && (
                      <Text type="supporting" color="secondary" size="xsm" wordBreak="break-word">
                        {modText}
                      </Text>
                    )}
                    {entry.note && (
                      <Text type="supporting" color="secondary" size="xsm" wordBreak="break-word">
                        Note: {entry.note}
                      </Text>
                    )}
                    <HStack gap={2} vAlign="center" wrap="wrap">
                      {canCustomize && (
                        <Link
                          type="supporting"
                          size="xsm"
                          color="primary"
                          hasUnderline
                          onClick={() => onCustomizeLine(menuItem, entry)}
                        >
                          Customize
                        </Link>
                      )}
                      <Popover
                        isOpen={editingNoteLineKey === entry.key}
                        onOpenChange={(open) => {
                          if (open) {
                            setEditingNoteLineKey(entry.key);
                            setItemNoteDraft(entry.note);
                          } else if (editingNoteLineKey === entry.key) {
                            setEditingNoteLineKey(null);
                          }
                        }}
                        placement="below"
                        alignment="start"
                        presentation="adaptive"
                        width={260}
                        padding={3}
                        label={`Item note for ${menuItem.name}`}
                        content={
                          <VStack gap={2} width="100%">
                            <Text type="label" size="xsm" color="secondary" weight="semibold">
                              ITEM NOTE
                            </Text>
                            <TextInput
                              label="Item Note"
                              isLabelHidden
                              placeholder="e.g. Less spicy, no onion..."
                              value={itemNoteDraft}
                              onChange={setItemNoteDraft}
                              size="sm"
                              width="100%"
                              hasClear
                              autoComplete="off"
                            />
                            <HStack
                              justify={entry.note ? 'between' : 'end'}
                              width="100%"
                              gap={1.5}
                            >
                              {entry.note && (
                                <Button
                                  label="Clear"
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => {
                                    onUpdateStagedLineNote(entry.key, '');
                                    setEditingNoteLineKey(null);
                                  }}
                                />
                              )}
                              <Button
                                label="Save"
                                variant="primary"
                                size="sm"
                                onClick={() => {
                                  onUpdateStagedLineNote(entry.key, itemNoteDraft);
                                  setEditingNoteLineKey(null);
                                }}
                              />
                            </HStack>
                          </VStack>
                        }
                      >
                        <Link type="supporting" size="xsm" color="primary" hasUnderline>
                          {entry.note ? 'Edit note' : 'Add note'}
                        </Link>
                      </Popover>
                    </HStack>
                  </VStack>
                </StackItem>
              </HStack>
            }
            endContent={
              <HStack gap={1} vAlign="center" style={{ flexShrink: 0 }}>
                <HStack
                  gap={0}
                  vAlign="center"
                  style={{
                    borderRadius: 'var(--radius-element)',
                    border: '1px solid var(--color-border)',
                    flexShrink: 0,
                  }}
                >
                  <IconButton
                    icon={<Icon icon={Minus} size="xsm" />}
                    label={`Decrease ${menuItem.name}`}
                    variant="ghost"
                    size="sm"
                    onClick={() => onUpdateStagedQty(entry.key, -1)}
                  />
                  <HStack width={18} justify="center" vAlign="center">
                    <Text type="body" size="xsm" weight="semibold" hasTabularNumbers>
                      {entry.qty}
                    </Text>
                  </HStack>
                  <IconButton
                    icon={<Icon icon={Plus} size="xsm" />}
                    label={`Increase ${menuItem.name}`}
                    variant="ghost"
                    size="sm"
                    isDisabled={!menuItem.is_available}
                    onClick={() => onUpdateStagedQty(entry.key, 1)}
                  />
                </HStack>
                <HStack
                  justify="end"
                  vAlign="center"
                  style={{ minWidth: 52, whiteSpace: 'nowrap', flexShrink: 0 }}
                >
                  <Text type="body" weight="semibold" size="sm" hasTabularNumbers>
                    {formatMinor(unitTotal * entry.qty, sym, dec)}
                  </Text>
                </HStack>
              </HStack>
            }
          />
        );
      })}
    </List>
  );

  const panelBody = (
    <Layout
      height="fill"
      header={
        <LayoutHeader padding={3} hasDivider>
          <HStack justify="between" vAlign="center" width="100%" gap={2}>
            <StackItem size="fill">
              <VStack gap={0} width="100%">
                <Text type="body" size="base" weight="semibold" maxLines={1}>
                  {headerTitle}
                </Text>
                {headerSubtitle && (
                  <Text type="supporting" size="xsm" color="secondary" maxLines={1}>
                    {headerSubtitle}
                  </Text>
                )}
              </VStack>
            </StackItem>

            <HStack gap={1} vAlign="center">
              {isBilledLocked && onReopenTable && (
                <Button
                  label="Reopen"
                  variant="secondary"
                  size="sm"
                  icon={<Icon icon={RotateCcw} size="xsm" />}
                  isLoading={isReopening}
                  onClick={onReopenTable}
                />
              )}
              {stagedLines.length > 0 && kotGroups.length === 0 && (
                <Button label="Clear" variant="ghost" size="sm" onClick={onClearStaged} />
              )}

              <Popover
                isOpen={isGuestOpen}
                onOpenChange={setIsGuestOpen}
                placement="below"
                alignment="end"
                presentation="adaptive"
                width={310}
                padding={3}
                label="Guest details"
                content={
                  <VStack gap={2} width="100%">
                    <Text type="label" size="xsm" color="secondary" weight="semibold">
                      GUEST DETAILS
                    </Text>
                    <TextInput
                      label="Quick Find Customer"
                      placeholder="Search by name or phone..."
                      value={customerLookupQuery}
                      onChange={setCustomerLookupQuery}
                      size="sm"
                      width="100%"
                      hasClear
                      autoComplete="off"
                    />
                    {customerMatches.length > 0 && (
                      <VStack gap={0.5} width="100%">
                        {customerMatches.map((cust) => (
                          <Button
                            key={cust.id}
                            label={`${cust.display_name} · ${cust.phone_e164 ?? 'No phone'}`}
                            variant="ghost"
                            size="sm"
                            width="100%"
                            onClick={() => {
                              setMatchedCustomer(cust);
                              onSelectCustomer?.(cust);
                              onChangeGuestName(cust.display_name);
                              if (cust.phone_e164) onChangeGuestPhone(cust.phone_e164);
                              if (requiresAddress && cust.addresses.length > 0) {
                                const defAddr =
                                  cust.addresses.find((a) => a.is_default) ?? cust.addresses[0];
                                if (defAddr) onChangeDeliveryAddress(defAddr.address_line);
                              }
                              setCustomerLookupQuery('');
                            }}
                          />
                        ))}
                      </VStack>
                    )}

                    <TextInput
                      label="Phone Number"
                      placeholder="+91 98..."
                      value={guestPhone}
                      onChange={(val) => {
                        onChangeGuestPhone(val);
                        const found = findCustomerByPhone(customers, val);
                        if (found) {
                          setMatchedCustomer(found);
                          onSelectCustomer?.(found);
                          onChangeGuestName(found.display_name);
                          if (
                            requiresAddress &&
                            !deliveryAddress.trim() &&
                            found.addresses.length > 0
                          ) {
                            const defAddr =
                              found.addresses.find((a) => a.is_default) ?? found.addresses[0];
                            if (defAddr) onChangeDeliveryAddress(defAddr.address_line);
                          }
                        } else if (matchedCustomer) {
                          setMatchedCustomer(null);
                          onSelectCustomer?.(null);
                        }
                      }}
                      isRequired={requiresPhone}
                      size="sm"
                      width="100%"
                    />
                    {matchedCustomer && (
                      <Text type="supporting" size="xsm" color="secondary">
                        Returning customer: {matchedCustomer.display_name}
                      </Text>
                    )}
                    <TextInput
                      label="Guest Name"
                      placeholder="Guest Name"
                      value={guestName}
                      onChange={onChangeGuestName}
                      size="sm"
                      width="100%"
                      autoComplete="off"
                    />
                    {requiresAddress && (
                      <>
                        {matchedCustomer && matchedCustomer.addresses.length > 0 && (
                          <HStack gap={1} wrap="wrap" width="100%">
                            {matchedCustomer.addresses.map((addr) => (
                              <Button
                                key={addr.id}
                                label={`${addr.label}: ${addr.address_line.slice(0, 20)}`}
                                variant={
                                  deliveryAddress === addr.address_line ? 'secondary' : 'ghost'
                                }
                                size="sm"
                                onClick={() => onChangeDeliveryAddress(addr.address_line)}
                              />
                            ))}
                          </HStack>
                        )}
                        <TextInput
                          label="Delivery Address"
                          placeholder="Delivery address..."
                          value={deliveryAddress}
                          onChange={onChangeDeliveryAddress}
                          size="sm"
                          width="100%"
                          autoComplete="off"
                        />
                      </>
                    )}
                    <HStack justify="end" width="100%" gap={1.5}>
                      <Button
                        label={orderDetail && onSaveOrderDetails ? 'Save' : 'Done'}
                        variant="primary"
                        size="sm"
                        isLoading={isSavingDetails}
                        onClick={() => {
                          if (orderDetail && onSaveOrderDetails) {
                            onSaveOrderDetails();
                          }
                          setIsGuestOpen(false);
                        }}
                      />
                    </HStack>
                  </VStack>
                }
              >
                <IconButton
                  icon={<Icon icon={UserPlus} size="sm" />}
                  label="Guest details"
                  variant={hasGuestInfo ? 'secondary' : 'ghost'}
                  size="sm"
                />
              </Popover>

              {onApplyDiscount && canApplyDiscount && orderDetail && !isBilledLocked && firedSubtotalMinor > 0 && (
                <Popover
                  isOpen={isDiscountOpen}
                  onOpenChange={(open) => {
                    setIsDiscountOpen(open);
                    if (open) {
                      setDiscountMode('FIXED');
                      setDiscountValue(
                        discountMinor > 0
                          ? Number((discountMinor / scale).toFixed(dec ?? 2))
                          : undefined
                      );
                      setDiscountPin('');
                    }
                  }}
                  placement="below"
                  alignment="end"
                  presentation="adaptive"
                  width={290}
                  padding={3}
                  label="Order Discount"
                  content={
                    <VStack gap={2} width="100%">
                      <Text type="label" size="xsm" color="secondary" weight="semibold">
                        ORDER DISCOUNT
                      </Text>
                      <SegmentedControl
                        label="Discount type"
                        value={discountMode}
                        onChange={(v) => {
                          setDiscountMode(v as 'PERCENT' | 'FIXED');
                          setDiscountValue(undefined);
                        }}
                        size="sm"
                        layout="fill"
                      >
                        <SegmentedControlItem value="PERCENT" label="Percent %" />
                        <SegmentedControlItem value="FIXED" label={`Amount (${sym ?? '₹'})`} />
                      </SegmentedControl>
                      {discountMode === 'PERCENT' && (
                        <HStack gap={1} wrap="wrap">
                          {[5, 10, 15, 20].map((pct) => (
                            <Button
                              key={pct}
                              label={`${pct}%`}
                              variant={discountValue === pct ? 'secondary' : 'ghost'}
                              size="sm"
                              onClick={() => setDiscountValue(pct)}
                            />
                          ))}
                        </HStack>
                      )}
                      <NumberInput
                        label={discountMode === 'PERCENT' ? 'Discount %' : `Amount (${sym ?? '₹'})`}
                        value={discountValue}
                        min={0}
                        max={discountMode === 'PERCENT' ? 100 : undefined}
                        onChange={setDiscountValue}
                        width="100%"
                      />
                      <TextInput
                        label="Manager PIN"
                        isOptional
                        type="password"
                        placeholder="If required by role"
                        value={discountPin}
                        onChange={setDiscountPin}
                        size="sm"
                        width="100%"
                      />
                      <HStack justify="between" width="100%" gap={1.5}>
                        <Button
                          label="Clear"
                          variant="ghost"
                          size="sm"
                          isDisabled={isApplyingDiscount}
                          onClick={() => {
                            onApplyDiscount({
                              discountMinor: 0,
                              managerPin: discountPin.trim() || undefined,
                            });
                            setIsDiscountOpen(false);
                          }}
                        />
                        <Button
                          label="Apply"
                          variant="primary"
                          size="sm"
                          isLoading={isApplyingDiscount}
                          onClick={() => {
                            const rawVal = discountValue ?? 0;
                            const computedMinor =
                              discountMode === 'PERCENT'
                                ? Math.round((firedSubtotalMinor * Math.min(100, Math.max(0, rawVal))) / 100)
                                : Math.max(0, Math.round(rawVal * scale));
                            onApplyDiscount({
                              discountMinor: Math.min(firedSubtotalMinor, computedMinor),
                              managerPin: discountPin.trim() || undefined,
                            });
                            setIsDiscountOpen(false);
                          }}
                        />
                      </HStack>
                    </VStack>
                  }
                >
                  <IconButton
                    icon={<Icon icon={Percent} size="sm" />}
                    label="Apply order discount"
                    variant={discountMinor > 0 ? 'secondary' : 'ghost'}
                    size="sm"
                  />
                </Popover>
              )}

              <Popover
                isOpen={isOrderNoteOpen}
                onOpenChange={setIsOrderNoteOpen}
                placement="below"
                alignment="end"
                presentation="adaptive"
                width={300}
                padding={3}
                label="Order Kitchen Note"
                content={
                  <VStack gap={2} width="100%">
                    <Text type="label" size="xsm" color="secondary" weight="semibold">
                      KITCHEN INSTRUCTIONS
                    </Text>
                    <TextArea
                      label="Kitchen Notes"
                      isLabelHidden
                      placeholder="Order-wide kitchen instructions..."
                      value={kitchenNotes}
                      onChange={onChangeKitchenNotes}
                      rows={2}
                      width="100%"
                      autoComplete="off"
                    />
                    <HStack justify="end" width="100%">
                      <Button
                        label={orderDetail && onSaveOrderDetails ? 'Save' : 'Done'}
                        variant="primary"
                        size="sm"
                        isLoading={isSavingDetails}
                        onClick={() => {
                          if (orderDetail && onSaveOrderDetails) {
                            onSaveOrderDetails();
                          }
                          setIsOrderNoteOpen(false);
                        }}
                      />
                    </HStack>
                  </VStack>
                }
              >
                <IconButton
                  icon={<Icon icon={StickyNote} size="sm" />}
                  label="Order kitchen note"
                  variant={hasOrderNote ? 'secondary' : 'ghost'}
                  size="sm"
                />
              </Popover>

              {onClose && (
                <IconButton
                  icon={<Icon icon={X} size="sm" />}
                  label="Close Cart"
                  variant="ghost"
                  size="sm"
                  onClick={onClose}
                />
              )}
            </HStack>
          </HStack>
        </LayoutHeader>
      }
      content={
        <LayoutContent padding={0} isScrollable>
          {isBilledLocked && (
            <Banner
              status="info"
              container="section"
              title="Bill generated"
              description="Collect settlement below or click Reopen to punch extra dishes."
            />
          )}

          {!hasAnyItems ? (
            <Center axis="both" width="100%" minHeight={200} padding={4}>
              <EmptyState
                title={isDineIn ? 'No items added' : 'Order is empty'}
                description="Select dishes from the menu or enter a short code."
                isCompact
              />
            </Center>
          ) : (
            <VStack gap={0} width="100%">
              {stagedLines.length > 0 &&
                (kotGroups.length > 0 ? (
                  <VStack gap={0} width="100%">
                    {renderSectionHeader(
                      'new-items',
                      `NEW ITEMS (${stagedQty})`,
                      false,
                      <Link
                        type="label"
                        size="xsm"
                        color="primary"
                        weight="medium"
                        hasUnderline
                        onClick={onClearStaged}
                      >
                        Clear
                      </Link>
                    )}
                    {!collapsedSections.has('new-items') && renderStagedList()}
                  </VStack>
                ) : (
                  renderStagedList()
                ))}

              {kotGroups.map((group, idx) => {
                const groupQty = group.items.reduce((sum, entry) => sum + entry.ticketQty, 0);
                const kotHeader =
                  group.kotNumber !== 'FIRED'
                    ? `KOT #${group.kotNumber} (${groupQty})`
                    : `FIRED TO KITCHEN (${groupQty})`;
                const sectionKey = `kot:${group.kotId}`;
                const isCollapsed = collapsedSections.has(sectionKey);
                const prevExpanded =
                  idx === 0
                    ? stagedLines.length > 0 && !collapsedSections.has('new-items')
                    : !collapsedSections.has(`kot:${kotGroups[idx - 1]!.kotId}`);

                return (
                  <VStack key={group.kotId} gap={0} width="100%">
                    {renderSectionHeader(sectionKey, kotHeader, prevExpanded)}
                    {!isCollapsed && (
                      <List density="compact" edge="padded" hasDividers>
                        {group.items.map(({ line, allocTh, ticketQty }) => {
                          const menuItem = menuItemById.get(line.menu_item_id);
                          const canIncrement =
                            !isBilledLocked && menuItem?.is_available !== false;
                          const custText = (line.selected_modifiers ?? [])
                            .map((m) => m.option_name)
                            .join(', ');
                          const metaText = formatLineKitchenStatus(line.kot_status);
                          const fullLineNet = line.is_complimentary
                            ? 0
                            : Math.max(
                                0,
                                lineAmountMinor(line.unit_price_minor, line.qty_thousandths) -
                                  line.discount_minor
                              );
                          const ticketNetMinor =
                            line.qty_thousandths > 0
                              ? Math.round((fullLineNet * allocTh) / line.qty_thousandths)
                              : 0;

                          return (
                            <ListItem
                              key={`${group.kotId}:${line.id}`}
                              itemKey={`${group.kotId}:${line.id}`}
                              label={
                                <HStack gap={1.5} vAlign="start" width="100%">
                                  <DietaryIcon type={menuItem?.dietary_type} size={14} />
                                  <StackItem size="fill">
                                    <VStack gap={0} width="100%">
                                      <Text type="body" weight="medium" size="sm" maxLines={2}>
                                        {line.name}
                                      </Text>
                                      {custText && (
                                        <Text
                                          type="supporting"
                                          color="secondary"
                                          size="xsm"
                                          wordBreak="break-word"
                                        >
                                          {custText}
                                        </Text>
                                      )}
                                      {line.note && (
                                        <Text
                                          type="supporting"
                                          color="secondary"
                                          size="xsm"
                                          wordBreak="break-word"
                                        >
                                          Note: {line.note}
                                        </Text>
                                      )}
                                      <Text type="supporting" color="secondary" size="xsm">
                                        {metaText}
                                        {line.is_complimentary ? ' · Comped' : ''}
                                      </Text>
                                    </VStack>
                                  </StackItem>
                                </HStack>
                              }
                              endContent={
                                <HStack gap={1} vAlign="center" style={{ flexShrink: 0 }}>
                                  {onCompItem &&
                                    canApplyDiscount &&
                                    !isBilledLocked &&
                                    line.qty_thousandths > line.invoiced_qty_th && (
                                      <Popover
                                        isOpen={compingLineKey === `${group.kotId}:${line.id}`}
                                        onOpenChange={(open) => {
                                          if (open) {
                                            setCompingLineKey(`${group.kotId}:${line.id}`);
                                            setCompReason(line.complimentary_reason ?? '');
                                            setCompPin('');
                                          } else if (compingLineKey === `${group.kotId}:${line.id}`) {
                                            setCompingLineKey(null);
                                          }
                                        }}
                                        placement="below"
                                        alignment="end"
                                        presentation="adaptive"
                                        width={260}
                                        padding={3}
                                        label={`Complimentary status for ${line.name}`}
                                        content={
                                          <VStack gap={2} width="100%">
                                            <Text type="label" size="xsm" color="secondary" weight="semibold">
                                              {line.is_complimentary ? 'REMOVE COMPLIMENTARY' : 'MARK COMPLIMENTARY'}
                                            </Text>
                                            <TextInput
                                              label="Reason"
                                              isOptional
                                              placeholder="e.g. Guest recovery..."
                                              value={compReason}
                                              onChange={setCompReason}
                                              size="sm"
                                              width="100%"
                                            />
                                            <TextInput
                                              label="Manager PIN"
                                              isOptional
                                              type="password"
                                              placeholder="If required"
                                              value={compPin}
                                              onChange={setCompPin}
                                              size="sm"
                                              width="100%"
                                            />
                                            <HStack justify="end" width="100%">
                                              <Button
                                                label={line.is_complimentary ? 'Uncomp' : 'Mark Comp'}
                                                variant="primary"
                                                size="sm"
                                                isLoading={isCompingItem}
                                                onClick={() => {
                                                  onCompItem({
                                                    item: line,
                                                    isComplimentary: !line.is_complimentary,
                                                    reason: compReason.trim() || 'POS complimentary adjustment',
                                                    managerPin: compPin.trim() || undefined,
                                                  });
                                                  setCompingLineKey(null);
                                                }}
                                              />
                                            </HStack>
                                          </VStack>
                                        }
                                      >
                                        <IconButton
                                          icon={<Icon icon={Gift} size="xsm" />}
                                          label={line.is_complimentary ? `Uncomp ${line.name}` : `Comp ${line.name}`}
                                          variant={line.is_complimentary ? 'secondary' : 'ghost'}
                                          size="sm"
                                        />
                                      </Popover>
                                    )}
                                  <HStack
                                    gap={0}
                                    vAlign="center"
                                    style={{
                                      borderRadius: 'var(--radius-element)',
                                      border: '1px solid var(--color-border)',
                                      flexShrink: 0,
                                    }}
                                  >
                                    <IconButton
                                      icon={<Icon icon={Minus} size="xsm" />}
                                      label={`Cancel or reduce ${line.name}`}
                                      variant="ghost"
                                      size="sm"
                                      isDisabled={isBilledLocked}
                                      onClick={() => onCancelFiredItem(line)}
                                    />
                                    <HStack width={18} justify="center" vAlign="center">
                                      <Text type="body" size="xsm" weight="semibold" hasTabularNumbers>
                                        {ticketQty}
                                      </Text>
                                    </HStack>
                                    <IconButton
                                      icon={<Icon icon={Plus} size="xsm" />}
                                      label={`Order one more ${line.name}`}
                                      variant="ghost"
                                      size="sm"
                                      isDisabled={!canIncrement}
                                      onClick={() => onIncrementFiredItem(line)}
                                    />
                                  </HStack>
                                  <HStack
                                    justify="end"
                                    vAlign="center"
                                    style={{ minWidth: 52, whiteSpace: 'nowrap', flexShrink: 0 }}
                                  >
                                    <Text type="body" weight="semibold" size="sm" hasTabularNumbers>
                                      {formatMinor(ticketNetMinor, sym, dec)}
                                    </Text>
                                  </HStack>
                                </HStack>
                              }
                            />
                          );
                        })}
                      </List>
                    )}
                  </VStack>
                );
              })}

              {showBillsSection && (
                <VStack gap={0} width="100%">
                  {renderSectionHeader(
                    'bills',
                    `SPLIT / ACTIVE BILLS (${activeInvoices.length})`,
                    kotGroups.length > 0 || stagedLines.length > 0
                  )}
                  {!collapsedSections.has('bills') && (
                    <List density="compact" edge="padded" hasDividers>
                      {activeInvoices.map((inv) => {
                        const invDue = Math.max(0, inv.total_minor - inv.paid_minor);
                        const isPaid = invDue === 0 || inv.status === 'PAID';
                        const canCancel =
                          canCancelInvoice &&
                          inv.status === 'ISSUED' &&
                          inv.paid_minor === 0 &&
                          Boolean(onCancelInvoice);
                        return (
                          <ListItem
                            key={inv.id}
                            itemKey={inv.id}
                            label={
                              <VStack gap={0} width="100%">
                                <HStack gap={1.5} vAlign="center" wrap="wrap">
                                  <Text type="body" size="sm" weight="medium">
                                    {inv.invoice_number}
                                  </Text>
                                  {inv.split_label && (
                                    <Badge label={inv.split_label} variant="neutral" />
                                  )}
                                  <Badge
                                    label={
                                      isPaid
                                        ? 'Paid'
                                        : `Due ${formatMinor(invDue, sym, dec)}`
                                    }
                                    variant={isPaid ? 'success' : 'warning'}
                                  />
                                </HStack>
                                <Text type="supporting" size="xsm" color="secondary" hasTabularNumbers>
                                  Total {formatMinor(inv.total_minor, sym, dec)}
                                  {inv.paid_minor > 0
                                    ? ` · Paid ${formatMinor(inv.paid_minor, sym, dec)}`
                                    : ''}
                                </Text>
                              </VStack>
                            }
                            endContent={
                              <HStack gap={1} vAlign="center">
                                {!isPaid && onSettleInvoice && (
                                  <Button
                                    label="Pay"
                                    variant="secondary"
                                    size="sm"
                                    isDisabled={isBusy}
                                    onClick={() => onSettleInvoice(inv)}
                                  />
                                )}
                                {onPrintInvoice && (
                                  <IconButton
                                    icon={<Icon icon={Printer} size="xsm" />}
                                    label={`Print ${inv.invoice_number}`}
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => onPrintInvoice(inv.id)}
                                  />
                                )}
                                {canCancel && onCancelInvoice && (
                                  <IconButton
                                    icon={<Icon icon={Ban} size="xsm" />}
                                    label={`Cancel unpaid bill ${inv.invoice_number}`}
                                    variant="ghost"
                                    size="sm"
                                    isDisabled={isBusy}
                                    onClick={() => onCancelInvoice(inv.id)}
                                  />
                                )}
                              </HStack>
                            }
                          />
                        );
                      })}
                    </List>
                  )}
                </VStack>
              )}
            </VStack>
          )}
        </LayoutContent>
      }
      footer={
        <LayoutFooter padding={0} hasDivider>
          <VStack gap={0} width="100%">
            {hasAnyItems && (hasUnbilledContent || activeInvoices.length === 0) && (
              <BillBreakdownSection
                channel={channel}
                outlet={outlet}
                subtotalMinor={firedSubtotalMinor}
                stagedSubtotalMinor={stagedTotalMinor}
                discountMinor={discountMinor}
                chargesMinor={chargesMinor}
                taxMinor={taxMinor}
                roundOffMinor={roundOffMinor}
                taxBreakdown={taxBreakdown}
                appliedCharges={orderDetail?.applied_charges ?? []}
                selectedChargeIds={selectedChargeIds}
                onChangeChargeIds={onChangeChargeIds}
                isUpdatingCharges={isUpdatingCharges}
                isBilledLocked={isBilledLocked}
              />
            )}

            <VStack gap={2} width="100%" padding={3}>
              {hasAnyItems && (
                <>
                  <HStack justify="between" vAlign="center" width="100%">
                    <Text type="body" size="base" weight="semibold">
                      {(orderDetail?.paid_total_minor ?? 0) > 0 ? 'Balance Due' : 'Grand Total'}
                    </Text>
                    <Text type="body" size="lg" weight="bold" hasTabularNumbers>
                      {formatMinor(grandTotalMinor, sym, dec)}
                    </Text>
                  </HStack>
                  {(orderDetail?.paid_total_minor ?? 0) > 0 && (
                    <HStack justify="between" vAlign="center" width="100%">
                      <Text type="supporting" size="xsm" color="secondary">
                        Already Paid
                      </Text>
                      <Text type="supporting" size="xsm" color="secondary" hasTabularNumbers>
                        {formatMinor(orderDetail!.paid_total_minor!, sym, dec)}
                      </Text>
                    </HStack>
                  )}
                  <Divider />
                </>
              )}

              {isDineIn ? (
                <VStack gap={1.5} width="100%">
                  <Button
                    label="Fire KOT"
                    variant={!isBilledLocked && stagedLines.length > 0 ? 'primary' : 'secondary'}
                    size="sm"
                    width="100%"
                    icon={<Icon icon={Flame} size="sm" />}
                    isLoading={isFiringKot}
                    isDisabled={stagedLines.length === 0 || isBilledLocked || isBusy}
                    onClick={onFireKot}
                  />

                  <HStack gap={1.5} width="100%" wrap="wrap">
                    {onGenerateBill && (
                      <Button
                        label="Generate Bill"
                        variant="secondary"
                        size="md"
                        icon={<Icon icon={Receipt} size="sm" />}
                        isLoading={isGeneratingBill}
                        isDisabled={!hasAnyItems || !hasUnbilledContent || isBilledLocked || isBusy}
                        onClick={onGenerateBill}
                      />
                    )}
                    {onOpenSplitDialog && (
                      <IconButton
                        icon={<Icon icon={Scissors} size="sm" />}
                        label="Split Bill"
                        variant="secondary"
                        size="md"
                        isDisabled={!hasAnyItems || !hasUnbilledContent || isBilledLocked || isBusy}
                        onClick={onOpenSplitDialog}
                      />
                    )}
                    {onPrintProforma && hasFiredUnbilled && !isBilledLocked && (
                      <IconButton
                        icon={<Icon icon={FileText} size="sm" />}
                        label="Print Proforma Check"
                        variant="secondary"
                        size="md"
                        isDisabled={isBusy}
                        onClick={onPrintProforma}
                      />
                    )}
                    {onPrintBill && hasPrintableInvoice && (
                      <IconButton
                        icon={<Icon icon={Printer} size="sm" />}
                        label="Print Bill"
                        variant="secondary"
                        size="md"
                        onClick={onPrintBill}
                      />
                    )}
                    <StackItem size="fill">
                      <Button
                        label={`Settle Payment · ${formatMinor(grandTotalMinor, sym, dec)}`}
                        variant={
                          isBilledLocked ||
                          (activeFiredItems.length > 0 && stagedLines.length === 0)
                            ? 'primary'
                            : 'secondary'
                        }
                        size="md"
                        width="100%"
                        icon={<Icon icon={CreditCard} size="sm" />}
                        isLoading={isSettling}
                        isDisabled={!hasAnyItems || isBusy}
                        onClick={onOpenSettleDialog}
                      />
                    </StackItem>
                  </HStack>
                </VStack>
              ) : (
                <VStack gap={1.5} width="100%">
                  <HStack gap={1.5} width="100%" wrap="wrap">
                    <StackItem size="fill">
                      <Button
                        label="Fire KOT"
                        variant="secondary"
                        size="sm"
                        width="100%"
                        icon={<Icon icon={Flame} size="sm" />}
                        isLoading={isFiringKot}
                        isDisabled={stagedLines.length === 0 || isBusy}
                        onClick={onFireKot}
                      />
                    </StackItem>
                    {onPlaceUnpaidOrder && (
                      <StackItem size="fill">
                        <Button
                          label={requiresAddress ? 'COD' : 'Pay Later'}
                          variant="secondary"
                          size="sm"
                          width="100%"
                          icon={<Icon icon={Flame} size="sm" />}
                          isLoading={isPlacingUnpaid}
                          isDisabled={stagedLines.length === 0 || isBusy}
                          onClick={onPlaceUnpaidOrder}
                        />
                      </StackItem>
                    )}
                  </HStack>

                  <HStack gap={1.5} width="100%" wrap="wrap">
                    {onPrintProforma && hasFiredUnbilled && !isBilledLocked && (
                      <IconButton
                        icon={<Icon icon={FileText} size="sm" />}
                        label="Print Proforma Check"
                        variant="secondary"
                        size="md"
                        isDisabled={isBusy}
                        onClick={onPrintProforma}
                      />
                    )}
                    {onPrintBill && hasPrintableInvoice && (
                      <IconButton
                        icon={<Icon icon={Printer} size="sm" />}
                        label="Print Bill"
                        variant="secondary"
                        size="md"
                        onClick={onPrintBill}
                      />
                    )}
                    <StackItem size="fill">
                      <Button
                        label={`Settle Payment · ${formatMinor(grandTotalMinor, sym, dec)}`}
                        variant="primary"
                        size="md"
                        width="100%"
                        icon={<Icon icon={CreditCard} size="sm" />}
                        isLoading={isSettling}
                        isDisabled={!hasAnyItems || isBusy}
                        onClick={onOpenSettleDialog}
                      />
                    </StackItem>
                  </HStack>
                </VStack>
              )}
            </VStack>
          </VStack>
        </LayoutFooter>
      }
    />
  );

  return resizable ? (
    <LayoutPanel
      width={420}
      resizable={resizable}
      hasDivider={false}
      isScrollable={false}
      padding={0}
      role="complementary"
      label="Order Billing Panel"
    >
      {panelBody}
    </LayoutPanel>
  ) : (
    panelBody
  );
});
