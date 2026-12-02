import type { Coordinate, IChartApi, ISeriesApi, Time } from 'lightweight-charts';
import { positionWithValue, timeAtLogical } from './model';
import type { Anchor, ChartPosition, Drawing, TrainingChartProps } from './model';
import type { ChartOverlay, OverlayHit } from './primitive';

type Gesture =
  | {
      type: 'draw';
      id: number;
      anchor: Anchor;
      x: number;
      y: number;
      existing: boolean;
      previous: Drawing | undefined;
    }
  | { type: 'move'; id: number; original: Drawing; anchor: Anchor }
  | {
      type: 'position';
      id: number;
      handle: Extract<OverlayHit, { kind: 'position' }>['handle'] | 'width';
      original: ChartPosition;
      x: number;
      y: number;
      priceY: number;
      logical: number;
      autoScale: boolean;
    };

export class ChartInteractions {
  drawings: Drawing[] = [];
  draft?: Drawing;
  selected?: string;
  private gesture?: Gesture;
  private nextId = 0;

  constructor(
    private readonly host: HTMLElement,
    private readonly chart: IChartApi,
    private readonly candles: ISeriesApi<'Candlestick', Time>,
    private readonly overlay: ChartOverlay,
    private readonly props: () => TrainingChartProps,
    private readonly times: () => readonly number[],
    private readonly changed: () => void,
  ) {
    host.addEventListener('pointerdown', this.down, true);
    host.addEventListener('pointermove', this.move, true);
    host.addEventListener('pointerup', this.up, true);
    host.addEventListener('pointercancel', this.cancel, true);
    host.addEventListener('lostpointercapture', this.cancel, true);
    host.addEventListener('keydown', this.keydown);
  }

  dispose() {
    this.host.removeEventListener('pointerdown', this.down, true);
    this.host.removeEventListener('pointermove', this.move, true);
    this.host.removeEventListener('pointerup', this.up, true);
    this.host.removeEventListener('pointercancel', this.cancel, true);
    this.host.removeEventListener('lostpointercapture', this.cancel, true);
    this.host.removeEventListener('keydown', this.keydown);
  }

  resetDraft() {
    this.draft = undefined;
    this.changed();
  }

  clear() {
    this.drawings = [];
    this.selected = undefined;
    this.resetDraft();
  }

  deleteSelected() {
    this.drawings = this.drawings.filter((drawing) => drawing.id !== this.selected);
    this.selected = undefined;
    this.changed();
  }

  private point(event: PointerEvent) {
    const bounds = this.host.getBoundingClientRect();
    const x = event.clientX - bounds.left;
    const y = event.clientY - bounds.top;
    return { x, y, width: this.chart.timeScale().width(), height: this.chart.panes()[0].getHeight() };
  }

  private anchor(x: number, y: number): Anchor | null {
    const logical = this.chart.timeScale().coordinateToLogical(x);
    const price = this.candles.coordinateToPrice(y as Coordinate);
    if (logical === null || price === null) return null;
    const t = timeAtLogical(this.times(), logical);
    return t === null ? null : { t, price };
  }

  private block(event: PointerEvent) {
    event.preventDefault();
    event.stopPropagation();
  }

  private down = (event: PointerEvent) => {
    if (this.gesture || event.button !== 0 || !event.isPrimary) return;
    const point = this.point(event);
    if (point.x < 0 || point.x >= point.width || point.y < 0 || point.y >= point.height) return;
    const { tool = 'cursor', position, onPositionChange, onPositionDragStart } = this.props();
    const hit = this.overlay.hit(point, point.width, point.height, event.pointerType === 'touch' ? 14 : 7);
    const anchor = this.anchor(point.x, point.y);
    if (tool === 'delete') {
      if (hit?.kind === 'drawing') {
        this.selected = hit.id;
        this.deleteSelected();
      }
      this.block(event);
      return;
    }
    if (tool === 'cursor') {
      if (hit?.kind === 'position' && position && !position.locked && onPositionChange) {
        const level = hit.handle === 'entry-edge' ? 'entry' : hit.handle;
        const priceY = this.candles.priceToCoordinate(position[level]);
        if (priceY === null) return;
        onPositionDragStart?.();
        const priceScale = this.candles.priceScale();
        this.gesture = {
          type: 'position',
          id: event.pointerId,
          original: position,
          handle: hit.handle,
          x: point.x,
          y: point.y,
          priceY,
          logical: this.chart.timeScale().coordinateToLogical(point.x) ?? 0,
          autoScale: priceScale.options().autoScale,
        };
        priceScale.applyOptions({ autoScale: false });
      } else if (hit?.kind === 'drawing' && anchor) {
        const drawing = this.drawings.find((item) => item.id === hit.id);
        if (!drawing) return;
        this.selected = drawing.id;
        this.gesture = { type: 'move', id: event.pointerId, original: drawing, anchor };
      } else {
        if (this.selected) {
          this.selected = undefined;
          this.changed();
        }
        return;
      }
    } else {
      if (!anchor) return;
      const previous = this.draft;
      const existing = previous?.kind === tool;
      if (!existing) {
        this.draft = { id: `drawing-${++this.nextId}`, kind: tool, start: anchor, end: anchor };
      }
      this.gesture = {
        type: 'draw',
        id: event.pointerId,
        anchor,
        x: point.x,
        y: point.y,
        existing,
        previous,
      };
    }
    this.host.focus({ preventScroll: true });
    this.host.setPointerCapture(event.pointerId);
    this.block(event);
    this.changed();
  };

  private move = (event: PointerEvent) => {
    const point = this.point(event);
    const { tool = 'cursor', position, onPositionChange, precision } = this.props();
    const gesture = this.gesture;
    if (!gesture) {
      if (this.draft && tool === this.draft.kind) {
        const anchor = this.anchor(point.x, point.y);
        if (anchor) {
          this.draft = { ...this.draft, end: anchor };
          this.changed();
        }
      }
      return;
    }
    if (event.pointerId !== gesture.id) return;
    this.block(event);
    if (gesture.type === 'position') {
      if (!position || position.locked || position.t !== gesture.original.t || !onPositionChange) return;
      const dy = point.y - gesture.y;
      if (gesture.handle === 'entry-edge') {
        const dx = point.x - gesture.x;
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 4) return;
        // On the shared handle the first deliberate movement selects the axis for this drag.
        gesture.handle = Math.abs(dy) >= Math.abs(dx) ? 'entry' : 'width';
      }
      if (gesture.handle === 'width') {
        const logical = this.chart.timeScale().coordinateToLogical(point.x);
        if (logical !== null)
          onPositionChange(
            positionWithValue(
              position,
              'width',
              gesture.original.width + logical - gesture.logical,
            ),
          );
      } else {
        const price = this.candles.coordinateToPrice((gesture.priceY + dy) as Coordinate);
        if (price !== null) onPositionChange(positionWithValue(position, gesture.handle, price, precision));
      }
      return;
    }
    const anchor = this.anchor(point.x, point.y);
    if (!anchor) return;
    if (gesture.type === 'draw' && this.draft) {
      this.draft = { ...this.draft, end: anchor };
    } else if (gesture.type === 'move') {
      const { original } = gesture;
      const elapsed = original.kind === 'horizontal' ? 0 : anchor.t - gesture.anchor.t;
      const delta = original.kind === 'vertical' ? 0 : anchor.price - gesture.anchor.price;
      const moveTo = (a: Anchor) => ({ t: a.t + elapsed, price: a.price + delta });
      this.drawings = this.drawings.map((item) =>
        item.id === original.id
          ? { ...original, start: moveTo(original.start), end: moveTo(original.end) }
          : item,
      );
    }
    this.changed();
  };

  private up = (event: PointerEvent) => {
    const gesture = this.gesture;
    if (!gesture || gesture.id !== event.pointerId) return;
    this.block(event);
    this.gesture = undefined;
    if (gesture.type === 'position')
      this.candles.priceScale().applyOptions({ autoScale: gesture.autoScale });
    if (gesture.type === 'draw' && this.draft) {
      const point = this.point(event);
      const single = this.draft.kind === 'horizontal' || this.draft.kind === 'vertical';
      if (single || gesture.existing || Math.hypot(point.x - gesture.x, point.y - gesture.y) > 4) {
        const anchor = this.anchor(point.x, point.y) ?? this.draft.end;
        const drawing = { ...this.draft, end: anchor };
        this.drawings = [...this.drawings, drawing];
        this.selected = drawing.id;
        this.draft = undefined;
        this.props().onToolChange?.('cursor');
      } else {
        this.draft = { ...this.draft, end: this.draft.start };
      }
    }
    this.changed();
    if (this.host.hasPointerCapture(event.pointerId)) this.host.releasePointerCapture(event.pointerId);
  };

  private cancel = (event: PointerEvent) => {
    const gesture = this.gesture;
    if (!gesture || gesture.id !== event.pointerId) return;
    this.gesture = undefined;
    if (gesture.type === 'position')
      this.candles.priceScale().applyOptions({ autoScale: gesture.autoScale });
    if (gesture.type === 'draw') this.draft = gesture.previous;
    this.changed();
  };

  private keydown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      this.resetDraft();
      this.props().onToolChange?.('cursor');
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && this.selected) {
      event.preventDefault();
      this.deleteSelected();
    }
  };
}
