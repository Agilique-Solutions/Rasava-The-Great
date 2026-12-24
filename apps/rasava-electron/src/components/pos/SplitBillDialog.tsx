import { useEffect, useMemo, useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, Layout, LayoutContent, LayoutFooter, StackItem, VStack } from '@astryxdesign/core/Layout';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { RefreshCw, Scissors } from 'lucide-react';
import { formatMinor } from '@/lib/permissions';
import { isVoidKotStatus } from '@/lib/presenters';
import type {
  BatchSplitMode,
  InvoiceLineSplitInput,
  OrderItemView,
  OutletSettingsDto,
  SplitPreviewResponse,
} from '@/lib/types';

export interface SplitBillDialogProps {
  isOpen: boolean;
  onClose: () => void;
  orderLabel: string;
  outlet?: OutletSettingsDto;
  items: OrderItemView[];
  unbilledTotalMinor: number;
  hasStagedItems?: boolean;
  isConfirming?: boolean;
  errorMessage?: string | null;
  onPreviewSplit: (payload: {
    split: BatchSplitMode;
    split_labels: string[];
    supply_type?: 'B2C' | 'B2B';
    buyer_tax_id?: string | null;
  }) => Promise<SplitPreviewResponse>;
  onConfirmSplit: (payload: {
    split: BatchSplitMode;
    split_labels: string[];
    supply_type?: 'B2C' | 'B2B';
    buyer_tax_id?: string | null;
  }) => void;
}

export function SplitBillDialog({
  isOpen,
  onClose,
  orderLabel,
  outlet,
  items,
  unbilledTotalMinor,
  hasStagedItems = false,
  isConfirming = false,
  errorMessage,
  onPreviewSplit,
  onConfirmSplit,
}: SplitBillDialogProps) {
  const sym = outlet?.currency_symbol ?? '₹';
  const decimals = outlet?.minor_unit_decimals ?? 2;
  const minorScale = 10 ** decimals;

  const unbilledItems = useMemo(
    () =>
      items.filter(
        (it) => !isVoidKotStatus(it.kot_status) && it.qty_thousandths > it.invoiced_qty_th
      ),
    [items]
  );

  const [splitMode, setSplitMode] = useState<'EQUAL' | 'PERCENTAGES' | 'AMOUNTS' | 'ITEMS'>('EQUAL');
  const [equalParts, setEqualParts] = useState(2);
  const [percentSharesStr, setPercentSharesStr] = useState('50, 50');
  const [amountSharesStr, setAmountSharesStr] = useState('');
  const [itemSplitState, setItemSplitState] = useState<
    Record<string, { bucket: number; qty: number }>
  >({});
  const [preview, setPreview] = useState<SplitPreviewResponse | null>(null);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [isB2b, setIsB2b] = useState(false);
  const [buyerTaxId, setBuyerTaxId] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setSplitMode(unbilledItems.length >= 2 ? 'ITEMS' : 'EQUAL');
    setEqualParts(2);
    setPercentSharesStr('50, 50');
    const halfMajor = (Math.round(unbilledTotalMinor / 2) / minorScale).toFixed(decimals);
    const restMajor = ((unbilledTotalMinor - Math.round(unbilledTotalMinor / 2)) / minorScale).toFixed(
      decimals
    );
    setAmountSharesStr(unbilledTotalMinor > 0 ? `${halfMajor}, ${restMajor}` : '');
    const initialMap: Record<string, { bucket: number; qty: number }> = {};
    unbilledItems.forEach((it, idx) => {
      initialMap[it.id] = {
        bucket: (idx % 2) + 1,
        qty: Number(((it.qty_thousandths - it.invoiced_qty_th) / 1000).toFixed(3)),
      };
    });
    setItemSplitState(initialMap);
    setPreview(null);
    setLocalError(null);
    setIsB2b(false);
    setBuyerTaxId('');
  }, [decimals, isOpen, minorScale, unbilledItems, unbilledTotalMinor]);

  const validationError = useMemo(() => {
    if (!isOpen) return null;
    if (isB2b && !buyerTaxId.trim()) {
      return 'Enter Buyer Tax ID (GSTIN / VAT ID) for B2B split invoices.';
    }
    if (hasStagedItems) {
      if (splitMode === 'ITEMS' && unbilledItems.length === 0) {
        return 'Fire staged items to kitchen first to split by individual item, or use Equal / Percent / Amount.';
      }
      return null;
    }
    if (unbilledItems.length === 0) {
      return 'No unbilled items remaining to split.';
    }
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
      if (Math.abs(sum - 100) > 0.05) {
        return `Percentages must sum to 100% (currently ${sum.toFixed(2)}%).`;
      }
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
    const selectedCount = unbilledItems.reduce((cnt, it) => {
      const rem = (it.qty_thousandths - it.invoiced_qty_th) / 1000;
      const qty = itemSplitState[it.id]?.qty ?? rem;
    return qty > 0 ? cnt + 1 : cnt;
    }, 0);
    if (selectedCount === 0) return 'Select at least 1 unbilled item quantity.';
    return null;
  }, [
    amountSharesStr,
    buyerTaxId,
    equalParts,
    hasStagedItems,
    isB2b,
    isOpen,
    itemSplitState,
    percentSharesStr,
    splitMode,
    unbilledItems,
  ]);

  const buildPayload = (): {
    split: BatchSplitMode;
    split_labels: string[];
    supply_type: 'B2C' | 'B2B';
    buyer_tax_id: string | null;
  } => {
    const supply_type: 'B2C' | 'B2B' = isB2b ? 'B2B' : 'B2C';
    const buyer_tax_id = isB2b ? buyerTaxId.trim() || null : null;
    if (splitMode === 'EQUAL') {
      const parts = Math.max(2, Math.min(20, equalParts));
      return {
        split: { mode: 'EQUAL', parts },
        split_labels: Array.from({ length: parts }, (_, i) => `Split ${i + 1}/${parts}`),
        supply_type,
        buyer_tax_id,
      };
    }
    if (splitMode === 'PERCENTAGES') {
      const pcts = percentSharesStr
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0);
      return {
        split: { mode: 'PERCENTAGES', bps_shares: pcts.map((p) => Math.round(p * 100)) },
        split_labels: pcts.map((p, i) => `Split ${i + 1} (${p}%)`),
        supply_type,
        buyer_tax_id,
      };
    }
    if (splitMode === 'AMOUNTS') {
      const amts = amountSharesStr
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0);
      return {
        split: { mode: 'AMOUNTS', minor_shares: amts.map((a) => Math.round(a * minorScale)) },
        split_labels: amts.map((_, i) => `Split ${i + 1}`),
        supply_type,
        buyer_tax_id,
      };
    }
    const grouped = new Map<number, InvoiceLineSplitInput[]>();
    for (const item of unbilledItems) {
      const remTh = item.qty_thousandths - item.invoiced_qty_th;
      const entry = itemSplitState[item.id];
      const bucket = entry?.bucket ?? 1;
      const qtyTh =
        entry !== undefined
          ? Math.min(remTh, Math.max(0, Math.round(entry.qty * 1000)))
          : remTh;
      if (qtyTh <= 0) continue;
      const arr = grouped.get(bucket) ?? [];
      arr.push({ order_item_id: item.id, qty_thousandths: qtyTh });
      grouped.set(bucket, arr);
    }
    const entries = Array.from(grouped.entries()).sort((a, b) => a[0] - b[0]);
    return {
      split: { mode: 'ITEMS', groups: entries.map((e) => e[1]) },
      split_labels: entries.map((e) => `Split ${e[0]}`),
      supply_type,
      buyer_tax_id,
    };
  };

  const handlePreview = async () => {
    setLocalError(null);
    setIsPreviewing(true);
    try {
      const res = await onPreviewSplit(buildPayload());
      setPreview(res);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Unable to preview split');
    } finally {
      setIsPreviewing(false);
    }
  };

  const displayError = errorMessage || localError;

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={(open) => !open && onClose()}
      purpose="form"
      width={600}
    >
      <Layout
        header={
          <DialogHeader
            title="Split Bill"
            subtitle={`${orderLabel} · Unbilled ${formatMinor(unbilledTotalMinor, sym, decimals)}`}
            onOpenChange={(open) => !open && onClose()}
            hasDivider
          />
        }
        content={
          <LayoutContent padding={4} isScrollable>
            <VStack gap={3} width="100%">
              {displayError && (
                <Banner status="error" container="section" title="Split Error" description={displayError} />
              )}

              {hasStagedItems && (
                <Banner
                  status="info"
                  container="section"
                  title="Unsent cart items"
                  description="Staged items will be fired as a KOT before generating split bills."
                />
              )}

              <SegmentedControl
                value={splitMode}
                onChange={(v) => {
                  setSplitMode(v as 'EQUAL' | 'PERCENTAGES' | 'AMOUNTS' | 'ITEMS');
                  setPreview(null);
                  setLocalError(null);
                }}
                label="Split Method"
                layout="fill"
              >
                <SegmentedControlItem value="ITEMS" label="By Item" />
                <SegmentedControlItem value="EQUAL" label="Equal" />
                <SegmentedControlItem value="PERCENTAGES" label="Percent %" />
                <SegmentedControlItem value="AMOUNTS" label="By Amount" />
              </SegmentedControl>

              {splitMode === 'EQUAL' && (
                <VStack gap={2} width="100%">
                  <HStack gap={1.5} wrap="wrap">
                    {[2, 3, 4].map((n) => (
                      <Button
                        key={n}
                        label={`${n} Ways`}
                        variant={equalParts === n ? 'secondary' : 'ghost'}
                        size="sm"
                        onClick={() => {
                          setEqualParts(n);
                          setPreview(null);
                        }}
                      />
                    ))}
                  </HStack>
                  <NumberInput
                    label="Number of Equal Bills"
                    value={equalParts}
                    min={2}
                    max={20}
                    onChange={(v) => {
                      setEqualParts(v ?? 2);
                      setPreview(null);
                    }}
                    width="100%"
                  />
                </VStack>
              )}

              {splitMode === 'PERCENTAGES' && (
                <TextInput
                  label="Percentage Shares (comma-separated, sums to 100%)"
                  placeholder="50, 50"
                  value={percentSharesStr}
                  onChange={(v) => {
                    setPercentSharesStr(v);
                    setPreview(null);
                  }}
                  width="100%"
                />
              )}

              {splitMode === 'AMOUNTS' && (
                <TextInput
                  label={`Amount Shares (${sym})`}
                  placeholder="500, 350"
                  value={amountSharesStr}
                  onChange={(v) => {
                    setAmountSharesStr(v);
                    setPreview(null);
                  }}
                  width="100%"
                />
              )}

              {splitMode === 'ITEMS' && (
                <VStack gap={1.5} width="100%">
                  {unbilledItems.length === 0 ? (
                    <Text type="supporting" color="secondary" size="sm">
                      {hasStagedItems
                        ? 'Fire staged items or use Equal / Percent / Amount split once fired.'
                        : 'All fired items are already billed.'}
                    </Text>
                  ) : (
                    unbilledItems.map((item) => {
                      const maxQty = Number(
                        ((item.qty_thousandths - item.invoiced_qty_th) / 1000).toFixed(3)
                      );
                      const cur = itemSplitState[item.id] ?? { bucket: 1, qty: maxQty };
                      return (
                        <Card key={item.id} variant="muted" padding={2} elevation="none" width="100%">
                          <HStack justify="between" vAlign="center" gap={2} wrap="wrap" width="100%">
                            <StackItem size="fill">
                              <VStack gap={0}>
                                <Text type="body" size="sm" weight="medium">
                                  {item.name}
                                </Text>
                                <Text type="supporting" size="xsm" color="secondary" hasTabularNumbers>
                                  {maxQty} unbilled · {formatMinor(item.unit_price_minor, sym, decimals)}
                                </Text>
                              </VStack>
                            </StackItem>
                            <HStack gap={1} vAlign="center">
                              {[1, 2, 3, 4].map((b) => (
                                <Button
                                  key={b}
                                  label={`S${b}`}
                                  variant={cur.bucket === b ? 'primary' : 'ghost'}
                                  size="sm"
                                  onClick={() => {
                                    setItemSplitState((prev) => ({
                                      ...prev,
                                      [item.id]: {
                                        bucket: b,
                                        qty: prev[item.id]?.qty ?? maxQty,
                                      },
                                    }));
                                    setPreview(null);
                                  }}
                                />
                              ))}
                              <NumberInput
                                label="Qty"
                                isLabelHidden
                                value={cur.qty}
                                min={0}
                                max={maxQty}
                                step={1}
                                onChange={(v) => {
                                  setItemSplitState((prev) => ({
                                    ...prev,
                                    [item.id]: {
                                      bucket: prev[item.id]?.bucket ?? 1,
                                      qty: Math.min(maxQty, Math.max(0, v ?? 0)),
                                    },
                                  }));
                                  setPreview(null);
                                }}
                                width={76}
                              />
                              <NumberInput
                                label="Split #"
                                isLabelHidden
                                value={cur.bucket}
                                min={1}
                                max={8}
                                onChange={(v) => {
                                  setItemSplitState((prev) => ({
                                    ...prev,
                                    [item.id]: {
                                      bucket: Math.max(1, Math.min(8, v ?? 1)),
                                      qty: prev[item.id]?.qty ?? maxQty,
                                    },
                                  }));
                                  setPreview(null);
                                }}
                                width={68}
                              />
                            </HStack>
                          </HStack>
                        </Card>
                      );
                    })
                  )}
                </VStack>
              )}

              <VStack gap={1.5} width="100%">
                <CheckboxInput
                  label="Corporate / B2B Tax Invoices"
                  value={isB2b}
                  onChange={(checked) => {
                    setIsB2b(checked);
                    if (!checked) setBuyerTaxId('');
                    setPreview(null);
                  }}
                />
                {isB2b && (
                  <TextInput
                    label="Buyer Tax ID (GSTIN / VAT ID) *"
                    placeholder="e.g. 27ABCDE1234F1Z5"
                    value={buyerTaxId}
                    onChange={(v) => {
                      setBuyerTaxId(v);
                      setPreview(null);
                    }}
                    isRequired
                    width="100%"
                  />
                )}
              </VStack>

              {validationError && (
                <Banner status="warning" container="section" title={validationError} />
              )}

              {!hasStagedItems && unbilledItems.length > 0 && (
                <Button
                  label="Preview Split Totals"
                  variant="secondary"
                  size="sm"
                  icon={<Icon icon={RefreshCw} size="sm" />}
                  isDisabled={Boolean(validationError)}
                  isLoading={isPreviewing}
                  onClick={() => void handlePreview()}
                />
              )}

              {preview && (
                <VStack gap={1.5} width="100%">
                  {preview.parts.map((part) => (
                    <Card key={part.label} variant="muted" padding={3} elevation="none" width="100%">
                      <HStack justify="between" vAlign="center" width="100%">
                        <VStack gap={0.5}>
                          <Text type="body" size="sm" weight="semibold">
                            {part.label}
                          </Text>
                          <Text type="supporting" color="secondary" size="xsm" hasTabularNumbers>
                            Taxable {formatMinor(part.taxable_minor, sym, decimals)} + Tax{' '}
                            {formatMinor(part.tax_total_minor, sym, decimals)}
                          </Text>
                        </VStack>
                        <Text type="body" weight="bold" size="sm" hasTabularNumbers>
                          {formatMinor(part.total_minor, sym, decimals)}
                        </Text>
                      </HStack>
                    </Card>
                  ))}
                </VStack>
              )}
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter padding={4} hasDivider>
            <HStack justify="end" gap={2} width="100%">
              <Button label="Cancel" variant="ghost" size="md" onClick={onClose} />
              <Button
                label="Generate Split Bills"
                variant="primary"
                size="md"
                icon={<Icon icon={Scissors} size="sm" />}
                isDisabled={Boolean(validationError) || isConfirming}
                isLoading={isConfirming}
                onClick={() => onConfirmSplit(buildPayload())}
              />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
