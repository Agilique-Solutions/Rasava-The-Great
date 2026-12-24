import { useEffect, useMemo, useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Divider } from '@astryxdesign/core/Divider';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, Layout, LayoutContent, LayoutFooter, StackItem, VStack } from '@astryxdesign/core/Layout';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Selector } from '@astryxdesign/core/Selector';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { CreditCard, Plus, Trash2 } from 'lucide-react';
import { formatMinor } from '@/lib/permissions';
import { findCustomerByPhone } from '@/lib/presenters';
import type {
  CustomerDto,
  OutletSettingsDto,
  PaymentMethodDto,
  TaxComponentAmount,
} from '@/lib/types';

export interface SettleSplitTenderDraft {
  id: string;
  tenderType: string;
  amountMajor: number;
  tipMajor: number;
  pspRef: string;
}

export interface SettlePaymentDialogProps {
  isOpen: boolean;
  onClose: () => void;
  orderLabel: string;
  outlet?: OutletSettingsDto;
  subtotalMinor: number;
  chargesMinor: number;
  discountMinor: number;
  roundOffMinor?: number;
  taxBreakdown: TaxComponentAmount[];
  grandTotalMinor: number;
  alreadyPaidMinor: number;
  hasStagedItems: boolean;
  guestPhone: string;
  onChangeGuestPhone: (val: string) => void;
  guestName: string;
  onChangeGuestName: (val: string) => void;
  customers?: CustomerDto[];
  selectedCustomerId?: string | null;
  onSelectCustomerId?: (customerId: string | null) => void;
  paymentMethods: PaymentMethodDto[];
  allowB2b?: boolean;
  isSettling: boolean;
  errorMessage?: string | null;
  onConfirmSettle: (payload: {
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
  }) => void;
}

export function SettlePaymentDialog({
  isOpen,
  onClose,
  orderLabel,
  outlet,
  subtotalMinor,
  chargesMinor,
  discountMinor,
  roundOffMinor = 0,
  taxBreakdown,
  grandTotalMinor,
  alreadyPaidMinor,
  hasStagedItems,
  guestPhone,
  onChangeGuestPhone,
  guestName,
  onChangeGuestName,
  customers = [],
  selectedCustomerId = null,
  onSelectCustomerId,
  paymentMethods,
  allowB2b = true,
  isSettling,
  errorMessage,
  onConfirmSettle,
}: SettlePaymentDialogProps) {
  const decimals = outlet?.minor_unit_decimals ?? 2;
  const scale = 10 ** decimals;
  const sym = outlet?.currency_symbol ?? '₹';

  const activeMethods = useMemo<PaymentMethodDto[]>(() => {
    const active = paymentMethods.filter((m) => m.is_active);
    if (active.length > 0) return active;
    return [
      {
        code: 'CASH',
        name: 'Cash',
        is_credit: false,
        requires_reference: false,
        requires_customer: false,
        is_active: true,
        display_order: 1,
      },
      {
        code: 'UPI_STATIC_REF',
        name: 'UPI QR / Ref',
        is_credit: false,
        requires_reference: false,
        requires_customer: false,
        is_active: true,
        display_order: 2,
      },
      {
        code: 'CARD_EDC',
        name: 'Card / EDC',
        is_credit: false,
        requires_reference: false,
        requires_customer: false,
        is_active: true,
        display_order: 3,
      },
    ];
  }, [paymentMethods]);

  const methodMap = useMemo(
    () => new Map(activeMethods.map((m) => [m.code, m])),
    [activeMethods]
  );

  const balanceDueMinor = Math.max(0, grandTotalMinor - alreadyPaidMinor);
  const balanceDueMajor = Number((balanceDueMinor / scale).toFixed(decimals));

  const [mode, setMode] = useState<'single' | 'split'>('single');
  const [singleMethod, setSingleMethod] = useState(activeMethods[0]?.code ?? 'CASH');
  const [singleRef, setSingleRef] = useState('');
  const [tipMajor, setTipMajor] = useState<number>(0);
  const [cashTendered, setCashTendered] = useState<number | undefined>(undefined);
  const [splits, setSplits] = useState<SettleSplitTenderDraft[]>([]);
  const [isB2b, setIsB2b] = useState(false);
  const [buyerTaxId, setBuyerTaxId] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    const defCode = activeMethods[0]?.code ?? 'CASH';
    const secCode = activeMethods[1]?.code ?? defCode;
    setMode('single');
    setSingleMethod(defCode);
    setSingleRef('');
    setTipMajor(0);
    setCashTendered(undefined);
    setIsB2b(false);
    setBuyerTaxId('');
    const half = Math.round(balanceDueMinor / 2) / scale;
    const rest = Number(((balanceDueMinor - Math.round(balanceDueMinor / 2)) / scale).toFixed(decimals));
    setSplits([
      { id: 'sp-1', tenderType: defCode, amountMajor: half, tipMajor: 0, pspRef: '' },
      { id: 'sp-2', tenderType: secCode, amountMajor: rest, tipMajor: 0, pspRef: '' },
    ]);
  }, [activeMethods, balanceDueMinor, decimals, isOpen, scale]);

  const selectedCfg = methodMap.get(singleMethod);
  const isCashSelected =
    mode === 'single' &&
    (singleMethod.toUpperCase().includes('CASH') || selectedCfg?.code === 'CASH');
  const showSingleRef =
    selectedCfg?.requires_reference ||
    singleMethod.toUpperCase().includes('UPI') ||
    singleMethod.toUpperCase().includes('CARD');

  const needsCustomer =
    balanceDueMinor > 0 &&
    (mode === 'split'
      ? splits.some((s) => {
          const cfg = methodMap.get(s.tenderType);
          return s.amountMajor > 0 && (cfg?.is_credit || cfg?.requires_customer);
        })
      : Boolean(selectedCfg?.is_credit || selectedCfg?.requires_customer));

  const creditAmountMinor = useMemo(() => {
    if (balanceDueMinor <= 0) return 0;
    if (mode === 'split') {
      return splits.reduce((sum, s) => {
        const cfg = methodMap.get(s.tenderType);
        return cfg?.is_credit ? sum + Math.round((s.amountMajor || 0) * scale) : sum;
      }, 0);
    }
    return selectedCfg?.is_credit ? balanceDueMinor : 0;
  }, [balanceDueMinor, methodMap, mode, scale, selectedCfg?.is_credit, splits]);

  const usesCredit = creditAmountMinor > 0;

  const matchedCustomer = useMemo(() => {
    if (selectedCustomerId) {
      return customers.find((c) => c.id === selectedCustomerId) ?? null;
    }
    return findCustomerByPhone(customers, guestPhone);
  }, [customers, guestPhone, selectedCustomerId]);

  const creditValidationError = useMemo(() => {
    if (!usesCredit) return null;
    if (!matchedCustomer) {
      return 'Select or match an existing customer account for Credit / Khata.';
    }
    if (matchedCustomer.is_blocked) {
      return `${matchedCustomer.display_name} is blocked from credit.`;
    }
    if (!matchedCustomer.is_credit_allowed) {
      return `Credit is not enabled for ${matchedCustomer.display_name}.`;
    }
    if (
      matchedCustomer.credit_limit_minor > 0 &&
      matchedCustomer.credit_balance_minor + creditAmountMinor >
        matchedCustomer.credit_limit_minor
    ) {
      return `Exceeds credit limit (${formatMinor(matchedCustomer.credit_limit_minor, sym, decimals)}).`;
    }
    return null;
  }, [creditAmountMinor, decimals, matchedCustomer, sym, usesCredit]);

  const splitSumMinor = splits.reduce((acc, s) => acc + Math.round((s.amountMajor || 0) * scale), 0);
  const splitRemainingMinor = balanceDueMinor - splitSumMinor;
  const splitValid =
    balanceDueMinor === 0 ||
    mode !== 'split' ||
    (splits.length >= 2 &&
      splits.every((s) => {
        const cfg = methodMap.get(s.tenderType);
        const refOk = !cfg?.requires_reference || s.pspRef.trim().length > 0;
        return Number.isFinite(s.amountMajor) && s.amountMajor > 0 && refOk;
      }) &&
      Math.abs(splitRemainingMinor) <= 1);

  const singleRefValid =
    balanceDueMinor === 0 ||
    mode !== 'single' ||
    !selectedCfg?.requires_reference ||
    singleRef.trim().length > 0;

  const cashValid =
    balanceDueMinor === 0 ||
    !isCashSelected ||
    cashTendered === undefined ||
    Math.round(cashTendered * scale) >= balanceDueMinor;

  const hasValidCustomer =
    !needsCustomer ||
    Boolean(matchedCustomer) ||
    guestPhone.replace(/\D+/g, '').length >= 7;

  const cashDeltaMajor =
    cashTendered !== undefined ? Number((cashTendered - balanceDueMajor).toFixed(decimals)) : 0;

  const b2bValid = !allowB2b || !isB2b || buyerTaxId.trim().length > 0;

  const canConfirm =
    !isSettling &&
    splitValid &&
    singleRefValid &&
    cashValid &&
    hasValidCustomer &&
    b2bValid &&
    !creditValidationError;

  const handleConfirm = () => {
    const custId = matchedCustomer?.id ?? selectedCustomerId ?? null;
    const supplyFields = allowB2b
      ? {
          supply_type: (isB2b ? 'B2B' : 'B2C') as 'B2C' | 'B2B',
          buyer_tax_id: isB2b ? buyerTaxId.trim() || null : null,
        }
      : {};
    if (balanceDueMinor === 0) {
      onConfirmSettle({
        customer_id: custId,
        ...supplyFields,
        tenders: [],
      });
      return;
    }
    if (mode === 'split') {
      onConfirmSettle({
        customer_id: custId,
        ...supplyFields,
        tenders: splits.map((s) => {
          const amt = Math.round(s.amountMajor * scale);
          const isCash = s.tenderType.toUpperCase().includes('CASH');
          return {
            tender_type: s.tenderType,
            amount_minor: amt,
            tendered_minor: isCash ? amt : undefined,
            tip_minor: Math.round((s.tipMajor || 0) * scale),
            psp_ref: s.pspRef.trim() || undefined,
            customer_id: methodMap.get(s.tenderType)?.is_credit ? custId : undefined,
          };
        }),
      });
      return;
    }
    const tenderedMinor = isCashSelected
      ? Math.max(balanceDueMinor, Math.round((cashTendered ?? balanceDueMajor) * scale))
      : undefined;
    onConfirmSettle({
      customer_id: custId,
      ...supplyFields,
      tenders: [
        {
          tender_type: singleMethod,
          amount_minor: balanceDueMinor,
          tendered_minor: tenderedMinor,
          tip_minor: Math.round((tipMajor || 0) * scale),
          psp_ref: singleRef.trim() || undefined,
          customer_id: selectedCfg?.is_credit ? custId : undefined,
        },
      ],
    });
  };

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={(open) => !open && onClose()}
      purpose="form"
      width={480}
    >
      <Layout
        header={
          <DialogHeader
            title="Settle Payment"
            subtitle={
              alreadyPaidMinor > 0
                ? `${orderLabel} · Balance Due ${formatMinor(balanceDueMinor, sym, decimals)}`
                : `${orderLabel} · Total ${formatMinor(grandTotalMinor, sym, decimals)}`
            }
            onOpenChange={(open) => !open && onClose()}
            hasDivider
          />
        }
        content={
          <LayoutContent padding={4} isScrollable>
            <VStack gap={3} width="100%">
              {errorMessage && (
                <Banner status="error" title="Settlement Failed" description={errorMessage} />
              )}

              {hasStagedItems && (
                <Banner
                  status="info"
                  container="section"
                  title="Unsent items in cart"
                  description="New staged items will be sent as a KOT automatically before settling."
                />
              )}

              <Card variant="muted" padding={3} elevation="none" width="100%">
                <VStack gap={1} width="100%">
                  <HStack justify="between" width="100%">
                    <Text type="supporting" size="sm" color="secondary">
                      Subtotal
                    </Text>
                    <Text type="body" size="sm" hasTabularNumbers>
                      {formatMinor(subtotalMinor, sym, decimals)}
                    </Text>
                  </HStack>
                  {chargesMinor > 0 && (
                    <HStack justify="between" width="100%">
                      <Text type="supporting" size="sm" color="secondary">
                        Additional Charges
                      </Text>
                      <Text type="body" size="sm" hasTabularNumbers>
                        {formatMinor(chargesMinor, sym, decimals)}
                      </Text>
                    </HStack>
                  )}
                  {discountMinor > 0 && (
                    <HStack justify="between" width="100%">
                      <Text type="supporting" size="sm" color="secondary">
                        Discount
                      </Text>
                      <Text type="body" size="sm" hasTabularNumbers>
                        -{formatMinor(discountMinor, sym, decimals)}
                      </Text>
                    </HStack>
                  )}
                  {taxBreakdown.map((t) => (
                    <HStack key={`${t.code}-${t.rate_bps}`} justify="between" width="100%">
                      <Text type="supporting" size="sm" color="secondary">
                        {t.name} ({(t.rate_bps / 100).toFixed(2)}%)
                      </Text>
                      <Text type="body" size="sm" hasTabularNumbers>
                        {formatMinor(t.amount_minor, sym, decimals)}
                      </Text>
                    </HStack>
                  ))}
                  {roundOffMinor !== 0 && (
                    <HStack justify="between" width="100%">
                      <Text type="supporting" size="sm" color="secondary">
                        Round Off
                      </Text>
                      <Text type="body" size="sm" hasTabularNumbers>
                        {roundOffMinor > 0 ? '+' : '-'}
                        {formatMinor(Math.abs(roundOffMinor), sym, decimals)}
                      </Text>
                    </HStack>
                  )}
                  <Divider />
                  <HStack justify="between" vAlign="center" width="100%">
                    <Text type="body" size="base" weight="semibold">
                      Payable Balance
                    </Text>
                    <Text type="body" size="lg" weight="bold" hasTabularNumbers>
                      {formatMinor(balanceDueMinor, sym, decimals)}
                    </Text>
                  </HStack>
                </VStack>
              </Card>

              {balanceDueMinor === 0 ? (
                <Banner
                  status="info"
                  container="section"
                  title="Zero payable balance"
                  description="No payment collection required. Confirming will mark the order settled and release the table."
                />
              ) : (
                <>
                  <SegmentedControl
                    label="Payment Mode"
                    value={mode}
                    onChange={(v) => setMode(v as 'single' | 'split')}
                  >
                    <SegmentedControlItem label="Single Tender" value="single" />
                    <SegmentedControlItem label="Split Tender" value="split" />
                  </SegmentedControl>

                  {mode === 'single' ? (
                    <VStack gap={2} width="100%">
                      <HStack gap={2} width="100%">
                        <StackItem size="fill">
                          <Selector
                            label="Payment Method"
                            value={singleMethod}
                            options={activeMethods.map((m) => ({
                              value: m.code,
                              label: m.name,
                            }))}
                            onChange={(v) => setSingleMethod(String(v))}
                            width="100%"
                          />
                        </StackItem>
                        <StackItem size="fill">
                          <NumberInput
                            label={`Tip (${sym})`}
                            value={tipMajor}
                            min={0}
                            step={1}
                            onChange={(v) => setTipMajor(v ?? 0)}
                            width="100%"
                          />
                        </StackItem>
                      </HStack>

                      {isCashSelected && (
                        <Card variant="muted" padding={3} elevation="none" width="100%">
                          <VStack gap={2} width="100%">
                            <HStack gap={2} vAlign="end" width="100%">
                              <StackItem size="fill">
                                <NumberInput
                                  label={`Cash Received (${sym})`}
                                  placeholder={String(balanceDueMajor)}
                                  value={cashTendered}
                                  min={0}
                                  onChange={(v) => setCashTendered(v)}
                                  width="100%"
                                />
                              </StackItem>
                              <Button
                                label="Exact"
                                variant="secondary"
                                size="sm"
                                onClick={() => setCashTendered(balanceDueMajor)}
                              />
                            </HStack>
                            {cashTendered !== undefined && (
                              <HStack justify="between" width="100%">
                                <Text type="supporting" size="sm" color="secondary">
                                  {cashDeltaMajor >= 0 ? 'Change to Return' : 'Short by'}
                                </Text>
                                <Text
                                  type="body"
                                  weight="bold"
                                  size="sm"
                                  color={cashDeltaMajor >= 0 ? 'accent' : 'primary'}
                                  hasTabularNumbers
                                >
                                  {sym}
                                  {Math.abs(cashDeltaMajor).toFixed(decimals)}
                                </Text>
                              </HStack>
                            )}
                          </VStack>
                        </Card>
                      )}

                      {showSingleRef && (
                        <TextInput
                          label="Reference / Transaction ID"
                          isRequired={Boolean(selectedCfg?.requires_reference)}
                          isOptional={!selectedCfg?.requires_reference}
                          placeholder="UTR / Auth code..."
                          value={singleRef}
                          onChange={setSingleRef}
                          width="100%"
                        />
                      )}
                    </VStack>
                  ) : (
                    <VStack gap={2} width="100%">
                      {splits.map((sp, idx) => {
                        const cfg = methodMap.get(sp.tenderType);
                        const needsRef =
                          Boolean(cfg?.requires_reference) ||
                          sp.tenderType.toUpperCase().includes('UPI') ||
                          sp.tenderType.toUpperCase().includes('CARD');
                        return (
                          <Card key={sp.id} variant="muted" padding={2} elevation="none" width="100%">
                            <VStack gap={1.5} width="100%">
                              <HStack gap={2} vAlign="end" width="100%">
                                <StackItem size="fill">
                                  <Selector
                                    label={`Tender #${idx + 1}`}
                                    value={sp.tenderType}
                                    options={activeMethods.map((m) => ({
                                      value: m.code,
                                      label: m.name,
                                    }))}
                                    onChange={(v) =>
                                      setSplits((prev) =>
                                        prev.map((r) =>
                                          r.id === sp.id ? { ...r, tenderType: String(v) } : r
                                        )
                                      )
                                    }
                                    width="100%"
                                  />
                                </StackItem>
                                <StackItem size="fill">
                                  <NumberInput
                                    label={`Amount (${sym})`}
                                    value={sp.amountMajor}
                                    min={0}
                                    onChange={(v) =>
                                      setSplits((prev) =>
                                        prev.map((r) =>
                                          r.id === sp.id ? { ...r, amountMajor: v ?? 0 } : r
                                        )
                                      )
                                    }
                                    width="100%"
                                  />
                                </StackItem>
                                {splits.length > 2 && (
                                  <IconButton
                                    icon={<Icon icon={Trash2} size="sm" />}
                                    label="Remove split"
                                    variant="ghost"
                                    size="sm"
                                    onClick={() =>
                                      setSplits((prev) => prev.filter((r) => r.id !== sp.id))
                                    }
                                  />
                                )}
                              </HStack>
                              <HStack gap={2} vAlign="end" width="100%">
                                <StackItem size="fill">
                                  <NumberInput
                                    label={`Tip (${sym})`}
                                    value={sp.tipMajor}
                                    min={0}
                                    step={1}
                                    onChange={(v) =>
                                      setSplits((prev) =>
                                        prev.map((r) =>
                                          r.id === sp.id ? { ...r, tipMajor: v ?? 0 } : r
                                        )
                                      )
                                    }
                                    width="100%"
                                  />
                                </StackItem>
                                {needsRef && (
                                  <StackItem size="fill">
                                    <TextInput
                                      label="Reference"
                                      isRequired={Boolean(cfg?.requires_reference)}
                                      isOptional={!cfg?.requires_reference}
                                      placeholder="UTR / Auth code..."
                                      value={sp.pspRef}
                                      onChange={(v) =>
                                        setSplits((prev) =>
                                          prev.map((r) =>
                                            r.id === sp.id ? { ...r, pspRef: v } : r
                                          )
                                        )
                                      }
                                      width="100%"
                                    />
                                  </StackItem>
                                )}
                              </HStack>
                            </VStack>
                          </Card>
                        );
                      })}

                      <HStack justify="between" vAlign="center" width="100%">
                        <Button
                          label="Add Tender"
                          variant="ghost"
                          size="sm"
                          icon={<Icon icon={Plus} size="sm" />}
                          onClick={() =>
                            setSplits((prev) => [
                              ...prev,
                              {
                                id: `sp-${Date.now()}`,
                                tenderType: activeMethods[0]?.code ?? 'CASH',
                                amountMajor: Math.max(
                                  0,
                                  Number((splitRemainingMinor / scale).toFixed(decimals))
                                ),
                                tipMajor: 0,
                                pspRef: '',
                              },
                            ])
                          }
                        />
                        <Text
                          type="supporting"
                          size="sm"
                          color={Math.abs(splitRemainingMinor) <= 1 ? 'secondary' : 'primary'}
                          hasTabularNumbers
                        >
                          Remaining: {formatMinor(splitRemainingMinor, sym, decimals)}
                        </Text>
                      </HStack>
                    </VStack>
                  )}

                  {needsCustomer && (
                    <VStack gap={2} width="100%">
                      {customers.length > 0 && (
                        <Selector
                          label="Customer Account"
                          placeholder="Select registered customer..."
                          value={matchedCustomer?.id ?? ''}
                          options={[
                            { value: '', label: 'Walk-in / Phone Match' },
                            ...customers.map((c) => ({
                              value: c.id,
                              label: `${c.display_name}${c.phone_e164 ? ` · ${c.phone_e164}` : ''}`,
                            })),
                          ]}
                          onChange={(val) => {
                            const id = String(val);
                            const found = customers.find((c) => c.id === id) ?? null;
                            onSelectCustomerId?.(found ? found.id : null);
                            if (found) {
                              onChangeGuestName(found.display_name);
                              if (found.phone_e164) onChangeGuestPhone(found.phone_e164);
                            }
                          }}
                          width="100%"
                        />
                      )}
                      <HStack gap={2} width="100%">
                        <StackItem size="fill">
                          <TextInput
                            label="Customer Phone *"
                            placeholder="+91..."
                            value={guestPhone}
                            onChange={(val) => {
                              onChangeGuestPhone(val);
                              const found = findCustomerByPhone(customers, val);
                              if (found) {
                                onSelectCustomerId?.(found.id);
                                onChangeGuestName(found.display_name);
                              } else if (selectedCustomerId) {
                                onSelectCustomerId?.(null);
                              }
                            }}
                            isRequired
                            width="100%"
                          />
                        </StackItem>
                        <StackItem size="fill">
                          <TextInput
                            label="Customer Name"
                            value={guestName}
                            onChange={onChangeGuestName}
                            width="100%"
                          />
                        </StackItem>
                      </HStack>
                      {matchedCustomer && usesCredit && (
                        <Text type="supporting" size="xsm" color="secondary" hasTabularNumbers>
                          Credit Balance: {formatMinor(matchedCustomer.credit_balance_minor, sym, decimals)}
                          {matchedCustomer.credit_limit_minor > 0
                            ? ` / Limit ${formatMinor(matchedCustomer.credit_limit_minor, sym, decimals)}`
                            : ''}
                        </Text>
                      )}
                      {creditValidationError && (
                        <Banner
                          status="warning"
                          container="section"
                          title="Credit check"
                          description={creditValidationError}
                        />
                      )}
                    </VStack>
                  )}
                  {allowB2b && (
                    <VStack gap={1.5} width="100%">
                      <CheckboxInput
                        label="Corporate / B2B Tax Invoice"
                        value={isB2b}
                        onChange={(checked) => {
                          setIsB2b(checked);
                          if (!checked) setBuyerTaxId('');
                        }}
                      />
                      {isB2b && (
                        <TextInput
                          label="Buyer Tax ID (GSTIN / VAT ID) *"
                          placeholder="e.g. 27ABCDE1234F1Z5"
                          value={buyerTaxId}
                          onChange={setBuyerTaxId}
                          isRequired
                          width="100%"
                        />
                      )}
                    </VStack>
                  )}
                </>
              )}
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter padding={4} hasDivider>
            <HStack justify="end" gap={2} width="100%">
              <Button label="Cancel" variant="ghost" size="md" onClick={onClose} />
              <Button
                label={`Confirm & Settle · ${formatMinor(balanceDueMinor, sym, decimals)}`}
                variant="primary"
                size="md"
                icon={<Icon icon={CreditCard} size="sm" />}
                isDisabled={!canConfirm}
                isLoading={isSettling}
                onClick={handleConfirm}
              />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
