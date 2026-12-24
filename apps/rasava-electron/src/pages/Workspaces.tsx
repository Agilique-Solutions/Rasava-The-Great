import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Center } from '@astryxdesign/core/Center';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { ClickableCard } from '@astryxdesign/core/ClickableCard';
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
  VStack,
} from '@astryxdesign/core/Layout';
import { List, ListItem } from '@astryxdesign/core/List';
import { NumberInput } from '@astryxdesign/core/NumberInput';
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
  Check,
  CheckCircle2,
  Flame,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  UtensilsCrossed,
} from 'lucide-react';
import { SettlePaymentDialog } from '@/components/pos/SettlePaymentDialog';
import { TableCard } from '@/components/tables/TableCard';
import { FormDialog } from '@/components/ui/FormDialog';
import { LogoLoading } from '@/components/ui/LogoLoading';
import { TablePagination } from '@/components/ui/TablePagination';
import { WorkspaceHeader } from '@/components/ui/WorkspaceHeader';
import { rasavaApi } from '@/lib/api';
import { hasPermission } from '@/lib/permissions';
import {
  findCustomerByPhone,
  getKotStatusDisplay,
  isCancelledInvoiceStatus,
} from '@/lib/presenters';
import { formatReceiptToHtml, printHtmlOrPopup } from '@/lib/print';
import type {
  CustomerDto,
  FloorSectionDto,
  KdsTicketView,
  LoginResponse,
  OutletSettingsDto,
  TableSummary,
} from '@/lib/types';

function invalidateFloorAndOrders(queryClient: ReturnType<typeof useQueryClient>) {
  void queryClient.invalidateQueries({ queryKey: ['tables'] });
  void queryClient.invalidateQueries({ queryKey: ['orders'] });
  void queryClient.invalidateQueries({ queryKey: ['kots'] });
  void queryClient.invalidateQueries({ queryKey: ['customers'] });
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

  const [editPartyTarget, setEditPartyTarget] = useState<TableSummary | null>(null);
  const [editPartyPax, setEditPartyPax] = useState(2);
  const [editPartyName, setEditPartyName] = useState('');
  const [editPartyPhone, setEditPartyPhone] = useState('');
  const [editPartyNotes, setEditPartyNotes] = useState('');

  const [vacateTarget, setVacateTarget] = useState<TableSummary | null>(null);

  const [renameSectionTarget, setRenameSectionTarget] = useState<FloorSectionDto | null>(null);
  const [renameSectionName, setRenameSectionName] = useState('');

  const [editTableTarget, setEditTableTarget] = useState<TableSummary | null>(null);
  const [editTableCode, setEditTableCode] = useState('');
  const [editTableCap, setEditTableCap] = useState(4);
  const [editTableSectionId, setEditTableSectionId] = useState('');

  const [settleTableTarget, setSettleTableTarget] = useState<TableSummary | null>(null);
  const [settleTableError, setSettleTableError] = useState<string | null>(null);
  const [settleGuestName, setSettleGuestName] = useState('');
  const [settleGuestPhone, setSettleGuestPhone] = useState('');
  const [settleCustomerId, setSettleCustomerId] = useState<string | null>(null);

  const { data: settleOrderDetail } = useQuery({
    queryKey: ['orders', 'detail', serverUrl, settleTableTarget?.active_order_id],
    queryFn: () =>
      rasavaApi.getOrderDetail(
        serverUrl,
        session.token,
        settleTableTarget!.active_order_id!
      ),
    enabled: Boolean(settleTableTarget?.active_order_id),
  });

  const { data: settleCustomers = [] } = useQuery<CustomerDto[]>({
    queryKey: ['customers', serverUrl],
    queryFn: () => rasavaApi.listCustomers(serverUrl, session.token),
    enabled: Boolean(settleTableTarget || seatTarget || editPartyTarget),
  });

  useEffect(() => {
    if (!settleOrderDetail) return;
    setSettleGuestName(settleOrderDetail.guest_name ?? '');
    setSettleGuestPhone(settleOrderDetail.guest_phone ?? '');
    setSettleCustomerId(settleOrderDetail.customer_id ?? null);
  }, [settleOrderDetail]);

  const { data: sections = [] } = useQuery({
    queryKey: ['tables', 'sections', serverUrl],
    queryFn: () => rasavaApi.listFloorSections(serverUrl, session.token),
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
    mutationFn: async ({ table, openPos }: { table: TableSummary; openPos: boolean }) => ({
      res: await rasavaApi.seatTable(serverUrl, session.token, table.id, {
        pax: Math.max(1, seatPax),
        guest_name: seatGuestName.trim() || undefined,
        guest_phone: seatGuestPhone.trim() || undefined,
        expected_version: table.version,
      }),
      openPos,
    }),
    onSuccess: ({ res, openPos }) => {
      invalidateFloorAndOrders(queryClient);
      setSeatTarget(null);
      setSeatGuestName('');
      setSeatGuestPhone('');
      if (openPos) {
        onNavigatePosOrder(res.order_id);
      }
      toast({ body: `Seated party (${res.order_number})` });
    },
    onError: (err) => setActionError(err instanceof Error ? err.message : 'Unable to seat table'),
  });

  const editPartyMutation = useMutation({
    mutationFn: () =>
      rasavaApi.editTableParty(serverUrl, session.token, editPartyTarget!.id, {
        pax: Math.max(1, editPartyPax),
        guest_name: editPartyName.trim() || null,
        guest_phone: editPartyPhone.trim() || null,
        notes: editPartyNotes.trim() || null,
        expected_version: editPartyTarget!.version,
      }),
    onSuccess: () => {
      invalidateFloorAndOrders(queryClient);
      setEditPartyTarget(null);
      toast({ body: 'Party details updated' });
    },
    onError: (err) => setActionError(err instanceof Error ? err.message : 'Update failed'),
  });

  const generateBillMutation = useMutation({
    mutationFn: async (table: TableSummary) => {
      if (!table.active_order_id) throw new Error('No active order on table');
      const detail = await rasavaApi.getOrderDetail(
        serverUrl,
        session.token,
        table.active_order_id
      );
      const inv = await rasavaApi.createInvoice(
        serverUrl,
        session.token,
        table.active_order_id,
        {
          doc_type: outlet?.tax_enabled === false ? 'BILL_OF_SUPPLY' : 'TAX_INVOICE',
          supply_type: 'B2C',
          bill_discount_minor: detail.discount_minor,
          items: [],
          expected_order_version: detail.version,
        },
        crypto.randomUUID()
      );
      return { inv, table };
    },
    onSuccess: ({ inv, table }) => {
      invalidateFloorAndOrders(queryClient);
      toast({
        body: `Bill ${inv.invoice_number} generated for ${table.table_code}`,
        endContent: hasPermission(session, 'pos.reopen') ? (
          <Button
            label="Undo"
            variant="ghost"
            size="sm"
            onClick={() =>
              tableActionMutation.mutate({ kind: 'reopen', tableId: table.id })
            }
          />
        ) : undefined,
      });
    },
    onError: (err) =>
      toast({ type: 'error', body: err instanceof Error ? err.message : 'Generate bill failed' }),
  });

  const settleTableMutation = useMutation({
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
      if (!settleTableTarget?.active_order_id) {
        throw new Error('No active order linked to table');
      }
      let fresh = await rasavaApi.getOrderDetail(
        serverUrl,
        session.token,
        settleTableTarget.active_order_id
      );
      const custId = payload.customer_id ?? fresh.customer_id ?? settleCustomerId ?? null;
      if (custId && custId !== fresh.customer_id) {
        await rasavaApi.updateOrderGuest(serverUrl, session.token, fresh.id, {
          customer_id: custId,
          guest_name: settleGuestName.trim() || fresh.guest_name,
          guest_phone: settleGuestPhone.trim() || fresh.guest_phone,
          expected_version: fresh.version,
        });
        fresh = await rasavaApi.getOrderDetail(serverUrl, session.token, fresh.id);
      }
      const docType = outlet?.tax_enabled === false ? 'BILL_OF_SUPPLY' : 'TAX_INVOICE';
      return rasavaApi.settleOrder(serverUrl, session.token, fresh.id, {
        tenders: payload.tenders.map((t) => ({
          ...t,
          idempotency_key: crypto.randomUUID(),
          customer_id: t.customer_id ?? custId,
        })),
        doc_type: docType,
        supply_type: payload.supply_type ?? 'B2C',
        buyer_tax_id: payload.buyer_tax_id ?? null,
        bill_discount_minor: fresh.preview_discount_minor ?? fresh.discount_minor ?? 0,
        expected_order_version: fresh.version,
      });
    },
    onSuccess: async (res) => {
      setSettleTableTarget(null);
      setSettleTableError(null);
      invalidateFloorAndOrders(queryClient);
      if (res.primary_invoice_id) {
        try {
          const receipt = await rasavaApi.getInvoiceReceipt(
            serverUrl,
            session.token,
            res.primary_invoice_id
          );
          await printHtmlOrPopup(formatReceiptToHtml(receipt), `Receipt ${receipt.invoice_number}`);
        } catch {
          // ignore print failure
        }
      }
      toast({
        body:
          res.order_status === 'CLOSED'
            ? 'Table settled and vacated.'
            : 'Payment recorded on table.',
      });
    },
    onError: (err) => {
      const msg = err instanceof Error ? err.message : 'Unable to settle table';
      setSettleTableError(msg);
      toast({ type: 'error', body: msg });
    },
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
      if (kind === 'vacate')
        return rasavaApi.vacateTable(serverUrl, session.token, tableId, {
          expected_version: version,
        });
      if (kind === 'unmerge') return rasavaApi.unmergeTable(serverUrl, session.token, tableId);
      if (kind === 'delete') return rasavaApi.deleteTable(serverUrl, session.token, tableId);
      return rasavaApi.reopenTable(serverUrl, session.token, tableId, { expected_version: version });
    },
    onSuccess: () => {
      invalidateFloorAndOrders(queryClient);
      toast({ body: 'Table updated' });
    },
    onError: (err) =>
      toast({ type: 'error', body: err instanceof Error ? err.message : 'Action failed' }),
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

  const renameSectionMutation = useMutation({
    mutationFn: () =>
      rasavaApi.updateFloorSection(serverUrl, session.token, renameSectionTarget!.id, {
        name: renameSectionName.trim(),
        display_order: renameSectionTarget!.display_order,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['tables'] });
      setRenameSectionTarget(null);
      toast({ body: 'Section renamed' });
    },
    onError: (err) => setActionError(err instanceof Error ? err.message : 'Rename failed'),
  });

  const updateTableMutation = useMutation({
    mutationFn: () => {
      const targetSec = sections.find((s) => s.id === editTableSectionId);
      return rasavaApi.updateTable(serverUrl, session.token, editTableTarget!.id, {
        section_id: targetSec?.id ?? (editTableTarget!.section_id || null),
        zone_name: targetSec?.name ?? editTableTarget!.zone_name,
        table_code: editTableCode.trim(),
        capacity: Math.max(1, editTableCap),
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['tables'] });
      setEditTableTarget(null);
      toast({ body: 'Table updated' });
    },
    onError: (err) => setActionError(err instanceof Error ? err.message : 'Update table failed'),
  });

  return (
    <>
      <Layout
        height="fill"
        header={
          <WorkspaceHeader
            title="Dining Tables"
            endContent={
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
            }
          />
        }
        content={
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
                    {isEditMode && sections.find((s) => s.id === group.id) && (
                      <IconButton
                        icon={<Icon icon={Pencil} size="sm" />}
                        label={`Rename ${group.name}`}
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          const sec = sections.find((s) => s.id === group.id);
                          if (!sec) return;
                          setRenameSectionTarget(sec);
                          setRenameSectionName(sec.name);
                        }}
                      />
                    )}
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
                      onEditParty={(t) => {
                        setActionError(null);
                        setEditPartyTarget(t);
                        setEditPartyPax(t.current_pax ?? Math.min(2, t.capacity));
                        setEditPartyName(t.guest_name ?? '');
                        setEditPartyPhone(t.guest_phone ?? '');
                        setEditPartyNotes('');
                      }}
                      onGenerateBill={(t) => generateBillMutation.mutate(t)}
                      onSettleTable={(t) => {
                        setSettleTableError(null);
                        setSettleGuestName(t.guest_name ?? '');
                        setSettleGuestPhone(t.guest_phone ?? '');
                        setSettleCustomerId(null);
                        setSettleTableTarget(t);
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
                      onVacate={(t) => setVacateTarget(t)}
                      onEditTable={(t) => {
                        setEditTableTarget(t);
                        setEditTableCode(t.table_code);
                        setEditTableCap(t.capacity);
                        setEditTableSectionId(t.section_id || '');
                      }}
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
          </LayoutContent>
        }
      />

      <FormDialog
        isOpen={Boolean(seatTarget)}
        onClose={() => setSeatTarget(null)}
        title={`Seat Table ${seatTarget?.table_code ?? ''}`}
        subtitle={`Capacity ${seatTarget?.capacity ?? 0} seats · ${seatTarget?.zone_name ?? ''}`}
        footer={
          <HStack gap={2} justify="end" width="100%">
            <Button label="Cancel" variant="ghost" size="md" onClick={() => setSeatTarget(null)} />
            <Button
              label="Seat Only"
              variant="secondary"
              size="md"
              isLoading={seatMutation.isPending}
              onClick={() => seatTarget && seatMutation.mutate({ table: seatTarget, openPos: false })}
            />
            <Button
              label="Seat & Start Order"
              variant="primary"
              size="md"
              isLoading={seatMutation.isPending}
              onClick={() => seatTarget && seatMutation.mutate({ table: seatTarget, openPos: true })}
            />
          </HStack>
        }
      >
        <VStack gap={1.5} width="100%">
          <Text type="label" color="secondary" size="sm">
            Quick Party Size
          </Text>
          <HStack gap={1.5} wrap="wrap">
            {[1, 2, 4, 6].map((n) => (
              <Button
                key={n}
                label={`${n} Pax`}
                variant={seatPax === n ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => setSeatPax(n)}
              />
            ))}
          </HStack>
        </VStack>
        <NumberInput
          label="Party Size (Pax)"
          value={seatPax}
          min={1}
          max={50}
          onChange={(v) => setSeatPax(v ?? 1)}
          width="100%"
        />
        <TextInput
          label="Guest Phone"
          placeholder="Optional"
          value={seatGuestPhone}
          onChange={(val) => {
            setSeatGuestPhone(val);
            const found = findCustomerByPhone(settleCustomers, val);
            if (found) setSeatGuestName(found.display_name);
          }}
          width="100%"
        />
        {findCustomerByPhone(settleCustomers, seatGuestPhone) && (
          <Text type="supporting" size="xsm" color="secondary">
            Returning customer: {findCustomerByPhone(settleCustomers, seatGuestPhone)!.display_name}
          </Text>
        )}
        <TextInput
          label="Guest Name"
          placeholder="Optional"
          value={seatGuestName}
          onChange={setSeatGuestName}
          width="100%"
        />
      </FormDialog>

      <FormDialog
        isOpen={Boolean(editPartyTarget)}
        onClose={() => setEditPartyTarget(null)}
        title={`Edit Party · Table ${editPartyTarget?.table_code ?? ''}`}
        submitLabel="Update Party"
        isSubmitting={editPartyMutation.isPending}
        onSubmit={() => editPartyMutation.mutate()}
      >
        <NumberInput
          label="Party Size (Pax)"
          value={editPartyPax}
          min={1}
          max={50}
          onChange={(v) => setEditPartyPax(v ?? 1)}
          width="100%"
        />
        <TextInput
          label="Guest Phone"
          value={editPartyPhone}
          onChange={(val) => {
            setEditPartyPhone(val);
            const found = findCustomerByPhone(settleCustomers, val);
            if (found) setEditPartyName(found.display_name);
          }}
          width="100%"
        />
        {findCustomerByPhone(settleCustomers, editPartyPhone) && (
          <Text type="supporting" size="xsm" color="secondary">
            Returning customer: {findCustomerByPhone(settleCustomers, editPartyPhone)!.display_name}
          </Text>
        )}
        <TextInput
          label="Guest Name"
          value={editPartyName}
          onChange={setEditPartyName}
          width="100%"
        />
        <TextInput
          label="Table Note"
          value={editPartyNotes}
          onChange={setEditPartyNotes}
          width="100%"
        />
      </FormDialog>

      <FormDialog
        isOpen={Boolean(vacateTarget)}
        onClose={() => setVacateTarget(null)}
        title={`Vacate Table ${vacateTarget?.table_code ?? ''}?`}
        subtitle="Releases table assignment back to Vacant when its order is settled or closed."
        submitLabel="Vacate Table"
        submitVariant="destructive"
        isSubmitting={tableActionMutation.isPending}
        onSubmit={() => {
          if (!vacateTarget) return;
          const id = vacateTarget.id;
          const version = vacateTarget.version;
          setVacateTarget(null);
          tableActionMutation.mutate({ kind: 'vacate', tableId: id, version });
        }}
      >
        <Text type="body" size="sm">
          {vacateTarget?.active_order_number
            ? `Order ${vacateTarget.active_order_number} is linked to ${vacateTarget.table_code}. If unpaid items remain, settle or cancel the order before vacating.`
            : `Are you sure you want to vacate ${vacateTarget?.table_code ?? 'this table'}?`}
        </Text>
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

      <FormDialog
        isOpen={Boolean(renameSectionTarget)}
        onClose={() => setRenameSectionTarget(null)}
        title="Rename Floor Section"
        submitLabel="Rename"
        isSubmitDisabled={!renameSectionName.trim()}
        isSubmitting={renameSectionMutation.isPending}
        onSubmit={() => renameSectionMutation.mutate()}
      >
        <TextInput
          label="Section Name"
          value={renameSectionName}
          onChange={setRenameSectionName}
          width="100%"
        />
      </FormDialog>

      <FormDialog
        isOpen={Boolean(editTableTarget)}
        onClose={() => setEditTableTarget(null)}
        title={`Edit Table ${editTableTarget?.table_code ?? ''}`}
        submitLabel="Save Table"
        isSubmitDisabled={!editTableCode.trim()}
        isSubmitting={updateTableMutation.isPending}
        onSubmit={() => updateTableMutation.mutate()}
      >
        <TextInput
          label="Table Code"
          value={editTableCode}
          onChange={setEditTableCode}
          width="100%"
        />
        <NumberInput
          label="Seating Capacity"
          value={editTableCap}
          min={1}
          max={30}
          onChange={(v) => setEditTableCap(v ?? 4)}
          width="100%"
        />
        {sections.length > 0 && (
          <Selector
            label="Floor Section"
            options={sections.map((s) => ({ value: s.id, label: s.name }))}
            value={editTableSectionId}
            onChange={setEditTableSectionId}
            width="100%"
          />
        )}
      </FormDialog>

      <SettlePaymentDialog
        isOpen={Boolean(settleTableTarget)}
        onClose={() => {
          setSettleTableTarget(null);
          setSettleTableError(null);
        }}
        orderLabel={
          settleTableTarget
            ? `Table ${settleTableTarget.table_code}${settleOrderDetail ? ` · ${settleOrderDetail.order_number}` : ''}`
            : 'Table'
        }
        outlet={outlet}
        subtotalMinor={(() => {
          if (!settleOrderDetail) return settleTableTarget?.running_total_minor ?? 0;
          if (settleOrderDetail.preview_total_minor > 0) {
            return settleOrderDetail.preview_subtotal_minor;
          }
          const activeInvs = settleOrderDetail.invoices.filter(
            (i) => i.doc_type !== 'CREDIT_NOTE' && !isCancelledInvoiceStatus(i.status)
          );
          return activeInvs.reduce((s, inv) => s + inv.taxable_minor, 0);
        })()}
        chargesMinor={
          settleOrderDetail && settleOrderDetail.preview_total_minor > 0
            ? settleOrderDetail.preview_charges_minor
            : 0
        }
        discountMinor={
          settleOrderDetail && settleOrderDetail.preview_total_minor > 0
            ? (settleOrderDetail.preview_discount_minor ?? settleOrderDetail.discount_minor)
            : 0
        }
        roundOffMinor={(() => {
          if (!settleOrderDetail) return 0;
          if (settleOrderDetail.preview_total_minor > 0) {
            return settleOrderDetail.preview_round_off_minor ?? 0;
          }
          const activeInvs = settleOrderDetail.invoices.filter(
            (i) => i.doc_type !== 'CREDIT_NOTE' && !isCancelledInvoiceStatus(i.status)
          );
          return activeInvs.reduce((s, inv) => s + inv.round_off_minor, 0);
        })()}
        taxBreakdown={(() => {
          if (!settleOrderDetail) return [];
          if (settleOrderDetail.preview_total_minor > 0) {
            return settleOrderDetail.preview_tax_breakdown;
          }
          const activeInvs = settleOrderDetail.invoices.filter(
            (i) => i.doc_type !== 'CREDIT_NOTE' && !isCancelledInvoiceStatus(i.status)
          );
          return activeInvs.flatMap((inv) => inv.tax_breakdown ?? []);
        })()}
        grandTotalMinor={
          settleOrderDetail
            ? (settleOrderDetail.invoiced_total_minor ?? 0) + settleOrderDetail.preview_total_minor
            : (settleTableTarget?.running_total_minor ?? 0)
        }
        alreadyPaidMinor={settleOrderDetail?.paid_total_minor ?? 0}
        hasStagedItems={false}
        guestPhone={settleGuestPhone}
        onChangeGuestPhone={setSettleGuestPhone}
        guestName={settleGuestName}
        onChangeGuestName={setSettleGuestName}
        customers={settleCustomers}
        selectedCustomerId={settleCustomerId}
        onSelectCustomerId={setSettleCustomerId}
        paymentMethods={outlet?.payment_methods ?? []}
        allowB2b
        isSettling={settleTableMutation.isPending}
        errorMessage={settleTableError}
        onConfirmSettle={(payload) => settleTableMutation.mutate(payload)}
      />
    </>
  );
}
export { PosCartWorkspace } from '@/pages/PosCartWorkspace';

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
      header={
        <WorkspaceHeader
          title="Kitchen Order Tickets"
          endContent={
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
          }
        />
      }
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
                                        {item.selected_modifiers &&
                                          item.selected_modifiers.length > 0 && (
                                            <Text type="supporting" color="secondary" size="xsm">
                                              +{' '}
                                              {item.selected_modifiers
                                                .map((m) => m.option_name)
                                                .join(', ')}
                                            </Text>
                                          )}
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
