import { HistogramSeries, LineSeries } from 'lightweight-charts';
import type { IChartApi, IPaneApi, ISeriesApi, LineWidth, Time, UTCTimestamp } from 'lightweight-charts';
import { visiblePoints } from './model';
import type { ChartIndicator } from './model';

interface PlotPoint {
  t: number;
  value: number;
  color?: string;
}
interface RenderedSeries {
  series: ISeriesApi<'Line' | 'Histogram', Time>;
  pane?: string;
  kind: 'line' | 'histogram';
  points: readonly PlotPoint[];
  color?: string;
  width?: LineWidth;
}

function samePoint(a: PlotPoint, b: PlotPoint) {
  return a === b || (a.t === b.t && a.value === b.value && a.color === b.color);
}

function chartPoint({ t, value, color }: PlotPoint) {
  return { time: t as UTCTimestamp, value, color };
}

export class IndicatorPanes {
  private readonly panes = new Map<string, IPaneApi<Time>>();
  private readonly series = new Map<string, RenderedSeries>();

  constructor(private readonly chart: IChartApi) {}

  apply(indicators: readonly ChartIndicator[], times: ReadonlySet<number>) {
    const requested = new Set<string>();
    for (const indicator of indicators) {
      for (const item of indicator.series) {
        const key = JSON.stringify([indicator.id, item.id]);
        requested.add(key);
        const kind = item.kind ?? 'line';
        let rendered = this.series.get(key);
        if (rendered && (rendered.pane !== indicator.pane || rendered.kind !== kind)) {
          this.chart.removeSeries(rendered.series);
          this.series.delete(key);
          rendered = undefined;
        }
        const pane = indicator.pane ? this.getPane(indicator.pane) : this.chart.panes()[0];
        const base = {
          color: item.color,
          title: item.id,
          priceLineVisible: false,
          lastValueVisible: false,
        };
        if (!rendered) {
          const series =
            kind === 'histogram'
              ? pane.addSeries(HistogramSeries, base)
              : pane.addSeries(LineSeries, { ...base, crosshairMarkerVisible: false });
          rendered = { series, pane: indicator.pane, kind, points: [] };
          this.series.set(key, rendered);
        }
        const width = Math.min(4, Math.max(1, Math.round(item.width ?? 1))) as LineWidth;
        if (rendered.color !== item.color || rendered.width !== width) {
          rendered.series.applyOptions({ ...base, lineWidth: width });
          rendered.color = item.color;
          rendered.width = width;
        }
        const points = visiblePoints(item.points, times).filter((point) => Number.isFinite(point.value));
        const previous = rendered.points;
        const tail = Math.max(0, previous.length - 1);
        const extendsPrevious =
          previous.length > 0 &&
          points.length >= previous.length &&
          previous[tail].t === points[tail].t &&
          previous.slice(0, tail).every((point, index) => samePoint(point, points[index]));
        if (extendsPrevious) {
          for (let index = tail; index < points.length; index++) {
            if (!previous[index] || !samePoint(previous[index], points[index])) {
              rendered.series.update(chartPoint(points[index]));
            }
          }
        } else {
          rendered.series.setData(points.map(chartPoint));
        }
        rendered.points = points;
      }
    }
    for (const [key, rendered] of this.series) {
      if (!requested.has(key)) {
        this.chart.removeSeries(rendered.series);
        this.series.delete(key);
      }
    }
    for (const [name, pane] of this.panes) {
      if (!pane.getSeries().length) {
        this.chart.removePane(pane.paneIndex());
        this.panes.delete(name);
      }
    }
  }

  private getPane(name: string): IPaneApi<Time> {
    let pane = this.panes.get(name);
    if (!pane) {
      pane = this.chart.addPane(true);
      pane.setStretchFactor(1);
      this.chart.panes()[0].setStretchFactor(3.75);
      this.panes.set(name, pane);
    }
    return pane;
  }
}
