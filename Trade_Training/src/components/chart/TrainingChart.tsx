import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  TickMarkType,
  createChart,
  createSeriesMarkers,
} from 'lightweight-charts';
import type {
  CandlestickData,
  IChartApi,
  ISeriesApi,
  ISeriesMarkersPluginApi,
  LogicalRange,
  MouseEventParams,
  Time,
  UTCTimestamp,
} from 'lightweight-charts';
import type { Bar } from '../../data/schema';
import { ChartInteractions } from './interactions';
import { IndicatorPanes } from './indicators';
import { formatPrice, visiblePoints, visibleRange } from './model';
import type { ChartHandle, TrainingChartProps } from './model';
import { ChartOverlay } from './primitive';
import './chart.css';

const colors = {
  dark: {
    background: '#10141c',
    text: '#a9b5c7',
    grid: '#1e2632',
    border: '#2a3443',
    crosshair: '#53647d',
  },
  light: {
    background: '#ffffff',
    text: '#43536b',
    grid: '#e8edf4',
    border: '#d7dfe9',
    crosshair: '#8395af',
  },
};
const strings = {
  ja: {
    chart: '価格チャート',
    indicators: '表示中のインジケーター',
    partial: '未確定',
    exit: '全画面を終了',
    timezone: 'UTC',
  },
  en: {
    chart: 'Price chart',
    indicators: 'Active indicators',
    partial: 'Partial',
    exit: 'Exit fullscreen',
    timezone: 'UTC',
  },
};

interface Runtime {
  chart: IChartApi;
  candles: ISeriesApi<'Candlestick'>;
  markers: ISeriesMarkersPluginApi<Time>;
  indicators: IndicatorPanes;
  overlay: ChartOverlay;
  interactions: ChartInteractions;
  previous: readonly Bar[];
  times: number[];
  byTime: Map<number, Bar>;
  refreshViewport(): void;
}

function candle(bar: Bar): CandlestickData<UTCTimestamp> {
  return {
    time: bar.t as UTCTimestamp,
    open: bar.o,
    high: bar.h,
    low: bar.l,
    close: bar.c,
    ...(bar.partial ? { color: bar.c >= bar.o ? '#378775' : '#a7596c' } : {}),
  };
}

function sameBar(a: Bar, b: Bar) {
  return (
    a === b ||
    (a.t === b.t && a.o === b.o && a.h === b.h && a.l === b.l && a.c === b.c && a.partial === b.partial)
  );
}

export const TrainingChart = forwardRef<ChartHandle, TrainingChartProps>(
  function TrainingChart(props, ref) {
    const section = useRef<HTMLElement>(null);
    const host = useRef<HTMLDivElement>(null);
    const runtime = useRef<Runtime | null>(null);
    const latest = useRef(props);
    latest.current = props;
    const [hovered, setHovered] = useState<number>();
    const [drawingCount, setDrawingCount] = useState(0);
    const [fullscreen, setFullscreen] = useState(false);
    const [pseudoFullscreen, setPseudoFullscreen] = useState(false);
    const dictionary = strings[props.language];

    const refreshOverlay = useCallback(() => {
      const current = runtime.current;
      if (!current) return;
      const { interactions, overlay, times, previous } = current;
      overlay.update({
        times,
        lastEnd: previous.at(-1)?.end,
        drawings: interactions.drawings,
        draft: interactions.draft,
        selected: interactions.selected,
        position: latest.current.position,
        precision: latest.current.precision,
        theme: latest.current.theme,
      });
      setDrawingCount(interactions.drawings.length);
      current.refreshViewport();
    }, []);

    useLayoutEffect(() => {
      const element = host.current;
      if (!element) return;
      const chart = createChart(element, {
        autoSize: true,
        layout: {
          attributionLogo: true,
          fontFamily: 'system-ui, sans-serif',
          panes: { enableResize: true },
        },
        crosshair: { mode: CrosshairMode.Normal },
        timeScale: { timeVisible: true, secondsVisible: false, minBarSpacing: 0.25, rightOffset: 3 },
        leftPriceScale: { visible: false },
        rightPriceScale: { autoScale: true, scaleMargins: { top: 0.15, bottom: 0.13 } },
        handleScale: {
          mouseWheel: true,
          pinch: true,
          axisPressedMouseMove: true,
          axisDoubleClickReset: true,
        },
        handleScroll: {
          mouseWheel: true,
          pressedMouseMove: true,
          horzTouchDrag: true,
          vertTouchDrag: false,
        },
        kineticScroll: { touch: true, mouse: false },
      });
      const candles = chart.addSeries(CandlestickSeries, {
        upColor: '#41c8a4',
        downColor: '#ee7684',
        wickUpColor: '#41c8a4',
        wickDownColor: '#ee7684',
        borderVisible: false,
        priceLineVisible: false,
        lastValueVisible: true,
      });
      const overlay = new ChartOverlay(() => runtime.current?.refreshViewport());
      candles.attachPrimitive(overlay);
      const markers = createSeriesMarkers(candles, [], { autoScale: false });
      const interactions = new ChartInteractions(
        element,
        chart,
        candles,
        overlay,
        () => latest.current,
        () => runtime.current?.times ?? [],
        refreshOverlay,
      );
      let viewportFrame = 0;
      const refreshViewport = () => {
        if (viewportFrame) return;
        viewportFrame = requestAnimationFrame(() => {
          viewportFrame = 0;
          const scale = chart.timeScale();
          const logical = scale.getVisibleLogicalRange();
          const price = candles.priceScale().getVisibleRange();
          const handles = overlay.positionHandles(scale.width());
          const data: Record<string, number | undefined> = {
            logicalFrom: logical?.from,
            logicalTo: logical?.to,
            priceMin: price?.from,
            priceMax: price?.to,
            plotWidth: scale.width(),
            plotHeight: chart.panes()[0].getHeight(),
            handleX: handles?.x,
            handleTpY: handles?.tp,
            handleSlY: handles?.sl,
            handleEntryY: handles?.entry,
          };
          Object.entries(data).forEach(([name, value]) => {
            if (value === undefined) delete element.dataset[name];
            else element.dataset[name] = value.toFixed(5);
          });
        });
      };
      runtime.current = {
        chart,
        candles,
        markers,
        indicators: new IndicatorPanes(chart),
        overlay,
        interactions,
        previous: [],
        times: [],
        byTime: new Map(),
        refreshViewport,
      };
      const moveCrosshair = (param: MouseEventParams) => {
        const t = typeof param.time === 'number' ? param.time : undefined;
        setHovered(t !== undefined && runtime.current?.byTime.has(t) ? t : undefined);
      };
      chart.subscribeCrosshairMove(moveCrosshair);
      chart.timeScale().subscribeVisibleLogicalRangeChange(refreshViewport);
      chart.timeScale().subscribeSizeChange(refreshViewport);
      refreshViewport();
      return () => {
        cancelAnimationFrame(viewportFrame);
        interactions.dispose();
        chart.unsubscribeCrosshairMove(moveCrosshair);
        chart.timeScale().unsubscribeVisibleLogicalRangeChange(refreshViewport);
        chart.timeScale().unsubscribeSizeChange(refreshViewport);
        candles.detachPrimitive(overlay);
        markers.detach();
        chart.remove();
        runtime.current = null;
      };
    }, [refreshOverlay]);

    useLayoutEffect(() => {
      const current = runtime.current;
      if (!current) return;
      const palette = colors[props.theme];
      const locale = props.language === 'ja' ? 'ja-JP' : 'en-US';
      const shortDate = new Intl.DateTimeFormat(locale, {
        timeZone: 'UTC',
        month: 'numeric',
        day: 'numeric',
      });
      const shortHour = new Intl.DateTimeFormat(locale, {
        timeZone: 'UTC',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      });
      const fullDate = new Intl.DateTimeFormat(locale, {
        timeZone: 'UTC',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      });
      const axisPrice = (value: number) =>
        props.precision == null
          ? String(Number(value.toPrecision(8)))
          : formatPrice(value, props.precision);
      current.chart.applyOptions({
        layout: {
          background: { type: ColorType.Solid, color: palette.background },
          textColor: palette.text,
          panes: { separatorColor: palette.border, separatorHoverColor: palette.crosshair },
        },
        grid: { vertLines: { color: palette.grid }, horzLines: { color: palette.grid } },
        rightPriceScale: { borderColor: palette.border },
        timeScale: {
          borderColor: palette.border,
          tickMarkFormatter: (time: Time, type: TickMarkType) => {
            if (props.hideDates) return ' ';
            if (typeof time !== 'number') return ' ';
            const date = new Date(time * 1000);
            if (type === TickMarkType.Year) return String(date.getUTCFullYear());
            return type === TickMarkType.Time || type === TickMarkType.TimeWithSeconds
              ? shortHour.format(date)
              : shortDate.format(date);
          },
        },
        crosshair: {
          vertLine: {
            color: palette.crosshair,
            labelVisible: !props.hideDates,
            labelBackgroundColor: palette.crosshair,
          },
          horzLine: { color: palette.crosshair, labelBackgroundColor: palette.crosshair },
        },
        localization: {
          locale,
          timeFormatter: (time: Time) =>
            props.hideDates || typeof time !== 'number' ? ' ' : fullDate.format(time * 1000),
        },
      });
      current.candles.applyOptions({
        priceFormat: { type: 'custom', formatter: axisPrice, minMove: 10 ** -(props.precision ?? 8) },
      });
      refreshOverlay();
    }, [props.theme, props.language, props.hideDates, props.precision, refreshOverlay]);

    const {
      bars,
      indicators,
      markers,
      position,
      tool = 'cursor',
      visibleCount = 200,
      symbol,
      frame,
      sessionKey,
    } = props;
    const byTime = useMemo(() => new Map(bars.map((bar) => [bar.t, bar])), [bars]);

    const resetView = useCallback(() => {
      const current = runtime.current;
      if (!current?.previous.length) return;
      const p = latest.current.position;
      const range = visibleRange(current.previous.length, latest.current.visibleCount ?? 200);
      if (p) range.to += Math.min(35, Math.max(5, p.width));
      current.chart.timeScale().setVisibleLogicalRange(range as LogicalRange);
      current.candles.priceScale().applyOptions({ autoScale: true });
    }, []);

    useLayoutEffect(() => {
      const current = runtime.current;
      if (!current) return;
      const { candles, chart, previous } = current;
      const range = chart.timeScale().getVisibleLogicalRange();
      const prefixLength = Math.max(0, previous.length - 1);
      const canAppend =
        previous.length > 0 &&
        bars.length >= previous.length &&
        previous[prefixLength].t === bars[prefixLength].t &&
        previous.slice(0, prefixLength).every((bar, index) => sameBar(bar, bars[index]));
      if (canAppend) {
        for (let index = prefixLength; index < bars.length; index++) {
          if (!previous[index] || !sameBar(previous[index], bars[index]))
            candles.update(candle(bars[index]));
        }
      } else {
        candles.setData(bars.map(candle));
      }
      current.previous = bars;
      current.times = bars.map((bar) => bar.t);
      current.byTime = byTime;
      // Remove old-timeframe overlay data before the browser can paint a replacement bar set.
      const times = new Set(current.times);
      current.indicators.apply(latest.current.indicators ?? [], times);
      current.markers.setMarkers(
        visiblePoints(latest.current.markers ?? [], times)
          .sort((a, b) => a.t - b.t)
          .map((marker) => ({
            time: marker.t as UTCTimestamp,
            text: marker.text,
            color: marker.color,
            position: marker.position ?? 'aboveBar',
            shape: marker.shape ?? 'circle',
          })),
      );
      if (canAppend && range && bars.length > previous.length && range.to >= previous.length - 1) {
        const advance = bars.length - previous.length;
        chart
          .timeScale()
          .setVisibleLogicalRange({ from: range.from + advance, to: range.to + advance } as LogicalRange);
      }
      refreshOverlay();
    }, [bars, byTime, indicators, markers, refreshOverlay]);

    useLayoutEffect(() => {
      if (bars.length) resetView();
    }, [symbol, frame, sessionKey, Boolean(bars.length), visibleCount, Boolean(position), resetView]);
    useLayoutEffect(() => {
      runtime.current?.interactions.clear();
      setHovered(undefined);
    }, [symbol, sessionKey]);
    useLayoutEffect(() => {
      runtime.current?.interactions.resetDraft();
    }, [frame, tool]);
    useLayoutEffect(() => {
      setHovered(undefined);
    }, [frame]);
    useLayoutEffect(refreshOverlay, [position, refreshOverlay]);

    const zoom = useCallback((factor: number) => {
      const current = runtime.current;
      const scale = current?.chart.timeScale();
      const range = scale?.getVisibleLogicalRange();
      if (!scale || !range) return;
      const width = Math.max(5, (range.to - range.from) * factor);
      scale.setVisibleLogicalRange({ from: range.to - width, to: range.to } as LogicalRange);
    }, []);

    useEffect(() => {
      const change = () => setFullscreen(document.fullscreenElement === section.current);
      document.addEventListener('fullscreenchange', change);
      return () => document.removeEventListener('fullscreenchange', change);
    }, []);

    const toggleFullscreen = useCallback(async () => {
      const element = section.current;
      if (!element) return;
      if (document.fullscreenElement === element) {
        await document.exitFullscreen();
        return;
      }
      if (pseudoFullscreen) {
        setPseudoFullscreen(false);
        return;
      }
      try {
        if (!element.requestFullscreen) throw new Error('Fullscreen API unavailable');
        await element.requestFullscreen();
      } catch {
        setPseudoFullscreen(true);
      }
    }, [pseudoFullscreen]);

    useImperativeHandle(
      ref,
      () => ({
        zoomIn: () => zoom(0.75),
        zoomOut: () => zoom(4 / 3),
        resetView,
        clearDrawings: () => runtime.current?.interactions.clear(),
        deleteDrawing: () => runtime.current?.interactions.deleteSelected(),
        toggleFullscreen,
      }),
      [resetView, toggleFullscreen, zoom],
    );

    const displayed = (hovered === undefined ? undefined : byTime.get(hovered)) ?? bars.at(-1);
    return (
      <section
        ref={section}
        className={`training-chart training-chart--${props.theme}${pseudoFullscreen ? ' training-chart--fullscreen' : ''}`}
        aria-label={`${dictionary.chart} · ${symbol} ${frame}`}
        data-testid="training-chart"
        data-bar-count={bars.length}
        data-drawing-count={drawingCount}
        data-indicator-count={indicators?.length ?? 0}
        data-position={position ? (position.locked ? 'locked' : 'editable') : 'none'}
        data-dates-hidden={props.hideDates}
      >
        <div
          ref={host}
          className="training-chart__canvas"
          tabIndex={0}
          aria-label={dictionary.chart}
          data-testid="chart-canvas"
          data-tool={tool}
        />
        {displayed && (
          <div
            className="training-chart__readout"
            data-testid="chart-ohlc"
            data-direction={displayed.c >= displayed.o ? 'up' : 'down'}
          >
            {(['o', 'h', 'l', 'c'] as const).map((key) => (
              <span key={key} data-testid={`ohlc-${key}`}>
                {key.toUpperCase()} <b>{formatPrice(displayed[key], props.precision)}</b>
              </span>
            ))}
            {displayed.partial && <span className="training-chart__partial">{dictionary.partial}</span>}
            {!props.hideDates && (
              <span data-testid="chart-date">
                {new Date(displayed.t * 1000).toISOString().slice(0, 16).replace('T', ' ')}{' '}
                {dictionary.timezone}
              </span>
            )}
          </div>
        )}
        {!!indicators?.length && (
          <ul
            className="training-chart__legend"
            aria-label={dictionary.indicators}
            data-testid="chart-indicators"
          >
            {indicators.map((item) => (
              <li key={item.id}>
                <span aria-hidden="true" style={{ background: item.series[0]?.color }} />
                {item.label}
              </li>
            ))}
          </ul>
        )}
        {(fullscreen || pseudoFullscreen) && (
          <button
            className="training-chart__exit"
            onClick={() => {
              void toggleFullscreen();
            }}
          >
            {dictionary.exit}
          </button>
        )}
      </section>
    );
  },
);
