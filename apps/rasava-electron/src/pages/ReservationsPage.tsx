import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Center } from '@astryxdesign/core/Center';
import type { DropdownMenuOption } from '@astryxdesign/core/DropdownMenu';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, Layout, LayoutContent, VStack } from '@astryxdesign/core/Layout';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Selector } from '@astryxdesign/core/Selector';
import { paginateData, pixel, proportional, Table } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import { CalendarClock, Clock, Plus, Search, Trash2, UserCheck, XCircle } from 'lucide-react';
import { FormDialog } from '@/components/ui/FormDialog';
import { TablePagination } from '@/components/ui/TablePagination';
import { WorkspaceHeader } from '@/components/ui/WorkspaceHeader';
import { rasavaApi } from '@/lib/api';
import { findCustomerByPhone } from '@/lib/presenters';
import type {
  CustomerDto,
  LoginResponse,
  ReservationDto,
  TableSummary,
  WaitlistEntryDto,
} from '@/lib/types';

type ReservationRow = ReservationDto & Record<string, unknown>;
type WaitlistRow = WaitlistEntryDto & Record<string, unknown>;

export function ReservationsPage({
  serverUrl,
  session,
  tables,
  mode = 'reservations',
}: {
  serverUrl: string;
  session: LoginResponse;
  tables: TableSummary[];
  mode?: 'reservations' | 'waitlist';
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const viewTab = mode === 'waitlist' ? 'WAITLIST' : 'RESERVATIONS';
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'CONFIRMED' | 'SEATED' | 'CANCELLED'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  // New reservation
  const [isResOpen, setIsResOpen] = useState(false);
  const [resName, setResName] = useState('');
  const [resPhone, setResPhone] = useState('');
  const [resPax, setResPax] = useState(2);
  const [resTime, setResTime] = useState(new Date(Date.now() + 3600_000).toISOString().slice(0, 16));
  const [resTableId, setResTableId] = useState('');
  const [resNotes, setResNotes] = useState('');
  const [availCodes, setAvailCodes] = useState<string[] | null>(null);

  // New waitlist
  const [isWaitOpen, setIsWaitOpen] = useState(false);
  const [waitName, setWaitName] = useState('');
  const [waitPhone, setWaitPhone] = useState('');
  const [waitPax, setWaitPax] = useState(2);
  const [waitMin, setWaitMin] = useState(15);

  const [seatTableChoice, setSeatTableChoice] = useState<Record<string, string>>({});

  const { data: reservations = [] } = useQuery({
    queryKey: ['reservations', serverUrl],
    queryFn: () => rasavaApi.listReservations(serverUrl, session.token),
  });

  const { data: waitlist = [] } = useQuery({
    queryKey: ['reservations', 'waitlist', serverUrl],
    queryFn: () => rasavaApi.listWaitlist(serverUrl, session.token),
  });

  const { data: customers = [] } = useQuery<CustomerDto[]>({
    queryKey: ['customers', serverUrl],
    queryFn: () => rasavaApi.listCustomers(serverUrl, session.token),
  });

  const vacantTables = useMemo(
    () => tables.filter((t) => t.status === 'VACANT' && !t.merged_into_table_id),
    [tables]
  );

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['reservations'] });
    void queryClient.invalidateQueries({ queryKey: ['tables'] });
    void queryClient.invalidateQueries({ queryKey: ['orders'] });
    void queryClient.invalidateQueries({ queryKey: ['customers'] });
  };

  const checkAvailMutation = useMutation({
    mutationFn: () =>
      rasavaApi.checkReservationAvailability(
        serverUrl,
        session.token,
        resPax,
        new Date(resTime).toISOString()
      ),
    onSuccess: (res) => {
      setAvailCodes(res.available_table_codes);
      if (res.suggested_table_id) setResTableId(res.suggested_table_id);
      toast({ body: `${res.available_table_codes.length} tables available` });
    },
  });

  const createResMutation = useMutation({
    mutationFn: () =>
      rasavaApi.createReservation(serverUrl, session.token, {
        guest_name: resName.trim(),
        guest_phone: resPhone.trim(),
        party_size: resPax,
        reserved_for: new Date(resTime).toISOString(),
        table_id: resTableId || null,
        notes: resNotes.trim() || null,
      }),
    onSuccess: () => {
      invalidate();
      setIsResOpen(false);
      setResName('');
      setResPhone('');
      setResNotes('');
      toast({ body: 'Reservation booked' });
    },
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Booking failed' }),
  });

  const updateResMutation = useMutation({
    mutationFn: ({
      id,
      status,
      tableId,
      grace,
    }: {
      id: string;
      status: string;
      tableId?: string;
      grace?: number;
    }) =>
      rasavaApi.updateReservationStatus(serverUrl, session.token, id, {
        status,
        table_id: tableId ?? null,
        extend_grace_min: grace ?? null,
      }),
    onSuccess: () => {
      invalidate();
      toast({ body: 'Reservation updated' });
    },
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Update failed' }),
  });

  const createWaitMutation = useMutation({
    mutationFn: () =>
      rasavaApi.createWaitlist(serverUrl, session.token, {
        guest_name: waitName.trim(),
        guest_phone: waitPhone.trim(),
        party_size: waitPax,
        quoted_wait_min: waitMin,
      }),
    onSuccess: () => {
      invalidate();
      setIsWaitOpen(false);
      setWaitName('');
      setWaitPhone('');
      toast({ body: 'Added to waitlist' });
    },
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Failed to add waitlist' }),
  });

  const seatWaitMutation = useMutation({
    mutationFn: ({ id, tableId }: { id: string; tableId: string }) =>
      rasavaApi.seatWaitlist(serverUrl, session.token, id, tableId),
    onSuccess: () => {
      invalidate();
      toast({ body: 'Walk-in seated' });
    },
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Seat failed' }),
  });

  const deleteWaitMutation = useMutation({
    mutationFn: (id: string) => rasavaApi.deleteWaitlist(serverUrl, session.token, id),
    onSuccess: invalidate,
  });

  const filteredReservations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return reservations.filter((r) => {
      if (statusFilter !== 'ALL' && r.status !== statusFilter) return false;
      if (!q) return true;
      return (
        r.guest_name.toLowerCase().includes(q) ||
        r.guest_phone.toLowerCase().includes(q) ||
        (r.table_code?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [reservations, searchQuery, statusFilter]);

  const filteredWaitlist = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return waitlist.filter(
      (w) =>
        !q || w.guest_name.toLowerCase().includes(q) || w.guest_phone.toLowerCase().includes(q)
    );
  }, [searchQuery, waitlist]);

  const activeItemsCount =
    viewTab === 'RESERVATIONS' ? filteredReservations.length : filteredWaitlist.length;
  const safePage = Math.min(page, Math.max(1, Math.ceil(activeItemsCount / pageSize)));

  const resColumns = useMemo(
    () => [
      {
        key: 'guest_name',
        header: 'Guest',
        width: proportional(1.4, { minWidth: 180 }),
        renderCell: (row: ReservationRow) => (
          <VStack gap={0.5}>
            <Text type="body" weight="semibold" size="sm">
              {row.guest_name}
            </Text>
            <Text type="supporting" color="secondary" size="xsm">
              {row.guest_phone}
            </Text>
          </VStack>
        ),
      },
      {
        key: 'reserved_for',
        header: 'Reserved Time',
        width: pixel(165),
        renderCell: (row: ReservationRow) => (
          <Text type="body" size="sm" hasTabularNumbers>
            {row.reserved_for.slice(0, 16).replace('T', ' ')}
          </Text>
        ),
      },
      {
        key: 'party_size',
        header: 'Party / Table',
        width: pixel(140),
        renderCell: (row: ReservationRow) => (
          <Text type="body" size="sm" color="secondary">
            {row.party_size} pax · {row.table_code || 'Unassigned'}
          </Text>
        ),
      },
      {
        key: 'status',
        header: 'Status',
        width: pixel(120),
        renderCell: (row: ReservationRow) => (
          <Badge
            label={row.status}
            variant={
              row.status === 'SEATED'
                ? 'success'
                : row.status === 'CONFIRMED'
                  ? 'info'
                  : 'neutral'
            }
          />
        ),
      },
      {
        key: 'actions',
        header: 'Actions',
        width: pixel(140),
        align: 'end' as const,
        renderCell: (row: ReservationRow) => {
          if (row.status !== 'CONFIRMED') {
            return (
              <Text type="supporting" color="secondary" size="xsm">
                +{row.grace_extended_min}m grace
              </Text>
            );
          }
          const menu: DropdownMenuOption[] = [
            {
              id: 'grace',
              label: 'Extend Grace (+15m)',
              icon: <Icon icon={Clock} size="sm" />,
              onClick: () =>
                updateResMutation.mutate({ id: row.id, status: 'CONFIRMED', grace: 15 }),
            },
            { type: 'divider' },
            {
              id: 'cancel',
              label: 'Cancel Reservation',
              variant: 'destructive',
              icon: <Icon icon={XCircle} size="sm" />,
              onClick: () => updateResMutation.mutate({ id: row.id, status: 'CANCELLED' }),
            },
          ];
          return (
            <HStack gap={1} vAlign="center" justify="end">
              <Button
                label="Seat"
                variant="primary"
                size="sm"
                icon={<Icon icon={UserCheck} size="sm" />}
                isDisabled={!row.table_id && vacantTables.length === 0}
                onClick={() =>
                  updateResMutation.mutate({
                    id: row.id,
                    status: 'SEATED',
                    tableId: row.table_id ?? vacantTables[0]?.id,
                  })
                }
              />
              <MoreMenu items={menu} label={`Actions for ${row.guest_name}`} size="sm" variant="ghost" />
            </HStack>
          );
        },
      },
    ],
    [vacantTables]
  );

  const waitColumns = useMemo(
    () => [
      {
        key: 'guest_name',
        header: 'Walk-in Guest',
        width: proportional(1.4, { minWidth: 180 }),
        renderCell: (row: WaitlistRow) => (
          <VStack gap={0.5}>
            <Text type="body" weight="semibold" size="sm">
              {row.guest_name} ({row.party_size} pax)
            </Text>
            <Text type="supporting" color="secondary" size="xsm">
              {row.guest_phone}
            </Text>
          </VStack>
        ),
      },
      {
        key: 'quoted_wait_min',
        header: 'Quoted Wait',
        width: pixel(120),
        renderCell: (row: WaitlistRow) => <Badge label={`${row.quoted_wait_min} min`} variant="warning" />,
      },
      {
        key: 'table',
        header: 'Assign Vacant Table',
        width: pixel(210),
        renderCell: (row: WaitlistRow) =>
          row.status === 'WAITING' && vacantTables.length > 0 ? (
            <Selector
              label="Table"
              isLabelHidden
              size="sm"
              options={vacantTables.map((vt) => ({
                value: vt.id,
                label: `${vt.table_code} (${vt.capacity} seats)`,
              }))}
              value={seatTableChoice[row.id] ?? vacantTables[0]?.id}
              onChange={(v) => setSeatTableChoice((p) => ({ ...p, [row.id]: v }))}
              width="100%"
            />
          ) : (
            <Text type="supporting" color="secondary" size="sm">
              {row.status}
            </Text>
          ),
      },
      {
        key: 'actions',
        header: '',
        width: pixel(150),
        align: 'end' as const,
        renderCell: (row: WaitlistRow) => (
          <HStack gap={1} justify="end">
            {row.status === 'WAITING' && (
              <Button
                label="Seat"
                variant="primary"
                size="sm"
                isDisabled={vacantTables.length === 0}
                onClick={() =>
                  seatWaitMutation.mutate({
                    id: row.id,
                    tableId: seatTableChoice[row.id] ?? vacantTables[0]?.id ?? '',
                  })
                }
              />
            )}
            <Button
              label="Remove"
              variant="ghost"
              size="sm"
              icon={<Icon icon={Trash2} size="sm" />}
              onClick={() => deleteWaitMutation.mutate(row.id)}
            />
          </HStack>
        ),
      },
    ],
    [seatTableChoice, vacantTables]
  );

  return (
    <>
      <Layout
        height="fill"
        header={
          <WorkspaceHeader
            title={viewTab === 'RESERVATIONS' ? 'Reservations' : 'Waitlist'}
            endContent={
              <HStack gap={2} vAlign="center">
                <TextInput
                  label={viewTab === 'RESERVATIONS' ? 'Search reservations' : 'Search waitlist'}
                  isLabelHidden
                  placeholder="Guest name, phone, table..."
                  value={searchQuery}
                  onChange={(v) => {
                    setSearchQuery(v);
                    setPage(1);
                  }}
                  startIcon={Search}
                  hasClear
                  size="sm"
                  width={220}
                  autoComplete="off"
                />
                {viewTab === 'RESERVATIONS' ? (
                  <Button
                    label="New Reservation"
                    variant="primary"
                    size="sm"
                    icon={<Icon icon={Plus} size="sm" />}
                    onClick={() => {
                      setAvailCodes(null);
                      setIsResOpen(true);
                    }}
                  />
                ) : (
                  <Button
                    label="Add Walk-in"
                    variant="primary"
                    size="sm"
                    icon={<Icon icon={Plus} size="sm" />}
                    onClick={() => setIsWaitOpen(true)}
                  />
                )}
              </HStack>
            }
          />
        }
        content={
          <LayoutContent padding={4} isScrollable>
            <VStack gap={4} width="100%">
              {viewTab === 'RESERVATIONS' && (
                <HStack justify="between" vAlign="center" wrap="wrap" gap={2} width="100%">
                  <Text type="supporting" color="secondary" size="sm">
                    {reservations.length} {reservations.length === 1 ? 'reservation' : 'reservations'}
                  </Text>
                  <SegmentedControl
                    value={statusFilter}
                    onChange={(v) => {
                      setStatusFilter(v as 'ALL' | 'CONFIRMED' | 'SEATED' | 'CANCELLED');
                      setPage(1);
                    }}
                    label="Reservation status"
                    size="sm"
                  >
                    <SegmentedControlItem value="ALL" label="All" />
                    <SegmentedControlItem value="CONFIRMED" label="Confirmed" />
                    <SegmentedControlItem value="SEATED" label="Seated" />
                    <SegmentedControlItem value="CANCELLED" label="Cancelled" />
                  </SegmentedControl>
                </HStack>
              )}

              {activeItemsCount === 0 ? (
                <Center axis="both" width="100%" minHeight="320px">
                  <EmptyState
                    icon={<Icon icon={viewTab === 'RESERVATIONS' ? CalendarClock : Clock} size="md" />}
                    title={viewTab === 'RESERVATIONS' ? 'No reservations' : 'Waitlist is empty'}
                    description={
                      viewTab === 'RESERVATIONS'
                        ? 'Use New Reservation to book a table for an upcoming party.'
                        : 'Use Add Walk-in to queue guests waiting for a table.'
                    }
                    isCompact
                  />
                </Center>
              ) : (
                <Card padding={0} width="100%">
                  {viewTab === 'RESERVATIONS' ? (
                    <Table
                      aria-label="Reservations"
                      columns={resColumns}
                      data={paginateData(filteredReservations as ReservationRow[], safePage, pageSize)}
                      idKey="id"
                      density="compact"
                    />
                  ) : (
                    <Table
                      aria-label="Waitlist"
                      columns={waitColumns}
                      data={paginateData(filteredWaitlist as WaitlistRow[], safePage, pageSize)}
                      idKey="id"
                      density="compact"
                    />
                  )}
                </Card>
              )}
            </VStack>
          </LayoutContent>
        }
        footer={
          activeItemsCount > 0 ? (
            <TablePagination
              page={safePage}
              pageSize={pageSize}
              totalItems={activeItemsCount}
              onPageChange={setPage}
              onPageSizeChange={(n) => {
                setPageSize(n);
                setPage(1);
              }}
            />
          ) : undefined
        }
      />

      <FormDialog
        isOpen={isResOpen}
        onClose={() => setIsResOpen(false)}
        title="Book Table Reservation"
        submitLabel="Book"
        isSubmitDisabled={!resName.trim() || !resPhone.trim()}
        isSubmitting={createResMutation.isPending}
        onSubmit={() => createResMutation.mutate()}
      >
        <TextInput
          label="Guest Phone"
          value={resPhone}
          onChange={(val) => {
            setResPhone(val);
            const found = findCustomerByPhone(customers, val);
            if (found) setResName(found.display_name);
          }}
          width="100%"
        />
        {findCustomerByPhone(customers, resPhone) && (
          <Text type="supporting" size="xsm" color="secondary">
            Returning customer: {findCustomerByPhone(customers, resPhone)!.display_name}
          </Text>
        )}
        <TextInput label="Guest Name" value={resName} onChange={setResName} width="100%" />
        <NumberInput label="Party Size" value={resPax} min={1} onChange={(v) => setResPax(v ?? 2)} width="100%" />
        <TextInput label="Date & Time (YYYY-MM-DDTHH:mm)" value={resTime} onChange={setResTime} width="100%" />
        <Button
          label="Check Table Availability"
          variant="secondary"
          size="sm"
          isLoading={checkAvailMutation.isPending}
          onClick={() => checkAvailMutation.mutate()}
        />
        {availCodes && (
          <Text type="label" color="secondary">
            Available tables: {availCodes.join(', ') || 'None'}
          </Text>
        )}
        <Selector
          label="Preferred Table (Optional)"
          placeholder="Auto / Any"
          options={tables.map((t) => ({ value: t.id, label: `${t.table_code} (${t.capacity} seats)` }))}
          value={resTableId || undefined}
          onChange={setResTableId}
          width="100%"
        />
        <TextInput label="Notes" value={resNotes} onChange={setResNotes} width="100%" />
      </FormDialog>

      <FormDialog
        isOpen={isWaitOpen}
        onClose={() => setIsWaitOpen(false)}
        title="Add Walk-in to Waitlist"
        submitLabel="Add"
        isSubmitDisabled={!waitName.trim() || !waitPhone.trim()}
        isSubmitting={createWaitMutation.isPending}
        onSubmit={() => createWaitMutation.mutate()}
      >
        <TextInput
          label="Phone"
          value={waitPhone}
          onChange={(val) => {
            setWaitPhone(val);
            const found = findCustomerByPhone(customers, val);
            if (found) setWaitName(found.display_name);
          }}
          width="100%"
        />
        {findCustomerByPhone(customers, waitPhone) && (
          <Text type="supporting" size="xsm" color="secondary">
            Returning customer: {findCustomerByPhone(customers, waitPhone)!.display_name}
          </Text>
        )}
        <TextInput label="Guest Name" value={waitName} onChange={setWaitName} width="100%" />
        <NumberInput label="Party Size" value={waitPax} min={1} onChange={(v) => setWaitPax(v ?? 2)} width="100%" />
        <NumberInput label="Quoted Wait (minutes)" value={waitMin} min={1} onChange={(v) => setWaitMin(v ?? 15)} width="100%" />
      </FormDialog>
    </>
  );
}
