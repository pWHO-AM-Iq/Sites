import type { Bar, Frame } from '../../data/schema';

export type DrawingTool =
  | 'cursor'
  | 'horizontal'
  | 'vertical'
  | 'trend'
  | 'rectangle'
  | 'fibonacci'
  | 'measure'
  | 'delete';
export type DrawingKind = Exclude<DrawingTool, 'cursor' | 'delete'>;
export interface Anchor {
  t: number;
  price: number;
}
export interface Drawing {
  id: string;
  kind: DrawingKind;
  start: Anchor;
  end: Anchor;
}

export interface ChartPosition {
  t: number;
  entry: number;
  tp: number;
  sl: number;
  width: number;
  locked?: boolean;
  exitsOnly?: boolean;
  entryState?: 'planned' | 'waiting' | 'filled';
  fillPrice?: number;
  fillAt?: number;
}
export type PositionLevel = 'entry' | 'tp' | 'sl';

export interface ChartMarker {
  t: number;
  text: string;
  color: string;
  position?: 'aboveBar' | 'belowBar' | 'inBar';
  shape?: 'arrowUp' | 'arrowDown' | 'circle' | 'square';
}

export interface ChartIndicatorSeries {
  id: string;
  color: string;
  width?: number;
  kind?: 'line' | 'histogram';
  points: readonly { t: number; value: number; color?: string }[];
}

export interface ChartIndicator {
  id: string;
  label: string;
  pane?: string;
  series: readonly ChartIndicatorSeries[];
}

export interface TrainingChartProps {
  bars: readonly Bar[];
  symbol: string;
  frame: Frame;
  theme: 'dark' | 'light';
  language: 'ja' | 'en';
  hideDates: boolean;
  visibleCount?: number;
  tool?: DrawingTool;
  onToolChange?: (tool: DrawingTool) => void;
  position?: ChartPosition | null;
  onPositionChange?: (position: ChartPosition) => void;
  onPositionDragStart?: () => void;
  indicators?: readonly ChartIndicator[];
  markers?: readonly ChartMarker[];
  precision?: number | null;
  sessionKey?: string;
}

export interface ChartHandle {
  zoomIn(): void;
  zoomOut(): void;
  resetView(): void;
  clearDrawings(): void;
  deleteDrawing(): void;
  toggleFullscreen(): Promise<void>;
}

export function visibleRange(length: number, count: number) {
  const last = length - 1;
  return { from: last - Math.min(Math.max(2, Math.trunc(count)), length) + 1, to: last + 3 };
}

/** Map between actual bar timestamps and logical indices without introducing whitespace data. */
export function logicalAtTime(times: readonly number[], t: number): number | null {
  if (!times.length || t < times[0] || t > times[times.length - 1]) return null;
  let lo = 0;
  let hi = times.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (times[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  if (times[lo] === t) return lo;
  return lo - (times[lo] - t) / (times[lo] - times[lo - 1]);
}

export function timeAtLogical(times: readonly number[], logical: number): number | null {
  if (!times.length || logical < -0.5 || logical > times.length - 0.5) return null;
  return times[Math.max(0, Math.min(times.length - 1, Math.round(logical)))];
}

export function visiblePoints<T extends { t: number }>(
  points: readonly T[],
  times: ReadonlySet<number>,
): T[] {
  return points.filter((point) => times.has(point.t));
}

export function formatPrice(value: number, precision?: number | null): string {
  if (precision == null) return String(Number(value.toPrecision(12)));
  return value.toFixed(Math.max(0, Math.min(16, precision)));
}

export function positionWithValue(
  position: ChartPosition,
  handle: PositionLevel | 'width',
  value: number,
  precision?: number | null,
): ChartPosition {
  if (!Number.isFinite(value) || position.locked || (position.exitsOnly && (handle === 'entry' || handle === 'width'))) return position;
  if (handle === 'width') return { ...position, width: Math.max(2, Math.min(500, value)) };
  return {
    ...position,
    [handle]: precision == null ? Number(value.toPrecision(12)) : Number(formatPrice(value, precision)),
  };
}
