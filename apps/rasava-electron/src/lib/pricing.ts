import type {
  AdditionalChargeDto,
  AppliedChargeView,
  CartLine,
  MenuItemDto,
  OrderDetailView,
  OutletSettingsDto,
  RoundOffMode,
  TaxComponentAmount,
  TaxComponentDef,
  TaxPricingMode,
} from '@/lib/types';

export interface EstimatedTaxBreakdownSummary {
  subtotalMinor: number;
  stagedSubtotalMinor: number;
  discountMinor: number;
  chargesMinor: number;
  taxMinor: number;
  roundOffMinor: number;
  unbilledTotalMinor: number;
  taxBreakdown: TaxComponentAmount[];
  charges: AppliedChargeView[];
}

export function lineAmountMinor(unitPriceMinor: number, qtyThousandths: number): number {
  const prod = unitPriceMinor * qtyThousandths;
  if (prod >= 0) {
    return Math.floor((prod + 500) / 1000);
  }
  return -Math.floor((-prod + 500) / 1000);
}

export function applyRoundOff(
  rawMinor: number,
  mode: RoundOffMode,
  minorDecimals: number
): { rounded: number; roundOff: number } {
  const unit = 10 ** Math.max(0, minorDecimals);
  const sign = rawMinor < 0 ? -1 : 1;
  const absRaw = Math.abs(rawMinor);
  let roundedAbs = absRaw;
  if (mode === 'NEAREST_WHOLE' && unit > 1) {
    roundedAbs = Math.floor((absRaw + Math.floor(unit / 2)) / unit) * unit;
  } else if (mode === 'NEAREST_HALF') {
    const half = Math.floor(unit / 2);
    if (half > 1) {
      roundedAbs = Math.floor((absRaw + Math.floor(half / 2)) / half) * half;
    }
  }
  const rounded = roundedAbs * sign;
  return { rounded, roundOff: rounded - rawMinor };
}

function allocateProportional(total: number, weights: number[]): number[] {
  if (weights.length === 0) return [];
  const weightSum = weights.reduce((acc, w) => acc + Math.abs(w), 0);
  if (total === 0 || weightSum === 0) {
    return weights.map(() => 0);
  }
  const sign = total < 0 ? -1 : 1;
  const absTotal = Math.abs(total);
  const alloc = weights.map((w) => Math.floor((absTotal * Math.abs(w)) / weightSum));
  const rem = weights.map((w, idx) => ({
    r: (absTotal * Math.abs(w)) % weightSum,
    idx,
  }));
  let leftover = absTotal - alloc.reduce((a, b) => a + b, 0);
  rem.sort((a, b) => (b.r !== a.r ? b.r - a.r : a.idx - b.idx));
  for (const item of rem) {
    if (leftover <= 0) break;
    alloc[item.idx] = (alloc[item.idx] ?? 0) + 1;
    leftover -= 1;
  }
  return sign < 0 ? alloc.map((v) => -v) : alloc;
}

function prorateMinor(totalDiscount: number, amounts: number[]): number[] {
  if (totalDiscount <= 0 || amounts.length === 0) {
    return amounts.map(() => 0);
  }
  const subtotal = amounts.reduce((a, b) => a + Math.max(0, b), 0);
  const clamped = Math.min(totalDiscount, subtotal);
  return allocateProportional(clamped, amounts.map((a) => Math.max(0, a)));
}

function resolveComponentsForItem(
  outlet: OutletSettingsDto | undefined,
  taxGroupId: string | null | undefined,
  taxRegime: string,
  taxRateBps: number
): TaxComponentDef[] {
  if (taxGroupId && outlet?.tax_groups) {
    const grp = outlet.tax_groups.find((g) => g.id === taxGroupId);
    if (grp && grp.components.length > 0) {
      return grp.components;
    }
  }
  const norm = taxRegime.trim().toUpperCase();
  if (norm === 'EXEMPT' || norm === 'EXEMPT_NIL' || norm === 'NIL' || taxRateBps <= 0) {
    return [];
  }
  return [
    {
      code: norm || 'TAX',
      name: norm || 'Tax',
      rate_bps: taxRateBps,
      applies_interstate_only: false,
      applies_intrastate_only: false,
    },
  ];
}

function resolveMenuItemTaxComps(
  item: MenuItemDto,
  outlet: OutletSettingsDto | undefined
): TaxComponentDef[] {
  const tg =
    item.tax_group_id ??
    outlet?.tax_groups.find((g) => g.is_default)?.id ??
    null;
  return resolveComponentsForItem(outlet, tg, item.tax_regime, item.tax_rate_bps);
}

interface GlobalLineInput {
  netMinor: number;
  pricingMode: TaxPricingMode;
  taxRegime: string;
  components: TaxComponentDef[];
  discountEligible: boolean;
}

function calculateTaxPreview(
  inputs: GlobalLineInput[],
  billDiscountMinor: number,
  outlet: OutletSettingsDto | undefined
): {
  itemTaxableMinor: number;
  chargeTaxableMinor: number;
  taxTotalMinor: number;
  roundOffMinor: number;
  totalMinor: number;
  breakdown: TaxComponentAmount[];
} {
  const taxEnabled = outlet?.tax_enabled ?? true;
  const isBillOfSupply = outlet?.tax_registration_type === 'COMPOSITION';
  const roundOffMode: RoundOffMode = outlet?.round_off_mode ?? 'NEAREST_WHOLE';
  const decimals = outlet?.minor_unit_decimals ?? 2;

  const discWeights = inputs.map((l) => (l.discountEligible ? l.netMinor : 0));
  const proratedDisc = prorateMinor(billDiscountMinor, discWeights);

  let itemTaxable = 0;
  let chargeTaxable = 0;
  let totalTax = 0;
  const agg = new Map<string, TaxComponentAmount>();

  inputs.forEach((line, idx) => {
    const afterDisc = Math.max(0, line.netMinor - (proratedDisc[idx] ?? 0));
    const normRegime = line.taxRegime.trim().toUpperCase();
    const exempt = normRegime === 'EXEMPT' || normRegime === 'EXEMPT_NIL' || normRegime === 'NIL';
    const activeComps =
      !taxEnabled || isBillOfSupply || exempt
        ? []
        : line.components.filter((c) => !c.applies_interstate_only && c.rate_bps > 0);
    const totalRateBps = activeComps.reduce((s, c) => s + c.rate_bps, 0);

    let taxable = afterDisc;
    let lineTaxPool = 0;
    if (totalRateBps > 0) {
      if (line.pricingMode === 'INCLUSIVE') {
        taxable = Math.floor((afterDisc * 10000 + (10000 + totalRateBps) / 2) / (10000 + totalRateBps));
        lineTaxPool = afterDisc - taxable;
      } else {
        lineTaxPool = Math.floor((afterDisc * totalRateBps + 5000) / 10000);
      }
    }

    const compAmounts =
      lineTaxPool > 0 && activeComps.length > 0
        ? allocateProportional(
            lineTaxPool,
            activeComps.map((c) => c.rate_bps)
          )
        : activeComps.map(() => 0);

    let lineTaxSum = 0;
    activeComps.forEach((comp, cIdx) => {
      const amt = compAmounts[cIdx] ?? 0;
      lineTaxSum += amt;
      const key = `${comp.code}:${comp.rate_bps}`;
      const prev = agg.get(key);
      if (prev) {
        prev.taxable_minor += taxable;
        prev.amount_minor += amt;
      } else {
        agg.set(key, {
          code: comp.code,
          name: comp.name,
          rate_bps: comp.rate_bps,
          taxable_minor: taxable,
          amount_minor: amt,
        });
      }
    });

    if (line.discountEligible) itemTaxable += taxable;
    else chargeTaxable += taxable;
    totalTax += lineTaxSum;
  });

  const rawTotal = itemTaxable + chargeTaxable + totalTax;
  const { rounded, roundOff } = applyRoundOff(rawTotal, roundOffMode, decimals);

  return {
    itemTaxableMinor: itemTaxable,
    chargeTaxableMinor: chargeTaxable,
    taxTotalMinor: totalTax,
    roundOffMinor: roundOff,
    totalMinor: rounded,
    breakdown: Array.from(agg.values()),
  };
}

export function resolveChargeAmount(
  ch: AdditionalChargeDto,
  netSubtotalMinor: number
): number {
  if (ch.calc_mode === 'PERCENT_SUBTOTAL') {
    return Math.floor((Math.max(0, netSubtotalMinor) * ch.value_minor_or_bps + 5000) / 10000);
  }
  return Math.max(0, ch.value_minor_or_bps);
}

/**
 * Computes live unbilled + staged Cart estimate using the exact same rules as
 * `rasava-local-server` (`compute_unbilled_order_summary` + `calculate_global_invoice_taxes`).
 */
export function estimateUnbilledWithStaged(params: {
  outlet: OutletSettingsDto | undefined;
  orderDetail: OrderDetailView | undefined;
  stagedCart: CartLine[];
  menuItems: MenuItemDto[];
  channel: string;
  selectedChargeIds: string[];
}): EstimatedTaxBreakdownSummary {
  const { outlet, orderDetail, stagedCart, menuItems, channel, selectedChargeIds } = params;
  const pricingMode: TaxPricingMode = outlet?.tax_pricing_mode ?? 'EXCLUSIVE';
  const menuMap = new Map(menuItems.map((m) => [m.id, m]));

  const resolveItemPrice = (item: MenuItemDto) =>
    item.channel_prices?.find((cp) => cp.channel_code === channel)?.price_minor ??
    item.base_price_minor;

  const stagedSubtotalRaw = stagedCart.reduce((acc, c) => {
    const modDelta = c.selected_modifiers.reduce((s, m) => s + m.price_delta_minor, 0);
    return acc + (resolveItemPrice(c.item) + modDelta) * c.qty;
  }, 0);

  // Fast path: if there are no staged cart items and we have authoritative backend orderDetail, return it directly!
  if (stagedCart.length === 0 && orderDetail) {
    return {
      subtotalMinor: orderDetail.preview_subtotal_minor,
      stagedSubtotalMinor: 0,
      discountMinor: orderDetail.preview_discount_minor ?? orderDetail.discount_minor,
      chargesMinor: orderDetail.preview_charges_minor,
      taxMinor: orderDetail.preview_tax_minor,
      roundOffMinor: orderDetail.preview_round_off_minor ?? 0,
      unbilledTotalMinor: orderDetail.preview_total_minor,
      taxBreakdown: orderDetail.preview_tax_breakdown,
      charges: orderDetail.applied_charges,
    };
  }

  // Build combined inputs across active unbilled backend items + staged cart items
  const inputs: GlobalLineInput[] = [];
  let allActiveGross = 0;

  for (const it of orderDetail?.items ?? []) {
    if (it.kot_status === 'VOID_AFTER_KOT') continue;
    if (!it.is_complimentary) {
      allActiveGross += Math.max(0, lineAmountMinor(it.unit_price_minor, it.qty_thousandths) - it.discount_minor);
    }
    const remTh = it.qty_thousandths - it.invoiced_qty_th;
    if (remTh <= 0) continue;
    const lineNet = it.is_complimentary
      ? 0
      : Math.max(0, lineAmountMinor(it.unit_price_minor, remTh) - it.discount_minor);
    const catalog = menuMap.get(it.menu_item_id);
    const comps = catalog
      ? resolveMenuItemTaxComps(catalog, outlet)
      : resolveComponentsForItem(outlet, null, it.tax_regime, it.tax_rate_bps);
    inputs.push({
      netMinor: lineNet,
      pricingMode,
      taxRegime: it.tax_regime,
      components: comps,
      discountEligible: true,
    });
  }

  for (const c of stagedCart) {
    const modDelta = c.selected_modifiers.reduce((s, m) => s + m.price_delta_minor, 0);
    const unitPrice = Math.max(0, resolveItemPrice(c.item) + modDelta);
    const netMinor = unitPrice * c.qty;
    allActiveGross += netMinor;
    inputs.push({
      netMinor,
      pricingMode,
      taxRegime: c.item.tax_regime,
      components: resolveMenuItemTaxComps(c.item, outlet),
      discountEligible: true,
    });
  }

  if (inputs.length === 0) {
    return {
      subtotalMinor: 0,
      stagedSubtotalMinor: 0,
      discountMinor: 0,
      chargesMinor: 0,
      taxMinor: 0,
      roundOffMinor: 0,
      unbilledTotalMinor: 0,
      taxBreakdown: [],
      charges: [],
    };
  }

  const unbilledDisc = orderDetail?.preview_discount_minor ?? orderDetail?.discount_minor ?? 0;
  const unbilledGross = inputs.reduce((s, l) => s + l.netMinor, 0);
  const clampedDisc = Math.min(unbilledDisc, unbilledGross);
  const orderDiscountTotal = orderDetail?.discount_minor ?? 0;
  const orderNetAfterDisc = Math.max(0, allActiveGross - orderDiscountTotal);

  const chargeViews: AppliedChargeView[] = [];
  const activeCharges = (outlet?.additional_charges ?? []).filter((ch) => ch.is_active);
  const prevCharges = orderDetail?.applied_charges ?? [];

  for (const ch of activeCharges) {
    const isChosen =
      orderDetail
        ? prevCharges.some((p) => p.charge_id === ch.id || p.code === ch.code)
        : selectedChargeIds.includes(ch.id) || selectedChargeIds.includes(ch.code);
    if (!isChosen) continue;

    const targetMinor = resolveChargeAmount(ch, orderNetAfterDisc);
    const prev = prevCharges.find((p) => p.charge_id === ch.id || p.code === ch.code);
    const invAmt = prev?.invoiced_amount_minor ?? 0;
    const remMinor = Math.max(0, targetMinor - invAmt);
    const comps = ch.tax_group_id
      ? resolveComponentsForItem(outlet, ch.tax_group_id, 'CHARGE_TAX', 0)
      : [];
    const regime = comps.length === 0 ? 'EXEMPT' : 'CHARGE_TAX';

    const targetPreview = calculateTaxPreview(
      [{ netMinor: targetMinor, pricingMode, taxRegime: regime, components: comps, discountEligible: false }],
      0,
      outlet
    );
    chargeViews.push({
      charge_id: ch.id,
      code: ch.code,
      name: ch.name,
      amount_minor: targetMinor,
      tax_minor: targetPreview.taxTotalMinor,
      invoiced_amount_minor: invAmt,
      invoiced_tax_minor: prev?.invoiced_tax_minor ?? 0,
    });

    if (remMinor > 0) {
      inputs.push({
        netMinor: remMinor,
        pricingMode,
        taxRegime: regime,
        components: comps,
        discountEligible: false,
      });
    }
  }

  const calc = calculateTaxPreview(inputs, clampedDisc, outlet);
  return {
    subtotalMinor: calc.itemTaxableMinor,
    stagedSubtotalMinor: stagedSubtotalRaw,
    discountMinor: clampedDisc,
    chargesMinor: calc.chargeTaxableMinor,
    taxMinor: calc.taxTotalMinor,
    roundOffMinor: calc.roundOffMinor,
    unbilledTotalMinor: calc.totalMinor,
    taxBreakdown: calc.breakdown,
    charges: chargeViews,
  };
}
