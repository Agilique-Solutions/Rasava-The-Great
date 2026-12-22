import React from 'react';

export interface DietaryIconProps extends Omit<React.SVGProps<SVGSVGElement>, 'type'> {
  type?: string | null;
  size?: number | string;
  className?: string;
  title?: string;
  eggVariant?: 'silhouette' | 'dot';
}

export const DIETARY_COLORS = {
  veg: '#16a34a',
  'non-veg': '#b91c1c',
  egg: '#d97706',
} as const;

export function normalizeDietaryType(raw?: string | null): 'veg' | 'non-veg' | 'egg' {
  const norm = (raw ?? '').trim().toLowerCase().replaceAll('_', '-');
  if (norm === 'non-veg' || norm === 'nonveg' || norm === 'nv') return 'non-veg';
  if (norm === 'egg' || norm === 'eggetarian') return 'egg';
  return 'veg';
}

export function VegIcon({ size = 16, className, title = 'Vegetarian', style, ...props }: Omit<DietaryIconProps, 'type' | 'eggVariant'>) {
  const color = DIETARY_COLORS.veg;
  return (
    <svg
      role="img"
      aria-label={title}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      className={className}
      shapeRendering="geometricPrecision"
      style={{ display: 'inline-block', verticalAlign: 'middle', flexShrink: 0, ...style }}
      {...props}
    >
      <title>{title}</title>
      <rect x="2" y="2" width="20" height="20" rx="3.5" ry="3.5" fill="none" stroke={color} strokeWidth="2" />
      <circle cx="12" cy="12" r="5.5" fill={color} />
    </svg>
  );
}

export function NonVegIcon({ size = 16, className, title = 'Non-Vegetarian', style, ...props }: Omit<DietaryIconProps, 'type' | 'eggVariant'>) {
  const color = DIETARY_COLORS['non-veg'];
  return (
    <svg
      role="img"
      aria-label={title}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      className={className}
      shapeRendering="geometricPrecision"
      style={{ display: 'inline-block', verticalAlign: 'middle', flexShrink: 0, ...style }}
      {...props}
    >
      <title>{title}</title>
      <rect x="2" y="2" width="20" height="20" rx="3.5" ry="3.5" fill="none" stroke={color} strokeWidth="2" />
      <polygon points="12,6.5 17.5,17.5 6.5,17.5" fill={color} stroke={color} strokeWidth="0.8" strokeLinejoin="round" />
    </svg>
  );
}

export function EggIcon({ size = 16, className, title = 'Contains Egg', style, ...props }: Omit<DietaryIconProps, 'type'>) {
  const color = DIETARY_COLORS.egg;
  return (
    <svg
      role="img"
      aria-label={title}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      className={className}
      shapeRendering="geometricPrecision"
      style={{ display: 'inline-block', verticalAlign: 'middle', flexShrink: 0, ...style }}
      {...props}
    >
      <title>{title}</title>
      <rect x="2" y="2" width="20" height="20" rx="3.5" ry="3.5" fill="none" stroke={color} strokeWidth="2" />
      <path d="M12 6.2C9.4 6.2 7.8 9.8 7.8 13.4C7.8 16.2 9.6 18 12 18C14.4 18 16.2 16.2 16.2 13.4C16.2 9.8 14.6 6.2 12 6.2Z" fill={color} />
    </svg>
  );
}

export function DietaryIcon({ type, ...props }: DietaryIconProps) {
  const norm = normalizeDietaryType(type);
  if (norm === 'non-veg') return <NonVegIcon {...props} />;
  if (norm === 'egg') return <EggIcon {...props} />;
  return <VegIcon {...props} />;
}
