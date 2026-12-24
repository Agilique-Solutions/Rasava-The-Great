import { useEffect, useMemo, useState } from 'react';
import { Card } from '@astryxdesign/core/Card';
import { ClickableCard } from '@astryxdesign/core/ClickableCard';
import { ContextMenu, type ContextMenuOption } from '@astryxdesign/core/ContextMenu';
import type { DropdownMenuOption } from '@astryxdesign/core/DropdownMenu';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { Heading, Text } from '@astryxdesign/core/Text';
import {
  ArrowRightLeft,
  CheckCircle2,
  CreditCard,
  FileText,
  Link2,
  LogOut,
  Pencil,
  Receipt,
  Trash2,
  UserPlus,
  Users,
  UtensilsCrossed,
} from 'lucide-react';
import { formatMinor, hasPermission } from '@/lib/permissions';
import {
  formatDurationMinutes,
  normalizeTableStatus,
  TABLE_STATUS_CONFIG,
} from '@/lib/presenters';
import type { LoginResponse, OutletSettingsDto, TableSummary } from '@/lib/types';

export interface TableCardProps {
  table: TableSummary;
  session: LoginResponse;
  outlet?: OutletSettingsDto;
  isEditMode: boolean;
  hasVacantTables: boolean;
  onSeat: (table: TableSummary) => void;
  onEditParty: (table: TableSummary) => void;
  onGenerateBill: (table: TableSummary) => void;
  onSettleTable?: (table: TableSummary) => void;
  onOpenOrder: (orderId: string) => void;
  onOpenBilling: (orderId: string) => void;
  onTransfer: (table: TableSummary) => void;
  onMerge: (table: TableSummary) => void;
  onUnmerge: (tableId: string) => void;
  onMarkServed: (tableId: string) => void;
  onReopen: (table: TableSummary) => void;
  onVacate: (table: TableSummary) => void;
  onEditTable: (table: TableSummary) => void;
  onDeleteTable: (tableId: string) => void;
}

export function TableCard({
  table,
  session,
  outlet,
  isEditMode,
  hasVacantTables,
  onSeat,
  onEditParty,
  onGenerateBill,
  onSettleTable,
  onOpenOrder,
  onOpenBilling,
  onTransfer,
  onMerge,
  onUnmerge,
  onMarkServed,
  onReopen,
  onVacate,
  onEditTable,
  onDeleteTable,
}: TableCardProps) {
  const statusKey = normalizeTableStatus(table.status);
  const config = TABLE_STATUS_CONFIG[statusKey];
  const isMergedChild = Boolean(table.merged_into_table_id);

  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (statusKey === 'vacant' || !table.opened_at) return;
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [statusKey, table.opened_at]);

  const elapsedMins = useMemo(() => {
    if (statusKey === 'vacant' || !table.opened_at) return 0;
    const openedMs = new Date(table.opened_at).getTime();
    if (Number.isNaN(openedMs)) return 0;
    return Math.max(0, Math.floor((nowMs - openedMs) / 60_000));
  }, [nowMs, statusKey, table.opened_at]);

  const mergeSuffix = table.merged_into_table_code
    ? ` · Joined ${table.merged_into_table_code}`
    : table.merged_table_codes.length > 0
      ? ` + ${table.merged_table_codes.join(', ')}`
      : '';

  const statusSubtitle =
    statusKey === 'vacant'
      ? isMergedChild
        ? `Joined ${table.merged_into_table_code}`
        : 'Vacant'
      : `${config.label} · ${formatDurationMinutes(elapsedMins)}${mergeSuffix}`;

  const moreMenuItems = useMemo<DropdownMenuOption[]>(() => {
    if (isEditMode) {
      return [
        {
          id: 'edit-table',
          label: 'Edit Table',
          icon: <Icon icon={Pencil} size="sm" />,
          onClick: () => onEditTable(table),
        },
        {
          id: 'delete',
          label: 'Delete Table',
          variant: 'destructive',
          icon: <Icon icon={Trash2} size="sm" />,
          onClick: () => onDeleteTable(table.id),
        },
      ];
    }

    if (isMergedChild) {
      return [
        {
          id: 'unmerge',
          label: `Unlink from ${table.merged_into_table_code ?? 'Parent'}`,
          icon: <Icon icon={Link2} size="sm" />,
          onClick: () => onUnmerge(table.id),
        },
      ];
    }

    if (statusKey === 'vacant') {
      return [
        {
          id: 'seat',
          label: 'Seat Walk-in Party',
          icon: <Icon icon={UserPlus} size="sm" />,
          onClick: () => onSeat(table),
        },
      ];
    }

    const items: DropdownMenuOption[] = [];
    if (table.active_order_id) {
      items.push({
        id: 'open-order',
        label: 'Open in POS Order Punch',
        icon: <Icon icon={UtensilsCrossed} size="sm" />,
        onClick: () => onOpenOrder(table.active_order_id!),
      });
      items.push({
        id: 'open-billing',
        label: 'Bill & Settle Order',
        icon: <Icon icon={Receipt} size="sm" />,
        onClick: () => onOpenBilling(table.active_order_id!),
      });
    }

    items.push({
      id: 'edit-party',
      label: 'Edit Party / Guest',
      icon: <Icon icon={Users} size="sm" />,
      onClick: () => onEditParty(table),
    });

    if (
      statusKey !== 'billed' &&
      table.active_order_id &&
      table.running_total_minor > 0 &&
      hasPermission(session, 'pos.settle')
    ) {
      items.push({
        id: 'generate-bill',
        label: 'Quick Generate Bill',
        icon: <Icon icon={FileText} size="sm" />,
        onClick: () => onGenerateBill(table),
      });
    }

    if (
      onSettleTable &&
      table.active_order_id &&
      (statusKey === 'billed' || table.running_total_minor > 0) &&
      hasPermission(session, 'pos.settle')
    ) {
      items.push({
        id: 'settle-table',
        label: 'Settle & Vacate',
        icon: <Icon icon={CreditCard} size="sm" />,
        onClick: () => onSettleTable(table),
      });
    }

    if (statusKey === 'in_kitchen') {
      items.push({
        id: 'mark-served',
        label: 'Mark Served',
        icon: <Icon icon={CheckCircle2} size="sm" />,
        onClick: () => onMarkServed(table.id),
      });
    }

    if (hasVacantTables) {
      items.push({
        id: 'transfer',
        label: 'Transfer Table',
        icon: <Icon icon={ArrowRightLeft} size="sm" />,
        onClick: () => onTransfer(table),
      });
      items.push({
        id: 'merge',
        label: 'Merge Vacant Tables',
        icon: <Icon icon={Link2} size="sm" />,
        onClick: () => onMerge(table),
      });
    }

    if (statusKey === 'billed' && hasPermission(session, 'pos.reopen')) {
      items.push({
        id: 'reopen',
        label: 'Reopen Billed Table',
        icon: <Icon icon={UtensilsCrossed} size="sm" />,
        onClick: () => onReopen(table),
      });
    }

    items.push({ type: 'divider' });
    items.push({
      id: 'vacate',
      label: 'Vacate Table',
      variant: 'destructive',
      icon: <Icon icon={LogOut} size="sm" />,
      onClick: () => onVacate(table),
    });

    return items;
  }, [
    hasVacantTables,
    isEditMode,
    isMergedChild,
    onDeleteTable,
    onEditParty,
    onEditTable,
    onGenerateBill,
    onMarkServed,
    onMerge,
    onOpenBilling,
    onOpenOrder,
    onReopen,
    onSeat,
    onSettleTable,
    onTransfer,
    onUnmerge,
    onVacate,
    session,
    statusKey,
    table,
  ]);

  const contextMenuItems = useMemo<ContextMenuOption[]>(
    () =>
      moreMenuItems.map((item) =>
        'type' in item && item.type === 'divider'
          ? { type: 'divider' }
          : (item as ContextMenuOption)
      ),
    [moreMenuItems]
  );

  const handlePrimaryClick = () => {
    if (isEditMode) {
      onEditTable(table);
      return;
    }
    if (isMergedChild) {
      onUnmerge(table.id);
      return;
    }
    if (statusKey === 'vacant') {
      if (hasPermission(session, 'pos.order')) onSeat(table);
      return;
    }
    if (table.active_order_id) {
      if (statusKey === 'billed') {
        onOpenBilling(table.active_order_id);
      } else {
        onOpenOrder(table.active_order_id);
      }
    }
  };

  const cardStyle = {
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'space-between',
    minHeight: '94px',
    height: '94px',
    cursor: isEditMode ? 'default' : 'pointer',
    backgroundColor: config.bgTone,
    border: `1.5px solid ${config.borderTone}`,
    borderRadius: '10px',
    transition: 'transform 0.12s ease, box-shadow 0.12s ease',
    userSelect: 'none',
  } as const;

  const cardInner = (
    <>
      <HStack justify="between" vAlign="start" width="100%">
        <VStack gap={0.5}>
          <Heading level={3} weight="bold" style={{ lineHeight: 1.15 }}>
            {table.table_code}
          </Heading>
          <Text
            type="supporting"
            size="xsm"
            weight="semibold"
            style={{
              color: config.textColor,
              marginTop: '2px',
              letterSpacing: '0.01em',
            }}
          >
            {statusSubtitle}
          </Text>
        </VStack>

        <HStack
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <MoreMenu
            items={moreMenuItems}
            label={`Table ${table.table_code} actions`}
            size="sm"
            variant="ghost"
            placement="below"
            alignment="end"
          />
        </HStack>
      </HStack>

      <HStack justify="between" vAlign="center" width="100%">
        {statusKey === 'vacant' ? (
          <>
            <Text type="supporting" color="secondary" size="xsm">
              {table.capacity} seats
            </Text>
            <Text type="supporting" color="secondary" size="xsm" weight="medium">
              {isMergedChild ? 'Tap to unlink' : 'Tap to seat'}
            </Text>
          </>
        ) : statusKey === 'billed' ? (
          <>
            <Text
              type="supporting"
              size="xsm"
              weight="semibold"
              style={{ color: config.textColor }}
            >
              Awaiting payment
            </Text>
            <Text
              type="body"
              weight="bold"
              size="sm"
              hasTabularNumbers
              style={{ color: config.textColor }}
            >
              {formatMinor(
                table.running_total_minor,
                outlet?.currency_symbol,
                outlet?.minor_unit_decimals
              )}
            </Text>
          </>
        ) : (
          <>
            <Text type="supporting" color="secondary" size="xsm">
              {table.current_pax || table.capacity} pax
              {table.guest_name ? ` · ${table.guest_name}` : ''}
            </Text>
            <Text type="body" weight="bold" size="sm" hasTabularNumbers>
              {formatMinor(
                table.running_total_minor,
                outlet?.currency_symbol,
                outlet?.minor_unit_decimals
              )}
            </Text>
          </>
        )}
      </HStack>
    </>
  );

  const cardElement = (
    <ClickableCard
      label={isEditMode ? `Edit Table ${table.table_code}` : `Table ${table.table_code}`}
      padding={2}
      width="100%"
      elevation="none"
      style={cardStyle}
      onClick={handlePrimaryClick}
    >
      {cardInner}
    </ClickableCard>
  );

  if (contextMenuItems.length === 0) return cardElement;

  return (
    <ContextMenu
      items={contextMenuItems}
      style={{ width: '100%' }}
      label={`Table ${table.table_code} Actions`}
    >
      {cardElement}
    </ContextMenu>
  );
}
