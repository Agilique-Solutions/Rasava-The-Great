use std::collections::BTreeSet;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub enum Permission {
    #[serde(rename = "pos.order")]
    PosOrder,
    #[serde(rename = "pos.settle")]
    PosSettle,
    #[serde(rename = "pos.refund")]
    PosRefund,
    #[serde(rename = "pos.void_item")]
    PosVoidItem,
    #[serde(rename = "pos.reopen")]
    PosReopen,
    #[serde(rename = "pos.discount")]
    PosDiscount,
    #[serde(rename = "kds.manage")]
    KdsManage,
    #[serde(rename = "menu.manage")]
    MenuManage,
    #[serde(rename = "reports.view")]
    ReportsView,
    #[serde(rename = "settings.manage")]
    SettingsManage,
    #[serde(rename = "staff.manage")]
    StaffManage,
    #[serde(rename = "customers.manage")]
    CustomersManage,
    #[serde(rename = "reservations.manage")]
    ReservationsManage,
}

impl Permission {
    pub const ALL: &'static [Permission] = &[
        Self::PosOrder,
        Self::PosSettle,
        Self::PosRefund,
        Self::PosVoidItem,
        Self::PosReopen,
        Self::PosDiscount,
        Self::KdsManage,
        Self::MenuManage,
        Self::ReportsView,
        Self::SettingsManage,
        Self::StaffManage,
        Self::CustomersManage,
        Self::ReservationsManage,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::PosOrder => "pos.order",
            Self::PosSettle => "pos.settle",
            Self::PosRefund => "pos.refund",
            Self::PosVoidItem => "pos.void_item",
            Self::PosReopen => "pos.reopen",
            Self::PosDiscount => "pos.discount",
            Self::KdsManage => "kds.manage",
            Self::MenuManage => "menu.manage",
            Self::ReportsView => "reports.view",
            Self::SettingsManage => "settings.manage",
            Self::StaffManage => "staff.manage",
            Self::CustomersManage => "customers.manage",
            Self::ReservationsManage => "reservations.manage",
        }
    }

    pub fn from_code(code: &str) -> Option<Self> {
        Self::ALL.iter().copied().find(|p| p.as_str() == code)
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::PosOrder => "Take & Fire Orders",
            Self::PosSettle => "Generate Bills & Settle Payments",
            Self::PosRefund => "Issue Credit Notes & Refunds",
            Self::PosVoidItem => "Void Fired KOT Items",
            Self::PosReopen => "Reopen Billed Tables",
            Self::PosDiscount => "Apply Order Discounts & Comps",
            Self::KdsManage => "Manage Kitchen KDS Tickets",
            Self::MenuManage => "Manage Menu Catalog & Availability",
            Self::ReportsView => "View Sales, Tax & Audit Reports",
            Self::SettingsManage => "Manage Outlet, Tax & Printer Settings",
            Self::StaffManage => "Manage Staff & Custom Roles",
            Self::CustomersManage => "Manage Customers & Credit Accounts",
            Self::ReservationsManage => "Manage Reservations & Waitlist",
        }
    }

    pub const fn category(self) -> &'static str {
        match self {
            Self::PosOrder
            | Self::PosSettle
            | Self::PosRefund
            | Self::PosVoidItem
            | Self::PosReopen
            | Self::PosDiscount => "POS & Billing",
            Self::KdsManage => "Kitchen",
            Self::MenuManage => "Catalog",
            Self::CustomersManage | Self::ReservationsManage => "Guests",
            Self::ReportsView | Self::SettingsManage | Self::StaffManage => "Administration",
        }
    }
}

/// Validates every permission code (grant, `*`, or `-perm` / `!perm` revocation).
pub fn validate_permission_tokens(tokens: &[String]) -> Result<(), String> {
    for raw in tokens {
        let code = raw
            .strip_prefix('-')
            .or_else(|| raw.strip_prefix('!'))
            .unwrap_or(raw.as_str());
        if code != "*" && Permission::from_code(code).is_none() {
            return Err(format!("unknown permission code '{raw}'"));
        }
    }
    Ok(())
}

/// Evaluates whether a role + explicit per-staff override list grants `required`.
pub fn has_permission(
    is_super_role: bool,
    role_permissions: &[String],
    explicit_overrides: &[String],
    required: Permission,
) -> bool {
    if is_super_role {
        return true;
    }

    let code = required.as_str();
    let revoked_dash = format!("-{code}");
    let revoked_bang = format!("!{code}");
    if explicit_overrides
        .iter()
        .any(|p| p == &revoked_dash || p == &revoked_bang)
    {
        return false;
    }

    if explicit_overrides.iter().any(|p| p == "*" || p == code) {
        return true;
    }

    role_permissions.iter().any(|p| p == "*" || p == code)
}

/// Resolves the flattened effective list of permission codes for client UI gating.
pub fn resolve_effective_permissions(
    is_super_role: bool,
    role_permissions: &[String],
    explicit_overrides: &[String],
) -> Vec<String> {
    let mut out = BTreeSet::new();
    for perm in Permission::ALL {
        if has_permission(is_super_role, role_permissions, explicit_overrides, *perm) {
            out.insert(perm.as_str().to_string());
        }
    }
    out.into_iter().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explicit_revocation_overrides_role_grant() {
        let role_perms = vec!["pos.order".to_string(), "pos.settle".to_string()];
        let overrides = vec!["-pos.settle".to_string(), "kds.manage".to_string()];

        assert!(has_permission(false, &role_perms, &overrides, Permission::PosOrder));
        assert!(!has_permission(false, &role_perms, &overrides, Permission::PosSettle));
        assert!(has_permission(false, &role_perms, &overrides, Permission::KdsManage));
    }

    #[test]
    fn super_role_always_has_all_permissions() {
        let overrides = vec!["-pos.void_item".to_string()];
        for p in Permission::ALL {
            assert!(has_permission(true, &[], &overrides, *p));
        }
    }
}
