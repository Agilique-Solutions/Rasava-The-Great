import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Center } from '@astryxdesign/core/Center';
import { ClickableCard } from '@astryxdesign/core/ClickableCard';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Drawer } from '@astryxdesign/core/Drawer';
import type { DropdownMenuOption } from '@astryxdesign/core/DropdownMenu';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Grid } from '@astryxdesign/core/Grid';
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
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { ResizeHandle, useResizable } from '@astryxdesign/core/Resizable';
import { Selector } from '@astryxdesign/core/Selector';
import { Tab, TabList } from '@astryxdesign/core/TabList';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import {
  Ban,
  CheckCircle2,
  Hash,
  Info,
  Minus,
  Plus,
  Search,
  ShoppingBag,
  SlidersHorizontal,
  Star,
} from 'lucide-react';
import { CancelKotItemDialog, type CancelItemTarget } from '@/components/pos/CancelKotItemDialog';
import { WorkspaceHeader } from '@/components/ui/WorkspaceHeader';
import { ItemCustomizeDialog } from '@/components/pos/ItemCustomizeDialog';
import { ItemDetailsDialog } from '@/components/pos/ItemDetailsDialog';
import { OrderBillingPanel } from '@/components/pos/OrderBillingPanel';
import { SettlePaymentDialog } from '@/components/pos/SettlePaymentDialog';
import { SplitBillDialog } from '@/components/pos/SplitBillDialog';
import { DietaryIcon } from '@/components/ui/DietaryIcon';
import { rasavaApi } from '@/lib/api';
import { formatMinor, hasPermission } from '@/lib/permissions';
import {
  getChannelLabel,
  isCancelledInvoiceStatus,
  isVoidKotStatus,
  normalizeTableStatus,
} from '@/lib/presenters';
import { estimateUnbilledWithStaged } from '@/lib/pricing';
import { formatReceiptToHtml, printHtmlOrPopup } from '@/lib/print';
import type {
  BatchSplitMode,
  CartLine,
  CustomerDto,
  LoginResponse,
  MenuItemDto,
  OrderInvoiceSummary,
  OrderItemView,
  OrderSummaryView,
  OutletSettingsDto,
  SelectedModifierSnap,
  TableSummary,
} from '@/lib/types';

function invalidateFloorAndOrders(queryClient: ReturnType<typeof useQueryClient>) {
  void queryClient.invalidateQueries({ queryKey: ['tables'] });
  void queryClient.invalidateQueries({ queryKey: ['orders'] });
  void queryClient.invalidateQueries({ queryKey: ['kots'] });
  void queryClient.invalidateQueries({ queryKey: ['customers'] });
}

function parseShortCodeCommand(raw: string): { code: string; qty: number; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed.includes('*')) return { code: trimmed, qty: 1 };
  const parts = trimmed.split('*');
  if (parts.length !== 2) return { code: '', qty: 1, error: 'Use qty*code (e.g. 2*101)' };
  const left = parts[0]!.trim();
  const right = parts[1]!.trim();
  if (/^\d+$/.test(left) && right) {
    return { code: right, qty: Math.max(1, Number(left)) };
  }
  if (/^\d+$/.test(right) && left) {
    return { code: left, qty: Math.max(1, Number(right)) };
  }
  return { code: '', qty: 1, error: 'Use qty*code (e.g. 2*101)' };
}

const PosMenuItemCard = memo(function PosMenuItemCard({
  item,
  resolvedPriceMinor,
  stagedQty,
  isFavorite,
  outlet,
  onSelectCard,
  onDecrement,
  onToggleFavorite,
  onToggleStock,
  onShowDetails,
}: {
  item: MenuItemDto;
  resolvedPriceMinor: number;
  stagedQty: number;
  isFavorite: boolean;
  outlet?: OutletSettingsDto;
  onSelectCard: (item: MenuItemDto) => void;
  onDecrement: (itemId: string) => void;
  onToggleFavorite: (itemId: string) => void;
  onToggleStock: (item: MenuItemDto) => void;
  onShowDetails: (item: MenuItemDto) => void;
}) {
  const formattedPrice = formatMinor(
    resolvedPriceMinor,
    outlet?.currency_symbol,
    outlet?.minor_unit_decimals
  );
  const hasCustomizations = Boolean(item.modifiers && item.modifiers.length > 0);

  const menuOptions: DropdownMenuOption[] = [
    {
      id: 'fav',
      label: isFavorite ? 'Remove from Favourites' : 'Mark as Favourite',
      icon: <Icon icon={Star} size="sm" color={isFavorite ? 'accent' : 'secondary'} />,
      onClick: () => onToggleFavorite(item.id),
    },
    {
      id: 'details',
      label: 'Item Details',
      icon: <Icon icon={Info} size="sm" />,
      onClick: () => onShowDetails(item),
    },
    {
      id: 'stock',
      label: item.is_available ? 'Mark Out of Stock (86)' : 'Mark In Stock',
      icon: <Icon icon={item.is_available ? Ban : CheckCircle2} size="sm" />,
      onClick: () => onToggleStock(item),
    },
  ];

  if (hasCustomizations && item.is_available) {
    menuOptions.push({ type: 'divider' });
    menuOptions.push({
      id: 'customize-add',
      label: 'Customise & Add',
      icon: <Icon icon={SlidersHorizontal} size="sm" />,
      onClick: () => onSelectCard(item),
    });
  }

  return (
    <ClickableCard
      label={`${item.name} — ${formattedPrice}`}
      padding={2}
      variant={item.is_available ? 'default' : 'muted'}
      elevation="none"
      isDisabled={!item.is_available}
      onClick={() => onSelectCard(item)}
    >
      <VStack gap={1} width="100%" height="100%" justify="between">
        <VStack gap={0.5} width="100%">
          <HStack justify="between" vAlign="center" width="100%" gap={1}>
            <HStack gap={1.5} vAlign="center">
              <DietaryIcon type={item.dietary_type} size={14} />
              {item.short_code && (
                <Text
                  type="supporting"
                  size="xsm"
                  color="secondary"
                  weight="semibold"
                  hasTabularNumbers
                >
                  {item.short_code.toUpperCase()}
                </Text>
              )}
              {isFavorite && <Icon icon={Star} size="xsm" color="accent" />}
            </HStack>

            <HStack
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
            >
              <MoreMenu
                items={menuOptions}
                label={`${item.name} options`}
                size="sm"
                variant="ghost"
                placement="below"
                alignment="end"
              />
            </HStack>
          </HStack>

          <Text type="body" weight="semibold" size="sm" maxLines={2}>
            {item.name}
          </Text>
        </VStack>

        <HStack justify="between" vAlign="center" width="100%" gap={1.5}>
          <Text
            type="body"
            weight="bold"
            size="sm"
            hasTabularNumbers
            style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
          >
            {formattedPrice}
          </Text>

          {!item.is_available ? (
            <Text type="supporting" size="xsm" color="secondary" weight="medium">
              Out
            </Text>
          ) : (
            <HStack
              gap={0}
              vAlign="center"
              style={{
                borderRadius: 'var(--radius-element)',
                border: '1px solid var(--color-border)',
                flexShrink: 0,
              }}
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
            >
              {stagedQty > 0 && (
                <>
                  <IconButton
                    icon={<Icon icon={Minus} size="xsm" />}
                    label={`Remove one ${item.name}`}
                    variant="ghost"
                    size="sm"
                    onClick={() => onDecrement(item.id)}
                  />
                  <HStack width={18} justify="center" vAlign="center">
                    <Text type="body" size="xsm" weight="semibold" hasTabularNumbers>
                      {stagedQty}
                    </Text>
                  </HStack>
                </>
              )}
              <IconButton
                icon={<Icon icon={Plus} size="xsm" />}
                label={`Add ${item.name}`}
                variant="ghost"
                size="sm"
                onClick={() => onSelectCard(item)}
              />
            </HStack>
          )}
        </HStack>
      </VStack>
    </ClickableCard>
  );
});

export function PosCartWorkspace({
  serverUrl,
  session,
  outlet,
  tables,
  customers,
  selectedOrderId,
  onSelectOrderId,
  orders,
  menu,
  stagedCarts,
  stagedNotes,
  onChangeStagedCart,
  onChangeStagedNote,
  onMigrateDraftCart,
  pendingNewOrderRequest,
  onConsumeNewOrderRequest,
  onNavigateTables,
}: {
  serverUrl: string;
  session: LoginResponse;
  outlet?: OutletSettingsDto;
  tables: TableSummary[];
  customers: CustomerDto[];
  selectedOrderId: string | null;
  onSelectOrderId: (orderId: string | null) => void;
  orders: OrderSummaryView[];
  menu: MenuItemDto[];
  stagedCarts: Record<string, CartLine[]>;
  stagedNotes: Record<string, string>;
  onChangeStagedCart: (
    orderKey: string,
    updater: CartLine[] | ((prev: CartLine[]) => CartLine[])
  ) => void;
  onChangeStagedNote: (orderKey: string, note: string) => void;
  onMigrateDraftCart: (targetOrderId: string) => void;
  pendingNewOrderRequest: { channel: string; nonce: number } | null;
  onConsumeNewOrderRequest: () => void;
  onNavigateTables: () => void;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [selectedCategory, setSelectedCategory] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [shortCodeQuery, setShortCodeQuery] = useState('');
  const [shortCodeError, setShortCodeError] = useState<string | null>(null);
  const [draftChannel, setDraftChannel] = useState('TAKEAWAY');
  const [draftTableId, setDraftTableId] = useState<string>('');
  const [draftGuestName, setDraftGuestName] = useState('');
  const [draftGuestPhone, setDraftGuestPhone] = useState('');
  const [draftDeliveryAddress, setDraftDeliveryAddress] = useState('');
  const [draftCustomerId, setDraftCustomerId] = useState<string | null>(null);
  const [draftChargeIds, setDraftChargeIds] = useState<string[]>([]);
  const lastSyncedOrderRef = useRef<string | null>(null);
  const canReopenOrder = hasPermission(session, 'pos.reopen');
  const canInvoiceOrder = hasPermission(session, 'pos.settle');
  const canCancelInvoice =
    hasPermission(session, 'pos.void_item') ||
    hasPermission(session, 'pos.reopen');
  const [isCompactViewport, setIsCompactViewport] = useState(false);
  const [isCartDrawerOpen, setIsCartDrawerOpen] = useState(false);
  const [isTablePickerOpen, setIsTablePickerOpen] = useState(false);
  const desktopContainerRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);

  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(() => {
    try {
      const raw = window.localStorage.getItem('rasava:pos-favorites');
      const arr = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(arr) ? new Set(arr.map(String)) : new Set();
    } catch {
      return new Set();
    }
  });

  const [modTargetItem, setModTargetItem] = useState<MenuItemDto | null>(null);
  const [editingCartKey, setEditingCartKey] = useState<string | null>(null);
  const [modSelections, setModSelections] = useState<Record<string, string[]>>({});
  const [modNote, setModNote] = useState('');
  const [modQty, setModQty] = useState(1);
  const [detailsItem, setDetailsItem] = useState<MenuItemDto | null>(null);
  const [isSettleOpen, setIsSettleOpen] = useState(false);
  const [splitInvoiceTarget, setSplitInvoiceTarget] = useState<OrderInvoiceSummary | null>(null);
  const [settleError, setSettleError] = useState<string | null>(null);
  const [isSplitOpen, setIsSplitOpen] = useState(false);
  const [splitError, setSplitError] = useState<string | null>(null);
  const [cancelTarget, setCancelTarget] = useState<CancelItemTarget | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);

  const categoriesMaxSize =
    containerWidth > 0
      ? Math.min(280, Math.max(150, Math.floor((containerWidth - 320) * 0.35)))
      : 280;
  const billingMaxSize =
    containerWidth > 0 ? Math.min(560, Math.max(320, containerWidth - 150 - 320)) : 560;

  const categoriesResizable = useResizable({
    defaultSize: 196,
    minSize: 150,
    maxSize: categoriesMaxSize,
  });
  const billingResizable = useResizable({
    defaultSize: 410,
    minSize: 320,
    maxSize: billingMaxSize,
  });

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1023px)');
    const sync = () => {
      setIsCompactViewport(mq.matches);
      if (!mq.matches) setIsCartDrawerOpen(false);
    };
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    if (isCompactViewport) return;
    const el = desktopContainerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    setContainerWidth(el.clientWidth);
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setContainerWidth(Math.round(entry.contentRect.width));
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [isCompactViewport]);

  const activeOrders = useMemo(
    () => orders.filter((o) => !['CLOSED', 'CANCELLED'].includes(o.status)),
    [orders]
  );

  const effectiveOrderId = selectedOrderId;
  const cartKey = effectiveOrderId ?? '__draft__';
  const cart = stagedCarts[cartKey] ?? [];
  const kotNote = stagedNotes[cartKey] ?? '';

  const setCart = useCallback(
    (updater: CartLine[] | ((prev: CartLine[]) => CartLine[])) => {
      onChangeStagedCart(cartKey, updater);
    },
    [cartKey, onChangeStagedCart]
  );
  const setKotNote = useCallback(
    (note: string) => {
      onChangeStagedNote(cartKey, note);
    },
    [cartKey, onChangeStagedNote]
  );

  useEffect(() => {
    if (!pendingNewOrderRequest) return;
    onSelectOrderId(null);
    setDraftChannel(pendingNewOrderRequest.channel);
    setDraftTableId('');
    setDraftGuestName('');
    setDraftGuestPhone('');
    setDraftDeliveryAddress('');
    setDraftCustomerId(null);
    lastSyncedOrderRef.current = null;
    onConsumeNewOrderRequest();
  }, [onConsumeNewOrderRequest, onSelectOrderId, pendingNewOrderRequest]);

  const selectedOrder = useMemo(
    () => orders.find((o) => o.id === effectiveOrderId) ?? null,
    [effectiveOrderId, orders]
  );

  const { data: orderDetail } = useQuery({
    queryKey: ['orders', 'detail', serverUrl, effectiveOrderId],
    queryFn: () => rasavaApi.getOrderDetail(serverUrl, session.token, effectiveOrderId!),
    enabled: Boolean(effectiveOrderId),
  });

  useEffect(() => {
    if (!effectiveOrderId) {
      if (lastSyncedOrderRef.current !== null) {
        setDraftGuestName('');
        setDraftGuestPhone('');
        setDraftDeliveryAddress('');
        setDraftCustomerId(null);
        lastSyncedOrderRef.current = null;
      }
      const defaults = (outlet?.additional_charges ?? [])
        .filter(
          (c) =>
            c.is_active &&
            c.is_default_enabled &&
            (c.applies_channels.length === 0 || c.applies_channels.includes(draftChannel))
        )
        .map((c) => c.id);
      setDraftChargeIds(defaults);
      return;
    }

    if (orderDetail && orderDetail.id === effectiveOrderId) {
      setDraftChargeIds(orderDetail.applied_charges.map((c) => c.charge_id));
      if (lastSyncedOrderRef.current !== orderDetail.id) {
        setDraftGuestName(orderDetail.guest_name ?? '');
        setDraftGuestPhone(orderDetail.guest_phone ?? '');
        setDraftDeliveryAddress(orderDetail.delivery_address ?? '');
        setDraftCustomerId(orderDetail.customer_id ?? null);
        if (orderDetail.notes && !stagedNotes[cartKey]) {
          onChangeStagedNote(cartKey, orderDetail.notes);
        }
        lastSyncedOrderRef.current = orderDetail.id;
      }
    }
  }, [
    cartKey,
    draftChannel,
    effectiveOrderId,
    onChangeStagedNote,
    orderDetail,
    outlet?.additional_charges,
    stagedNotes,
  ]);

  const activeChannelCode = orderDetail?.channel ?? selectedOrder?.channel ?? draftChannel;
  const activeChannelConfig = useMemo(
    () => (outlet?.channels ?? []).find((c) => c.code === activeChannelCode) ?? null,
    [activeChannelCode, outlet?.channels]
  );
  const requiresTable = activeChannelConfig
    ? activeChannelConfig.requires_table
    : activeChannelCode === 'DINE_IN';
  const requiresAddress = activeChannelConfig
    ? activeChannelConfig.requires_address
    : activeChannelCode === 'DELIVERY';

  const linkedTable = useMemo(() => {
    if (orderDetail?.table_id) {
      return tables.find((t) => t.id === orderDetail.table_id) ?? null;
    }
    if (selectedOrder?.table_id) {
      return tables.find((t) => t.id === selectedOrder.table_id) ?? null;
    }
    if (requiresTable && draftTableId) {
      return tables.find((t) => t.id === draftTableId) ?? null;
    }
    return null;
  }, [draftTableId, orderDetail?.table_id, requiresTable, selectedOrder?.table_id, tables]);

  const isBilledLocked = Boolean(
    linkedTable?.status === 'BILLED' ||
      selectedOrder?.status === 'BILLED' ||
      orderDetail?.status === 'BILLED'
  );

  const switchableChannels = useMemo(
    () =>
      [...(outlet?.channels ?? [])]
        .filter((c) => c.is_active)
        .sort((a, b) => a.display_order - b.display_order),
    [outlet?.channels]
  );

  const selectableTables = useMemo(
    () => tables.filter((t) => !t.merged_into_table_id),
    [tables]
  );

  const resolveItemPrice = useCallback(
    (item: MenuItemDto) => {
      if (item.channel_prices) {
        const ov = item.channel_prices.find((cp) => cp.channel_code === activeChannelCode);
        if (ov) return ov.price_minor;
      }
      return item.base_price_minor;
    },
    [activeChannelCode]
  );

  const addToCartDirect = useCallback(
    (
      item: MenuItemDto,
      selectedModifiers: SelectedModifierSnap[] = [],
      note = '',
      qtyDelta = 1
    ) => {
      const modSig = selectedModifiers.map((m) => `${m.group_name}:${m.option_name}`).join('|');
      const key = `${item.id}::${modSig}::${note}`;
      setCart((prev) => {
        const existing = prev.find((p) => p.key === key);
        if (existing) {
          return prev.map((p) => (p.key === key ? { ...p, qty: p.qty + qtyDelta } : p));
        }
        return [...prev, { key, item, qty: qtyDelta, note, selected_modifiers: selectedModifiers }];
      });
    },
    [setCart]
  );

  const openCustomizeDialog = useCallback(
    (item: MenuItemDto, existingLine?: CartLine, initialQty = 1) => {
      const defaults: Record<string, string[]> = {};
      for (const grp of item.modifiers ?? []) {
        if (existingLine) {
          const chosenNames = new Set(
            existingLine.selected_modifiers
              .filter((m) => m.group_name === grp.name)
              .map((m) => m.option_name)
          );
          defaults[grp.id] = grp.options.filter((o) => chosenNames.has(o.name)).map((o) => o.id);
        } else {
          const defOpts = grp.options.filter((o) => o.is_default).map((o) => o.id);
          if (defOpts.length > 0) {
            defaults[grp.id] = defOpts;
          } else if ((grp.min_select > 0 || grp.is_required) && grp.options[0]) {
            defaults[grp.id] = [grp.options[0].id];
          } else {
            defaults[grp.id] = [];
          }
        }
      }
      setModSelections(defaults);
      setModNote(existingLine?.note ?? '');
      setModQty(existingLine?.qty ?? initialQty);
      setEditingCartKey(existingLine?.key ?? null);
      setModTargetItem(item);
    },
    []
  );

  const handleSelectCard = useCallback(
    (item: MenuItemDto) => {
      if (!item.is_available) return;
      if (isBilledLocked) {
        toast({ body: 'Bill is locked — click Reopen to add items.' });
        return;
      }
      if (item.modifiers && item.modifiers.length > 0) {
        openCustomizeDialog(item);
        return;
      }
      addToCartDirect(item);
    },
    [addToCartDirect, isBilledLocked, openCustomizeDialog, toast]
  );

  const handleShortCodeEnter = () => {
    if (isBilledLocked) {
      toast({ body: 'Bill is locked — click Reopen to add items.' });
      return;
    }
    const parsed = parseShortCodeCommand(shortCodeQuery);
    if (parsed.error) {
      setShortCodeError(parsed.error);
      return;
    }
    const norm = parsed.code.trim().toLowerCase();
    const match =
      menu.find((m) => m.is_active && m.is_available && m.short_code?.toLowerCase() === norm) ??
      menu.find(
        (m) => m.is_active && m.is_available && m.short_code?.toLowerCase().startsWith(norm)
      );
    if (!match) {
      setShortCodeError(`No dish matches "${parsed.code}"`);
      return;
    }
    setShortCodeQuery('');
    setShortCodeError(null);
    if (match.modifiers && match.modifiers.length > 0) {
      openCustomizeDialog(match, undefined, parsed.qty);
      return;
    }
    addToCartDirect(match, [], '', parsed.qty);
  };

  const ensureOrderAndFireStaged = useCallback(async (): Promise<string> => {
    if (requiresAddress && draftGuestPhone.replace(/\D+/g, '').length < 7) {
      throw new Error('Customer phone number is required for delivery orders.');
    }
    let targetOrderId = effectiveOrderId;
    if (!targetOrderId) {
      if (requiresTable) {
        if (!linkedTable) {
          throw new Error('Select a dining table in the toolbar first.');
        }
        if (linkedTable.active_order_id) {
          targetOrderId = linkedTable.active_order_id;
        } else {
          const seated = await rasavaApi.seatTable(serverUrl, session.token, linkedTable.id, {
            pax: Math.min(2, linkedTable.capacity),
            guest_name: draftGuestName.trim() || undefined,
            guest_phone: draftGuestPhone.trim() || undefined,
            notes: kotNote.trim() || undefined,
            expected_version: linkedTable.version,
          });
          targetOrderId = seated.order_id;
        }
      } else {
        const created = await rasavaApi.createOrder(serverUrl, session.token, {
          channel: draftChannel,
          created_via: 'POS_ELECTRON',
          customer_id: draftCustomerId,
          guest_name: draftGuestName.trim() || null,
          guest_phone: draftGuestPhone.trim() || null,
          delivery_address: requiresAddress ? draftDeliveryAddress.trim() || null : null,
          notes: kotNote.trim() || null,
          charge_ids: draftChargeIds,
        });
        targetOrderId = created.order_id;
      }
      onMigrateDraftCart(targetOrderId);
      onSelectOrderId(targetOrderId);
    }

    if (cart.length > 0) {
      await rasavaApi.fireKot(
        serverUrl,
        session.token,
        targetOrderId,
        {
          note: kotNote.trim() || undefined,
          cart_items: cart.map((c) => ({
            menu_item_id: c.item.id,
            qty_thousandths: c.qty * 1000,
            note: c.note.trim() || undefined,
            selected_modifiers: c.selected_modifiers,
          })),
          charge_ids: effectiveOrderId ? undefined : draftChargeIds,
        },
        crypto.randomUUID()
      );
      onChangeStagedCart(targetOrderId, []);
      onChangeStagedCart('__draft__', []);
      onChangeStagedNote(targetOrderId, '');
      onChangeStagedNote('__draft__', '');
    }

    return targetOrderId;
  }, [
    cart,
    draftChannel,
    draftChargeIds,
    draftCustomerId,
    draftDeliveryAddress,
    draftGuestName,
    draftGuestPhone,
    effectiveOrderId,
    kotNote,
    linkedTable,
    onChangeStagedCart,
    onChangeStagedNote,
    onMigrateDraftCart,
    onSelectOrderId,
    requiresAddress,
    requiresTable,
    serverUrl,
    session.token,
  ]);

  const fireMutation = useMutation({
    mutationFn: () => ensureOrderAndFireStaged(),
    onSuccess: () => {
      invalidateFloorAndOrders(queryClient);
      void queryClient.invalidateQueries({ queryKey: ['orders', 'detail'] });
      toast({ body: 'KOT fired to kitchen!' });
    },
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Failed to fire KOT' }),
  });

  const placeUnpaidMutation = useMutation({
    mutationFn: () => ensureOrderAndFireStaged(),
    onSuccess: () => {
      invalidateFloorAndOrders(queryClient);
      void queryClient.invalidateQueries({ queryKey: ['orders', 'detail'] });
      onSelectOrderId(null);
      setDraftGuestName('');
      setDraftGuestPhone('');
      setDraftDeliveryAddress('');
      setDraftCustomerId(null);
      toast({
        body: requiresAddress ? 'Delivery COD order placed!' : 'Pay Later order placed!',
      });
    },
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Unable to place order' }),
  });

  const reopenMutation = useMutation({
    mutationFn: async () => {
      if (requiresTable && linkedTable?.id) {
        return rasavaApi.reopenTable(serverUrl, session.token, linkedTable.id, {
          expected_version: linkedTable.version,
        });
      }
      if (effectiveOrderId) {
        return rasavaApi.reopenOrder(serverUrl, session.token, effectiveOrderId, {
          expected_version: orderDetail?.version,
        });
      }
      throw new Error('No billed order selected to reopen.');
    },
    onSuccess: () => {
      invalidateFloorAndOrders(queryClient);
      void queryClient.invalidateQueries({ queryKey: ['orders', 'detail'] });
      toast({ body: 'Order reopened for additional items.' });
    },
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Unable to reopen order' }),
  });

  const generateBillMutation = useMutation({
    mutationFn: async () => {
      const targetOrderId = await ensureOrderAndFireStaged();
      const freshDetail = await rasavaApi.getOrderDetail(
        serverUrl,
        session.token,
        targetOrderId
      );
      const docType = outlet?.tax_enabled === false ? 'BILL_OF_SUPPLY' : 'TAX_INVOICE';
      const unbilledDiscount =
        freshDetail.preview_discount_minor ?? freshDetail.discount_minor ?? 0;
      const inv = await rasavaApi.createInvoice(
        serverUrl,
        session.token,
        targetOrderId,
        {
          doc_type: docType,
          supply_type: 'B2C',
          bill_discount_minor: unbilledDiscount,
          expected_order_version: freshDetail.version,
        },
        crypto.randomUUID()
      );
      return { targetOrderId, inv };
    },
    onSuccess: async ({ inv }) => {
      invalidateFloorAndOrders(queryClient);
      void queryClient.invalidateQueries({ queryKey: ['orders', 'detail'] });
      try {
        const receipt = await rasavaApi.getInvoiceReceipt(serverUrl, session.token, inv.invoice_id);
        await printHtmlOrPopup(formatReceiptToHtml(receipt), `Bill ${inv.invoice_number}`);
      } catch {
        // ignore print dialog failures
      }
      if (requiresTable && linkedTable?.id && canReopenOrder) {
        toast({
          body: `Bill ${inv.invoice_number} generated`,
          endContent: (
            <Button
              label="Undo"
              variant="ghost"
              size="sm"
              onClick={() => reopenMutation.mutate()}
            />
          ),
        });
      } else {
        toast({ body: `Bill ${inv.invoice_number} generated` });
      }
    },
    onError: (err) =>
      toast({ type: 'error', body: err instanceof Error ? err.message : 'Unable to generate bill' }),
  });

  const cancelInvoiceMutation = useMutation({
    mutationFn: (invoiceId: string) =>
      rasavaApi.cancelInvoice(serverUrl, session.token, invoiceId, {
        reason: 'Cancelled from POS cart',
        expected_order_version: orderDetail?.version,
      }),
    onSuccess: (res) => {
      invalidateFloorAndOrders(queryClient);
      void queryClient.invalidateQueries({ queryKey: ['orders', 'detail'] });
      const count = res.cancelled_invoice_ids.length;
      toast({
        body: `Cancelled ${count} unpaid ${count === 1 ? 'bill' : 'bills'}. Items returned to unbilled order.`,
      });
    },
    onError: (err) =>
      toast({
        type: 'error',
        body: err instanceof Error ? err.message : 'Unable to cancel unpaid bill',
      }),
  });

  const splitBillMutation = useMutation({
    mutationFn: async (payload: {
      split: BatchSplitMode;
      split_labels: string[];
      supply_type?: 'B2C' | 'B2B';
      buyer_tax_id?: string | null;
    }) => {
      const targetOrderId = await ensureOrderAndFireStaged();
      const freshDetail = await rasavaApi.getOrderDetail(
        serverUrl,
        session.token,
        targetOrderId
      );
      const docType = outlet?.tax_enabled === false ? 'BILL_OF_SUPPLY' : 'TAX_INVOICE';
      return rasavaApi.splitInvoices(
        serverUrl,
        session.token,
        targetOrderId,
        {
          split: payload.split,
          doc_type: docType,
          supply_type: payload.supply_type ?? 'B2C',
          buyer_tax_id: payload.buyer_tax_id ?? null,
          split_labels: payload.split_labels,
          expected_order_version: freshDetail.version,
        },
        crypto.randomUUID()
      );
    },
    onSuccess: (res) => {
      setIsSplitOpen(false);
      setSplitError(null);
      invalidateFloorAndOrders(queryClient);
      void queryClient.invalidateQueries({ queryKey: ['orders', 'detail'] });
      toast({ body: `Generated ${res.invoices.length} split bills` });
    },
    onError: (err) => {
      const msg = err instanceof Error ? err.message : 'Unable to split bill';
      setSplitError(msg);
      toast({ type: 'error', body: msg });
    },
  });

  const settleMutation = useMutation({
    mutationFn: async (payload: {
      customer_id?: string | null;
      supply_type?: 'B2C' | 'B2B';
      buyer_tax_id?: string | null;
      tenders: Array<{
        tender_type: string;
        amount_minor: number;
        tendered_minor?: number;
        tip_minor: number;
        psp_ref?: string;
        customer_id?: string | null;
      }>;
    }) => {
      if (splitInvoiceTarget && effectiveOrderId) {
        const custId = payload.customer_id ?? orderDetail?.customer_id ?? draftCustomerId ?? null;
        await rasavaApi.recordPayments(serverUrl, session.token, splitInvoiceTarget.id, {
          tenders: payload.tenders.map((t) => ({
            ...t,
            idempotency_key: crypto.randomUUID(),
            customer_id: t.customer_id ?? custId,
          })),
        });
        const refreshed = await rasavaApi.getOrderDetail(
          serverUrl,
          session.token,
          effectiveOrderId
        );
        return {
          order_id: effectiveOrderId,
          order_status: refreshed.status,
          settled_invoice_ids: [splitInvoiceTarget.id],
          primary_invoice_id: splitInvoiceTarget.id,
          total_settled_minor: splitInvoiceTarget.total_minor - splitInvoiceTarget.paid_minor,
        };
      }

      const targetOrderId = await ensureOrderAndFireStaged();
      let freshDetail = await rasavaApi.getOrderDetail(
        serverUrl,
        session.token,
        targetOrderId
      );
      const custId = payload.customer_id ?? freshDetail.customer_id ?? draftCustomerId ?? null;
      if (custId && custId !== freshDetail.customer_id) {
        await rasavaApi.updateOrderGuest(serverUrl, session.token, targetOrderId, {
          customer_id: custId,
          guest_name: draftGuestName.trim() || freshDetail.guest_name,
          guest_phone: draftGuestPhone.trim() || freshDetail.guest_phone,
          delivery_address: requiresAddress
            ? draftDeliveryAddress.trim() || freshDetail.delivery_address
            : freshDetail.delivery_address,
          notes: kotNote.trim() || freshDetail.notes,
          expected_version: freshDetail.version,
        });
        freshDetail = await rasavaApi.getOrderDetail(serverUrl, session.token, targetOrderId);
      }
      const docType = outlet?.tax_enabled === false ? 'BILL_OF_SUPPLY' : 'TAX_INVOICE';
      const unbilledDiscount =
        freshDetail.preview_discount_minor ?? freshDetail.discount_minor ?? 0;
      const result = await rasavaApi.settleOrder(serverUrl, session.token, targetOrderId, {
        tenders: payload.tenders.map((t) => ({
          ...t,
          idempotency_key: crypto.randomUUID(),
          customer_id: t.customer_id ?? custId,
        })),
        doc_type: docType,
        supply_type: payload.supply_type ?? 'B2C',
        buyer_tax_id: payload.buyer_tax_id ?? null,
        bill_discount_minor: unbilledDiscount,
        expected_order_version: freshDetail.version,
      });
      return result;
    },
    onSuccess: async (result) => {
      setIsSettleOpen(false);
      setSplitInvoiceTarget(null);
      setIsCartDrawerOpen(false);
      setSettleError(null);
      invalidateFloorAndOrders(queryClient);
      void queryClient.invalidateQueries({ queryKey: ['orders', 'detail'] });
      if (result.primary_invoice_id) {
        try {
          const receipt = await rasavaApi.getInvoiceReceipt(
            serverUrl,
            session.token,
            result.primary_invoice_id
          );
          await printHtmlOrPopup(formatReceiptToHtml(receipt), `Receipt ${receipt.invoice_number}`);
        } catch {
          // ignore print errors
        }
      }
      toast({ body: 'Payment settled successfully' });
      if (result.order_status === 'CLOSED') {
        onSelectOrderId(null);
        setDraftGuestName('');
        setDraftGuestPhone('');
        setDraftDeliveryAddress('');
        setDraftCustomerId(null);
        if (requiresTable) {
          onNavigateTables();
        }
      }
    },
    onError: (err) => {
      const msg = err instanceof Error ? err.message : 'Unable to settle payment';
      setSettleError(msg);
      toast({ type: 'error', body: msg });
    },
  });

  const chargesMutation = useMutation({
    mutationFn: (chargeIds: string[]) =>
      rasavaApi.applyOrderCharges(serverUrl, session.token, effectiveOrderId!, {
        charge_ids: chargeIds,
        expected_version: orderDetail?.version,
      }),
    onSuccess: () => {
      invalidateFloorAndOrders(queryClient);
      void queryClient.invalidateQueries({ queryKey: ['orders', 'detail'] });
    },
    onError: (err) =>
      toast({ body: err instanceof Error ? err.message : 'Unable to update charges' }),
  });

  const guestSaveMutation = useMutation({
    mutationFn: () =>
      rasavaApi.updateOrderGuest(serverUrl, session.token, effectiveOrderId!, {
        customer_id: draftCustomerId,
        guest_name: draftGuestName.trim() || null,
        guest_phone: draftGuestPhone.trim() || null,
        delivery_address: requiresAddress ? draftDeliveryAddress.trim() || null : null,
        notes: kotNote.trim() || null,
        expected_version: orderDetail?.version,
      }),
    onSuccess: () => {
      invalidateFloorAndOrders(queryClient);
      void queryClient.invalidateQueries({ queryKey: ['orders', 'detail'] });
      toast({ body: 'Guest details and notes saved.' });
    },
    onError: (err) =>
      toast({ body: err instanceof Error ? err.message : 'Unable to save details' }),
  });

  const voidFiredItemMutation = useMutation({
    mutationFn: (payload: { cancelQty: number; reason: string; managerPin?: string }) =>
      rasavaApi.voidItem(serverUrl, session.token, cancelTarget!.orderId, {
        order_item_id: cancelTarget!.orderItemId,
        qty_thousandths:
          payload.cancelQty < cancelTarget!.maxQty ? payload.cancelQty * 1000 : undefined,
        void_reason: payload.reason,
        manager_pin: payload.managerPin,
        expected_version: cancelTarget!.expectedVersion,
      }),
    onSuccess: () => {
      setCancelTarget(null);
      setCancelError(null);
      invalidateFloorAndOrders(queryClient);
      void queryClient.invalidateQueries({ queryKey: ['orders', 'detail'] });
      toast({ body: 'Item cancellation recorded.' });
    },
    onError: (err) => setCancelError(err instanceof Error ? err.message : 'Unable to void item'),
  });

  const discountMutation = useMutation({
    mutationFn: (payload: { discountMinor: number; managerPin?: string }) =>
      rasavaApi.applyDiscount(serverUrl, session.token, effectiveOrderId!, {
        discount_minor: payload.discountMinor,
        manager_pin: payload.managerPin,
        expected_version: orderDetail?.version,
      }),
    onSuccess: () => {
      invalidateFloorAndOrders(queryClient);
      void queryClient.invalidateQueries({ queryKey: ['orders', 'detail'] });
      toast({ body: 'Order discount updated.' });
    },
    onError: (err) =>
      toast({
        type: 'error',
        body: err instanceof Error ? err.message : 'Unable to apply discount',
      }),
  });

  const compItemMutation = useMutation({
    mutationFn: (payload: {
      item: OrderItemView;
      isComplimentary: boolean;
      reason: string;
      managerPin?: string;
    }) =>
      rasavaApi.compItem(serverUrl, session.token, effectiveOrderId!, {
        order_item_id: payload.item.id,
        is_complimentary: payload.isComplimentary,
        reason: payload.reason,
        manager_pin: payload.managerPin,
        expected_version: orderDetail?.version,
      }),
    onSuccess: () => {
      invalidateFloorAndOrders(queryClient);
      void queryClient.invalidateQueries({ queryKey: ['orders', 'detail'] });
      toast({ body: 'Item complimentary status updated.' });
    },
    onError: (err) =>
      toast({
        type: 'error',
        body: err instanceof Error ? err.message : 'Unable to update item comp status',
      }),
  });

  const toggleStockMutation = useMutation({
    mutationFn: (item: MenuItemDto) =>
      rasavaApi.toggleMenuAvailability(serverUrl, session.token, item.id, !item.is_available),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['menu'] }),
  });

  const toggleFavorite = (itemId: string) => {
    setFavoriteIds((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      try {
        window.localStorage.setItem('rasava:pos-favorites', JSON.stringify(Array.from(next)));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const stagedQtyByMenuId = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const c of cart) {
      counts[c.item.id] = (counts[c.item.id] ?? 0) + c.qty;
    }
    return counts;
  }, [cart]);

  const catalogCategories = useMemo(() => {
    const names = Array.from(new Set(menu.map((m) => m.category_name)));
    return [
      { id: 'favorites', name: 'Favorites' },
      { id: 'all', name: 'All Dishes' },
      ...names.map((name) => ({ id: name, name })),
    ];
  }, [menu]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return menu.filter((item) => {
      if (!item.is_active) return false;
      if (selectedCategory === 'favorites' && !favoriteIds.has(item.id)) return false;
      if (
        selectedCategory !== 'all' &&
        selectedCategory !== 'favorites' &&
        item.category_name !== selectedCategory
      ) {
        return false;
      }
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        (item.short_code ?? '').toLowerCase().includes(q)
      );
    });
  }, [favoriteIds, menu, searchQuery, selectedCategory]);

  const stagedTotalMinor = cart.reduce((acc, c) => {
    const modsDelta = c.selected_modifiers.reduce((mAcc, m) => mAcc + m.price_delta_minor, 0);
    return acc + (resolveItemPrice(c.item) + modsDelta) * c.qty;
  }, 0);

  const activeInvoices = useMemo(
    () =>
      (orderDetail?.invoices ?? []).filter(
        (i) => i.doc_type !== 'CREDIT_NOTE' && !isCancelledInvoiceStatus(i.status)
      ),
    [orderDetail?.invoices]
  );

  const printableInvoice = useMemo(
    () => activeInvoices[activeInvoices.length - 1] ?? null,
    [activeInvoices]
  );

  const handlePrintInvoiceById = useCallback(
    async (invoiceId: string) => {
      try {
        const receipt = await rasavaApi.getInvoiceReceipt(serverUrl, session.token, invoiceId);
        await printHtmlOrPopup(formatReceiptToHtml(receipt), `Bill ${receipt.invoice_number}`);
      } catch (err) {
        toast({ body: err instanceof Error ? err.message : 'Unable to print bill' });
      }
    },
    [serverUrl, session.token, toast]
  );

  const handlePrintExistingBill = useCallback(async () => {
    if (!printableInvoice) return;
    await handlePrintInvoiceById(printableInvoice.id);
  }, [handlePrintInvoiceById, printableInvoice]);

  const handlePrintProforma = useCallback(async () => {
    if (!effectiveOrderId) return;
    try {
      const receipt = await rasavaApi.getOrderProforma(
        serverUrl,
        session.token,
        effectiveOrderId
      );
      await printHtmlOrPopup(
        formatReceiptToHtml(receipt),
        `Proforma ${receipt.order_number}`
      );
    } catch (err) {
      toast({
        type: 'error',
        body: err instanceof Error ? err.message : 'Unable to print proforma check',
      });
    }
  }, [effectiveOrderId, serverUrl, session.token, toast]);

  const unbilledEstimate = useMemo(
    () =>
      estimateUnbilledWithStaged({
        outlet,
        orderDetail: orderDetail ?? undefined,
        stagedCart: cart,
        menuItems: menu,
        channel: activeChannelCode,
        selectedChargeIds: draftChargeIds,
      }),
    [activeChannelCode, cart, draftChargeIds, menu, orderDetail, outlet]
  );

  const hasFiredItems = Boolean(
    orderDetail?.items.some((i) => !isVoidKotStatus(i.kot_status) && i.qty_thousandths > 0)
  );
  const totalOrderQty =
    cart.reduce((s, c) => s + c.qty, 0) +
    (orderDetail?.items ?? [])
      .filter((i) => !isVoidKotStatus(i.kot_status))
      .reduce((s, i) => s + i.qty_thousandths / 1000, 0);
  const unpaidInvoicesDueMinor = orderDetail?.unpaid_invoices_due_minor ?? 0;
  const grandTotalMinor = unpaidInvoicesDueMinor + unbilledEstimate.unbilledTotalMinor;
  const orderGrossTotalWithPaidMinor =
    (orderDetail?.invoiced_total_minor ?? 0) + unbilledEstimate.unbilledTotalMinor;

  const isAnyPosActionBusy =
    fireMutation.isPending ||
    generateBillMutation.isPending ||
    settleMutation.isPending ||
    placeUnpaidMutation.isPending ||
    reopenMutation.isPending ||
    cancelInvoiceMutation.isPending;

  // Keyboard shortcuts matching Rusty OrderPunchView: F2 / '/', F8, F9, F10
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditable =
        Boolean(target) &&
        (target!.tagName === 'INPUT' ||
          target!.tagName === 'TEXTAREA' ||
          target!.tagName === 'SELECT' ||
          target!.isContentEditable);

      if (e.key === 'F2' || (e.key === '/' && !isEditable && !e.ctrlKey && !e.metaKey)) {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }
      if (e.key === 'F8') {
        if (cart.length > 0 && !isBilledLocked && !isAnyPosActionBusy) {
          e.preventDefault();
          fireMutation.mutate();
        }
        return;
      }
      if (e.key === 'F9') {
        if (
          requiresTable &&
          canInvoiceOrder &&
          (hasFiredItems || cart.length > 0) &&
          !isBilledLocked &&
          !isAnyPosActionBusy
        ) {
          e.preventDefault();
          generateBillMutation.mutate();
        }
        return;
      }
      if (e.key === 'F10') {
        if (
          !isSettleOpen &&
          !isAnyPosActionBusy &&
          (hasFiredItems || cart.length > 0 || unpaidInvoicesDueMinor > 0)
        ) {
          e.preventDefault();
          setSettleError(null);
          setIsSettleOpen(true);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    canInvoiceOrder,
    cart.length,
    fireMutation,
    generateBillMutation,
    hasFiredItems,
    isAnyPosActionBusy,
    isBilledLocked,
    isSettleOpen,
    requiresTable,
    unpaidInvoicesDueMinor,
  ]);

  const channelLabel = activeChannelConfig?.label ?? getChannelLabel(activeChannelCode);
  const toolbarTitle = requiresTable
    ? linkedTable
      ? `${channelLabel} · ${linkedTable.table_code}`
      : `${channelLabel} Order`
    : selectedOrder
      ? `${channelLabel} · ${selectedOrder.order_number}`
      : `${channelLabel} Order`;

  const posHeaderEnd =
    !selectedOrder &&
    (switchableChannels.length > 1 ||
      (requiresTable && selectableTables.length > 0) ||
      activeOrders.length > 0) ? (
      <HStack gap={2} vAlign="center">
        {switchableChannels.length > 1 && (
          <Selector
            label="Order Channel"
            isLabelHidden
            size="sm"
            width={150}
            value={draftChannel}
            onChange={(val) => {
              const nextCode = String(val);
              const nextCfg = (outlet?.channels ?? []).find((c) => c.code === nextCode);
              const nextReqAddr = nextCfg ? nextCfg.requires_address : nextCode === 'DELIVERY';
              if (!nextReqAddr) {
                setDraftDeliveryAddress('');
              }
              if (nextCfg?.requires_table || nextCode === 'DINE_IN') {
                setDraftChannel(nextCode);
                setIsTablePickerOpen(true);
                return;
              }
              setDraftChannel(nextCode);
              setDraftTableId('');
            }}
            options={switchableChannels.map((c) => ({
              label: c.label,
              value: c.code,
            }))}
          />
        )}
        {requiresTable && selectableTables.length > 0 && (
          <Selector
            label="Dining Table"
            isLabelHidden
            size="sm"
            width={160}
            value={draftTableId}
            placeholder="Select table..."
            onChange={(val) => {
              const tid = String(val);
              const t = tables.find((tbl) => tbl.id === tid);
              if (t?.active_order_id) {
                onSelectOrderId(t.active_order_id);
              } else {
                setDraftTableId(tid);
              }
            }}
            options={selectableTables.map((t) => ({
              label: `Table ${t.table_code} (${t.zone_name})`,
              value: t.id,
            }))}
          />
        )}
        {activeOrders.length > 0 && (
          <Selector
            label="Active Order"
            isLabelHidden
            placeholder="Resume Open Order..."
            size="sm"
            width={185}
            options={[
              { value: '__new__', label: '+ New Draft Order' },
              ...activeOrders.map((o) => ({
                value: o.id,
                label: `${o.order_number} · ${o.table_code ? `T-${o.table_code}` : getChannelLabel(o.channel)}`,
              })),
            ]}
            value={effectiveOrderId ?? '__new__'}
            onChange={(val) => onSelectOrderId(val === '__new__' ? null : String(val))}
          />
        )}
      </HStack>
    ) : undefined;

  const searchInputs = (
    <HStack gap={2} vAlign="center" width="100%">
      <StackItem size="fill" style={{ flex: 3 }}>
        <TextInput
          ref={searchInputRef}
          label="Search Menu"
          isLabelHidden
          type="search"
          placeholder="Search dish or code... (F2 / /)"
          value={searchQuery}
          onChange={setSearchQuery}
          size="sm"
          startIcon={Search}
          width="100%"
          hasClear
          autoComplete="off"
        />
      </StackItem>
      <StackItem size="fill" style={{ flex: 2 }}>
        <TextInput
          label="Short Code"
          isLabelHidden
          placeholder="2*101 + Enter"
          value={shortCodeQuery}
          onChange={(val) => {
            setShortCodeQuery(val);
            if (shortCodeError) setShortCodeError(null);
          }}
          onEnter={handleShortCodeEnter}
          status={shortCodeError ? { type: 'error', message: shortCodeError } : undefined}
          statusVariant="tooltip"
          size="sm"
          startIcon={Hash}
          width="100%"
          hasClear
          autoComplete="off"
        />
      </StackItem>
    </HStack>
  );

  const menuGridContent = (
    <LayoutContent isScrollable padding={3}>
      {filteredItems.length === 0 ? (
        <Center axis="both" width="100%" minHeight="280px">
          <EmptyState
            title="No matching items"
            description="Try clearing your search or selecting another category."
            isCompact
            actions={
              <Button
                label="Show All Dishes"
                variant="secondary"
                size="sm"
                onClick={() => {
                  setSearchQuery('');
                  setShortCodeQuery('');
                  setSelectedCategory('all');
                }}
              />
            }
          />
        </Center>
      ) : (
        <Grid
          columns={{ minWidth: isCompactViewport ? 156 : 168, repeat: 'fill' }}
          align="stretch"
          gap={2}
          width="100%"
        >
          {filteredItems.map((item) => (
            <PosMenuItemCard
              key={item.id}
              item={item}
              resolvedPriceMinor={resolveItemPrice(item)}
              stagedQty={stagedQtyByMenuId[item.id] ?? 0}
              isFavorite={favoriteIds.has(item.id)}
              outlet={outlet}
              onSelectCard={handleSelectCard}
              onDecrement={(itemId) =>
                setCart((prev) =>
                  prev
                    .map((c) => (c.item.id === itemId ? { ...c, qty: c.qty - 1 } : c))
                    .filter((c) => c.qty > 0)
                )
              }
              onToggleFavorite={toggleFavorite}
              onToggleStock={(m) => toggleStockMutation.mutate(m)}
              onShowDetails={setDetailsItem}
            />
          ))}
        </Grid>
      )}
    </LayoutContent>
  );

  const billingPanelProps = {
    channel: activeChannelCode,
    channelConfig: activeChannelConfig,
    table: linkedTable,
    outlet,
    menuItems: menu,
    customers,
    orderDetail: orderDetail ?? null,
    stagedLines: cart,
    stagedTotalMinor,
    selectedChargeIds: draftChargeIds,
    onChangeChargeIds: (nextIds: string[]) => {
      setDraftChargeIds(nextIds);
      if (effectiveOrderId) {
        chargesMutation.mutate(nextIds);
      }
    },
    isUpdatingCharges: chargesMutation.isPending,
    isBilledLocked,
    onReopenTable:
      canReopenOrder && (requiresTable ? Boolean(linkedTable?.id) : Boolean(effectiveOrderId))
        ? () => reopenMutation.mutate()
        : undefined,
    isReopening: reopenMutation.isPending,
    guestPhone: draftGuestPhone,
    onChangeGuestPhone: setDraftGuestPhone,
    guestName: draftGuestName,
    onChangeGuestName: setDraftGuestName,
    deliveryAddress: draftDeliveryAddress,
    onChangeDeliveryAddress: setDraftDeliveryAddress,
    onSelectCustomer: (cust: CustomerDto | null) => setDraftCustomerId(cust?.id ?? null),
    kitchenNotes: kotNote,
    onChangeKitchenNotes: setKotNote,
    onSaveOrderDetails: effectiveOrderId ? () => guestSaveMutation.mutate() : undefined,
    isSavingDetails: guestSaveMutation.isPending,
    resolveItemPrice,
    onUpdateStagedQty: (lineKey: string, delta: number) =>
      setCart((prev) =>
        prev
          .map((p) => (p.key === lineKey ? { ...p, qty: p.qty + delta } : p))
          .filter((p) => p.qty > 0)
      ),
    onUpdateStagedLineNote: (lineKey: string, nextNote: string) =>
      setCart((prev) => prev.map((p) => (p.key === lineKey ? { ...p, note: nextNote } : p))),
    onClearStaged: () => setCart([]),
    onCustomizeLine: (item: MenuItemDto, line: CartLine) => openCustomizeDialog(item, line),
    onIncrementFiredItem: (line: OrderItemView) => {
      const matched = menu.find((m) => m.id === line.menu_item_id);
      if (matched) {
        addToCartDirect(matched, line.selected_modifiers ?? [], line.note ?? '', 1);
      }
    },
    onCancelFiredItem: (line: OrderItemView) => {
      if (!effectiveOrderId) return;
      setCancelError(null);
      setCancelTarget({
        orderId: effectiveOrderId,
        orderItemId: line.id,
        itemName: line.name,
        maxQty: Math.max(1, line.qty_thousandths / 1000),
        kotStatus: line.kot_status,
        expectedVersion: orderDetail?.version,
      });
    },
    onFireKot: () => fireMutation.mutate(),
    isFiringKot: fireMutation.isPending,
    onOpenSettleDialog: () => {
      setSplitInvoiceTarget(null);
      setSettleError(null);
      setIsSettleOpen(true);
    },
    isSettling: settleMutation.isPending,
    onGenerateBill:
      requiresTable && canInvoiceOrder ? () => generateBillMutation.mutate() : undefined,
    isGeneratingBill: generateBillMutation.isPending,
    onOpenSplitDialog:
      requiresTable && canInvoiceOrder
        ? () => {
            setSplitError(null);
            setIsSplitOpen(true);
          }
        : undefined,
    onSettleInvoice: (inv: OrderInvoiceSummary) => {
      setSplitInvoiceTarget(inv);
      setSettleError(null);
      setIsSettleOpen(true);
    },
    onPrintBill: printableInvoice ? () => void handlePrintExistingBill() : undefined,
    hasPrintableInvoice: Boolean(printableInvoice),
    onPrintProforma: effectiveOrderId ? () => void handlePrintProforma() : undefined,
    canApplyDiscount: hasPermission(session, 'pos.discount'),
    onApplyDiscount: effectiveOrderId
      ? (payload: { discountMinor: number; managerPin?: string }) =>
          discountMutation.mutate(payload)
      : undefined,
    isApplyingDiscount: discountMutation.isPending,
    onCompItem: effectiveOrderId
      ? (payload: {
          item: OrderItemView;
          isComplimentary: boolean;
          reason: string;
          managerPin?: string;
        }) => compItemMutation.mutate(payload)
      : undefined,
    isCompingItem: compItemMutation.isPending,
    onPrintInvoice: (invoiceId: string) => void handlePrintInvoiceById(invoiceId),
    onCancelInvoice: canCancelInvoice ? (invoiceId: string) => cancelInvoiceMutation.mutate(invoiceId) : undefined,
    cancellingInvoiceId: cancelInvoiceMutation.isPending ? cancelInvoiceMutation.variables ?? null : null,
    canCancelInvoice,
    unbilledSubtotalMinor: unbilledEstimate.subtotalMinor,
    unbilledDiscountMinor: unbilledEstimate.discountMinor,
    unbilledChargesMinor: unbilledEstimate.chargesMinor,
    unbilledTaxMinor: unbilledEstimate.taxMinor,
    unbilledRoundOffMinor: unbilledEstimate.roundOffMinor,
    unbilledTaxBreakdown: unbilledEstimate.taxBreakdown,
    payableTotalMinor: grandTotalMinor,
    onPlaceUnpaidOrder: !requiresTable ? () => placeUnpaidMutation.mutate() : undefined,
    isPlacingUnpaid: placeUnpaidMutation.isPending,
  };

  return (
    <>
      <Layout
        height="fill"
        header={<WorkspaceHeader title={toolbarTitle} endContent={posHeaderEnd} />}
        content={
          <LayoutContent padding={0} isScrollable={false}>
            {isCompactViewport ? (
              <>
                <Layout
                  height="fill"
                  defaultHasDividers
                  header={
                    <LayoutHeader padding={3} hasDivider>
                      <VStack gap={2} width="100%">
                        {searchInputs}
                        <TabList
                          aria-label="Menu categories"
                          value={selectedCategory}
                          onChange={setSelectedCategory}
                          size="sm"
                          overflow="scroll"
                          hasDivider={false}
                        >
                          {catalogCategories.map((cat) => (
                            <Tab key={cat.id} value={cat.id} label={cat.name} />
                          ))}
                        </TabList>
                      </VStack>
                    </LayoutHeader>
                  }
                  content={menuGridContent}
                  footer={
                    <LayoutFooter padding={3} hasDivider>
                      <HStack justify="between" vAlign="center" width="100%" gap={3}>
                        <VStack gap={0}>
                          <Text type="supporting" color="secondary" size="xsm" hasTabularNumbers>
                            {totalOrderQty === 0
                              ? requiresTable
                                ? 'No items in KOT'
                                : 'No items in cart'
                              : `${totalOrderQty} ${totalOrderQty === 1 ? 'item' : 'items'}`}
                          </Text>
                          <Text type="body" weight="bold" size="base" hasTabularNumbers>
                            {formatMinor(
                              grandTotalMinor,
                              outlet?.currency_symbol,
                              outlet?.minor_unit_decimals
                            )}
                          </Text>
                        </VStack>
                        <Button
                          label={
                            requiresTable
                              ? totalOrderQty > 0
                                ? `View Bill (${totalOrderQty})`
                                : 'View Bill'
                              : totalOrderQty > 0
                                ? `View Cart (${totalOrderQty})`
                                : 'View Cart'
                          }
                          variant="primary"
                          size="md"
                          icon={<Icon icon={ShoppingBag} size="sm" />}
                          onClick={() => setIsCartDrawerOpen(true)}
                        />
                      </HStack>
                    </LayoutFooter>
                  }
                />

                <Drawer
                  isOpen={isCartDrawerOpen}
                  onOpenChange={setIsCartDrawerOpen}
                  side="end"
                  width={440}
                  padding={0}
                  label="Order Cart"
                >
                  <OrderBillingPanel
                    {...billingPanelProps}
                    onClose={() => setIsCartDrawerOpen(false)}
                  />
                </Drawer>
              </>
            ) : (
              <Layout
                ref={desktopContainerRef}
                height="fill"
                defaultHasDividers
                start={
                  <>
                    <LayoutPanel
                      resizable={{ ...categoriesResizable.props }}
                      hasDivider={false}
                      isScrollable
                      padding={3}
                      role="navigation"
                      label="Menu categories"
                    >
                      <VStack width="100%">
                        <List
                          density="compact"
                          edge="padded"
                          header={
                            <Text type="label" size="sm" color="secondary" weight="semibold">
                              CATEGORIES
                            </Text>
                          }
                        >
                          {catalogCategories.map((cat) => {
                            const isSelected = selectedCategory === cat.id;
                            return (
                              <ListItem
                                key={cat.id}
                                itemKey={cat.id}
                                isSelected={isSelected}
                                style={
                                  isSelected
                                    ? { backgroundColor: 'var(--color-neutral)' }
                                    : undefined
                                }
                                onClick={() => setSelectedCategory(cat.id)}
                                label={
                                  <Text
                                    type="body"
                                    size="base"
                                    weight={isSelected ? 'semibold' : 'medium'}
                                    maxLines={1}
                                  >
                                    {cat.name}
                                  </Text>
                                }
                              />
                            );
                          })}
                        </List>
                      </VStack>
                    </LayoutPanel>
                    <ResizeHandle resizable={categoriesResizable} hasDivider>
                      {null}
                    </ResizeHandle>
                  </>
                }
                content={
                  <LayoutContent padding={0} isScrollable={false}>
                    <Layout
                      height="fill"
                      header={
                        <LayoutHeader padding={3} hasDivider>
                          {searchInputs}
                        </LayoutHeader>
                      }
                      content={menuGridContent}
                    />
                  </LayoutContent>
                }
                end={
                  <>
                    <ResizeHandle resizable={billingResizable} isReversed hasDivider>
                      {null}
                    </ResizeHandle>
                    <OrderBillingPanel
                      {...billingPanelProps}
                      resizable={{ ...billingResizable.props }}
                    />
                  </>
                }
              />
            )}
          </LayoutContent>
        }
      />

      <ItemCustomizeDialog
        item={modTargetItem}
        resolvedBasePriceMinor={modTargetItem ? resolveItemPrice(modTargetItem) : 0}
        isEditing={Boolean(editingCartKey)}
        qty={modQty}
        onChangeQty={setModQty}
        selectedByGroup={modSelections}
        onChangeSelection={setModSelections}
        note={modNote}
        onChangeNote={setModNote}
        outlet={outlet}
        onClose={() => {
          setModTargetItem(null);
          setEditingCartKey(null);
          setModQty(1);
        }}
        onConfirm={() => {
          if (!modTargetItem) return;
          const snaps: SelectedModifierSnap[] = [];
          for (const g of modTargetItem.modifiers ?? []) {
            const chosenIds = modSelections[g.id] ?? [];
            for (const opt of g.options) {
              if (chosenIds.includes(opt.id)) {
                snaps.push({
                  group_name: g.name,
                  option_name: opt.name,
                  price_delta_minor: opt.price_delta_minor,
                });
              }
            }
          }
          if (editingCartKey) {
            const modSig = snaps.map((m) => `${m.group_name}:${m.option_name}`).join('|');
            const newKey = `${modTargetItem.id}::${modSig}::${modNote.trim()}`;
            setCart((prev) =>
              prev.map((line) =>
                line.key === editingCartKey
                  ? {
                      key: newKey,
                      item: modTargetItem,
                      qty: modQty,
                      note: modNote.trim(),
                      selected_modifiers: snaps,
                    }
                  : line
              )
            );
          } else {
            addToCartDirect(modTargetItem, snaps, modNote.trim(), modQty);
          }
          setModTargetItem(null);
          setEditingCartKey(null);
          setModQty(1);
        }}
      />

      <ItemDetailsDialog
        item={detailsItem}
        resolvedPriceMinor={detailsItem ? resolveItemPrice(detailsItem) : 0}
        isOpen={Boolean(detailsItem)}
        onClose={() => setDetailsItem(null)}
        isFavorite={detailsItem ? favoriteIds.has(detailsItem.id) : false}
        onToggleFavorite={toggleFavorite}
        onAddToOrder={handleSelectCard}
        outlet={outlet}
      />

      <SettlePaymentDialog
        isOpen={isSettleOpen}
        onClose={() => {
          setIsSettleOpen(false);
          setSplitInvoiceTarget(null);
          setSettleError(null);
        }}
        orderLabel={
          splitInvoiceTarget
            ? `${splitInvoiceTarget.invoice_number}${splitInvoiceTarget.split_label ? ` (${splitInvoiceTarget.split_label})` : ''}`
            : toolbarTitle
        }
        outlet={outlet}
        subtotalMinor={
          splitInvoiceTarget
            ? splitInvoiceTarget.taxable_minor
            : unbilledEstimate.unbilledTotalMinor === 0 && activeInvoices.length > 0
              ? activeInvoices.reduce((s, inv) => s + inv.taxable_minor, 0)
              : unbilledEstimate.subtotalMinor + unbilledEstimate.stagedSubtotalMinor
        }
        chargesMinor={
          splitInvoiceTarget ||
          (unbilledEstimate.unbilledTotalMinor === 0 && activeInvoices.length > 0)
            ? 0
            : unbilledEstimate.chargesMinor
        }
        discountMinor={
          splitInvoiceTarget ||
          (unbilledEstimate.unbilledTotalMinor === 0 && activeInvoices.length > 0)
            ? 0
            : unbilledEstimate.discountMinor
        }
        roundOffMinor={
          splitInvoiceTarget
            ? splitInvoiceTarget.round_off_minor
            : unbilledEstimate.unbilledTotalMinor === 0 && activeInvoices.length > 0
              ? activeInvoices.reduce((s, inv) => s + inv.round_off_minor, 0)
              : unbilledEstimate.roundOffMinor
        }
        taxBreakdown={
          splitInvoiceTarget
            ? splitInvoiceTarget.tax_breakdown ?? []
            : unbilledEstimate.unbilledTotalMinor === 0 && activeInvoices.length > 0
              ? activeInvoices.flatMap((inv) => inv.tax_breakdown ?? [])
              : unbilledEstimate.taxBreakdown
        }
        grandTotalMinor={
          splitInvoiceTarget ? splitInvoiceTarget.total_minor : orderGrossTotalWithPaidMinor
        }
        alreadyPaidMinor={
          splitInvoiceTarget ? splitInvoiceTarget.paid_minor : (orderDetail?.paid_total_minor ?? 0)
        }
        hasStagedItems={!splitInvoiceTarget && cart.length > 0}
        guestPhone={draftGuestPhone}
        onChangeGuestPhone={setDraftGuestPhone}
        guestName={draftGuestName}
        onChangeGuestName={setDraftGuestName}
        customers={customers}
        selectedCustomerId={draftCustomerId}
        onSelectCustomerId={setDraftCustomerId}
        paymentMethods={outlet?.payment_methods ?? []}
        allowB2b={!splitInvoiceTarget}
        isSettling={settleMutation.isPending}
        errorMessage={settleError}
        onConfirmSettle={(payload) => settleMutation.mutate(payload)}
      />

      <SplitBillDialog
        isOpen={isSplitOpen}
        onClose={() => {
          setIsSplitOpen(false);
          setSplitError(null);
        }}
        orderLabel={toolbarTitle}
        outlet={outlet}
        items={orderDetail?.items ?? []}
        unbilledTotalMinor={unbilledEstimate.unbilledTotalMinor}
        hasStagedItems={cart.length > 0}
        isConfirming={splitBillMutation.isPending}
        errorMessage={splitError}
        onPreviewSplit={async (payload) => {
          if (!effectiveOrderId) {
            throw new Error('Fire items before previewing split.');
          }
          const docType = outlet?.tax_enabled === false ? 'BILL_OF_SUPPLY' : 'TAX_INVOICE';
          return rasavaApi.previewSplitInvoices(serverUrl, session.token, effectiveOrderId, {
            split: payload.split,
            doc_type: docType,
            supply_type: payload.supply_type ?? 'B2C',
            buyer_tax_id: payload.buyer_tax_id ?? null,
            split_labels: payload.split_labels,
            expected_order_version: orderDetail?.version,
          });
        }}
        onConfirmSplit={(payload) => splitBillMutation.mutate(payload)}
      />

      <CancelKotItemDialog
        target={cancelTarget}
        reasons={(outlet?.cancellation_reasons ?? [])
          .filter((r) => r.is_active)
          .map((r) => r.reason)}
        isLoading={voidFiredItemMutation.isPending}
        errorMessage={cancelError}
        onClose={() => {
          setCancelTarget(null);
          setCancelError(null);
        }}
        onConfirm={(payload) => voidFiredItemMutation.mutate(payload)}
      />

      <Dialog
        isOpen={isTablePickerOpen}
        onOpenChange={setIsTablePickerOpen}
        purpose="form"
        width={520}
      >
        <Layout
          header={
            <DialogHeader
              title="Select Dining Table"
              subtitle="Choose a table to start or resume a dine-in order"
              onOpenChange={setIsTablePickerOpen}
              hasDivider
            />
          }
          content={
            <LayoutContent padding={4} isScrollable>
              {selectableTables.length === 0 ? (
                <EmptyState
                  title="No tables configured"
                  description="Add tables from the Dining Tables view."
                  isCompact
                />
              ) : (
                <Grid columns={{ minWidth: 130, repeat: 'fill' }} gap={2} width="100%">
                  {selectableTables.map((t) => {
                    const normStatus = normalizeTableStatus(t.status);
                    return (
                      <ClickableCard
                        key={t.id}
                        label={
                          t.active_order_number
                            ? `Resume table ${t.table_code} (${t.active_order_number})`
                            : `Start dine-in order at ${t.table_code}`
                        }
                        padding={3}
                        onClick={() => {
                          setIsTablePickerOpen(false);
                          if (t.active_order_id) {
                            onSelectOrderId(t.active_order_id);
                          } else {
                            setDraftTableId(t.id);
                          }
                        }}
                      >
                        <VStack gap={1} width="100%">
                          <HStack justify="between" vAlign="center" width="100%">
                            <Text type="body" weight="semibold" size="sm">
                              {t.table_code}
                            </Text>
                            <Badge
                              label={normStatus === 'vacant' ? 'Vacant' : t.status}
                              variant={normStatus === 'vacant' ? 'success' : 'warning'}
                            />
                          </HStack>
                          <Text type="supporting" size="xsm" color="secondary" maxLines={1}>
                            {t.zone_name} · {t.capacity} seats
                          </Text>
                        </VStack>
                      </ClickableCard>
                    );
                  })}
                </Grid>
              )}
            </LayoutContent>
          }
          footer={
            <LayoutFooter padding={3} hasDivider>
              <HStack justify="between" width="100%">
                <Button
                  label="Open Floor Plan"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setIsTablePickerOpen(false);
                    onNavigateTables();
                  }}
                />
                <Button
                  label="Cancel"
                  variant="ghost"
                  size="sm"
                  onClick={() => setIsTablePickerOpen(false)}
                />
              </HStack>
            </LayoutFooter>
          }
        />
      </Dialog>
    </>
  );
}
