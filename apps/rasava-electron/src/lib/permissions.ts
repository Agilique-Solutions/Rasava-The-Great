import type { LoginResponse } from '@/lib/types';

export type PermissionCode =
  | 'pos.order'
  | 'pos.settle'
  | 'pos.refund'
  | 'pos.void_item'
  | 'pos.reopen'
  | 'pos.discount'
  | 'kds.manage'
  | 'menu.manage'
  | 'reports.view'
  | 'settings.manage'
  | 'staff.manage'
  | 'customers.manage'
  | 'reservations.manage';

export type WorkspaceRouteId =
  | 'tables'
  | 'pos'
  | 'kots'
  | 'orders'
  | 'menu'
  | 'customers'
  | 'reservations'
  | 'reports'
  | 'settings';

export type NavGroupId = 'floor' | 'operations' | 'admin';

export interface RouteNavMeta {
  id: WorkspaceRouteId;
  title: string;
  group: NavGroupId;
  requiredAnyPermissions: PermissionCode[];
}

export const NAV_GROUP_LABELS: Record<NavGroupId, string> = {
  floor: 'Floor & Service',
  operations: 'Guest & Catalog',
  admin: 'Management',
};

export const ROUTE_MANIFEST: RouteNavMeta[] = [
  { id: 'tables', title: 'Tables', group: 'floor', requiredAnyPermissions: ['pos.order'] },
  { id: 'pos', title: 'Order Punch', group: 'floor', requiredAnyPermissions: ['pos.order'] },
  { id: 'kots', title: 'Kitchen (KDS)', group: 'floor', requiredAnyPermissions: ['kds.manage'] },
  {
    id: 'orders',
    title: 'Orders & Bills',
    group: 'floor',
    requiredAnyPermissions: ['pos.order', 'pos.settle'],
  },
  { id: 'menu', title: 'Menu', group: 'operations', requiredAnyPermissions: ['menu.manage', 'pos.order'] },
  {
    id: 'customers',
    title: 'Customers & Credit',
    group: 'operations',
    requiredAnyPermissions: ['customers.manage'],
  },
  {
    id: 'reservations',
    title: 'Reservations & Waitlist',
    group: 'operations',
    requiredAnyPermissions: ['reservations.manage'],
  },
  { id: 'reports', title: 'Reports', group: 'admin', requiredAnyPermissions: ['reports.view'] },
  {
    id: 'settings',
    title: 'Settings',
    group: 'admin',
    requiredAnyPermissions: ['settings.manage', 'staff.manage'],
  },
];

export function hasPermission(
  session: Pick<LoginResponse, 'is_super_role' | 'permissions'> | null | undefined,
  perm: PermissionCode
): boolean {
  if (!session) return false;
  if (session.is_super_role) return true;
  return session.permissions.includes('*') || session.permissions.includes(perm);
}

export function hasAnyPermission(
  session: Pick<LoginResponse, 'is_super_role' | 'permissions'> | null | undefined,
  perms: PermissionCode[]
): boolean {
  if (!perms.length) return true;
  return perms.some((p) => hasPermission(session, p));
}

export function resolveDefaultRoute(
  session: Pick<LoginResponse, 'is_super_role' | 'permissions'> | null | undefined
): WorkspaceRouteId {
  const first = ROUTE_MANIFEST.find((r) => hasAnyPermission(session, r.requiredAnyPermissions));
  return first?.id ?? 'tables';
}

export function formatMinor(
  amountMinor: number,
  currencySymbol = '₹',
  decimals = 2
): string {
  if (decimals <= 0) return `${currencySymbol}${amountMinor}`;
  const scale = 10 ** decimals;
  const sign = amountMinor < 0 ? '-' : '';
  const abs = Math.abs(amountMinor);
  const whole = Math.floor(abs / scale);
  const frac = String(abs % scale).padStart(decimals, '0');
  return `${sign}${currencySymbol}${whole.toLocaleString('en-IN')}.${frac}`;
}
