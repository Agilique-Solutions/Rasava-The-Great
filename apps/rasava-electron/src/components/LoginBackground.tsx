import type { CSSProperties, ReactNode } from 'react';
import { useThemeMode, type ColorMode } from '@/lib/theme';

type SquareData = readonly [
  centerX: number,
  centerY: number,
  size: number,
  rotation: number,
  cornerRadius: number,
  opacity: number,
];

interface BackgroundPalette {
  canvas: string;
  topBlob: string;
  bottomBlob: string;
  accentBars: string;
  square: string;
}

const PALETTES: Record<ColorMode, BackgroundPalette> = {
  light: {
    canvas: '#FBF6F1',
    topBlob: '#FBEFE7',
    bottomBlob: '#FBEEE6',
    accentBars: '#A87070',
    square: '#FAE0C3',
  },
  dark: {
    canvas: '#171412',
    topBlob: '#221C18',
    bottomBlob: '#211B17',
    accentBars: '#8C5A5A',
    square: '#5A4028',
  },
};

// [centerX, centerY, size, rotation, corner radius, opacity]
const TOP_CENTER_SQUARE: SquareData = [1003, 16, 74, 21, 9, 1];
const TOP_RIGHT_SQUARE: SquareData = [1582, 176, 26, 40, 5, 1];
const BOTTOM_LEFT_SQUARE: SquareData = [102, 681, 35, 23, 6, 1];
const BOTTOM_LEFT_MUTED_SQUARE: SquareData = [366, 908, 33, 22, 7, 0.3];

const layerStyle: CSSProperties = {
  position: 'absolute',
  inset: 0,
  width: '100%',
  height: '100%',
  pointerEvents: 'none',
};

function Layer({ align, children }: { align: string; children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 1672 941"
      preserveAspectRatio={`${align} meet`}
      aria-hidden="true"
      style={layerStyle}
    >
      {children}
    </svg>
  );
}

function Square({ data: [x, y, s, r, rx, o], fill }: { data: SquareData; fill: string }) {
  return (
    <rect
      x={x - s / 2}
      y={y - s / 2}
      width={s}
      height={s}
      rx={rx}
      fill={fill}
      opacity={o}
      transform={`rotate(${r} ${x} ${y})`}
    />
  );
}

export interface LoginBackgroundProps {
  children: ReactNode;
}

export function LoginBackground({ children }: LoginBackgroundProps) {
  const { mode } = useThemeMode();
  const palette = PALETTES[mode];

  return (
    <div
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
        backgroundColor: palette.canvas,
        transition: 'background-color 200ms ease',
      }}
    >
      {/* Each layer stays pinned to its own edge at any container size */}
      <Layer align="xMinYMin">
        <path
          fill={palette.topBlob}
          d="M0 127 C55 80 130 30 215 8 C265 -5 308 30 308 70 C308 95 295 108 270 126
             C225 158 195 185 172 215 C150 245 135 275 115 310 C95 345 70 358 40 358
             C22 358 10 355 0 351 Z"
        />
      </Layer>

      <Layer align="xMaxYMax">
        <path
          fill={palette.bottomBlob}
          d="M878 941 C915 900 955 850 1000 825 C1040 804 1085 802 1140 803
             C1205 805 1250 800 1310 770 C1420 715 1480 630 1535 550
             C1560 512 1588 493 1622 493 C1642 493 1660 498 1672 504 L1672 941 Z"
        />
        <g fill={palette.accentBars}>
          <polygon points="1571,785 1586,785 1547,869 1532,869" />
          <polygon points="1604,785 1620,785 1580,869 1565,869" />
        </g>
      </Layer>

      <Layer align="xMidYMin">
        <Square data={TOP_CENTER_SQUARE} fill={palette.square} />
      </Layer>
      <Layer align="xMaxYMin">
        <Square data={TOP_RIGHT_SQUARE} fill={palette.square} />
      </Layer>
      <Layer align="xMinYMax">
        <Square data={BOTTOM_LEFT_SQUARE} fill={palette.square} />
        <Square data={BOTTOM_LEFT_MUTED_SQUARE} fill={palette.square} />
      </Layer>

      <div style={{ position: 'relative', width: '100%', height: '100%' }}>{children}</div>
    </div>
  );
}
