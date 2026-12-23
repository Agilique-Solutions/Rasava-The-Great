import { memo, useCallback, useMemo, useState } from 'react';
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
import { Popover } from '@astryxdesign/core/Popover';
import type { ResizableProps, ResizableRegion } from '@astryxdesign/core/Resizable';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import {
  ChevronDown,
  ChevronRight,
  CreditCard,
  Flame,
  Minus,
  Plus,
  Printer,
  Receipt,
  RotateCcw,
  StickyNote,
  UserPlus,
  X,
} from 'lucide-react';
import { BillBreakdownSection } from '@/components/pos/BillBreakdownSection';
import { DietaryIcon } from '@/components/ui/DietaryIcon';
import { formatMinor } from '@/lib/permissions';
import { getChannelLabel } from '@/lib/presenters';
import type {
  CartLine,
  CustomerDto,
  MenuItemDto,
  OrderChannelDto,
  OrderDetailView,
  OrderItemView,
  OutletSettingsDto,
  TableSummary,
  TaxComponentAmount,
} from '@/lib/types';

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
  onPrintBill?: () => void;
  hasPrintableInvoice?: boolean;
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
  onPrintBill,
  hasPrintableInvoice = false,
  onPlaceUnpaidOrder,
  isPlacingUnpaid = false,
  onClose,
  resizable,
}: OrderBillingPanelProps) {
  const [isGuestOpen, setIsGuestOpen] = useState(false);
  const [customerLookupQuery, setCustomerLookupQuery] = useState('');
  const [matchedCustomer, setMatchedCustomer] = useState<CustomerDto | null>(null);
  const [isOrderNoteOpen, setIsOrderNoteOpen] = useState(false);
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
        (it) => it.kot_status !== 'VOIDED' && it.qty_thousandths > 0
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
      const groups: Array<{
        kotId: string;
        kotNumber: string;
        kdsStatus: string;
        items: Array<{ line: OrderItemView; ticketQty: number }>;
      }> = [];
      const seenItemIds = new Set<string>();
      for (const k of kots) {
        const mapped: Array<{ line: OrderItemView; ticketQty: number }> = [];
        for (const ki of k.items) {
          const line = firedItemById.get(ki.order_item_id);
          if (line) {
            seenItemIds.add(line.id);
            mapped.push({
              line,
              ticketQty: Math.min(
                line.qty_thousandths / 1000,
                Math.max(0, ki.qty_delta_th / 1000)
              ),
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
      const ungrouped = activeFiredItems.filter((it) => !seenItemIds.has(it.id));
      if (ungrouped.length > 0) {
        groups.push({
          kotId: 'fired-rest',
          kotNumber: 'FIRED',
          kdsStatus: 'PENDING',
          items: ungrouped.map((line) => ({ line, ticketQty: line.qty_thousandths / 1000 })),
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
          items: activeFiredItems.map((line) => ({ line, ticketQty: line.qty_thousandths / 1000 })),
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

  const firedSubtotalMinor = orderDetail?.preview_subtotal_minor ?? 0;
  const discountMinor = orderDetail?.discount_minor ?? 0;
  const chargesMinor = orderDetail?.preview_charges_minor ?? 0;
  const taxMinor = orderDetail?.preview_tax_minor ?? 0;
  const taxBreakdown: TaxComponentAmount[] = orderDetail?.preview_tax_breakdown ?? [];
  const grandTotalMinor = (orderDetail?.preview_total_minor ?? 0) + stagedTotalMinor;

  const renderSectionHeader = (
    sectionKey: string,
    title: string,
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
          cursor: 'pointer',
        }}
        onClick={() => toggleSection(sectionKey)}
      >
        <Text type="label" size="xsm" color="secondary" weight="semibold">
          {title}
        </Text>
        <HStack
          gap={2}
          vAlign="center"
          onClick={(e) => e.stopPropagation()}
        >
          {trailingAction}
          <IconButton
            icon={<Icon icon={isCollapsed ? ChevronRight : ChevronDown} size="xsm" />}
            label={isCollapsed ? `Expand ${title}` : `Collapse ${title}`}
            variant="ghost"
            size="sm"
            onClick={() => toggleSection(sectionKey)}
          />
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
                    {modText && (
                      <Text type="supporting" color="secondary" size="xsm">
                        {modText}
                      </Text>
                    )}
                    {entry.note && (
                      <Text type="supporting" color="secondary" size="xsm">
                        Note: {entry.note}
                      </Text>
                    )}
                    <HStack gap={1.5} vAlign="center" wrap="wrap">
                      {canCustomize && (
                        <Button
                          label="Customize"
                          variant="ghost"
                          size="sm"
                          onClick={() => onCustomizeLine(menuItem, entry)}
                        />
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
                        <Button
                          label={entry.note ? 'Edit note' : 'Add note'}
                          variant="ghost"
                          size="sm"
                        />
                      </Popover>
                    </HStack>
                  </VStack>
                </StackItem>
              </HStack>
            }
            endContent={
              <HStack gap={1} vAlign="center">
                <HStack
                  gap={0}
                  vAlign="center"
                  style={{
                    borderRadius: 'var(--color-radius-sm)',
                    border: '1px solid var(--color-border)',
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
                <HStack width={58} justify="end" vAlign="center">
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
                      onChange={onChangeGuestPhone}
                      isRequired={requiresPhone}
                      size="sm"
                      width="100%"
                    />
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
                description="Select dishes from the menu or enter 2*101 short codes."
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
                      <Button label="Clear" variant="ghost" size="sm" onClick={onClearStaged} />
                    )}
                    {!collapsedSections.has('new-items') && renderStagedList()}
                  </VStack>
                ) : (
                  renderStagedList()
                ))}

              {kotGroups.map((group) => {
                const groupQty = group.items.reduce((sum, entry) => sum + entry.ticketQty, 0);
                const kotHeader =
                  group.kotNumber !== 'FIRED'
                    ? `KOT #${group.kotNumber} (${groupQty})`
                    : `FIRED TO KITCHEN (${groupQty})`;
                const sectionKey = `kot:${group.kotId}`;
                const isCollapsed = collapsedSections.has(sectionKey);

                return (
                  <VStack key={group.kotId} gap={0} width="100%">
                    {renderSectionHeader(sectionKey, kotHeader)}
                    {!isCollapsed && (
                      <List density="compact" edge="padded" hasDividers>
                        {group.items.map(({ line, ticketQty }) => {
                          const menuItem = menuItemById.get(line.menu_item_id);
                          const canIncrement =
                            !isBilledLocked && menuItem?.is_available !== false;
                          const custText = (line.selected_modifiers ?? [])
                            .map((m) => m.option_name)
                            .join(', ');
                          const metaText = `${line.kot_status} · ${line.kitchen_station}`;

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
                                        <Text type="supporting" color="secondary" size="xsm">
                                          {custText}
                                        </Text>
                                      )}
                                      {line.note && (
                                        <Text type="supporting" color="secondary" size="xsm">
                                          Note: {line.note}
                                        </Text>
                                      )}
                                      <Text type="supporting" color="secondary" size="xsm">
                                        {metaText}
                                      </Text>
                                    </VStack>
                                  </StackItem>
                                </HStack>
                              }
                              endContent={
                                <HStack gap={1} vAlign="center">
                                  <HStack
                                    gap={0}
                                    vAlign="center"
                                    style={{
                                      borderRadius: 'var(--color-radius-sm)',
                                      border: '1px solid var(--color-border)',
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
                                  <HStack width={58} justify="end" vAlign="center">
                                    <Text type="body" weight="semibold" size="sm" hasTabularNumbers>
                                      {formatMinor(
                                        line.unit_price_minor * ticketQty,
                                        sym,
                                        dec
                                      )}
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
            </VStack>
          )}
        </LayoutContent>
      }
      footer={
        <LayoutFooter padding={0} hasDivider>
          <VStack gap={0} width="100%">
            {hasAnyItems && (
              <BillBreakdownSection
                channel={channel}
                outlet={outlet}
                subtotalMinor={firedSubtotalMinor}
                stagedSubtotalMinor={stagedTotalMinor}
                discountMinor={discountMinor}
                chargesMinor={chargesMinor}
                taxMinor={taxMinor}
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
                      Grand Total
                    </Text>
                    <Text type="body" size="lg" weight="bold" hasTabularNumbers>
                      {formatMinor(grandTotalMinor, sym, dec)}
                    </Text>
                  </HStack>
                  <Divider />
                </>
              )}

              {isDineIn ? (
                <VStack gap={1.5} width="100%">
                  <Button
                    label="Fire KOT (F8)"
                    variant={!isBilledLocked && stagedLines.length > 0 ? 'primary' : 'secondary'}
                    size="sm"
                    width="100%"
                    icon={<Icon icon={Flame} size="sm" />}
                    isLoading={isFiringKot}
                    isDisabled={stagedLines.length === 0 || isBilledLocked}
                    onClick={onFireKot}
                  />

                  <HStack gap={1.5} width="100%" wrap="wrap">
                    {onGenerateBill && (
                      <Button
                        label="Generate Bill (F9)"
                        variant="secondary"
                        size="md"
                        icon={<Icon icon={Receipt} size="sm" />}
                        isLoading={isGeneratingBill}
                        isDisabled={!hasAnyItems || isBilledLocked}
                        onClick={onGenerateBill}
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
                        isDisabled={!hasAnyItems}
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
                        label="Fire KOT (F8)"
                        variant="secondary"
                        size="sm"
                        width="100%"
                        icon={<Icon icon={Flame} size="sm" />}
                        isLoading={isFiringKot}
                        isDisabled={stagedLines.length === 0}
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
                          isDisabled={stagedLines.length === 0}
                          onClick={onPlaceUnpaidOrder}
                        />
                      </StackItem>
                    )}
                  </HStack>

                  <HStack gap={1.5} width="100%" wrap="wrap">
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
                        isDisabled={!hasAnyItems}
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
