export type BadgeStatusVariant = 'info' | 'warning' | 'success' | 'neutral' | 'error';

export type NormalizedTableStatus = 'vacant' | 'occupied' | 'in_kitchen' | 'served' | 'billed';

export const TABLE_STATUS_CONFIG: Record<
  NormalizedTableStatus,
  {
    label: string;
    badgeVariant: BadgeStatusVariant;
    textColor: string;
    bgTone: string;
    borderTone: string;
  }
> = {
  vacant: {
    label: 'Vacant',
    badgeVariant: 'success',
    textColor: 'var(--color-text-green)',
    bgTone:
      'color-mix(in srgb, var(--color-background-green) 14%, var(--color-background-card))',
    borderTone:
      'color-mix(in srgb, var(--color-border-green) 45%, var(--color-border))',
  },
  occupied: {
    label: 'Occupied',
    badgeVariant: 'warning',
    textColor: 'var(--color-text-yellow)',
    bgTone:
      'color-mix(in srgb, var(--color-background-yellow) 15%, var(--color-background-card))',
    borderTone:
      'color-mix(in srgb, var(--color-border-yellow) 50%, var(--color-border))',
  },
  in_kitchen: {
    label: 'In Kitchen',
    badgeVariant: 'warning',
    textColor: 'var(--color-text-orange)',
    bgTone:
      'color-mix(in srgb, var(--color-background-orange) 15%, var(--color-background-card))',
    borderTone:
      'color-mix(in srgb, var(--color-border-orange) 55%, var(--color-border))',
  },
  served: {
    label: 'Served',
    badgeVariant: 'info',
    textColor: 'var(--color-text-blue)',
    bgTone:
      'color-mix(in srgb, var(--color-background-blue) 14%, var(--color-background-card))',
    borderTone:
      'color-mix(in srgb, var(--color-border-blue) 50%, var(--color-border))',
  },
  billed: {
    label: 'Billed',
    badgeVariant: 'error',
    textColor: 'var(--color-text-red)',
    bgTone:
      'color-mix(in srgb, var(--color-background-red) 14%, var(--color-background-card))',
    borderTone:
      'color-mix(in srgb, var(--color-border-red) 50%, var(--color-border))',
  },
};

export function normalizeTableStatus(status?: string | null): NormalizedTableStatus {
  const s = (status ?? 'VACANT').trim().toLowerCase();
  if (s === 'occupied') return 'occupied';
  if (s === 'in_kitchen') return 'in_kitchen';
  if (s === 'served') return 'served';
  if (s === 'billed') return 'billed';
  return 'vacant';
}

export function formatDurationMinutes(minutes: number): string {
  const mins = Math.max(0, Math.floor(minutes));
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${h}h ${rem}m` : `${h}h`;
}

export function getChannelLabel(channel: string): string {
  const norm = channel.trim().toLowerCase();
  if (norm === 'dine_in' || norm === 'dine-in') return 'Dine-In';
  if (norm === 'takeaway') return 'Takeaway';
  if (norm === 'delivery') return 'Delivery';
  return channel.replaceAll('_', ' ');
}

export function getOrderStatusDisplay(status: string): {
  label: string;
  variant: BadgeStatusVariant;
} {
  switch (status.toUpperCase()) {
    case 'IN_KITCHEN':
      return { label: 'In Kitchen', variant: 'warning' };
    case 'SERVED':
      return { label: 'Served', variant: 'info' };
    case 'BILLED':
      return { label: 'Billed', variant: 'error' };
    case 'CLOSED':
    case 'COMPLETED':
      return { label: 'Settled', variant: 'success' };
    case 'CANCELLED':
      return { label: 'Cancelled', variant: 'neutral' };
    default:
      return { label: 'Active', variant: 'info' };
  }
}

export function getPaymentStatusDisplay(status: string): {
  label: string;
  variant: BadgeStatusVariant;
} {
  switch (status.toUpperCase()) {
    case 'PAID':
      return { label: 'Paid', variant: 'success' };
    case 'PARTIAL':
      return { label: 'Partial', variant: 'warning' };
    case 'CREDIT':
      return { label: 'Khata', variant: 'warning' };
    case 'REFUNDED':
      return { label: 'Refunded', variant: 'neutral' };
    default:
      return { label: 'Unpaid', variant: 'error' };
  }
}

export function isVoidKotStatus(kotStatus?: string | null): boolean {
  const s = (kotStatus ?? '').trim().toUpperCase();
  return s === 'VOID_AFTER_KOT' || s === 'VOIDED';
}

export function isCancelledInvoiceStatus(status?: string | null): boolean {
  const s = (status ?? '').trim().toUpperCase();
  return s === 'CANCELLED' || s === 'VOIDED';
}

export function findCustomerByPhone<T extends { phone_e164?: string | null }>(
  customers: T[],
  rawPhone: string
): T | null {
  const trimmed = rawPhone.trim();
  if (!trimmed) return null;
  const digits = trimmed.replace(/\D+/g, '');
  if (digits.length < 7) return null;
  return (
    customers.find((c) => {
      const stored = (c.phone_e164 ?? '').trim();
      if (!stored) return false;
      if (stored === trimmed) return true;
      const storedDigits = stored.replace(/\D+/g, '');
      if (storedDigits === digits) return true;
      return (
        digits.length >= 10 &&
        storedDigits.length >= 10 &&
        storedDigits.slice(-10) === digits.slice(-10)
      );
    }) ?? null
  );
}

export function getKotStatusDisplay(status: string): {
  label: string;
  variant: BadgeStatusVariant;
} {
  switch (status.toUpperCase()) {
    case 'READY':
      return { label: 'Ready', variant: 'success' };
    case 'SERVED':
      return { label: 'Served', variant: 'success' };
    case 'VOID':
    case 'VOID_AFTER_KOT':
    case 'VOIDED':
    case 'CANCELLED':
      return { label: 'Cancelled', variant: 'error' };
    default:
      return { label: 'In Kitchen', variant: 'warning' };
  }
}
