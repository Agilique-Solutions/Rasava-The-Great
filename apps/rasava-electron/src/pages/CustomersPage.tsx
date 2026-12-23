import React, { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Center } from '@astryxdesign/core/Center';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, Layout, LayoutContent, VStack } from '@astryxdesign/core/Layout';
import { List, ListItem } from '@astryxdesign/core/List';
import { Selector } from '@astryxdesign/core/Selector';
import { Switch } from '@astryxdesign/core/Switch';
import { Tab, TabList } from '@astryxdesign/core/TabList';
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
import { MapPin, Pencil, Plus, Search, Trash2, Users, Wallet } from 'lucide-react';
import { FormDialog } from '@/components/ui/FormDialog';
import { SidePane } from '@/components/ui/SidePane';
import { TablePagination } from '@/components/ui/TablePagination';
import { WorkspaceHeader } from '@/components/ui/WorkspaceHeader';
import { rasavaApi } from '@/lib/api';
import { formatMinor } from '@/lib/permissions';
import type { CustomerDto, LoginResponse, OutletSettingsDto } from '@/lib/types';

type CustomerRow = CustomerDto & Record<string, unknown>;

export function CustomersPage({
  serverUrl,
  session,
  outlet,
}: {
  serverUrl: string;
  session: LoginResponse;
  outlet?: OutletSettingsDto;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const minorScale = 10 ** (outlet?.minor_unit_decimals ?? 2);

  const [activeTab, setActiveTab] = useState<'all' | 'credits'>('all');
  const [drawerTab, setDrawerTab] = useState<'khata' | 'addresses'>('khata');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [sort, setSort] = useState<TableSortState>([]);
  const [selectedCustomerId, setSelectedCustomerId] = useState<string | null>(null);

  // Customer modal
  const [isCustOpen, setIsCustOpen] = useState(false);
  const [editing, setEditing] = useState<CustomerDto | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [creditLimitMajor, setCreditLimitMajor] = useState('5000');
  const [isCreditAllowed, setIsCreditAllowed] = useState(true);
  const [isBlocked, setIsBlocked] = useState(false);
  const [notes, setNotes] = useState('');

  // Address modal
  const [isAddrOpen, setIsAddrOpen] = useState(false);
  const [addrLabel, setAddrLabel] = useState('Home');
  const [addrLine, setAddrLine] = useState('');
  const [addrDefault, setAddrDefault] = useState(true);

  // Settle Khata modal
  const [isSettleOpen, setIsSettleOpen] = useState(false);
  const [settleMajor, setSettleMajor] = useState('');
  const [settleTender, setSettleTender] = useState('CASH');
  const [settleNote, setSettleNote] = useState('');

  const { data: customers = [] } = useQuery({
    queryKey: ['customers', serverUrl],
    queryFn: () => rasavaApi.listCustomers(serverUrl, session.token),
  });

  const openNew = () => {
    setEditing(null);
    setDisplayName('');
    setPhone('');
    setEmail('');
    setCreditLimitMajor('5000');
    setIsCreditAllowed(true);
    setIsBlocked(false);
    setNotes('');
    setIsCustOpen(true);
  };

  const openEdit = (c: CustomerDto) => {
    setEditing(c);
    setDisplayName(c.display_name);
    setPhone(c.phone_e164 ?? '');
    setEmail(c.email ?? '');
    setCreditLimitMajor((c.credit_limit_minor / minorScale).toFixed(outlet?.minor_unit_decimals ?? 2));
    setIsCreditAllowed(c.is_credit_allowed);
    setIsBlocked(c.is_blocked);
    setNotes(c.notes ?? '');
    setIsCustOpen(true);
  };

  const pendingCount = useMemo(
    () => customers.filter((c) => c.credit_balance_minor > 0).length,
    [customers]
  );

  const filteredCustomers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return customers.filter((c) => {
      if (activeTab === 'credits' && c.credit_balance_minor <= 0) return false;
      if (!q) return true;
      return (
        c.display_name.toLowerCase().includes(q) ||
        (c.phone_e164 ?? '').toLowerCase().includes(q)
      );
    });
  }, [activeTab, customers, searchQuery]);

  const sortPlugin = useTableSortable<CustomerRow>({ sort, onSortChange: setSort });

  const sortedRows = useMemo(() => {
    const activeSort = sort[0];
    if (!activeSort) return filteredCustomers as CustomerRow[];
    const dir = activeSort.direction === 'ascending' ? 1 : -1;
    const copy = [...filteredCustomers];
    copy.sort((a, b) => {
      if (activeSort.sortKey === 'credit_balance_minor') {
        return (a.credit_balance_minor - b.credit_balance_minor) * dir;
      }
      if (activeSort.sortKey === 'credit_limit_minor') {
        return (a.credit_limit_minor - b.credit_limit_minor) * dir;
      }
      return a.display_name.localeCompare(b.display_name) * dir;
    });
    return copy as CustomerRow[];
  }, [filteredCustomers, sort]);

  const safePage = Math.min(page, Math.max(1, Math.ceil(sortedRows.length / pageSize)));
  const paginatedRows = useMemo(
    () => paginateData(sortedRows, safePage, pageSize),
    [pageSize, safePage, sortedRows]
  );

  const activeCustomer = useMemo(
    () => customers.find((c) => c.id === selectedCustomerId) ?? null,
    [customers, selectedCustomerId]
  );

  const { data: ledger = [] } = useQuery({
    queryKey: ['customers', 'ledger', serverUrl, activeCustomer?.id],
    queryFn: () => rasavaApi.listCustomerLedger(serverUrl, session.token, activeCustomer!.id),
    enabled: Boolean(activeCustomer?.id),
  });

  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ['customers'] });

  const saveCustMutation = useMutation({
    mutationFn: () => {
      const payload = {
        display_name: displayName.trim(),
        phone_e164: phone.trim() || null,
        email: email.trim() || null,
        credit_limit_minor: Math.round((Number(creditLimitMajor) || 0) * minorScale),
        is_credit_allowed: isCreditAllowed,
        is_blocked: isBlocked,
        notes: notes.trim() || null,
      };
      if (editing) {
        return rasavaApi.updateCustomer(serverUrl, session.token, editing.id, payload);
      }
      return rasavaApi.createCustomer(serverUrl, session.token, { ...payload, addresses: [] });
    },
    onSuccess: (saved) => {
      invalidate();
      setSelectedCustomerId(saved.id);
      setIsCustOpen(false);
      toast({ body: editing ? 'Customer updated' : 'Customer created' });
    },
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Save failed' }),
  });

  const addAddrMutation = useMutation({
    mutationFn: () =>
      rasavaApi.addCustomerAddress(serverUrl, session.token, activeCustomer!.id, {
        label: addrLabel.trim() || 'Home',
        address_line: addrLine.trim(),
        is_default: addrDefault,
      }),
    onSuccess: () => {
      invalidate();
      setIsAddrOpen(false);
      setAddrLine('');
      toast({ body: 'Address added' });
    },
  });

  const deleteAddrMutation = useMutation({
    mutationFn: (addrId: string) =>
      rasavaApi.deleteCustomerAddress(serverUrl, session.token, activeCustomer!.id, addrId),
    onSuccess: invalidate,
  });

  const settleMutation = useMutation({
    mutationFn: () =>
      rasavaApi.settleCustomerCredit(serverUrl, session.token, activeCustomer!.id, {
        amount_minor: Math.round((Number(settleMajor) || 0) * minorScale),
        tender_type: settleTender,
        note: settleNote.trim() || null,
      }),
    onSuccess: () => {
      invalidate();
      setIsSettleOpen(false);
      setSettleNote('');
      toast({ body: 'Khata payment recorded' });
    },
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Settlement failed' }),
  });

  const columns = useMemo(
    () => [
      {
        key: 'display_name',
        header: 'Customer',
        sortable: true,
        width: proportional(1.5, { minWidth: 190 }),
        renderCell: (c: CustomerRow) => (
          <VStack gap={0.5}>
            <HStack gap={1.5} vAlign="center" wrap="wrap">
              <Text type="body" weight="semibold" size="sm">
                {c.display_name}
              </Text>
              {c.is_blocked && <Badge label="Blocked" variant="error" />}
            </HStack>
            <Text type="supporting" color="secondary" size="xsm" hasTabularNumbers>
              {c.phone_e164 || 'No phone'}
            </Text>
          </VStack>
        ),
      },
      {
        key: 'addresses',
        header: 'Addresses',
        width: pixel(120),
        renderCell: (c: CustomerRow) => (
          <Text type="body" size="sm" color="secondary">
            {c.addresses.length} saved
          </Text>
        ),
      },
      {
        key: 'credit_limit_minor',
        header: 'Credit Limit',
        sortable: true,
        align: 'end' as const,
        width: pixel(130),
        renderCell: (c: CustomerRow) => (
          <Text type="body" size="sm" hasTabularNumbers>
            {formatMinor(c.credit_limit_minor, outlet?.currency_symbol, outlet?.minor_unit_decimals)}
          </Text>
        ),
      },
      {
        key: 'credit_balance_minor',
        header: 'Credit Due',
        sortable: true,
        align: 'end' as const,
        width: pixel(140),
        renderCell: (c: CustomerRow) =>
          c.credit_balance_minor > 0 ? (
            <Badge
              label={formatMinor(
                c.credit_balance_minor,
                outlet?.currency_symbol,
                outlet?.minor_unit_decimals
              )}
              variant="warning"
            />
          ) : (
            <Text type="supporting" color="secondary" size="sm">
              —
            </Text>
          ),
      },
      {
        key: 'actions',
        header: '',
        align: 'end' as const,
        width: pixel(100),
        renderCell: (c: CustomerRow) => (
          <Button
            label={c.credit_balance_minor > 0 ? 'Collect' : 'View'}
            variant={c.credit_balance_minor > 0 ? 'primary' : 'ghost'}
            size="sm"
            onClick={(e: React.MouseEvent) => {
              e.stopPropagation();
              setSelectedCustomerId(c.id);
              setDrawerTab(c.credit_balance_minor > 0 ? 'khata' : 'addresses');
            }}
          />
        ),
      },
    ],
    [outlet?.currency_symbol, outlet?.minor_unit_decimals]
  );

  const tablePlugins = useMemo(
    () => ({
      sort: sortPlugin,
      rowClick: {
        rowModel: 'flat' as const,
        transformBodyRow: (props: BodyRowRenderProps, item: CustomerRow): BodyRowRenderProps => ({
          ...props,
          htmlProps: {
            ...props.htmlProps,
            tabIndex: 0,
            onClick: () => setSelectedCustomerId(item.id),
            style: { ...props.htmlProps?.style, cursor: 'pointer' },
          },
        }),
      },
    }),
    [sortPlugin]
  );

  return (
    <>
      <Layout
        height="fill"
        header={
          <WorkspaceHeader
            title="Customers & Credits"
            endContent={
              <HStack gap={2} vAlign="center">
                <TextInput
                  label="Search customers"
                  isLabelHidden
                  placeholder="Search name, phone..."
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
                <Button
                  label="Add Customer"
                  variant="primary"
                  size="sm"
                  icon={<Icon icon={Plus} size="sm" />}
                  onClick={openNew}
                />
              </HStack>
            }
          />
        }
        content={
          <LayoutContent padding={4} isScrollable>
            <VStack gap={4} width="100%">
              <TabList
                value={activeTab}
                onChange={(v) => {
                  setActiveTab(v as 'all' | 'credits');
                  setPage(1);
                }}
              >
                <Tab value="all" label={`All Customers (${customers.length})`} />
                <Tab value="credits" label={`Credit Dues (${pendingCount})`} />
              </TabList>

              {sortedRows.length === 0 ? (
                <Center axis="both" width="100%" minHeight="320px">
                  <EmptyState
                    icon={<Icon icon={Users} size="md" />}
                    title="No customers found"
                    description="Create guest profiles to track delivery addresses and Khata credit balances."
                    isCompact
                  />
                </Center>
              ) : (
                <Card padding={0} width="100%">
                  <Table
                    aria-label="Customers"
                    columns={columns}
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
          sortedRows.length > 0 ? (
            <TablePagination
              page={safePage}
              pageSize={pageSize}
              totalItems={sortedRows.length}
              onPageChange={setPage}
              onPageSizeChange={(n) => {
                setPageSize(n);
                setPage(1);
              }}
            />
          ) : undefined
        }
      />

      <SidePane
        isOpen={Boolean(activeCustomer)}
        onOpenChange={(open) => {
          if (!open) setSelectedCustomerId(null);
        }}
        title={activeCustomer?.display_name ?? 'Customer'}
        subtitle={
          activeCustomer
            ? `${activeCustomer.phone_e164 || 'No phone'}${activeCustomer.email ? ` · ${activeCustomer.email}` : ''}`
            : undefined
        }
        footer={
          activeCustomer && (
            <HStack justify="between" vAlign="center" width="100%">
              <Button
                label="Edit Profile"
                variant="secondary"
                size="sm"
                icon={<Icon icon={Pencil} size="sm" />}
                onClick={() => openEdit(activeCustomer)}
              />
              {activeCustomer.credit_balance_minor > 0 && (
                <Button
                  label="Collect Khata"
                  variant="primary"
                  size="sm"
                  icon={<Icon icon={Wallet} size="sm" />}
                  onClick={() => {
                    setSettleMajor(
                      (activeCustomer.credit_balance_minor / minorScale).toFixed(
                        outlet?.minor_unit_decimals ?? 2
                      )
                    );
                    setIsSettleOpen(true);
                  }}
                />
              )}
            </HStack>
          )
        }
      >
        {activeCustomer && (
          <VStack gap={4} width="100%">
            <HStack justify="between" width="100%">
              <Text type="body" size="sm">
                Credit Balance:{' '}
                <strong>
                  {formatMinor(
                    activeCustomer.credit_balance_minor,
                    outlet?.currency_symbol,
                    outlet?.minor_unit_decimals
                  )}
                </strong>
              </Text>
              <Text type="body" size="sm" color="secondary">
                Limit:{' '}
                {formatMinor(
                  activeCustomer.credit_limit_minor,
                  outlet?.currency_symbol,
                  outlet?.minor_unit_decimals
                )}
              </Text>
            </HStack>

            <TabList
              value={drawerTab}
              onChange={(v) => setDrawerTab(v as 'khata' | 'addresses')}
              size="sm"
            >
              <Tab value="khata" label={`Khata Ledger (${ledger.length})`} />
              <Tab value="addresses" label={`Addresses (${activeCustomer.addresses.length})`} />
            </TabList>

            {drawerTab === 'khata' ? (
              ledger.length === 0 ? (
                <Text type="supporting" color="secondary" size="sm">
                  No credit ledger entries yet.
                </Text>
              ) : (
                <List density="compact" hasDividers edge="flush">
                  {ledger.map((row) => (
                    <ListItem
                      key={row.id}
                      itemKey={row.id}
                      label={`${row.entry_type}${row.tender_type ? ` (${row.tender_type})` : ''}`}
                      description={`${row.created_at.slice(0, 19).replace('T', ' ')}${row.note ? ` · ${row.note}` : ''}`}
                      endContent={
                        <Text type="body" weight="bold" size="sm" hasTabularNumbers>
                          {formatMinor(row.amount_minor, outlet?.currency_symbol, outlet?.minor_unit_decimals)}
                        </Text>
                      }
                    />
                  ))}
                </List>
              )
            ) : (
              <VStack gap={2} width="100%">
                <Button
                  label="Add Address"
                  variant="secondary"
                  size="sm"
                  icon={<Icon icon={MapPin} size="sm" />}
                  onClick={() => setIsAddrOpen(true)}
                />
                <List density="compact" hasDividers edge="flush">
                  {activeCustomer.addresses.map((addr) => (
                    <ListItem
                      key={addr.id}
                      itemKey={addr.id}
                      label={
                        <HStack gap={1.5} vAlign="center">
                          <Text type="body" size="sm" weight="semibold">
                            {addr.label}
                          </Text>
                          {addr.is_default && <Badge label="Default" variant="info" />}
                        </HStack>
                      }
                      description={addr.address_line}
                      endContent={
                        <IconButton
                          label="Delete"
                          variant="ghost"
                          size="sm"
                          icon={<Icon icon={Trash2} size="sm" />}
                          onClick={() => deleteAddrMutation.mutate(addr.id)}
                        />
                      }
                    />
                  ))}
                </List>
              </VStack>
            )}
          </VStack>
        )}
      </SidePane>

      <FormDialog
        isOpen={isCustOpen}
        onClose={() => setIsCustOpen(false)}
        title={editing ? 'Edit Customer' : 'New Customer'}
        submitLabel="Save"
        isSubmitDisabled={!displayName.trim()}
        isSubmitting={saveCustMutation.isPending}
        onSubmit={() => saveCustMutation.mutate()}
      >
        <TextInput label="Full Name" value={displayName} onChange={setDisplayName} width="100%" />
        <TextInput label="Phone (E.164)" value={phone} onChange={setPhone} width="100%" />
        <TextInput label="Email" value={email} onChange={setEmail} width="100%" />
        <TextInput label={`Credit Limit (${outlet?.currency_symbol ?? ''})`} value={creditLimitMajor} onChange={setCreditLimitMajor} width="100%" />
        <Switch label="Allow Credit (Khata)" value={isCreditAllowed} onChange={setIsCreditAllowed} />
        <Switch label="Block Account" value={isBlocked} onChange={setIsBlocked} />
        <TextInput label="Notes" value={notes} onChange={setNotes} width="100%" />
      </FormDialog>

      <FormDialog
        isOpen={isAddrOpen}
        onClose={() => setIsAddrOpen(false)}
        title="Add Delivery Address"
        submitLabel="Add"
        isSubmitDisabled={!addrLine.trim()}
        isSubmitting={addAddrMutation.isPending}
        onSubmit={() => addAddrMutation.mutate()}
      >
        <TextInput label="Label (Home / Office)" value={addrLabel} onChange={setAddrLabel} width="100%" />
        <TextInput label="Address Line" value={addrLine} onChange={setAddrLine} width="100%" />
        <CheckboxInput label="Default delivery address" value={addrDefault} onChange={setAddrDefault} />
      </FormDialog>

      <FormDialog
        isOpen={isSettleOpen}
        onClose={() => setIsSettleOpen(false)}
        title="Settle Khata Credit Balance"
        submitLabel="Record Settlement"
        isSubmitting={settleMutation.isPending}
        onSubmit={() => settleMutation.mutate()}
      >
        <TextInput label="Payment Amount" value={settleMajor} onChange={setSettleMajor} width="100%" />
        <Selector
          label="Payment Method"
          options={['CASH', 'UPI', 'CARD'].map((t) => ({ value: t, label: t }))}
          value={settleTender}
          onChange={setSettleTender}
          width="100%"
        />
        <TextInput label="Note / Reference" value={settleNote} onChange={setSettleNote} width="100%" />
      </FormDialog>
    </>
  );
}
