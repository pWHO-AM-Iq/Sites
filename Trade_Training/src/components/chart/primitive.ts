import type {
  IChartApi,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  Logical,
  PrimitiveHoveredItem,
  SeriesAttachedParameter,
  Time,
} from 'lightweight-charts';
import { formatPrice, logicalAtTime } from './model';
import type { Anchor, ChartPosition, Drawing, PositionLevel } from './model';

interface XY {
  x: number;
  y: number;
}
interface Segment {
  from: XY;
  to: XY;
}
type PositionHandle = PositionLevel | 'entry-edge';
export type OverlayHit = { kind: 'drawing'; id: string } | { kind: 'position'; handle: PositionHandle };
interface PositionGeometry {
  x: number;
  x2: number;
  entry: number;
  tp: number;
  sl: number;
}
interface Shape {
  drawing: Drawing;
  start: XY;
  end: XY;
  segments: Segment[];
}
interface ViewState {
  times: readonly number[];
  lastEnd?: number;
  drawings: readonly Drawing[];
  draft?: Drawing;
  selected?: string;
  position?: ChartPosition | null;
  precision?: number | null;
  theme: 'dark' | 'light';
}

const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const UP = '#41c8a4';
const DOWN = '#ee7684';

function drawablePosition(position: ChartPosition | null | undefined): position is ChartPosition {
  return (
    !!position &&
    position.width > 0 &&
    [position.t, position.entry, position.tp, position.sl, position.width].every(Number.isFinite)
  );
}

function distance(point: XY, { from, to }: Segment): number {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const projection =
    dx || dy
      ? Math.min(1, Math.max(0, ((point.x - from.x) * dx + (point.y - from.y) * dy) / (dx * dx + dy * dy)))
      : 0;
  return Math.hypot(point.x - from.x - projection * dx, point.y - from.y - projection * dy);
}

export class ChartOverlay implements ISeriesPrimitive<Time> {
  constructor(private readonly positionDrawn: () => void) {}

  private chart?: IChartApi;
  private series?: ISeriesApi<'Candlestick', Time>;
  private requestUpdate?: () => void;
  private state: ViewState = { times: [], drawings: [], theme: 'dark' };
  private readonly view: IPrimitivePaneView = {
    zOrder: () => 'top',
    renderer: (): IPrimitivePaneRenderer => ({
      draw: (target) =>
        target.useMediaCoordinateSpace(({ context, mediaSize }) => {
          this.render(context, mediaSize.width, mediaSize.height);
          if (this.state.position) this.positionDrawn();
        }),
    }),
  };
  private readonly views = [this.view];

  attached({ chart, series, requestUpdate }: SeriesAttachedParameter<Time>) {
    this.chart = chart as IChartApi;
    this.series = series as ISeriesApi<'Candlestick', Time>;
    this.requestUpdate = requestUpdate;
  }

  detached() {
    this.chart = undefined;
    this.series = undefined;
    this.requestUpdate = undefined;
  }

  paneViews() {
    return this.views;
  }

  update(state: ViewState) {
    this.state = state;
    this.requestUpdate?.();
  }

  autoscaleInfo(start: Logical, end: Logical) {
    const position = this.state.position;
    if (!drawablePosition(position)) return null;
    const index = this.positionIndex(position.t);
    if (index === null || index > end || index + position.width < start) return null;
    const fill = this.confirmedFill(position);
    return {
      priceRange: {
        minValue: Math.min(position.sl, position.entry, position.tp, fill?.price ?? position.entry),
        maxValue: Math.max(position.sl, position.entry, position.tp, fill?.price ?? position.entry),
      },
    };
  }

  private confirmedFill(position: ChartPosition) {
    const { entryState, fillPrice, fillAt } = position;
    if (entryState !== 'filled' || fillPrice === undefined || !Number.isFinite(fillPrice) || fillAt === undefined) return null;
    const index = this.positionIndex(fillAt);
    return index === null ? null : { index, price: fillPrice };
  }

  private at(logical: number): number | null {
    return this.chart?.timeScale().logicalToCoordinate(logical as Logical) ?? null;
  }

  private x(t: number): number | null {
    const index = logicalAtTime(this.state.times, t);
    return index === null ? null : this.at(index);
  }

  private y(price: number): number | null {
    return this.series?.priceToCoordinate(price) ?? null;
  }

  private point(anchor: Anchor): XY | null {
    const x = this.x(anchor.t);
    const y = this.y(anchor.price);
    return x === null || y === null ? null : { x, y };
  }

  positionIndex(time: number): number | null {
    const lastIndex = this.state.times.length - 1;
    const logical = logicalAtTime(this.state.times, time);
    const lastEnd = this.state.lastEnd;
    const lastOpening = this.state.times[lastIndex];
    if (
      logical === null &&
      lastIndex >= 0 &&
      lastEnd !== undefined &&
      time > lastOpening &&
      time <= lastEnd
    ) {
      return lastIndex + (time - lastOpening) / Math.max(1, lastEnd - lastOpening);
    }
    return logical;
  }

  private positionGeometry(p: ChartPosition): PositionGeometry | null {
    if (!drawablePosition(p)) return null;
    const logical = this.positionIndex(p.t);
    if (logical === null) return null;
    const x = this.at(logical);
    const x2 = this.at(logical + p.width);
    const entry = this.y(p.entry);
    const tp = this.y(p.tp);
    const sl = this.y(p.sl);
    if (x === null || x2 === null || entry === null || tp === null || sl === null) return null;
    return { x, x2, entry, tp, sl };
  }

  positionHandles(width: number) {
    const position = this.state.position;
    const geometry = position && !position.locked ? this.positionGeometry(position) : null;
    if (!geometry) return null;
    return { x: Math.min(geometry.x2, width - 8), tp: geometry.tp, sl: geometry.sl,
      entry: position?.exitsOnly ? undefined : geometry.entry };
  }

  private shape(drawing: Drawing, width: number, height: number): Shape | null {
    if (drawing.kind === 'horizontal') {
      const y = this.y(drawing.start.price);
      if (y === null) return null;
      const start = { x: 0, y },
        end = { x: width, y };
      return { drawing, start, end, segments: [{ from: start, to: end }] };
    }
    if (drawing.kind === 'vertical') {
      const x = this.x(drawing.start.t);
      if (x === null) return null;
      const start = { x, y: 0 },
        end = { x, y: height };
      return { drawing, start, end, segments: [{ from: start, to: end }] };
    }
    const start = this.point(drawing.start);
    const end = this.point(drawing.end);
    if (!start || !end) return null;
    const x1 = Math.min(start.x, end.x),
      x2 = Math.max(start.x, end.x);
    const a = { x: end.x, y: start.y };
    const b = { x: start.x, y: end.y };
    const segments =
      drawing.kind === 'rectangle'
        ? [
            { from: start, to: a },
            { from: a, to: end },
            { from: end, to: b },
            { from: b, to: start },
          ]
        : drawing.kind === 'fibonacci'
          ? FIB.map((ratio) => {
              const y = start.y + (end.y - start.y) * ratio;
              return { from: { x: x1, y }, to: { x: x2, y } };
            })
          : drawing.kind === 'measure'
            ? [
                { from: start, to: b },
                { from: b, to: end },
              ]
            : [{ from: start, to: end }];
    return { drawing, start, end, segments };
  }

  private positionHit(point: XY, width: number, tolerance: number): PositionHandle | undefined {
    const position = this.state.position;
    if (!position || position.locked) return;
    const p = this.positionGeometry(position);
    if (!p || p.x2 < 0 || p.x > width) return;

    let nearest: PositionLevel = 'entry';
    for (const level of ['tp', 'sl'] as const) {
      const overlapsLockedEntry = position.exitsOnly && nearest === 'entry' && p[level] === p.entry;
      if (overlapsLockedEntry || Math.abs(point.y - p[level]) < Math.abs(point.y - p[nearest])) nearest = level;
    }
    if (nearest === 'entry' && position.exitsOnly) return;
    const edge = Math.min(p.x2, width - 8);
    if (nearest === 'entry' && Math.hypot(point.x - edge, point.y - p.entry) <= tolerance + 2)
      return 'entry-edge';
    const onSegment = point.x >= p.x - tolerance && point.x <= p.x2 + tolerance;
    if (onSegment && Math.abs(point.y - p[nearest]) <= tolerance) return nearest;
  }

  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    const width = this.chart?.timeScale().width();
    const handle = width === undefined ? undefined : this.positionHit({ x, y }, width, 7);
    if (!handle) return null;
    return {
      externalId: 'position-' + handle,
      zOrder: 'top',
      cursorStyle: handle === 'entry-edge' ? 'move' : 'ns-resize',
    };
  }

  hit(point: XY, width: number, height: number, tolerance: number): OverlayHit | undefined {
    const handle = this.positionHit(point, width, tolerance);
    if (handle) return { kind: 'position', handle };
    for (let i = this.state.drawings.length - 1; i >= 0; i--) {
      const shape = this.shape(this.state.drawings[i], width, height);
      if (!shape) continue;
      if (shape.segments.some((segment) => distance(point, segment) <= tolerance)) {
        return { kind: 'drawing', id: shape.drawing.id };
      }
      if (
        shape.drawing.kind === 'rectangle' &&
        point.x >= Math.min(shape.start.x, shape.end.x) &&
        point.x <= Math.max(shape.start.x, shape.end.x) &&
        point.y >= Math.min(shape.start.y, shape.end.y) &&
        point.y <= Math.max(shape.start.y, shape.end.y)
      ) {
        return { kind: 'drawing', id: shape.drawing.id };
      }
    }
    return undefined;
  }

  private drawPosition(ctx: CanvasRenderingContext2D, width: number, position: ChartPosition) {
    const p = this.positionGeometry(position);
    if (!p) return;
    const { x, x2, entry, tp, sl } = p;
    this.area(ctx, x, x2, entry, tp, 'rgba(65, 200, 164, .18)');
    this.area(ctx, x, x2, entry, sl, 'rgba(238, 118, 132, .17)');
    const entryColor = this.state.theme === 'dark' ? '#b8c5d7' : '#53677d';
    for (const [y, color] of [
      [tp, UP],
      [entry, entryColor],
      [sl, DOWN],
    ] as const) {
      ctx.setLineDash(y === entry && position.entryState !== undefined ? [5, 4] : []);
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x2, y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    const fill = this.confirmedFill(position);
    if (fill) {
      const fillX = this.at(fill.index), fillY = this.y(fill.price);
      if (fillX !== null && fillY !== null) {
        const color = this.state.theme === 'dark' ? '#eac479' : '#976a28';
        ctx.strokeStyle = color;
        ctx.beginPath();
        ctx.moveTo(fillX, fillY);
        ctx.lineTo(Math.max(fillX + 20, x2), fillY);
        ctx.stroke();
        this.handle(ctx, { x: fillX, y: fillY }, color);
      }
    }
    if (!position.locked) {
      const handleX = Math.min(x2, width - 8);
      this.handle(ctx, { x: handleX, y: tp }, UP);
      this.handle(ctx, { x: handleX, y: sl }, DOWN);
      if (!position.exitsOnly) this.handle(ctx, { x: handleX, y: entry }, entryColor);
    }
    const side = position.tp > position.entry ? 1 : -1;
    const risk = (position.entry - position.sl) * side;
    const reward = (position.tp - position.entry) * side;
    if (risk > 0 && reward > 0) {
      ctx.fillStyle = entryColor;
      ctx.fillText(`R/R ${(reward / risk).toFixed(2)}`, Math.max(4, x + 7), entry - 7);
    }
  }

  private area(
    ctx: CanvasRenderingContext2D,
    x1: number,
    x2: number,
    y1: number,
    y2: number,
    fill: string,
  ) {
    ctx.fillStyle = fill;
    ctx.fillRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x1 - x2), Math.abs(y1 - y2));
  }

  private handle(ctx: CanvasRenderingContext2D, point: XY, color: string) {
    ctx.beginPath();
    ctx.arc(point.x, point.y, 4, 0, Math.PI * 2);
    ctx.fillStyle = this.state.theme === 'dark' ? '#10141c' : '#ffffff';
    ctx.strokeStyle = color;
    ctx.fill();
    ctx.stroke();
  }

  private drawShape(ctx: CanvasRenderingContext2D, shape: Shape) {
    const { drawing, start, end, segments } = shape;
    const selected = this.state.selected === drawing.id;
    const color = this.state.theme === 'dark' ? '#9fc3ff' : '#2c64ad';
    ctx.strokeStyle = color;
    ctx.lineWidth = selected ? 2 : 1.25;
    ctx.setLineDash(drawing.kind === 'measure' ? [4, 3] : []);
    if (drawing.kind === 'rectangle' || drawing.kind === 'fibonacci') {
      this.area(ctx, start.x, end.x, start.y, end.y, 'rgba(92, 142, 230, .12)');
    }
    for (const { from, to } of segments) {
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.fillStyle = color;
    if (drawing.kind === 'fibonacci') {
      segments.forEach(({ from }, i) => ctx.fillText(String(FIB[i]), from.x + 4, from.y - 4));
    }
    if (drawing.kind === 'measure') {
      const diff = drawing.end.price - drawing.start.price;
      const rate =
        drawing.start.price === 0 ? '' : ` · ${((100 * diff) / Math.abs(drawing.start.price)).toFixed(2)}%`;
      ctx.fillText(
        `${formatPrice(diff, this.state.precision)}${rate}`,
        Math.min(start.x, end.x) + 5,
        Math.min(start.y, end.y) - 6,
      );
    }
    if (selected && drawing.kind !== 'horizontal' && drawing.kind !== 'vertical') {
      this.handle(ctx, start, color);
      this.handle(ctx, end, color);
    }
  }

  private render(ctx: CanvasRenderingContext2D, width: number, height: number) {
    ctx.save();
    ctx.font = '11px ui-monospace, monospace';
    ctx.lineWidth = 1.25;
    if (this.state.position) this.drawPosition(ctx, width, this.state.position);
    const drawings = this.state.draft ? [...this.state.drawings, this.state.draft] : this.state.drawings;
    for (const drawing of drawings) {
      const shape = this.shape(drawing, width, height);
      if (shape) this.drawShape(ctx, shape);
    }
    ctx.restore();
  }
}
