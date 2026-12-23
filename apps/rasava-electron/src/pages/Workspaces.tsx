import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Center } from '@astryxdesign/core/Center';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { ClickableCard } from '@astryxdesign/core/ClickableCard';
import { Divider } from '@astryxdesign/core/Divider';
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
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { Popover } from '@astryxdesign/core/Popover';
import { ResizeHandle, useResizable } from '@astryxdesign/core/Resizable';
import { ScrollableArea } from '@astryxdesign/core/ScrollableArea';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Selector } from '@astryxdesign/core/Selector';
import { paginateData } from '@astryxdesign/core/Table';
import { Switch } from '@astryxdesign/core/Switch';
import { Heading, Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Timestamp } from '@astryxdesign/core/Timestamp';
import { useToast } from '@astryxdesign/core/Toast';
import {
  Ban,
  Check,
  CheckCircle2,
  Flame,
  Hash,
  Minus,
  Pencil,
  Plus,
  Receipt,
  RotateCcw,
  Search,
  ShoppingBag,
  Star,
  StickyNote,
  Trash2,
  UserPlus,
  UtensilsCrossed,
} from 'lucide-react';
import { useDashboardToolbar } from '@/components/dashboard/DashboardToolbarContext';
import { TableCard } from '@/components/tables/TableCard';
import { DietaryIcon } from '@/components/ui/DietaryIcon';
import { FormDialog } from '@/components/ui/FormDialog';
import { LogoLoading } from '@/components/ui/LogoLoading';
import { TablePagination } from '@/components/ui/TablePagination';
import { rasavaApi } from '@/lib/api';
import { formatMinor, hasPermission } from '@/lib/permissions';
import { getChannelLabel, getKotStatusDisplay } from '@/lib/presenters';
import type {
  CartLine,
  KdsTicketView,
  LoginResponse,
  MenuItemDto,
  OrderSummaryView,
  OutletSettingsDto,
  SelectedModifierSnap,
  TableSummary,
} from '@/lib/types';

function invalidateFloorAndOrders(queryClient: ReturnType<typeof useQueryClient>) {
  void queryClient.invalidateQueries({ queryKey: ['tables'] });
  void queryClient.invalidateQueries({ queryKey: ['orders'] });
  void queryClient.invalidateQueries({ queryKey: ['kots'] });
}

// ===========================================================================
// 1. Dining Floor & Tables (Matches Rusty Rasava FloorView + TableCard)
// ===========================================================================

export function TablesWorkspace({
  serverUrl,
  session,
  outlet,
  tables,
  onNavigatePosOrder,
  onNavigateOrderBilling,
}: {
  serverUrl: string;
  session: LoginResponse;
  outlet?: OutletSettingsDto;
  tables: TableSummary[];
  onNavigatePosOrder: (orderId: string) => void;
  onNavigateOrderBilling: (orderId: string) => void;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const canEditFloor = hasPermission(session, 'settings.manage');

  const [isEditMode, setIsEditMode] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);

  // Modals
  const [seatTarget, setSeatTarget] = useState<TableSummary | null>(null);
  const [seatPax, setSeatPax] = useState<number>(2);
  const [seatGuestName, setSeatGuestName] = useState('');
  const [seatGuestPhone, setSeatGuestPhone] = useState('');

  const [transferSource, setTransferSource] = useState<TableSummary | null>(null);
  const [transferTargetId, setTransferTargetId] = useState<string>('');

  const [mergeSource, setMergeSource] = useState<TableSummary | null>(null);
  const [mergeTargets, setMergeTargets] = useState<string[]>([]);

  const [addTableZone, setAddTableZone] = useState<string | null>(null);
  const [newTableCode, setNewTableCode] = useState('');
  const [newTableCap, setNewTableCap] = useState(4);

  const [isAddSectionOpen, setIsAddSectionOpen] = useState(false);
  const [newSectionName, setNewSectionName] = useState('');

  const { data: sections = [] } = useQuery({
    queryKey: ['tables', 'sections', serverUrl],
    queryFn: () => rasavaApi.listFloorSections(serverUrl, session.token),
  });

  useDashboardToolbar({
    label: 'Dining Tables',
    title: 'Dining Tables',
    endContent: (
      <HStack gap={2} vAlign="center">
        <TextInput
          label="Search Tables"
          isLabelHidden
          value={searchQuery}
          onChange={setSearchQuery}
          placeholder="Search table #, section..."
          startIcon={Search}
          hasClear
          size="sm"
          width={220}
          autoComplete="off"
        />
        {canEditFloor && (
          <Button
            label={isEditMode ? 'Done Editing' : 'Edit Floor'}
            variant={isEditMode ? 'primary' : 'secondary'}
            size="sm"
            icon={<Icon icon={isEditMode ? Check : Pencil} size="sm" />}
            onClick={() => setIsEditMode((v) => !v)}
          />
        )}
      </HStack>
    ),
  });

  const vacantTables = useMemo(
    () => tables.filter((t) => t.status === 'VACANT' && !t.merged_into_table_id),
    [tables]
  );

  const groupedSections = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const visible = q
      ? tables.filter(
          (t) =>
            t.table_code.toLowerCase().includes(q) ||
            t.zone_name.toLowerCase().includes(q) ||
            (t.guest_name ?? '').toLowerCase().includes(q)
        )
      : tables;

    const sectionOrder = new Map(sections.map((s, idx) => [s.name.toLowerCase(), idx]));
    const groups = new Map<string, { id: string; name: string; tables: TableSummary[] }>();

    for (const sec of sections) {
      if (!q) {
        groups.set(sec.name.toLowerCase(), { id: sec.id, name: sec.name, tables: [] });
      }
    }

    for (const t of visible) {
      const key = t.zone_name.toLowerCase();
      const existing = groups.get(key);
      if (existing) {
        existing.tables.push(t);
      } else {
        groups.set(key, {
          id: t.section_id || key,
          name: t.zone_name,
          tables: [t],
        });
      }
    }

    return Array.from(groups.values()).sort((a, b) => {
      const ia = sectionOrder.get(a.name.toLowerCase()) ?? 999;
      const ib = sectionOrder.get(b.name.toLowerCase()) ?? 999;
      return ia - ib;
    });
  }, [searchQuery, sections, tables]);

  const seatMutation = useMutation({
    mutationFn: (t: TableSummary) =>
      rasavaApi.seatTable(serverUrl, session.token, t.id, {
        pax: Math.max(1, seatPax),
        guest_name: seatGuestName.trim() || undefined,
        guest_phone: seatGuestPhone.trim() || undefined,
        expected_version: t.version,
      }),
    onSuccess: (res) => {
      invalidateFloorAndOrders(queryClient);
      setSeatTarget(null);
      setSeatGuestName('');
      setSeatGuestPhone('');
      onNavigatePosOrder(res.order_id);
      toast({ body: `Seated party (${res.order_number})` });
    },
    onError: (err) => setActionError(err instanceof Error ? err.message : 'Unable to seat table'),
  });

  const transferMutation = useMutation({
    mutationFn: ({ source, targetId }: { source: TableSummary; targetId: string }) =>
      rasavaApi.transferTable(serverUrl, session.token, source.id, {
        target_table_id: targetId,
        expected_version: source.version,
      }),
    onSuccess: () => {
      invalidateFloorAndOrders(queryClient);
      setTransferSource(null);
      setTransferTargetId('');
      toast({ body: 'Table transferred' });
    },
    onError: (err) => setActionError(err instanceof Error ? err.message : 'Transfer failed'),
  });

  const mergeMutation = useMutation({
    mutationFn: ({ source, ids }: { source: TableSummary; ids: string[] }) =>
      rasavaApi.mergeTables(serverUrl, session.token, source.id, {
        secondary_table_ids: ids,
        expected_version: source.version,
      }),
    onSuccess: () => {
      invalidateFloorAndOrders(queryClient);
      setMergeSource(null);
      setMergeTargets([]);
      toast({ body: 'Tables merged' });
    },
    onError: (err) => setActionError(err instanceof Error ? err.message : 'Merge failed'),
  });

  const tableActionMutation = useMutation({
    mutationFn: async ({
      kind,
      tableId,
      version,
    }: {
      kind: 'serve' | 'vacate' | 'reopen' | 'unmerge' | 'delete';
      tableId: string;
      version?: number;
    }) => {
      if (kind === 'serve') return rasavaApi.markTableServed(serverUrl, session.token, tableId);
      if (kind === 'vacate') return rasavaApi.vacateTable(serverUrl, session.token, tableId);
      if (kind === 'unmerge') return rasavaApi.unmergeTable(serverUrl, session.token, tableId);
      if (kind === 'delete') return rasavaApi.deleteTable(serverUrl, session.token, tableId);
      return rasavaApi.reopenTable(serverUrl, session.token, tableId, { expected_version: version });
    },
    onSuccess: () => {
      invalidateFloorAndOrders(queryClient);
      toast({ body: 'Table updated' });
    },
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Action failed' }),
  });

  const addSectionMutation = useMutation({
    mutationFn: () =>
      rasavaApi.createFloorSection(serverUrl, session.token, {
        name: newSectionName.trim(),
        display_order: sections.length + 1,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['tables'] });
      setIsAddSectionOpen(false);
      setNewSectionName('');
      toast({ body: 'Floor section created' });
    },
    onError: (err) => setActionError(err instanceof Error ? err.message : 'Create section failed'),
  });

  const addTableMutation = useMutation({
    mutationFn: () => {
      const sec = sections.find((s) => s.name === addTableZone);
      return rasavaApi.createTable(serverUrl, session.token, {
        section_id: sec?.id ?? null,
        zone_name: addTableZone || 'Main Dining',
        table_code: newTableCode.trim(),
        capacity: newTableCap,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['tables'] });
      setAddTableZone(null);
      setNewTableCode('');
      toast({ body: 'Table added' });
    },
    onError: (err) => setActionError(err instanceof Error ? err.message : 'Create table failed'),
  });

  const deleteSectionMutation = useMutation({
    mutationFn: (id: string) => rasavaApi.deleteFloorSection(serverUrl, session.token, id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['tables'] });
      toast({ body: 'Section removed' });
    },
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Delete failed' }),
  });

  return (
    <LayoutContent padding={4} isScrollable>
      <VStack gap={4} width="100%">
        {actionError && (
          <Banner
            status="error"
            title="Floor Action Failed"
            description={actionError}
            onDismiss={() => setActionError(null)}
          />
        )}

        {tables.length === 0 && !isEditMode ? (
          <Center axis="both" width="100%" minHeight="40vh">
            <EmptyState
              icon={<Icon icon={UtensilsCrossed} size="lg" />}
              title="No dining tables configured"
              description="Enable Edit Floor to create floor sections and add tables."
              actions={
                canEditFloor ? (
                  <Button
                    label="Add Tables & Sections"
                    variant="primary"
                    size="md"
                    icon={<Icon icon={Pencil} size="sm" />}
                    onClick={() => setIsEditMode(true)}
                  />
                ) : undefined
              }
            />
          </Center>
        ) : (
          <VStack gap={5} width="100%">
            {groupedSections.map((group) => (
              <VStack key={group.id} gap={3} width="100%">
                <HStack gap={2} vAlign="center" justify="between" width="100%">
                  <HStack gap={1.5} vAlign="center">
                    <Heading level={4} weight="semibold">
                      {group.name}
                    </Heading>
                    <Text type="supporting" color="secondary" size="sm">
                      ({group.tables.length} {group.tables.length === 1 ? 'table' : 'tables'})
                    </Text>
                  </HStack>
                  {isEditMode && group.tables.length === 0 && (
                    <Button
                      label="Remove Section"
                      variant="ghost"
                      size="sm"
                      icon={<Icon icon={Trash2} size="sm" />}
                      onClick={() => deleteSectionMutation.mutate(group.id)}
                    />
                  )}
                </HStack>

                <Grid columns={{ minWidth: 165, repeat: 'fill' }} gap={3} width="100%">
                  {group.tables.map((table) => (
                    <TableCard
                      key={table.id}
                      table={table}
                      session={session}
                      outlet={outlet}
                      isEditMode={isEditMode}
                      hasVacantTables={vacantTables.length > 0}
                      onSeat={(t) => {
                        setActionError(null);
                        setSeatTarget(t);
                        setSeatPax(Math.min(2, t.capacity));
                        setSeatGuestName('');
                        setSeatGuestPhone('');
                      }}
                      onOpenOrder={onNavigatePosOrder}
                      onOpenBilling={onNavigateOrderBilling}
                      onTransfer={(t) => {
                        setTransferSource(t);
                        setTransferTargetId(vacantTables[0]?.id ?? '');
                      }}
                      onMerge={(t) => {
                        setMergeSource(t);
                        setMergeTargets([]);
                      }}
                      onUnmerge={(id) => tableActionMutation.mutate({ kind: 'unmerge', tableId: id })}
                      onMarkServed={(id) => tableActionMutation.mutate({ kind: 'serve', tableId: id })}
                      onReopen={(t) =>
                        tableActionMutation.mutate({
                          kind: 'reopen',
                          tableId: t.id,
                          version: t.version,
                        })
                      }
                      onVacate={(id) => tableActionMutation.mutate({ kind: 'vacate', tableId: id })}
                      onDeleteTable={(id) => tableActionMutation.mutate({ kind: 'delete', tableId: id })}
                    />
                  ))}

                  {isEditMode && (
                    <ClickableCard
                      label={`Add Table to ${group.name}`}
                      padding={2}
                      width="100%"
                      elevation="none"
                      variant="transparent"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        minHeight: '94px',
                        height: '94px',
                        border: '2px dotted var(--color-border)',
                        borderRadius: 'var(--radius-md)',
                      }}
                      onClick={() => {
                        setAddTableZone(group.name);
                        setNewTableCode('');
                        setNewTableCap(4);
                      }}
                    >
                      <HStack gap={1.5} vAlign="center" justify="center">
                        <Icon icon={Plus} size="sm" color="secondary" />
                        <Text type="body" weight="semibold" color="secondary" size="sm">
                          Add Table
                        </Text>
                      </HStack>
                    </ClickableCard>
                  )}
                </Grid>
              </VStack>
            ))}

            {isEditMode && (
              <ClickableCard
                label="Add Floor Section"
                padding={3}
                width="100%"
                elevation="none"
                variant="transparent"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  minHeight: '72px',
                  border: '2px dotted var(--color-border)',
                  borderRadius: 'var(--radius-md)',
                }}
                onClick={() => setIsAddSectionOpen(true)}
              >
                <HStack gap={2} vAlign="center" justify="center">
                  <Icon icon={Plus} size="sm" color="secondary" />
                  <Text type="body" weight="semibold" color="secondary" size="base">
                    Add Floor Section
                  </Text>
                </HStack>
              </ClickableCard>
            )}
          </VStack>
        )}
      </VStack>

      <FormDialog
        isOpen={Boolean(seatTarget)}
        onClose={() => setSeatTarget(null)}
        title={`Seat Table ${seatTarget?.table_code ?? ''}`}
        subtitle={`Capacity ${seatTarget?.capacity ?? 0} seats · ${seatTarget?.zone_name ?? ''}`}
        submitLabel="Seat & Start Order"
        isSubmitting={seatMutation.isPending}
        onSubmit={() => seatTarget && seatMutation.mutate(seatTarget)}
      >
        <NumberInput
          label="Party Size (Pax)"
          value={seatPax}
          min={1}
          max={50}
          onChange={(v) => setSeatPax(v ?? 1)}
          width="100%"
        />
        <TextInput
          label="Guest Name"
          placeholder="Optional"
          value={seatGuestName}
          onChange={setSeatGuestName}
          width="100%"
        />
        <TextInput
          label="Guest Phone"
          placeholder="Optional"
          value={seatGuestPhone}
          onChange={setSeatGuestPhone}
          width="100%"
        />
      </FormDialog>

      <FormDialog
        isOpen={Boolean(transferSource)}
        onClose={() => setTransferSource(null)}
        title={`Transfer Table ${transferSource?.table_code ?? ''}`}
        subtitle="Move active order and KOTs to a vacant table."
        submitLabel="Transfer"
        isSubmitDisabled={!transferTargetId}
        isSubmitting={transferMutation.isPending}
        onSubmit={() =>
          transferSource &&
          transferMutation.mutate({ source: transferSource, targetId: transferTargetId })
        }
      >
        <Selector
          label="Target Vacant Table"
          options={vacantTables.map((vt) => ({
            value: vt.id,
            label: `${vt.table_code} (${vt.zone_name}, ${vt.capacity} seats)`,
          }))}
          value={transferTargetId}
          onChange={setTransferTargetId}
          width="100%"
        />
      </FormDialog>

      <FormDialog
        isOpen={Boolean(mergeSource)}
        onClose={() => setMergeSource(null)}
        title={`Merge Into ${mergeSource?.table_code ?? ''}`}
        subtitle="Select vacant secondary tables to join."
        submitLabel="Merge Selected"
        isSubmitDisabled={mergeTargets.length === 0}
        isSubmitting={mergeMutation.isPending}
        onSubmit={() =>
          mergeSource && mergeMutation.mutate({ source: mergeSource, ids: mergeTargets })
        }
      >
        <VStack gap={2} width="100%">
          {vacantTables.map((vt) => (
            <CheckboxInput
              key={vt.id}
              label={`${vt.table_code} (${vt.zone_name}, ${vt.capacity} seats)`}
              value={mergeTargets.includes(vt.id)}
              onChange={(checked) =>
                setMergeTargets((prev) =>
                  checked ? [...prev, vt.id] : prev.filter((id) => id !== vt.id)
                )
              }
            />
          ))}
        </VStack>
      </FormDialog>

      <FormDialog
        isOpen={isAddSectionOpen}
        onClose={() => setIsAddSectionOpen(false)}
        title="New Floor Section"
        submitLabel="Add Section"
        isSubmitDisabled={!newSectionName.trim()}
        isSubmitting={addSectionMutation.isPending}
        onSubmit={() => addSectionMutation.mutate()}
      >
        <TextInput
          label="Section Name"
          placeholder="Rooftop / Courtyard"
          value={newSectionName}
          onChange={setNewSectionName}
          width="100%"
        />
      </FormDialog>

      <FormDialog
        isOpen={Boolean(addTableZone)}
        onClose={() => setAddTableZone(null)}
        title={`Add Table to ${addTableZone ?? ''}`}
        submitLabel="Create Table"
        isSubmitDisabled={!newTableCode.trim()}
        isSubmitting={addTableMutation.isPending}
        onSubmit={() => addTableMutation.mutate()}
      >
        <TextInput
          label="Table Code"
          placeholder="T12"
          value={newTableCode}
          onChange={setNewTableCode}
          width="100%"
        />
        <NumberInput
          label="Seating Capacity"
          value={newTableCap}
          min={1}
          max={30}
          onChange={(v) => setNewTableCap(v ?? 4)}
          width="100%"
        />
      </FormDialog>
    </LayoutContent>
  );
}

// ===========================================================================
// 2. 3-Pane Order Punch View (Matches Rusty Rasava OrderPunchView)
// ===========================================================================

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
}) {
  const formattedPrice = formatMinor(
    resolvedPriceMinor,
    outlet?.currency_symbol,
    outlet?.minor_unit_decimals
  );

  const menuOptions: DropdownMenuOption[] = [
    {
      id: 'fav',
      label: isFavorite ? 'Remove from Favourites' : 'Mark as Favourite',
      icon: <Icon icon={Star} size="sm" color={isFavorite ? 'accent' : 'secondary'} />,
      onClick: () => onToggleFavorite(item.id),
    },
    {
      id: 'stock',
      label: item.is_available ? 'Mark Out of Stock (86)' : 'Mark In Stock',
      icon: <Icon icon={item.is_available ? Ban : CheckCircle2} size="sm" />,
      onClick: () => onToggleStock(item),
    },
  ];

  return (
    <ClickableCard
      label={`${item.name} — ${formattedPrice}`}
      padding={2}
      variant={item.is_available ? 'default' : 'muted'}
      elevation="none"
      isDisabled={!item.is_available}
      onClick={() => onSelectCard(item)}
    >
      <VStack gap={1.5} width="100%" height="100%" justify="between">
        <VStack gap={0.5} width="100%">
          <HStack justify="between" vAlign="center" width="100%" gap={1}>
            <HStack gap={1.5} vAlign="center">
              <DietaryIcon type={item.dietary_type} size={14} />
              {item.short_code && (
                <Text type="supporting" size="xsm" color="secondary" weight="semibold" hasTabularNumbers>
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
              <MoreMenu items={menuOptions} label={`${item.name} options`} size="sm" variant="ghost" />
            </HStack>
          </HStack>

          <Text type="body" weight="semibold" size="sm" maxLines={2}>
            {item.name}
          </Text>
        </VStack>

        <HStack justify="between" vAlign="center" width="100%" gap={1.5}>
          <Text type="body" weight="bold" size="sm" hasTabularNumbers>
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
                borderRadius: 'var(--radius-sm)',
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
  onNavigateOrderBilling,
}: {
  serverUrl: string;
  session: LoginResponse;
  outlet?: OutletSettingsDto;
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
  onNavigateOrderBilling: (orderId: string) => void;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [selectedCategory, setSelectedCategory] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [shortCodeQuery, setShortCodeQuery] = useState('');
  const [shortCodeError, setShortCodeError] = useState<string | null>(null);
  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(() => {
    try {
      const raw = window.localStorage.getItem('rasava:pos-favorites');
      const arr = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(arr) ? new Set(arr.map(String)) : new Set();
    } catch {
      return new Set();
    }
  });

  // New counter order modal
  const [isNewOrderOpen, setIsNewOrderOpen] = useState(false);
  const [newChannel, setNewChannel] = useState('TAKEAWAY');
  const [newGuestName, setNewGuestName] = useState('');
  const [newGuestPhone, setNewGuestPhone] = useState('');
  const [newAddress, setNewAddress] = useState('');

  // Modifier picker dialog
  const [modTargetItem, setModTargetItem] = useState<MenuItemDto | null>(null);
  const [modSelections, setModSelections] = useState<Record<string, string[]>>({});
  const [modNote, setModNote] = useState('');

  const categoriesResizable = useResizable({ defaultSize: 196, minSize: 150, maxSize: 260 });
  const billingResizable = useResizable({ defaultSize: 400, minSize: 320, maxSize: 520 });

  const activeOrders = useMemo(
    () => orders.filter((o) => !['CLOSED', 'CANCELLED'].includes(o.status)),
    [orders]
  );

  const effectiveOrderId = selectedOrderId ?? activeOrders[0]?.id ?? null;
  const cartKey = effectiveOrderId ?? '__draft__';
  const cart = stagedCarts[cartKey] ?? [];
  const kotNote = stagedNotes[cartKey] ?? '';
  const setCart = (updater: CartLine[] | ((prev: CartLine[]) => CartLine[])) => {
    onChangeStagedCart(cartKey, updater);
  };
  const setKotNote = (note: string) => {
    onChangeStagedNote(cartKey, note);
  };

  useEffect(() => {
    if (!pendingNewOrderRequest) return;
    setNewChannel(pendingNewOrderRequest.channel);
    setIsNewOrderOpen(true);
    onConsumeNewOrderRequest();
  }, [onConsumeNewOrderRequest, pendingNewOrderRequest]);

  const selectedOrder = useMemo(
    () => orders.find((o) => o.id === effectiveOrderId) ?? null,
    [effectiveOrderId, orders]
  );

  const { data: orderDetail } = useQuery({
    queryKey: ['orders', 'detail', serverUrl, effectiveOrderId],
    queryFn: () => rasavaApi.getOrderDetail(serverUrl, session.token, effectiveOrderId!),
    enabled: Boolean(effectiveOrderId),
  });

  const nonTableChannels = useMemo(
    () => (outlet?.channels ?? []).filter((c) => c.is_active && !c.requires_table),
    [outlet?.channels]
  );

  const catalogCategories = useMemo(() => {
    const names = Array.from(new Set(menu.map((m) => m.category_name)));
    return [
      { id: 'favorites', name: 'Favorites' },
      { id: 'all', name: 'All Dishes' },
      ...names.map((name) => ({ id: name, name })),
    ];
  }, [menu]);

  useDashboardToolbar({
    label: 'Order Punch',
    title: selectedOrder
      ? `${selectedOrder.table_code ? `Table ${selectedOrder.table_code}` : getChannelLabel(selectedOrder.channel)} · ${selectedOrder.order_number}`
      : 'Order Punch',
    endContent: (
      <HStack gap={2} vAlign="center">
        <Selector
          label="Active Order"
          isLabelHidden
          placeholder="Select open order..."
          size="sm"
          width={240}
          options={activeOrders.map((o) => ({
            value: o.id,
            label: `${o.order_number} · ${o.table_code ? `T-${o.table_code}` : getChannelLabel(o.channel)}`,
          }))}
          value={effectiveOrderId ?? undefined}
          onChange={(val) => onSelectOrderId(val)}
        />
        <Button
          label="New Counter Order"
          variant="secondary"
          size="sm"
          icon={<Icon icon={Plus} size="sm" />}
          onClick={() => {
            setNewChannel(nonTableChannels[0]?.code ?? 'TAKEAWAY');
            setIsNewOrderOpen(true);
          }}
        />
      </HStack>
    ),
  });

  const createOrderMutation = useMutation({
    mutationFn: () =>
      rasavaApi.createOrder(serverUrl, session.token, {
        channel: newChannel,
        created_via: 'POS_ELECTRON',
        guest_name: newGuestName.trim() || null,
        guest_phone: newGuestPhone.trim() || null,
        delivery_address: newAddress.trim() || null,
      }),
    onSuccess: (created) => {
      invalidateFloorAndOrders(queryClient);
      if (!effectiveOrderId) {
        onMigrateDraftCart(created.id);
      }
      onSelectOrderId(created.id);
      setIsNewOrderOpen(false);
      setNewGuestName('');
      setNewGuestPhone('');
      setNewAddress('');
      toast({ body: `Started ${created.order_number}` });
    },
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Unable to create order' }),
  });

  const fireMutation = useMutation({
    mutationFn: async () => {
      if (!effectiveOrderId) {
        throw new Error('Select a table/order or create a New Counter Order first.');
      }
      return rasavaApi.fireKot(
        serverUrl,
        session.token,
        effectiveOrderId,
        {
          note: kotNote.trim() || undefined,
          cart_items: cart.map((c) => ({
            menu_item_id: c.item.id,
            qty_thousandths: c.qty * 1000,
            note: c.note.trim() || undefined,
            selected_modifiers: c.selected_modifiers,
          })),
        },
        crypto.randomUUID()
      );
    },
    onSuccess: () => {
      setCart([]);
      setKotNote('');
      invalidateFloorAndOrders(queryClient);
      void queryClient.invalidateQueries({ queryKey: ['orders', 'detail'] });
      toast({ body: 'Local terminal cart fired to kitchen!' });
    },
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Failed to fire KOT' }),
  });

  const toggleStockMutation = useMutation({
    mutationFn: (item: MenuItemDto) =>
      rasavaApi.toggleMenuAvailability(serverUrl, session.token, item.id, !item.is_available),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['menu'] }),
  });

  const resolveItemPrice = (item: MenuItemDto) => {
    if (selectedOrder?.channel && item.channel_prices) {
      const ov = item.channel_prices.find((cp) => cp.channel_code === selectedOrder.channel);
      if (ov) return ov.price_minor;
    }
    return item.base_price_minor;
  };

  const addToCartDirect = (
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
  };

  const handleSelectCard = (item: MenuItemDto) => {
    const groups = item.modifiers ?? [];
    if (groups.length > 0) {
      const defaults: Record<string, string[]> = {};
      for (const g of groups) {
        defaults[g.id] = g.options.filter((o) => o.is_default).map((o) => o.id);
      }
      setModSelections(defaults);
      setModNote('');
      setModTargetItem(item);
      return;
    }
    addToCartDirect(item);
  };

  const handleShortCodeEnter = () => {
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
    addToCartDirect(match, [], '', parsed.qty);
    setShortCodeQuery('');
    setShortCodeError(null);
  };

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

  const firedItems = useMemo(
    () => (orderDetail?.items ?? []).filter((it) => it.kot_status !== 'VOIDED'),
    [orderDetail?.items]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <>
      <Layout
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
                          isSelected ? { backgroundColor: 'var(--color-neutral)' } : undefined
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
                  <HStack gap={2} vAlign="center" width="100%" wrap="wrap">
                    <StackItem size="fill" style={{ flex: 3 }}>
                      <TextInput
                        ref={searchInputRef}
                        label="Search Menu"
                        isLabelHidden
                        type="search"
                        placeholder="Search dish or code... (F2)"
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
                        status={
                          shortCodeError
                            ? { type: 'error', message: shortCodeError }
                            : undefined
                        }
                        statusVariant="tooltip"
                        size="sm"
                        startIcon={Hash}
                        width="100%"
                        hasClear
                        autoComplete="off"
                      />
                    </StackItem>
                  </HStack>
                </LayoutHeader>
              }
              content={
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
                      columns={{ minWidth: 168, repeat: 'fill' }}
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
                        />
                      ))}
                    </Grid>
                  )}
                </LayoutContent>
              }
            />
          </LayoutContent>
        }
        end={
          <>
            <ResizeHandle resizable={billingResizable} isReversed hasDivider>
              {null}
            </ResizeHandle>
            <LayoutPanel
              resizable={{ ...billingResizable.props }}
              hasDivider={false}
              padding={0}
              isScrollable={false}
              label="Local Cart and Order Summary"
            >
              <Layout
                height="fill"
                header={
                  <LayoutHeader padding={3} hasDivider>
                    <HStack justify="between" vAlign="center" width="100%">
                      <VStack gap={0}>
                        <Text type="body" weight="bold" size="base">
                          {selectedOrder
                            ? selectedOrder.table_code
                              ? `Table ${selectedOrder.table_code}`
                              : getChannelLabel(selectedOrder.channel)
                            : 'Local Terminal Cart'}
                        </Text>
                        <Text type="supporting" color="secondary" size="xsm">
                          {selectedOrder ? selectedOrder.order_number : 'Link or create order'}
                        </Text>
                      </VStack>

                      <Popover
                        placement="below"
                        content={
                          <VStack gap={2} padding={3} width={260}>
                            <TextInput
                              label="Kitchen KOT Note"
                              placeholder="Less spicy, Jain prep..."
                              value={kotNote}
                              onChange={setKotNote}
                              width="100%"
                            />
                          </VStack>
                        }
                      >
                        <IconButton
                          icon={<Icon icon={StickyNote} size="sm" />}
                          label="KOT Preparation Note"
                          variant="ghost"
                          size="sm"
                        />
                      </Popover>
                    </HStack>
                  </LayoutHeader>
                }
                content={
                  <LayoutContent padding={0} isScrollable>
                    {cart.length === 0 && firedItems.length === 0 ? (
                      <Center axis="both" width="100%" minHeight={220} padding={4}>
                        <EmptyState
                          icon={<Icon icon={ShoppingBag} size="md" />}
                          title="Order is empty"
                          description="Select dishes from the menu or enter 2*101 short codes."
                          isCompact
                        />
                      </Center>
                    ) : (
                      <VStack gap={0} width="100%">
                        {cart.length > 0 && (
                          <VStack gap={0} width="100%">
                            <HStack
                              justify="between"
                              vAlign="center"
                              width="100%"
                              paddingInline={3}
                              paddingBlock={2}
                              style={{ backgroundColor: 'var(--color-background-muted)' }}
                            >
                              <Text type="label" size="xsm" color="secondary" weight="semibold">
                                NEW ITEMS ({cart.reduce((a, c) => a + c.qty, 0)})
                              </Text>
                              <Button
                                label="Clear"
                                variant="ghost"
                                size="sm"
                                onClick={() => setCart([])}
                              />
                            </HStack>
                            <List density="compact" edge="padded" hasDividers>
                              {cart.map((entry) => {
                                const unitTotal =
                                  resolveItemPrice(entry.item) +
                                  entry.selected_modifiers.reduce(
                                    (a, m) => a + m.price_delta_minor,
                                    0
                                  );
                                return (
                                  <ListItem
                                    key={entry.key}
                                    itemKey={entry.key}
                                    label={
                                      <HStack gap={1.5} vAlign="start" width="100%">
                                        <DietaryIcon type={entry.item.dietary_type} size={14} />
                                        <StackItem size="fill">
                                          <VStack gap={0} width="100%">
                                            <Text type="body" weight="medium" size="sm" maxLines={2}>
                                              {entry.item.name}
                                            </Text>
                                            {entry.selected_modifiers.length > 0 && (
                                              <Text type="supporting" color="secondary" size="xsm">
                                                {entry.selected_modifiers
                                                  .map((m) => m.option_name)
                                                  .join(', ')}
                                              </Text>
                                            )}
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
                                            borderRadius: 'var(--radius-sm)',
                                            border: '1px solid var(--color-border)',
                                          }}
                                        >
                                          <IconButton
                                            icon={<Icon icon={Minus} size="xsm" />}
                                            label="Decrease"
                                            variant="ghost"
                                            size="sm"
                                            onClick={() =>
                                              setCart((prev) =>
                                                prev
                                                  .map((p) =>
                                                    p.key === entry.key
                                                      ? { ...p, qty: p.qty - 1 }
                                                      : p
                                                  )
                                                  .filter((p) => p.qty > 0)
                                              )
                                            }
                                          />
                                          <HStack width={18} justify="center" vAlign="center">
                                            <Text type="body" size="xsm" weight="semibold" hasTabularNumbers>
                                              {entry.qty}
                                            </Text>
                                          </HStack>
                                          <IconButton
                                            icon={<Icon icon={Plus} size="xsm" />}
                                            label="Increase"
                                            variant="ghost"
                                            size="sm"
                                            onClick={() =>
                                              setCart((prev) =>
                                                prev.map((p) =>
                                                  p.key === entry.key
                                                    ? { ...p, qty: p.qty + 1 }
                                                    : p
                                                )
                                              )
                                            }
                                          />
                                        </HStack>
                                        <Text type="body" weight="semibold" size="sm" hasTabularNumbers>
                                          {formatMinor(
                                            unitTotal * entry.qty,
                                            outlet?.currency_symbol,
                                            outlet?.minor_unit_decimals
                                          )}
                                        </Text>
                                      </HStack>
                                    }
                                  />
                                );
                              })}
                            </List>
                          </VStack>
                        )}

                        {firedItems.length > 0 && (
                          <VStack gap={0} width="100%">
                            <HStack
                              justify="between"
                              vAlign="center"
                              width="100%"
                              paddingInline={3}
                              paddingBlock={2}
                              style={{ backgroundColor: 'var(--color-background-muted)' }}
                            >
                              <Text type="label" size="xsm" color="secondary" weight="semibold">
                                FIRED TO KITCHEN ({firedItems.reduce((a, i) => a + i.qty_thousandths / 1000, 0)})
                              </Text>
                            </HStack>
                            <List density="compact" edge="padded" hasDividers>
                              {firedItems.map((fi) => (
                                <ListItem
                                  key={fi.id}
                                  itemKey={fi.id}
                                  label={
                                    <VStack gap={0}>
                                      <Text type="body" weight="medium" size="sm">
                                        {fi.qty_thousandths / 1000}x {fi.name}
                                      </Text>
                                      <Text type="supporting" color="secondary" size="xsm">
                                        {fi.kot_status} · {fi.kitchen_station}
                                      </Text>
                                    </VStack>
                                  }
                                  endContent={
                                    <Text type="body" weight="semibold" size="sm" hasTabularNumbers>
                                      {formatMinor(
                                        fi.unit_price_minor * (fi.qty_thousandths / 1000),
                                        outlet?.currency_symbol,
                                        outlet?.minor_unit_decimals
                                      )}
                                    </Text>
                                  }
                                />
                              ))}
                            </List>
                          </VStack>
                        )}
                      </VStack>
                    )}
                  </LayoutContent>
                }
                footer={
                  <LayoutFooter padding={3} hasDivider>
                    <VStack gap={3} width="100%">
                      {cart.length > 0 && (
                        <HStack justify="between" width="100%">
                          <Text type="body" size="sm" color="secondary">
                            New Cart Subtotal
                          </Text>
                          <Text type="body" weight="bold" size="sm" hasTabularNumbers>
                            {formatMinor(
                              stagedTotalMinor,
                              outlet?.currency_symbol,
                              outlet?.minor_unit_decimals
                            )}
                          </Text>
                        </HStack>
                      )}
                      {orderDetail && (
                        <HStack justify="between" width="100%">
                          <Text type="body" weight="bold">
                            Fired Total (incl. tax)
                          </Text>
                          <Text type="body" weight="bold" hasTabularNumbers>
                            {formatMinor(
                              orderDetail.preview_total_minor,
                              outlet?.currency_symbol,
                              outlet?.minor_unit_decimals
                            )}
                          </Text>
                        </HStack>
                      )}
                      <HStack gap={2} width="100%">
                        <Button
                          label="Fire KOT"
                          variant="primary"
                          size="lg"
                          width="100%"
                          icon={<Icon icon={Flame} size="sm" />}
                          isDisabled={!effectiveOrderId || cart.length === 0}
                          isLoading={fireMutation.isPending}
                          onClick={() => fireMutation.mutate()}
                        />
                        {effectiveOrderId && (
                          <Button
                            label="Bill & Settle"
                            variant="secondary"
                            size="lg"
                            icon={<Icon icon={Receipt} size="sm" />}
                            onClick={() => onNavigateOrderBilling(effectiveOrderId)}
                          />
                        )}
                      </HStack>
                    </VStack>
                  </LayoutFooter>
                }
              />
            </LayoutPanel>
          </>
        }
      />

      <FormDialog
        isOpen={isNewOrderOpen}
        onClose={() => setIsNewOrderOpen(false)}
        title="New Counter / Delivery Order"
        subtitle="Creates a non-table order on the local server."
        submitLabel="Create Order"
        isSubmitting={createOrderMutation.isPending}
        onSubmit={() => createOrderMutation.mutate()}
      >
        <Selector
          label="Order Channel"
          options={
            nonTableChannels.length > 0
              ? nonTableChannels.map((c) => ({ value: c.code, label: c.label }))
              : [
                  { value: 'TAKEAWAY', label: 'Takeaway' },
                  { value: 'DELIVERY', label: 'Delivery' },
                ]
          }
          value={newChannel}
          onChange={setNewChannel}
          width="100%"
        />
        <TextInput label="Guest Name" value={newGuestName} onChange={setNewGuestName} width="100%" />
        <TextInput label="Guest Phone" value={newGuestPhone} onChange={setNewGuestPhone} width="100%" />
        <TextInput label="Delivery Address" value={newAddress} onChange={setNewAddress} width="100%" />
      </FormDialog>

      <FormDialog
        isOpen={Boolean(modTargetItem)}
        onClose={() => setModTargetItem(null)}
        title={modTargetItem?.name ?? 'Customize Item'}
        subtitle="Select variants and add-ons."
        submitLabel="Add to Cart"
        onSubmit={() => {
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
          addToCartDirect(modTargetItem, snaps, modNote.trim());
          setModTargetItem(null);
        }}
      >
        {(modTargetItem?.modifiers ?? []).map((g) => (
          <VStack key={g.id} gap={1.5} width="100%">
            <Text type="body" size="sm" weight="semibold">
              {g.name} ({g.selection_type})
            </Text>
            {g.options.map((opt) => {
              const checked = (modSelections[g.id] ?? []).includes(opt.id);
              return (
                <CheckboxInput
                  key={opt.id}
                  label={`${opt.name}${opt.price_delta_minor !== 0 ? ` (+${formatMinor(opt.price_delta_minor, outlet?.currency_symbol, outlet?.minor_unit_decimals)})` : ''}`}
                  value={checked}
                  onChange={(isChecked) => {
                    setModSelections((prev) => {
                      const cur = prev[g.id] ?? [];
                      if (g.selection_type === 'SINGLE') {
                        return { ...prev, [g.id]: isChecked ? [opt.id] : [] };
                      }
                      return {
                        ...prev,
                        [g.id]: isChecked ? [...cur, opt.id] : cur.filter((x) => x !== opt.id),
                      };
                    });
                  }}
                />
              );
            })}
          </VStack>
        ))}
        <TextInput
          label="Item Preparation Note"
          value={modNote}
          onChange={setModNote}
          width="100%"
        />
      </FormDialog>
    </>
  );
}

// ===========================================================================
// 3. Kitchen Display System (Matches Rusty Rasava kots.tsx, no Held tab)
// ===========================================================================

export function KdsWorkspace({
  serverUrl,
  session,
  outlet,
  kots,
}: {
  serverUrl: string;
  session: LoginResponse;
  outlet?: OutletSettingsDto;
  kots: KdsTicketView[];
}) {
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<'ACTIVE' | 'SERVED' | 'ALL'>('ACTIVE');
  const [stationFilter, setStationFilter] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(12);
  const [keepAwake, setKeepAwake] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const notifiedOverdueRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const bridge = window.rasavaElectron;
    if (!bridge) return;
    void bridge.getWindowState().then((st) => setKeepAwake(st.keepAwake));
    return bridge.onWindowStateChanged((st) => setKeepAwake(st.keepAwake));
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const warnMin = outlet?.kds_warning_min ?? 15;
  const overdueMin = outlet?.kds_overdue_min ?? 25;

  useEffect(() => {
    const bridge = window.rasavaElectron;
    if (!bridge) return;
    for (const k of kots) {
      if (k.kds_status !== 'PENDING') continue;
      const elapsed = Math.floor((nowMs - new Date(k.fired_at).getTime()) / 60_000);
      if (elapsed >= overdueMin && !notifiedOverdueRef.current.has(k.kot_id)) {
        notifiedOverdueRef.current.add(k.kot_id);
        void bridge.notify({
          title: `Overdue KOT #${k.kot_number} (${elapsed}m)`,
          body: `${k.table_code ? `Table ${k.table_code}` : 'Counter'} · ${k.station} requires attention.`,
        });
      }
    }
  }, [kots, nowMs, overdueMin]);

  useDashboardToolbar({
    label: 'Kitchen Order Tickets',
    title: 'Kitchen Order Tickets',
    endContent: (
      <TextInput
        label="Search KOTs"
        isLabelHidden
        placeholder="Search KOT #, Table, Dish..."
        value={searchQuery}
        onChange={(v) => {
          setSearchQuery(v);
          setPage(1);
        }}
        startIcon={Search}
        hasClear
        size="sm"
        width={240}
        autoComplete="off"
      />
    ),
  });

  const bumpMutation = useMutation({
    mutationFn: (kotId: string) => rasavaApi.bumpKot(serverUrl, session.token, kotId),
    onSuccess: () => invalidateFloorAndOrders(queryClient),
  });

  const revertMutation = useMutation({
    mutationFn: (kotId: string) => rasavaApi.revertKot(serverUrl, session.token, kotId),
    onSuccess: () => invalidateFloorAndOrders(queryClient),
  });

  const stations = useMemo(
    () =>
      outlet?.kitchen_stations?.length
        ? outlet.kitchen_stations.map((s) => s.code)
        : Array.from(new Set(kots.map((k) => k.station))),
    [kots, outlet?.kitchen_stations]
  );

  const activeCount = useMemo(
    () => kots.filter((k) => k.kds_status !== 'SERVED').length,
    [kots]
  );
  const servedCount = useMemo(
    () => kots.filter((k) => k.kds_status === 'SERVED').length,
    [kots]
  );

  const filteredKots = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return kots.filter((k) => {
      if (statusFilter === 'ACTIVE' && k.kds_status === 'SERVED') return false;
      if (statusFilter === 'SERVED' && k.kds_status !== 'SERVED') return false;
      if (stationFilter !== 'ALL' && k.station !== stationFilter) return false;
      if (!q) return true;
      return (
        k.kot_number.toLowerCase().includes(q) ||
        (k.table_code ?? '').toLowerCase().includes(q) ||
        k.order_number.toLowerCase().includes(q) ||
        k.items.some((it) => it.name.toLowerCase().includes(q))
      );
    });
  }, [kots, searchQuery, stationFilter, statusFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredKots.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paginatedKots = useMemo(
    () => paginateData(filteredKots, safePage, pageSize),
    [filteredKots, pageSize, safePage]
  );

  return (
    <Layout
      height="fill"
      content={
        <LayoutContent padding={4} isScrollable>
          <VStack gap={4} width="100%">
            <HStack gap={2} vAlign="center" justify="between" width="100%" wrap="wrap">
              <SegmentedControl
                label="KOT Ticket Status"
                value={statusFilter}
                onChange={(v) => {
                  setStatusFilter(v as 'ACTIVE' | 'SERVED' | 'ALL');
                  setPage(1);
                }}
                size="sm"
              >
                <SegmentedControlItem label={`Active (${activeCount})`} value="ACTIVE" />
                <SegmentedControlItem label={`Served (${servedCount})`} value="SERVED" />
                <SegmentedControlItem label={`All (${kots.length})`} value="ALL" />
              </SegmentedControl>

              {stations.length > 0 && (
                <HStack gap={3} vAlign="center" wrap="wrap">
                  {window.rasavaElectron && (
                    <Switch
                      label="Keep Screen Awake"
                      value={keepAwake}
                      onChange={(enabled) => {
                        setKeepAwake(enabled);
                        void window.rasavaElectron?.setKeepAwake(enabled);
                      }}
                    />
                  )}
                  <Selector
                    label="Kitchen Station"
                    isLabelHidden
                    value={stationFilter}
                    onChange={(val) => {
                      setStationFilter(String(val));
                      setPage(1);
                    }}
                    options={[
                      { label: 'All Stations', value: 'ALL' },
                      ...stations.map((s) => ({ label: s, value: s })),
                    ]}
                    size="sm"
                    width={180}
                  />
                </HStack>
              )}
            </HStack>

            {filteredKots.length === 0 ? (
              <Center axis="both" width="100%" minHeight="320px">
                <EmptyState
                  icon={<Icon icon={Flame} size="md" />}
                  title="No KOT tickets found"
                  description="No kitchen order tickets match the selected filter."
                  isCompact
                />
              </Center>
            ) : (
              <Grid columns={{ minWidth: 320, repeat: 'fill' }} align="stretch" gap={3} width="100%">
                {paginatedKots.map((ticket) => {
                  const statusDisp = getKotStatusDisplay(ticket.kds_status);
                  const isServed = ticket.kds_status === 'SERVED';
                  const elapsedMin = Math.max(
                    0,
                    Math.floor((nowMs - new Date(ticket.fired_at).getTime()) / 60_000)
                  );
                  const slaBadge =
                    !isServed && ticket.kds_status === 'PENDING'
                      ? elapsedMin >= overdueMin
                        ? { label: `Overdue ${elapsedMin}m`, variant: 'error' as const }
                        : elapsedMin >= warnMin
                          ? { label: `Caution ${elapsedMin}m`, variant: 'warning' as const }
                          : null
                      : null;

                  return (
                    <Card key={ticket.kot_id} padding={2} variant="default">
                      <Layout
                        height="fill"
                        defaultHasDividers
                        header={
                          <LayoutHeader>
                            <VStack gap={0.5} width="100%">
                              <HStack justify="between" vAlign="center" width="100%" gap={2}>
                                <Heading level={4} weight="semibold">
                                  KOT #{ticket.kot_number}
                                </Heading>
                                <HStack gap={1} vAlign="center">
                                  {slaBadge && (
                                    <Badge label={slaBadge.label} variant={slaBadge.variant} />
                                  )}
                                  <Badge label={statusDisp.label} variant={statusDisp.variant} />
                                </HStack>
                              </HStack>

                              <HStack justify="between" vAlign="center" width="100%" gap={2}>
                                <Text type="body" weight="medium" size="sm">
                                  {ticket.table_code ? `Table ${ticket.table_code}` : 'Counter'} ·{' '}
                                  {ticket.station}
                                </Text>
                                <Text type="supporting" color="secondary" size="xsm">
                                  #{ticket.order_number}
                                </Text>
                              </HStack>

                              <HStack justify="between" vAlign="center" width="100%" gap={2}>
                                <Text type="supporting" color="secondary" size="xsm">
                                  {ticket.kot_type} KOT
                                </Text>
                                <Timestamp
                                  value={ticket.fired_at}
                                  format="relative_short"
                                  size="xsm"
                                  isLive
                                />
                              </HStack>
                            </VStack>
                          </LayoutHeader>
                        }
                        content={
                          <LayoutContent isScrollable={false}>
                            <ScrollableArea
                              axis="block"
                              label={`KOT #${ticket.kot_number} items`}
                              maxWidth="100%"
                              style={{ maxHeight: 220 }}
                            >
                              <List density="compact" hasDividers edge="flush">
                                {ticket.items.map((item) => (
                                  <ListItem
                                    key={item.order_item_id}
                                    itemKey={item.order_item_id}
                                    align="first-line"
                                    startContent={
                                      <Text type="body" size="sm" weight="bold" hasTabularNumbers>
                                        {item.qty_delta_th / 1000}x
                                      </Text>
                                    }
                                    label={
                                      <VStack gap={0}>
                                        <Text type="body" size="sm" weight="medium">
                                          {item.name}
                                        </Text>
                                        {item.note && (
                                          <Text type="supporting" color="secondary" size="xsm">
                                            Note: {item.note}
                                          </Text>
                                        )}
                                      </VStack>
                                    }
                                  />
                                ))}
                              </List>
                            </ScrollableArea>
                          </LayoutContent>
                        }
                        footer={
                          <LayoutFooter padding={2} hasDivider>
                            <HStack gap={2} width="100%">
                              {!isServed && (
                                <Button
                                  label={ticket.kds_status === 'PENDING' ? 'Mark Ready' : 'Mark Served'}
                                  variant="primary"
                                  size="sm"
                                  width="100%"
                                  icon={<Icon icon={CheckCircle2} size="sm" />}
                                  onClick={() => bumpMutation.mutate(ticket.kot_id)}
                                />
                              )}
                              {ticket.kds_status !== 'PENDING' && (
                                <Button
                                  label="Undo"
                                  variant="ghost"
                                  size="sm"
                                  icon={<Icon icon={RotateCcw} size="sm" />}
                                  onClick={() => revertMutation.mutate(ticket.kot_id)}
                                />
                              )}
                            </HStack>
                          </LayoutFooter>
                        }
                      />
                    </Card>
                  );
                })}
              </Grid>
            )}
          </VStack>
        </LayoutContent>
      }
      footer={
        filteredKots.length > pageSize ? (
          <TablePagination
            page={safePage}
            pageSize={pageSize}
            totalItems={filteredKots.length}
            onPageChange={setPage}
            onPageSizeChange={(next) => {
              setPageSize(next);
              setPage(1);
            }}
            pageSizeOptions={[12, 24, 48]}
          />
        ) : undefined
      }
    />
  );
}

// Keep unused reference check happy if LogoLoading is imported by App.tsx
export { LogoLoading };
