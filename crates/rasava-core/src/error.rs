use thiserror::Error;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum CoreError {
    #[error("invalid outlet code '{0}': expected 2..=8 uppercase alphanumeric characters")]
    InvalidOutletCode(String),
    #[error("invalid device code '{0}': expected 1 uppercase alphanumeric character")]
    InvalidDeviceCode(char),
    #[error("invalid fiscal start month {0}: expected 1..=12")]
    InvalidFiscalMonth(u32),
    #[error("invoice sequence {0} exceeds 6-digit maximum (999999)")]
    SequenceOverflow(u64),
    #[error("invalid split count {0}: must be >= 1")]
    InvalidSplitCount(usize),
    #[error("invalid split shares: {0}")]
    InvalidSplitShares(String),
    #[error("invalid tax rate {0} bps: must be 0..=10000")]
    InvalidTaxRate(i32),
    #[error("bill-level discount ({discount}) exceeds subtotal ({subtotal})")]
    DiscountExceedsSubtotal { discount: i64, subtotal: i64 },
    #[error("arithmetic overflow")]
    ArithmeticOverflow,
}

pub type CoreResult<T> = Result<T, CoreError>;
