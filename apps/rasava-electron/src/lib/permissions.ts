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
  | 'orders'
  | 'kots'
  | 'customers'
  | 'reservations'
  | 'waitlist'
  | 'menu'
  | 'reports'
  | 'settings';

export type NavGroupId = 'floor' | 'guests' | 'backoffice' | 'system';

export interface RouteNavMeta {
  id: WorkspaceRouteId;
  title: string;
  group: NavGroupId;
  requiredAnyPermissions: PermissionCode[];
  showInSidebar?: boolean;
}

export const NAV_GROUP_LABELS: Record<Exclude<NavGroupId, 'system'>, string> = {
  floor: 'Front of House',
  guests: 'Guests & Bookings',
  backoffice: 'Catalog & Supply',
};

export const ROUTE_MANIFEST: RouteNavMeta[] = [
  { id: 'tables', title: 'Dining Tables', group: 'floor', requiredAnyPermissions: ['pos.order'] },
  {
    id: 'pos',
    title: 'POS',
    group: 'floor',
    requiredAnyPermissions: ['pos.order'],
    showInSidebar: false,
  },
  {
    id: 'orders',
    title: 'Orders',
    group: 'floor',
    requiredAnyPermissions: ['pos.order', 'pos.settle'],
  },
  { id: 'kots', title: 'Running KOTs', group: 'floor', requiredAnyPermissions: ['kds.manage'] },
  {
    id: 'customers',
    title: 'Customers and Credits',
    group: 'guests',
    requiredAnyPermissions: ['customers.manage'],
  },
  {
    id: 'reservations',
    title: 'Reservations',
    group: 'guests',
    requiredAnyPermissions: ['reservations.manage'],
  },
  {
    id: 'waitlist',
    title: 'Waitlist',
    group: 'guests',
    requiredAnyPermissions: ['reservations.manage'],
  },
  {
    id: 'menu',
    title: 'Menu Catalog',
    group: 'backoffice',
    requiredAnyPermissions: ['menu.manage', 'pos.order'],
  },
  { id: 'reports', title: 'Reports', group: 'backoffice', requiredAnyPermissions: ['reports.view'] },
  {
    id: 'settings',
    title: 'Settings',
    group: 'system',
    requiredAnyPermissions: ['settings.manage', 'staff.manage'],
    showInSidebar: false,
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
  const first =
    ROUTE_MANIFEST.find(
      (r) => r.showInSidebar !== false && hasAnyPermission(session, r.requiredAnyPermissions)
    ) ?? ROUTE_MANIFEST.find((r) => hasAnyPermission(session, r.requiredAnyPermissions));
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
