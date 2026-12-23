import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Center } from '@astryxdesign/core/Center';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Grid } from '@astryxdesign/core/Grid';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, Layout, LayoutContent, VStack } from '@astryxdesign/core/Layout';
import { pixel, proportional, Table } from '@astryxdesign/core/Table';
import { Tab, TabList } from '@astryxdesign/core/TabList';
import { Heading, Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { BarChart3, Download, RefreshCw } from 'lucide-react';
import { useToast } from '@astryxdesign/core/Toast';
import { WorkspaceHeader } from '@/components/ui/WorkspaceHeader';
import { rasavaApi } from '@/lib/api';
import { formatMinor } from '@/lib/permissions';
import type { LoginResponse, OutletSettingsDto } from '@/lib/types';

function MetricCard({ label, value }: { label: string; value: string }) {
  return (
    <Card padding={4}>
      <VStack gap={1}>
        <Text type="supporting" size="sm" color="secondary">
          {label}
        </Text>
        <Heading level={3} weight="bold">
          {value}
        </Heading>
      </VStack>
    </Card>
  );
}

export function ReportsPage({
  serverUrl,
  session,
  outlet,
}: {
  serverUrl: string;
  session: LoginResponse;
  outlet?: OutletSettingsDto;
}) {
  const toast = useToast();
  const [tab, setTab] = useState<'SALES' | 'ITEMS' | 'TAX' | 'AUDIT'>('SALES');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  const { data: sales, refetch: refetchSales } = useQuery({
    queryKey: ['reports', 'sales', serverUrl, fromDate, toDate],
    queryFn: () => rasavaApi.getSalesReport(serverUrl, session.token, fromDate, toDate),
    enabled: tab === 'SALES',
  });

  const { data: itemsReport, refetch: refetchItems } = useQuery({
    queryKey: ['reports', 'items', serverUrl, fromDate, toDate],
    queryFn: () => rasavaApi.getItemsReport(serverUrl, session.token, fromDate, toDate),
    enabled: tab === 'ITEMS',
  });

  const { data: taxReport, refetch: refetchTax } = useQuery({
    queryKey: ['reports', 'tax', serverUrl, fromDate, toDate],
    queryFn: () => rasavaApi.getTaxReport(serverUrl, session.token, fromDate, toDate),
    enabled: tab === 'TAX',
  });

  const { data: auditReport, refetch: refetchAudit } = useQuery({
    queryKey: ['reports', 'audit', serverUrl, fromDate, toDate],
    queryFn: () => rasavaApi.getAuditReport(serverUrl, session.token, fromDate, toDate),
    enabled: tab === 'AUDIT',
  });

  const fmt = (minor: number) =>
    formatMinor(minor, outlet?.currency_symbol, outlet?.minor_unit_decimals);

  const refreshActive = () => {
    if (tab === 'SALES') void refetchSales();
    if (tab === 'ITEMS') void refetchItems();
    if (tab === 'TAX') void refetchTax();
    if (tab === 'AUDIT') void refetchAudit();
  };

  const handleExportCsv = async () => {
    if (!window.rasavaElectron) return;
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    let rows: string[][] = [];
    let defaultName = `rasava-${tab.toLowerCase()}-report.csv`;

    if (tab === 'SALES' && sales) {
      defaultName = `rasava-sales-${sales.from_date}_to_${sales.to_date}.csv`;
      rows = [
        ['Section', 'Name', 'Count', 'AmountMinor', 'ExtraMinor'],
        ['SUMMARY', 'NetSales', String(sales.orders_count), String(sales.net_sales_minor), '0'],
        ['SUMMARY', 'GrossSales', String(sales.invoices_count), String(sales.gross_sales_minor), '0'],
        ['SUMMARY', 'TaxCollected', '0', String(sales.tax_total_minor), '0'],
        ...sales.by_channel.map((c) => ['CHANNEL', c.channel, String(c.orders_count), String(c.gross_minor), '0']),
        ...sales.by_tender.map((t) => ['TENDER', t.tender_type, String(t.count), String(t.amount_minor), String(t.tips_minor)]),
      ];
    } else if (tab === 'ITEMS' && itemsReport) {
      defaultName = `rasava-items-${itemsReport.from_date}_to_${itemsReport.to_date}.csv`;
      rows = [
        ['MenuItemId', 'ItemName', 'Qty', 'GrossMinor'],
        ...itemsReport.rows.map((r) => [r.menu_item_id, r.item_name, String(r.qty_thousandths / 1000), String(r.gross_minor)]),
      ];
    } else if (tab === 'TAX' && taxReport) {
      defaultName = `rasava-tax-${taxReport.from_date}_to_${taxReport.to_date}.csv`;
      rows = [
        ['Code', 'Name', 'RatePercent', 'TaxableMinor', 'TaxMinor'],
        ...taxReport.rows.map((r) => [r.code, r.name, (r.rate_bps / 100).toFixed(2), String(r.taxable_minor), String(r.tax_amount_minor)]),
      ];
    } else if (tab === 'AUDIT' && auditReport) {
      defaultName = `rasava-audit-${auditReport.from_date}_to_${auditReport.to_date}.csv`;
      rows = [
        ['Kind', 'Reference', 'Actor', 'Approver', 'AmountMinor', 'Reason', 'OccurredAt'],
        ...auditReport.events.map((e) => [e.kind, e.reference, e.actor_name, e.approver_name ?? '', String(e.amount_minor), e.reason, e.occurred_at]),
      ];
    }

    if (rows.length === 0) return;
    const csv = rows.map((r) => r.map(esc).join(',')).join('\n');
    const saved = await window.rasavaElectron.saveTextFile({
      defaultName,
      content: csv,
    });
    if (saved.saved) {
      toast({ body: `Exported report to ${saved.filePath}` });
    }
  };

  const channelColumns = useMemo(
    () => [
      {
        key: 'channel',
        header: 'Channel',
        width: proportional(1),
        renderCell: (row: { channel: string; orders_count: number; gross_minor: number }) => (
          <Text type="body" size="sm" weight="medium">
            {row.channel}
          </Text>
        ),
      },
      {
        key: 'orders_count',
        header: 'Orders',
        width: pixel(90),
        align: 'end' as const,
        renderCell: (row: { orders_count: number }) => (
          <Text type="body" size="sm" hasTabularNumbers>
            {row.orders_count}
          </Text>
        ),
      },
      {
        key: 'gross_minor',
        header: 'Gross',
        width: pixel(120),
        align: 'end' as const,
        renderCell: (row: { gross_minor: number }) => (
          <Text type="body" size="sm" weight="semibold" hasTabularNumbers>
            {fmt(row.gross_minor)}
          </Text>
        ),
      },
    ],
    [outlet?.currency_symbol, outlet?.minor_unit_decimals]
  );

  const tenderColumns = useMemo(
    () => [
      {
        key: 'tender_type',
        header: 'Tender',
        width: proportional(1),
        renderCell: (row: { tender_type: string }) => (
          <Text type="body" size="sm" weight="medium">
            {row.tender_type}
          </Text>
        ),
      },
      {
        key: 'count',
        header: 'Txns',
        width: pixel(80),
        align: 'end' as const,
        renderCell: (row: { count: number }) => (
          <Text type="body" size="sm" hasTabularNumbers>
            {row.count}
          </Text>
        ),
      },
      {
        key: 'amount_minor',
        header: 'Amount',
        width: pixel(130),
        align: 'end' as const,
        renderCell: (row: { amount_minor: number; tips_minor: number }) => (
          <Text type="body" size="sm" weight="semibold" hasTabularNumbers>
            {fmt(row.amount_minor)}
            {row.tips_minor > 0 ? ` (+${fmt(row.tips_minor)})` : ''}
          </Text>
        ),
      },
    ],
    [outlet?.currency_symbol, outlet?.minor_unit_decimals]
  );

  const itemColumns = useMemo(
    () => [
      {
        key: 'item_name',
        header: 'Dish',
        width: proportional(1.5, { minWidth: 200 }),
        renderCell: (row: { item_name: string }) => (
          <Text type="body" size="sm" weight="medium">
            {row.item_name}
          </Text>
        ),
      },
      {
        key: 'qty_thousandths',
        header: 'Qty Sold',
        width: pixel(110),
        align: 'end' as const,
        renderCell: (row: { qty_thousandths: number }) => (
          <Text type="body" size="sm" hasTabularNumbers>
            {row.qty_thousandths / 1000}
          </Text>
        ),
      },
      {
        key: 'gross_minor',
        header: 'Gross Revenue',
        width: pixel(140),
        align: 'end' as const,
        renderCell: (row: { gross_minor: number }) => (
          <Text type="body" size="sm" weight="semibold" hasTabularNumbers>
            {fmt(row.gross_minor)}
          </Text>
        ),
      },
    ],
    [outlet?.currency_symbol, outlet?.minor_unit_decimals]
  );

  const taxColumns = useMemo(
    () => [
      {
        key: 'name',
        header: 'Tax Component',
        width: proportional(1.4, { minWidth: 180 }),
        renderCell: (row: { code: string; name: string }) => (
          <Text type="body" size="sm" weight="medium">
            {row.name} ({row.code})
          </Text>
        ),
      },
      {
        key: 'rate_bps',
        header: 'Rate',
        width: pixel(90),
        align: 'end' as const,
        renderCell: (row: { rate_bps: number }) => (
          <Text type="body" size="sm" hasTabularNumbers>
            {(row.rate_bps / 100).toFixed(2)}%
          </Text>
        ),
      },
      {
        key: 'taxable_minor',
        header: 'Taxable Base',
        width: pixel(140),
        align: 'end' as const,
        renderCell: (row: { taxable_minor: number }) => (
          <Text type="body" size="sm" hasTabularNumbers>
            {fmt(row.taxable_minor)}
          </Text>
        ),
      },
      {
        key: 'tax_amount_minor',
        header: 'Tax Collected',
        width: pixel(140),
        align: 'end' as const,
        renderCell: (row: { tax_amount_minor: number }) => (
          <Text type="body" size="sm" weight="bold" hasTabularNumbers>
            {fmt(row.tax_amount_minor)}
          </Text>
        ),
      },
    ],
    [outlet?.currency_symbol, outlet?.minor_unit_decimals]
  );

  const auditColumns = useMemo(
    () => [
      {
        key: 'kind',
        header: 'Event',
        width: pixel(130),
        renderCell: (row: { kind: string }) => <Badge label={row.kind} variant="warning" />,
      },
      {
        key: 'reference',
        header: 'Reference',
        width: pixel(150),
        renderCell: (row: { reference: string }) => (
          <Text type="body" size="sm" weight="semibold">
            {row.reference}
          </Text>
        ),
      },
      {
        key: 'actor_name',
        header: 'Staff / Reason',
        width: proportional(1.5, { minWidth: 220 }),
        renderCell: (row: { actor_name: string; approver_name: string | null; reason: string }) => (
          <VStack gap={0.5}>
            <Text type="body" size="sm">
              {row.actor_name}
              {row.approver_name ? ` (Approved: ${row.approver_name})` : ''}
            </Text>
            <Text type="supporting" color="secondary" size="xsm">
              {row.reason}
            </Text>
          </VStack>
        ),
      },
      {
        key: 'amount_minor',
        header: 'Amount',
        width: pixel(120),
        align: 'end' as const,
        renderCell: (row: { amount_minor: number }) => (
          <Text type="body" size="sm" weight="bold" hasTabularNumbers>
            {fmt(row.amount_minor)}
          </Text>
        ),
      },
    ],
    [outlet?.currency_symbol, outlet?.minor_unit_decimals]
  );

  return (
    <Layout
      height="fill"
      header={
        <WorkspaceHeader
          title="Reports & Analytics"
          endContent={
            <HStack gap={2} vAlign="center">
              <TextInput
                label="From date"
                isLabelHidden
                placeholder="From YYYY-MM-DD"
                value={fromDate}
                onChange={setFromDate}
                size="sm"
                width={145}
              />
              <TextInput
                label="To date"
                isLabelHidden
                placeholder="To YYYY-MM-DD"
                value={toDate}
                onChange={setToDate}
                size="sm"
                width={145}
              />
              <Button
                label="Refresh"
                variant="secondary"
                size="sm"
                icon={<Icon icon={RefreshCw} size="sm" />}
                onClick={refreshActive}
              />
              {window.rasavaElectron && (
                <Button
                  label="Export CSV"
                  variant="primary"
                  size="sm"
                  icon={<Icon icon={Download} size="sm" />}
                  onClick={() => void handleExportCsv()}
                />
              )}
            </HStack>
          }
        />
      }
      content={
        <LayoutContent padding={6} isScrollable>
      <VStack gap={5} width="100%">
        <TabList
          aria-label="Analytics report tabs"
          value={tab}
          onChange={(v) => setTab(v as 'SALES' | 'ITEMS' | 'TAX' | 'AUDIT')}
          size="sm"
          edge="outsetStart"
        >
          <Tab value="SALES" label="Sales Summary" />
          <Tab value="ITEMS" label="Item Sales Mix" />
          <Tab value="TAX" label="Tax Breakdown" />
          <Tab value="AUDIT" label="Void & Refund Audit" />
        </TabList>

        {tab === 'SALES' && sales && (
          <VStack gap={4} width="100%">
            <Text type="supporting" color="secondary" size="sm">
              Business period: {sales.from_date} to {sales.to_date}
            </Text>
            <Grid columns={{ minWidth: 200, repeat: 'fit' }} gap={4} width="100%">
              <MetricCard label={`Net Sales (${sales.orders_count} orders)`} value={fmt(sales.net_sales_minor)} />
              <MetricCard label="Gross Sales" value={fmt(sales.gross_sales_minor)} />
              <MetricCard label={`Tax Collected (${sales.invoices_count} bills)`} value={fmt(sales.tax_total_minor)} />
              <MetricCard label="Discounts & Refunds" value={`${fmt(sales.discounts_minor)} / ${fmt(sales.refunds_minor)}`} />
            </Grid>

            <Grid columns={{ minWidth: 320, max: 2, repeat: 'fit' }} gap={4} width="100%">
              <Card padding={0} width="100%">
                <Table
                  aria-label="Sales by channel"
                  columns={channelColumns}
                  data={sales.by_channel}
                  idKey="channel"
                  density="compact"
                />
              </Card>
              <Card padding={0} width="100%">
                <Table
                  aria-label="Sales by payment tender"
                  columns={tenderColumns}
                  data={sales.by_tender}
                  idKey="tender_type"
                  density="compact"
                />
              </Card>
            </Grid>
          </VStack>
        )}

        {tab === 'ITEMS' && itemsReport && (
          <VStack gap={3} width="100%">
            <HStack justify="between" vAlign="center" width="100%">
              <Text type="supporting" color="secondary" size="sm">
                {itemsReport.from_date} to {itemsReport.to_date}
              </Text>
              <Badge label={`Total ${fmt(itemsReport.total_gross_minor)}`} variant="info" />
            </HStack>
            {itemsReport.rows.length === 0 ? (
              <Center padding={6}>
                <EmptyState
                  icon={<Icon icon={BarChart3} size="md" />}
                  title="No item sales recorded"
                  description="No sold menu items found for this date range."
                  isCompact
                />
              </Center>
            ) : (
              <Card padding={0} width="100%">
                <Table
                  aria-label="Item Sales Mix"
                  columns={itemColumns}
                  data={itemsReport.rows}
                  idKey="menu_item_id"
                  density="compact"
                />
              </Card>
            )}
          </VStack>
        )}

        {tab === 'TAX' && taxReport && (
          <VStack gap={3} width="100%">
            <HStack justify="between" vAlign="center" width="100%">
              <Text type="supporting" color="secondary" size="sm">
                {taxReport.from_date} to {taxReport.to_date}
              </Text>
              <Badge
                label={`Taxable ${fmt(taxReport.total_taxable_minor)} · Tax ${fmt(taxReport.total_tax_minor)}`}
                variant="info"
              />
            </HStack>
            {taxReport.rows.length === 0 ? (
              <Center padding={6}>
                <EmptyState title="No taxable invoices" description="No tax ledger entries in this period." isCompact />
              </Center>
            ) : (
              <Card padding={0} width="100%">
                <Table
                  aria-label="Tax Breakdown"
                  columns={taxColumns}
                  data={taxReport.rows}
                  idKey="code"
                  density="compact"
                />
              </Card>
            )}
          </VStack>
        )}

        {tab === 'AUDIT' && auditReport && (
          <VStack gap={4} width="100%">
            <Grid columns={{ minWidth: 160, repeat: 'fit' }} gap={3} width="100%">
              <MetricCard label="Voids" value={String(auditReport.voided_items_count)} />
              <MetricCard label="Comps" value={String(auditReport.comp_items_count)} />
              <MetricCard label="Cancelled Orders" value={String(auditReport.cancelled_orders_count)} />
              <MetricCard label="Credit Notes" value={String(auditReport.credit_notes_count)} />
              <MetricCard label="Refunds" value={String(auditReport.refunds_count)} />
            </Grid>

            {auditReport.events.length === 0 ? (
              <Center padding={6}>
                <EmptyState title="Audit log clean" description="No voids, comps, cancellations, or refunds." isCompact />
              </Center>
            ) : (
              <Card padding={0} width="100%">
                <Table
                  aria-label="Audit Trail"
                  columns={auditColumns}
                  data={auditReport.events}
                  idKey={(row) => `${row.kind}-${row.reference}-${row.occurred_at}`}
                  density="compact"
                />
              </Card>
            )}
          </VStack>
        )}
      </VStack>
    </LayoutContent>
      }
    />
  );
}
