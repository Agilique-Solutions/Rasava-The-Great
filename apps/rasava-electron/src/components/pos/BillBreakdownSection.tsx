import { useMemo, useState, type ReactNode } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Link } from '@astryxdesign/core/Link';
import { Popover } from '@astryxdesign/core/Popover';
import { Text } from '@astryxdesign/core/Text';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { formatMinor } from '@/lib/permissions';
import type {
  AdditionalChargeDto,
  AppliedChargeView,
  OutletSettingsDto,
  TaxComponentAmount,
} from '@/lib/types';

function BreakdownRow({
  label,
  value,
  labelAction,
}: {
  label: string;
  value: string;
  labelAction?: ReactNode;
}) {
  return (
    <HStack justify="between" vAlign="center" width="100%">
      <HStack gap={1} vAlign="center" style={{ minWidth: 0 }}>
        <Text type="supporting" size="xsm" color="secondary">
          {label}
        </Text>
        {labelAction}
      </HStack>
      <Text type="body" size="xsm" hasTabularNumbers>
        {value}
      </Text>
    </HStack>
  );
}

export interface BillBreakdownSectionProps {
  channel: string;
  outlet?: OutletSettingsDto;
  subtotalMinor: number;
  stagedSubtotalMinor: number;
  discountMinor: number;
  chargesMinor: number;
  taxMinor: number;
  roundOffMinor?: number;
  taxBreakdown: TaxComponentAmount[];
  appliedCharges: AppliedChargeView[];
  selectedChargeIds: string[];
  onChangeChargeIds?: (nextIds: string[]) => void;
  isUpdatingCharges?: boolean;
  isBilledLocked?: boolean;
}

export function BillBreakdownSection({
  channel,
  outlet,
  subtotalMinor,
  stagedSubtotalMinor,
  discountMinor,
  chargesMinor,
  taxMinor,
  roundOffMinor = 0,
  taxBreakdown,
  appliedCharges,
  selectedChargeIds,
  onChangeChargeIds,
  isUpdatingCharges = false,
  isBilledLocked = false,
}: BillBreakdownSectionProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [isAddOpen, setIsAddOpen] = useState(false);

  const sym = outlet?.currency_symbol;
  const dec = outlet?.minor_unit_decimals;

  const availableCharges = useMemo<AdditionalChargeDto[]>(
    () =>
      (outlet?.additional_charges ?? []).filter(
        (c) =>
          c.is_active &&
          (c.applies_channels.length === 0 || c.applies_channels.includes(channel))
      ),
    [channel, outlet?.additional_charges]
  );

  const toggleCharge = (chargeId: string) => {
    if (!onChangeChargeIds) return;
    const exists = selectedChargeIds.includes(chargeId);
    const next = exists
      ? selectedChargeIds.filter((id) => id !== chargeId)
      : [...selectedChargeIds, chargeId];
    onChangeChargeIds(next);
    setIsAddOpen(false);
  };

  const collapsedSummary = [
    chargesMinor > 0 ? `+${formatMinor(chargesMinor, sym, dec)} chg` : '',
    taxMinor > 0 ? `${formatMinor(taxMinor, sym, dec)} tax` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <VStack gap={0} width="100%">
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
        onClick={() => setIsOpen((v) => !v)}
      >
        <Text type="label" size="xsm" color="secondary" weight="semibold">
          Charges & Tax
        </Text>
        <HStack gap={1.5} vAlign="center">
          {!isOpen && collapsedSummary && (
            <Text type="supporting" size="xsm" color="secondary" maxLines={1}>
              {collapsedSummary}
            </Text>
          )}
          <Icon icon={isOpen ? ChevronDown : ChevronUp} size="xsm" color="secondary" />
        </HStack>
      </HStack>

      {isOpen && (
        <VStack
          gap={1}
          width="100%"
          paddingInline={3}
          paddingBlock={2}
          style={{ borderBottom: '1px solid var(--color-border)' }}
        >
          <BreakdownRow
            label="Subtotal"
            value={formatMinor(subtotalMinor + stagedSubtotalMinor, sym, dec)}
          />
          {discountMinor > 0 && (
            <BreakdownRow
              label="Order Discount"
              value={`-${formatMinor(discountMinor, sym, dec)}`}
            />
          )}

          {appliedCharges.length > 0
            ? appliedCharges.map((ch) => (
                <BreakdownRow
                  key={ch.charge_id}
                  label={ch.name}
                  value={formatMinor(ch.amount_minor, sym, dec)}
                  labelAction={
                    onChangeChargeIds &&
                    !isBilledLocked && (
                      <IconButton
                        icon={<Icon icon={X} size="xsm" />}
                        label={`Remove ${ch.name}`}
                        variant="ghost"
                        size="sm"
                        isDisabled={isUpdatingCharges}
                        onClick={() => toggleCharge(ch.charge_id)}
                      />
                    )
                  }
                />
              ))
            : selectedChargeIds
                .map((id) => availableCharges.find((c) => c.id === id))
                .filter((c): c is AdditionalChargeDto => Boolean(c))
                .map((ch) => (
                  <BreakdownRow
                    key={ch.id}
                    label={`${ch.name}${
                      ch.calc_mode === 'PERCENT_SUBTOTAL'
                        ? ` (${(ch.value_minor_or_bps / 100).toFixed(2)}%)`
                        : ''
                    }`}
                    value={
                      ch.calc_mode === 'PERCENT_SUBTOTAL'
                        ? formatMinor(
                            Math.round(
                              (Math.max(0, subtotalMinor + stagedSubtotalMinor - discountMinor) *
                                ch.value_minor_or_bps) /
                                10000
                            ),
                            sym,
                            dec
                          )
                        : formatMinor(ch.value_minor_or_bps, sym, dec)
                    }
                    labelAction={
                      onChangeChargeIds &&
                      !isBilledLocked && (
                        <IconButton
                          icon={<Icon icon={X} size="xsm" />}
                          label={`Remove ${ch.name}`}
                          variant="ghost"
                          size="sm"
                          isDisabled={isUpdatingCharges}
                          onClick={() => toggleCharge(ch.id)}
                        />
                      )
                    }
                  />
                ))}

          {onChangeChargeIds && !isBilledLocked && (
            <HStack justify="start" width="100%">
              <Popover
                isOpen={isAddOpen}
                onOpenChange={setIsAddOpen}
                placement="above"
                alignment="start"
                presentation="adaptive"
                width={280}
                padding={3}
                label="Add Charge"
                content={
                  <VStack gap={2} width="100%">
                    <Text type="label" size="xsm" color="secondary" weight="semibold">
                      ADDITIONAL CHARGES
                    </Text>
                    {availableCharges.length > 0 ? (
                      <VStack gap={1} width="100%">
                        {availableCharges.map((ct) => {
                          const isAdded = selectedChargeIds.includes(ct.id);
                          const valLabel =
                            ct.calc_mode === 'PERCENT_SUBTOTAL'
                              ? `${(ct.value_minor_or_bps / 100).toFixed(2)}%`
                              : formatMinor(ct.value_minor_or_bps, sym, dec);
                          return (
                            <Button
                              key={ct.id}
                              label={`${ct.name} (${valLabel})`}
                              variant={isAdded ? 'secondary' : 'ghost'}
                              size="sm"
                              width="100%"
                              onClick={() => toggleCharge(ct.id)}
                            />
                          );
                        })}
                      </VStack>
                    ) : (
                      <Text type="supporting" size="xsm" color="secondary">
                        No active charges configured for {channel}. Add them in Settings.
                      </Text>
                    )}
                  </VStack>
                }
              >
                <Link type="supporting" size="xsm" color="primary" hasUnderline>
                  + Add Charge
                </Link>
              </Popover>
            </HStack>
          )}

          {taxBreakdown.map((tl) => (
            <BreakdownRow
              key={`${tl.code}-${tl.rate_bps}`}
              label={`${tl.name} (${(tl.rate_bps / 100).toFixed(2)}%)`}
              value={formatMinor(tl.amount_minor, sym, dec)}
            />
          ))}

          {roundOffMinor !== 0 && (
            <BreakdownRow
              label="Round Off"
              value={`${roundOffMinor > 0 ? '+' : '-'}${formatMinor(
                Math.abs(roundOffMinor),
                sym,
                dec
              )}`}
            />
          )}
        </VStack>
      )}
    </VStack>
  );
}
