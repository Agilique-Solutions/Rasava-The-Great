use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::numbering::InvoiceDocType;
use crate::{CoreError, CoreResult};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SupplyType {
    B2c,
    B2b,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum TaxPricingMode {
    #[default]
    Exclusive,
    Inclusive,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum RoundOffMode {
    #[default]
    NearestWhole,
    NearestHalf,
    None,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TaxComponentDef {
    pub code: String,
    pub name: String,
    pub rate_bps: i32,
    #[serde(default)]
    pub applies_interstate_only: bool,
    #[serde(default)]
    pub applies_intrastate_only: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TaxComponentAmount {
    pub code: String,
    pub name: String,
    pub rate_bps: i32,
    pub taxable_minor: i64,
    pub amount_minor: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GlobalTaxLineInput {
    pub line_id: Uuid,
    pub name: String,
    pub tax_code: String,
    pub tax_regime: String,
    pub qty_thousandths: i64,
    /// Net amount after item-level discounts/comps, before bill-level discount proration (minor units).
    pub line_net_minor: i64,
    pub pricing_mode: TaxPricingMode,
    pub components: Vec<TaxComponentDef>,
    /// True for menu items eligible for bill-level discount proration; false for fixed charges.
    pub discount_eligible: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GlobalTaxLineOutput {
    pub line_id: Uuid,
    pub name: String,
    pub tax_code: String,
    pub tax_regime: String,
    pub qty_thousandths: i64,
    pub discount_eligible: bool,
    pub prorated_discount_minor: i64,
    pub taxable_minor: i64,
    pub tax_total_minor: i64,
    pub components: Vec<TaxComponentAmount>,
    pub line_total_minor: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GlobalInvoiceTaxSummary {
    pub lines: Vec<GlobalTaxLineOutput>,
    pub breakdown: Vec<TaxComponentAmount>,
    pub taxable_minor: i64,
    pub tax_total_minor: i64,
    pub round_off_minor: i64,
    pub total_minor: i64,
}

/// Divides `total_minor` equally across `ways` using largest-remainder integer math.
pub fn split_amount_minor(total_minor: i64, ways: usize) -> CoreResult<Vec<i64>> {
    if ways == 0 {
        return Err(CoreError::InvalidSplitCount(ways));
    }
    let sign = total_minor.signum();
    let abs_total = total_minor.unsigned_abs();
    let w = ways as u64;
    let base = (abs_total / w) as i64;
    let rem = (abs_total % w) as usize;
    let mut parts = vec![base * sign; ways];
    for part in parts.iter_mut().take(rem) {
        *part += sign;
    }
    Ok(parts)
}

/// Allocates signed `total` proportionally across `weights` using largest-remainder integer math.
pub fn allocate_proportional(total: i64, weights: &[i64]) -> CoreResult<Vec<i64>> {
    let weight_sum: i64 = weights
        .iter()
        .try_fold(0_i64, |acc, &x| acc.checked_add(x))
        .ok_or(CoreError::ArithmeticOverflow)?;
    if total == 0 || weights.is_empty() || weight_sum == 0 {
        return Ok(vec![0; weights.len()]);
    }

    let sign = total.signum();
    let abs_total = total.unsigned_abs();
    let mut allocated = Vec::with_capacity(weights.len());
    let mut remainders = Vec::with_capacity(weights.len());
    let mut sum = 0_i64;

    for (idx, &w) in weights.iter().enumerate() {
        let num = u128::from(abs_total) * u128::from(w.unsigned_abs());
        let den = u128::from(weight_sum.unsigned_abs());
        let share = (num / den) as i64;
        let rem = (num % den) as i64;
        allocated.push(share);
        remainders.push((rem, idx));
        sum += share;
    }

    let mut leftover = (abs_total as i64) - sum;
    remainders.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    for (_, idx) in remainders {
        if leftover <= 0 {
            break;
        }
        allocated[idx] += 1;
        leftover -= 1;
    }
    if sign < 0 {
        for v in &mut allocated {
            *v = -*v;
        }
    }
    Ok(allocated)
}

/// Prorates `total_discount` proportionally across `amounts` using largest-remainder minor-unit math.
pub fn prorate_minor(total_discount: i64, amounts: &[i64]) -> CoreResult<Vec<i64>> {
    let subtotal: i64 = amounts
        .iter()
        .try_fold(0_i64, |acc, &x| acc.checked_add(x))
        .ok_or(CoreError::ArithmeticOverflow)?;
    if total_discount == 0 || amounts.is_empty() {
        return Ok(vec![0; amounts.len()]);
    }
    if total_discount > subtotal {
        return Err(CoreError::DiscountExceedsSubtotal {
            discount: total_discount,
            subtotal,
        });
    }
    allocate_proportional(total_discount, amounts)
}

fn round_div_i128(num: i128, den: i128) -> i64 {
    if num >= 0 {
        ((num + (den / 2)) / den) as i64
    } else {
        -((-num + (den / 2)) / den) as i64
    }
}

/// Computes integer minor-unit amount for `qty_thousandths` (1000 = 1 unit) with half-up rounding.
pub fn line_amount_minor(unit_price_minor: i64, qty_thousandths: i64) -> i64 {
    round_div_i128(
        i128::from(unit_price_minor) * i128::from(qty_thousandths),
        1_000,
    )
}

pub fn apply_round_off(raw_minor: i64, mode: RoundOffMode, minor_decimals: u8) -> (i64, i64) {
    let unit = 10_i64.pow(u32::from(minor_decimals));
    let sign = raw_minor.signum();
    let abs_raw = raw_minor.abs();
    let rounded_abs = match mode {
        RoundOffMode::None => abs_raw,
        RoundOffMode::NearestWhole => {
            if unit <= 1 {
                abs_raw
            } else {
                ((abs_raw + (unit / 2)) / unit) * unit
            }
        }
        RoundOffMode::NearestHalf => {
            let half = unit / 2;
            if half <= 1 {
                abs_raw
            } else {
                ((abs_raw + (half / 2)) / half) * half
            }
        }
    };
    let rounded = rounded_abs * sign;
    (rounded, rounded - raw_minor)
}

pub fn is_exempt_regime(regime: &str) -> bool {
    matches!(regime.trim().to_uppercase().as_str(), "EXEMPT" | "EXEMPT_NIL" | "NIL")
}

/// Global strategy-driven tax engine supporting inclusive/exclusive pricing,
/// arbitrary multi-component tax groups, tax enablement, additional charges, and configurable round-off.
pub fn calculate_global_invoice_taxes(
    inputs: &[GlobalTaxLineInput],
    bill_discount_minor: i64,
    doc_type: InvoiceDocType,
    is_interstate: bool,
    tax_enabled: bool,
    round_off_mode: RoundOffMode,
    minor_decimals: u8,
) -> CoreResult<GlobalInvoiceTaxSummary> {
    for line in inputs {
        let sum_bps: i32 = line.components.iter().map(|c| c.rate_bps).sum();
        if !(0..=10_000).contains(&sum_bps) {
            return Err(CoreError::InvalidTaxRate(sum_bps));
        }
        for c in &line.components {
            if !(0..=10_000).contains(&c.rate_bps) {
                return Err(CoreError::InvalidTaxRate(c.rate_bps));
            }
        }
    }

    let eligible_weights: Vec<i64> = inputs
        .iter()
        .map(|l| if l.discount_eligible { l.line_net_minor } else { 0 })
        .collect();
    let prorated_discounts = prorate_minor(bill_discount_minor, &eligible_weights)?;

    let mut out_lines = Vec::with_capacity(inputs.len());
    let mut agg_breakdown: BTreeMap<String, TaxComponentAmount> = BTreeMap::new();
    let mut total_taxable = 0_i64;
    let mut total_tax = 0_i64;

    for (line, bill_disc) in inputs.iter().zip(prorated_discounts) {
        let after_disc = (line.line_net_minor - bill_disc).max(0);
        let active_components: Vec<&TaxComponentDef> = if !tax_enabled
            || doc_type == InvoiceDocType::BillOfSupply
            || is_exempt_regime(&line.tax_regime)
        {
            Vec::new()
        } else {
            line.components
                .iter()
                .filter(|c| {
                    if is_interstate && c.applies_intrastate_only {
                        return false;
                    }
                    if !is_interstate && c.applies_interstate_only {
                        return false;
                    }
                    c.rate_bps > 0
                })
                .collect()
        };

        let total_rate_bps: i32 = active_components.iter().map(|c| c.rate_bps).sum();
        let (taxable_minor, line_tax_pool) = if total_rate_bps == 0 {
            (after_disc, 0)
        } else if line.pricing_mode == TaxPricingMode::Inclusive {
            let taxable = round_div_i128(
                i128::from(after_disc) * 10_000,
                10_000 + i128::from(total_rate_bps),
            );
            (taxable, after_disc - taxable)
        } else {
            let tax = round_div_i128(
                i128::from(after_disc) * i128::from(total_rate_bps),
                10_000,
            );
            (after_disc, tax)
        };

        let comp_weights: Vec<i64> = active_components
            .iter()
            .map(|c| i64::from(c.rate_bps))
            .collect();
        let comp_amounts = if line_tax_pool == 0 || active_components.is_empty() {
            vec![0; active_components.len()]
        } else {
            allocate_proportional(line_tax_pool, &comp_weights)?
        };

        let mut line_components = Vec::with_capacity(active_components.len());
        let mut line_tax_sum = 0_i64;
        for (comp, amt) in active_components.into_iter().zip(comp_amounts) {
            line_tax_sum += amt;
            let entry = agg_breakdown
                .entry(format!("{}:{}", comp.code, comp.rate_bps))
                .or_insert_with(|| TaxComponentAmount {
                    code: comp.code.clone(),
                    name: comp.name.clone(),
                    rate_bps: comp.rate_bps,
                    taxable_minor: 0,
                    amount_minor: 0,
                });
            entry.taxable_minor += taxable_minor;
            entry.amount_minor += amt;
            line_components.push(TaxComponentAmount {
                code: comp.code.clone(),
                name: comp.name.clone(),
                rate_bps: comp.rate_bps,
                taxable_minor,
                amount_minor: amt,
            });
        }

        let line_total = taxable_minor + line_tax_sum;
        total_taxable += taxable_minor;
        total_tax += line_tax_sum;

        out_lines.push(GlobalTaxLineOutput {
            line_id: line.line_id,
            name: line.name.clone(),
            tax_code: line.tax_code.clone(),
            tax_regime: line.tax_regime.clone(),
            qty_thousandths: line.qty_thousandths,
            discount_eligible: line.discount_eligible,
            prorated_discount_minor: bill_disc,
            taxable_minor,
            tax_total_minor: line_tax_sum,
            components: line_components,
            line_total_minor: line_total,
        });
    }

    let raw_total = total_taxable + total_tax;
    let (rounded_total, round_off_minor) = apply_round_off(raw_total, round_off_mode, minor_decimals);

    Ok(GlobalInvoiceTaxSummary {
        lines: out_lines,
        breakdown: agg_breakdown.into_values().collect(),
        taxable_minor: total_taxable,
        tax_total_minor: total_tax,
        round_off_minor,
        total_minor: rounded_total,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::new_uuid_v7;

    #[test]
    fn largest_remainder_split_sums_exactly() {
        let parts = split_amount_minor(100_000, 3).unwrap();
        assert_eq!(parts, vec![33_334, 33_333, 33_333]);
        assert_eq!(parts.iter().sum::<i64>(), 100_000);
    }

    #[test]
    fn mixed_gst_and_vat_with_prorated_discount() {
        let lines = vec![
            GlobalTaxLineInput {
                line_id: new_uuid_v7(),
                name: "Dal Makhani".into(),
                tax_code: "9963".into(),
                tax_regime: "GST".into(),
                qty_thousandths: 1000,
                line_net_minor: 30_000,
                pricing_mode: TaxPricingMode::Exclusive,
                discount_eligible: true,
                components: vec![
                    TaxComponentDef {
                        code: "CGST".into(),
                        name: "Central GST".into(),
                        rate_bps: 250,
                        applies_interstate_only: false,
                        applies_intrastate_only: true,
                    },
                    TaxComponentDef {
                        code: "SGST".into(),
                        name: "State GST".into(),
                        rate_bps: 250,
                        applies_interstate_only: false,
                        applies_intrastate_only: true,
                    },
                ],
            },
            GlobalTaxLineInput {
                line_id: new_uuid_v7(),
                name: "Single Malt".into(),
                tax_code: "2208".into(),
                tax_regime: "STATE_VAT".into(),
                qty_thousandths: 1000,
                line_net_minor: 70_000,
                pricing_mode: TaxPricingMode::Exclusive,
                discount_eligible: true,
                components: vec![TaxComponentDef {
                    code: "VAT".into(),
                    name: "State Alcohol VAT".into(),
                    rate_bps: 2000,
                    applies_interstate_only: false,
                    applies_intrastate_only: false,
                }],
            },
        ];

        let summary = calculate_global_invoice_taxes(
            &lines,
            10_000,
            InvoiceDocType::TaxInvoice,
            false,
            true,
            RoundOffMode::NearestWhole,
            2,
        )
        .unwrap();
        assert_eq!(summary.taxable_minor, 90_000);
        assert_eq!(summary.tax_total_minor, 13_950);
        assert_eq!(summary.round_off_minor, 50);
        assert_eq!(summary.total_minor, 104_000);
    }

    #[test]
    fn bill_of_supply_zero_tax() {
        let lines = vec![GlobalTaxLineInput {
            line_id: new_uuid_v7(),
            name: "Masala Chai".into(),
            tax_code: "9963".into(),
            tax_regime: "GST".into(),
            qty_thousandths: 1000,
            line_net_minor: 5_000,
            pricing_mode: TaxPricingMode::Exclusive,
            discount_eligible: true,
            components: vec![TaxComponentDef {
                code: "CGST".into(),
                name: "Central GST".into(),
                rate_bps: 250,
                applies_interstate_only: false,
                applies_intrastate_only: true,
            }],
        }];
        let summary = calculate_global_invoice_taxes(
            &lines,
            0,
            InvoiceDocType::BillOfSupply,
            false,
            true,
            RoundOffMode::NearestWhole,
            2,
        )
        .unwrap();
        assert_eq!(summary.tax_total_minor, 0);
        assert_eq!(summary.total_minor, 5_000);
    }

    #[test]
    fn global_tax_engine_supports_inclusive_and_round_off_none() {
        let lines = vec![GlobalTaxLineInput {
            line_id: new_uuid_v7(),
            name: "Paneer Tikka".into(),
            tax_code: "9963".into(),
            tax_regime: "GST".into(),
            qty_thousandths: 1000,
            line_net_minor: 21_000,
            pricing_mode: TaxPricingMode::Inclusive,
            discount_eligible: true,
            components: vec![
                TaxComponentDef {
                    code: "CGST".into(),
                    name: "Central GST".into(),
                    rate_bps: 250,
                    applies_interstate_only: false,
                    applies_intrastate_only: true,
                },
                TaxComponentDef {
                    code: "SGST".into(),
                    name: "State GST".into(),
                    rate_bps: 250,
                    applies_interstate_only: false,
                    applies_intrastate_only: true,
                },
                TaxComponentDef {
                    code: "IGST".into(),
                    name: "Integrated GST".into(),
                    rate_bps: 500,
                    applies_interstate_only: true,
                    applies_intrastate_only: false,
                },
            ],
        }];

        let summary = calculate_global_invoice_taxes(
            &lines,
            0,
            InvoiceDocType::TaxInvoice,
            false,
            true,
            RoundOffMode::None,
            2,
        )
        .unwrap();
        assert_eq!(summary.taxable_minor, 20_000);
        assert_eq!(summary.tax_total_minor, 1_000);
        assert_eq!(summary.total_minor, 21_000);
        assert_eq!(summary.breakdown.len(), 2);
        assert_eq!(summary.breakdown[0].taxable_minor, 20_000);
        assert_eq!(summary.breakdown[0].amount_minor, 500);
        assert_eq!(summary.breakdown[1].amount_minor, 500);
    }

    #[test]
    fn line_amount_and_negative_round_off_behave_accurately() {
        assert_eq!(line_amount_minor(10_005, 500), 5_003);
        assert_eq!(line_amount_minor(33_333, 333), 11_100);
        assert_eq!(apply_round_off(-10_040, RoundOffMode::NearestWhole, 2), (-10_000, 40));
        assert_eq!(apply_round_off(-10_060, RoundOffMode::NearestWhole, 2), (-10_100, -40));
    }
}
