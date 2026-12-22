use chrono::{DateTime, Datelike, Duration, NaiveDate, NaiveTime, Utc};
use serde::{Deserialize, Serialize};

use crate::{CoreError, CoreResult};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum InvoiceDocType {
    TaxInvoice,
    CreditNote,
    BillOfSupply,
}

impl InvoiceDocType {
    pub fn code_char(self) -> char {
        match self {
            Self::TaxInvoice => 'I',
            Self::CreditNote => 'C',
            Self::BillOfSupply => 'B',
        }
    }

    pub fn as_db_str(self) -> &'static str {
        match self {
            Self::TaxInvoice => "TAX_INVOICE",
            Self::CreditNote => "CREDIT_NOTE",
            Self::BillOfSupply => "BILL_OF_SUPPLY",
        }
    }

    pub fn from_db_str(s: &str) -> Self {
        match s {
            "CREDIT_NOTE" => Self::CreditNote,
            "BILL_OF_SUPPLY" => Self::BillOfSupply,
            _ => Self::TaxInvoice,
        }
    }
}

/// Computes a configurable Fiscal Year code for any `fy_start_month` (`1..=12`).
/// Calendar FY (`fy_start_month == 1`) returns `"2026"`; split FY (e.g. `4` for April–March)
/// returns `"2627"`.
pub fn fiscal_year_code(date: NaiveDate, fy_start_month: u32) -> CoreResult<String> {
    if !(1..=12).contains(&fy_start_month) {
        return Err(CoreError::InvalidFiscalMonth(fy_start_month));
    }
    let year = date.year();
    if fy_start_month == 1 {
        return Ok(format!("{:04}", year.rem_euclid(10_000)));
    }
    let start_year = if date.month() >= fy_start_month {
        year
    } else {
        year - 1
    };
    let end_year = start_year + 1;
    Ok(format!(
        "{:02}{:02}",
        start_year.rem_euclid(100),
        end_year.rem_euclid(100)
    ))
}

/// Computes logical `business_date` in the outlet's configured timezone offset accounting for
/// a late-night day cutoff (e.g., 02:00 with 04:00 cutoff belongs to the previous business day).
pub fn business_date_for_timestamp(
    utc_ts: DateTime<Utc>,
    tz_offset_minutes: i32,
    day_cutoff: NaiveTime,
) -> NaiveDate {
    let local_dt = utc_ts + Duration::minutes(i64::from(tz_offset_minutes));
    let local_date = local_dt.date_naive();
    let local_time = local_dt.time();
    if local_time < day_cutoff {
        local_date.pred_opt().unwrap_or(local_date)
    } else {
        local_date
    }
}

/// Formats an invoice number using a configurable template with placeholders:
/// `{FY}`, `{OUTLET}`, `{DOC}`, `{DEV}`, `{SEQ6}`, `{SEQ}`.
pub fn format_invoice_number_with_template(
    template: &str,
    fy_code: &str,
    outlet_code: &str,
    doc_type: InvoiceDocType,
    device_code: char,
    seq: u64,
) -> CoreResult<String> {
    if !(2..=8).contains(&outlet_code.len())
        || !outlet_code
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
    {
        return Err(CoreError::InvalidOutletCode(outlet_code.to_string()));
    }
    if !(device_code.is_ascii_uppercase() || device_code.is_ascii_digit()) {
        return Err(CoreError::InvalidDeviceCode(device_code));
    }
    if seq == 0 || seq > 999_999 {
        return Err(CoreError::SequenceOverflow(seq));
    }

    let doc_str = doc_type.code_char().to_string();
    let dev_str = device_code.to_string();
    let seq6 = format!("{seq:06}");
    let seq_raw = seq.to_string();

    Ok(template
        .replace("{FY}", fy_code)
        .replace("{OUTLET}", outlet_code)
        .replace("{DOC}", &doc_str)
        .replace("{DEV}", &dev_str)
        .replace("{SEQ6}", &seq6)
        .replace("{SEQ}", &seq_raw))
}

/// Formats a daily KOT number: `042` on the Hub, or `2-014` in isolated device fallback mode.
pub fn format_kot_number(
    device_code: char,
    seq: u64,
    is_isolated_fallback: bool,
) -> CoreResult<String> {
    if !(device_code.is_ascii_uppercase() || device_code.is_ascii_digit()) {
        return Err(CoreError::InvalidDeviceCode(device_code));
    }
    if is_isolated_fallback {
        Ok(format!("{device_code}-{seq:03}"))
    } else {
        Ok(format!("{seq:03}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn fy_code_supports_split_and_calendar_years() {
        let mar31 = NaiveDate::from_ymd_opt(2027, 3, 31).unwrap();
        let apr01 = NaiveDate::from_ymd_opt(2027, 4, 1).unwrap();
        assert_eq!(fiscal_year_code(mar31, 4).unwrap(), "2627");
        assert_eq!(fiscal_year_code(apr01, 4).unwrap(), "2728");
        assert_eq!(fiscal_year_code(mar31, 1).unwrap(), "2027");
    }

    #[test]
    fn late_night_cutoff_keeps_previous_business_date() {
        let cutoff = NaiveTime::from_hms_opt(4, 0, 0).unwrap();
        let utc_late = Utc.with_ymd_and_hms(2026, 12, 22, 20, 0, 0).unwrap();
        assert_eq!(
            business_date_for_timestamp(utc_late, 330, cutoff),
            NaiveDate::from_ymd_opt(2026, 12, 22).unwrap()
        );
    }

    #[test]
    fn template_invoice_number_disjoint_by_doc_type() {
        let tpl = "{FY}{OUTLET}{DOC}{DEV}/{SEQ6}";
        let inv = format_invoice_number_with_template(tpl, "2627", "N01", InvoiceDocType::TaxInvoice, '1', 42).unwrap();
        let cn = format_invoice_number_with_template(tpl, "2627", "N01", InvoiceDocType::CreditNote, '1', 42).unwrap();
        let bos = format_invoice_number_with_template(tpl, "2627", "N01", InvoiceDocType::BillOfSupply, '1', 42).unwrap();
        assert_eq!(inv, "2627N01I1/000042");
        assert_eq!(cn, "2627N01C1/000042");
        assert_eq!(bos, "2627N01B1/000042");
        assert!(inv.len() <= 16);
    }

    #[test]
    fn kot_formatting_hub_vs_fallback() {
        assert_eq!(format_kot_number('1', 7, false).unwrap(), "007");
        assert_eq!(format_kot_number('2', 14, true).unwrap(), "2-014");
    }
}
