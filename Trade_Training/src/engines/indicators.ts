import type { Bar } from '../data/schema';

export const INDICATOR_KINDS = ['SMA', 'EMA', 'BB', 'RSI', 'MACD', 'ATR', 'STOCH'] as const;
export const PRICE_SOURCES = ['open', 'high', 'low', 'close', 'hl2', 'hlc3', 'ohlc4'] as const;
export type IndicatorKind = (typeof INDICATOR_KINDS)[number];
export type PriceSource = (typeof PRICE_SOURCES)[number];

export interface IndicatorSettings {
  id: string;
  kind: IndicatorKind;
  enabled: boolean;
  period: number;
  source: PriceSource;
  color: string;
  width: number;
  deviations?: number;
  fast?: number;
  slow?: number;
  signal?: number;
  smoothK?: number;
  smoothD?: number;
}

export interface IndicatorLine {
  key: string;
  kind: 'line' | 'histogram';
  points: { t: number; value: number }[];
}

export interface IndicatorResult {
  id: string;
  kind: IndicatorKind;
  pane: 'main' | 'sub';
  lines: IndicatorLine[];
}

const defaultPeriods: Record<IndicatorKind, number> = {
  SMA: 20,
  EMA: 20,
  BB: 20,
  RSI: 14,
  MACD: 26,
  ATR: 14,
  STOCH: 14,
};
const colors: Record<IndicatorKind, string> = {
  SMA: '#eebd67',
  EMA: '#6fb6ff',
  BB: '#a6a7fe',
  RSI: '#c891fa',
  MACD: '#64c4fc',
  ATR: '#e3a974',
  STOCH: '#5bd3be',
};

export function defaultIndicator(kind: IndicatorKind, id: string = crypto.randomUUID()): IndicatorSettings {
  return {
    id,
    kind,
    enabled: true,
    period: defaultPeriods[kind],
    source: 'close',
    color: colors[kind],
    width: 2,
  };
}

function validPeriod(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 1 && value <= 10_000;
}

function periods(settings: IndicatorSettings) {
  return {
    period: settings.period,
    fast: settings.fast ?? 12,
    slow: settings.slow ?? settings.period,
    signal: settings.signal ?? 9,
    smoothK: settings.smoothK ?? 3,
    smoothD: settings.smoothD ?? 3,
    deviations: settings.deviations ?? 2,
  };
}

export function validateIndicator(settings: IndicatorSettings): boolean {
  if (
    !INDICATOR_KINDS.includes(settings.kind) ||
    !PRICE_SOURCES.includes(settings.source) ||
    !validPeriod(settings.period) ||
    !Number.isInteger(settings.width) ||
    settings.width < 1 ||
    settings.width > 4
  ) {
    return false;
  }
  const { fast, slow, signal, smoothK, smoothD, deviations } = periods(settings);
  switch (settings.kind) {
    case 'BB':
      return Number.isFinite(deviations) && deviations > 0;
    case 'MACD':
      return [fast, slow, signal].every(validPeriod) && fast < slow;
    case 'STOCH':
      return [smoothK, smoothD].every(validPeriod);
    default:
      return true;
  }
}

/** Minimum count of previous plus current candles required to calculate every output at the latest candle. */
export function indicatorWarmup(settings: IndicatorSettings): number {
  if (!validateIndicator(settings)) return 0;
  const { period, slow, signal, smoothK, smoothD } = periods(settings);
  switch (settings.kind) {
    case 'RSI':
      return period + 1;
    case 'MACD':
      return slow + signal - 1;
    case 'STOCH':
      return period + smoothK + smoothD - 2;
    default:
      return period;
  }
}

function price(bar: Bar, source: PriceSource): number {
  switch (source) {
    case 'open':
      return bar.o;
    case 'high':
      return bar.h;
    case 'low':
      return bar.l;
    case 'hl2':
      return (bar.h + bar.l) / 2;
    case 'hlc3':
      return (bar.h + bar.l + bar.c) / 3;
    case 'ohlc4':
      return (bar.o + bar.h + bar.l + bar.c) / 4;
    default:
      return bar.c;
  }
}

type Sequence = (number | undefined)[];

function simple(values: readonly number[], period: number): Sequence {
  const out: Sequence = Array(values.length).fill(undefined);
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    sum += values[i] - (i >= period ? values[i - period] : 0);
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

function smoothed(values: readonly number[], period: number, alpha: number): Sequence {
  const out: Sequence = Array(values.length).fill(undefined);
  if (values.length < period) return out;
  let previous = values.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
  out[period - 1] = previous;
  for (let i = period; i < values.length; i += 1) {
    previous += alpha * (values[i] - previous);
    out[i] = previous;
  }
  return out;
}

function exponential(values: readonly number[], period: number): Sequence {
  return smoothed(values, period, 2 / (period + 1));
}

function aligned(values: Sequence, period: number, mode: 'simple' | 'exponential'): Sequence {
  const start = values.findIndex((value) => value !== undefined);
  if (start < 0) return values.map(() => undefined);
  const present = values.slice(start) as number[];
  const calculated = mode === 'simple' ? simple(present, period) : exponential(present, period);
  return [...Array<undefined>(start).fill(undefined), ...calculated];
}

function bands(
  values: readonly number[],
  period: number,
  deviations: number,
): [Sequence, Sequence, Sequence] {
  const middle: Sequence = Array(values.length).fill(undefined);
  const upper = middle.slice();
  const lower = middle.slice();
  let mean = 0;
  let m2 = 0;
  let count = 0;
  values.forEach((value, index) => {
    if (count === period) {
      const old = values[index - period];
      count -= 1;
      const nextMean = count === 0 ? 0 : mean + (mean - old) / count;
      m2 = count === 0 ? 0 : Math.max(0, m2 - (old - mean) * (old - nextMean));
      mean = nextMean;
    }
    count += 1;
    const delta = value - mean;
    mean += delta / count;
    m2 += delta * (value - mean);
    if (count === period) {
      const width = deviations * Math.sqrt(Math.max(0, m2 / count));
      middle[index] = mean;
      upper[index] = mean + width;
      lower[index] = mean - width;
    }
  });
  return [middle, upper, lower];
}

function relativeStrength(values: readonly number[], period: number): Sequence {
  const changes = values.slice(1).map((value, index) => value - values[index]);
  const gains = smoothed(
    changes.map((change) => Math.max(0, change)),
    period,
    1 / period,
  );
  const losses = smoothed(
    changes.map((change) => Math.max(0, -change)),
    period,
    1 / period,
  );
  return [
    undefined,
    ...gains.map((gain, index) => {
      const loss = losses[index];
      if (gain === undefined || loss === undefined) return undefined;
      if (loss === 0) return gain === 0 ? 50 : 100;
      return 100 - 100 / (1 + gain / loss);
    }),
  ].slice(0, values.length);
}

function stochastic(bars: readonly Bar[], prices: readonly number[], period: number): Sequence {
  // Monotonic deques give rolling highs and lows in O(n).
  const highs: number[] = [];
  const lows: number[] = [];
  let highHead = 0;
  let lowHead = 0;
  return bars.map((bar, index) => {
    while (highHead < highs.length && highs[highHead] <= index - period) highHead += 1;
    while (lowHead < lows.length && lows[lowHead] <= index - period) lowHead += 1;
    while (highs.length > highHead && bars[highs[highs.length - 1]].h <= bar.h) highs.pop();
    while (lows.length > lowHead && bars[lows[lows.length - 1]].l >= bar.l) lows.pop();
    highs.push(index);
    lows.push(index);
    if (index < period - 1) return undefined;
    const high = bars[highs[highHead]].h;
    const low = bars[lows[lowHead]].l;
    return high === low ? 50 : (100 * (prices[index] - low)) / (high - low);
  });
}

export function calculateIndicator(
  bars: readonly Bar[],
  settings: IndicatorSettings,
  cutoff?: number,
): IndicatorResult {
  const { kind, id } = settings;
  const pane = kind === 'SMA' || kind === 'EMA' || kind === 'BB' ? 'main' : 'sub';
  const result: IndicatorResult = { id, kind, pane, lines: [] };
  if (!settings.enabled || !validateIndicator(settings)) return result;
  const visible = cutoff === undefined ? bars : bars.filter((bar) => bar.end <= cutoff && !bar.partial);
  const values = visible.map((bar) => price(bar, settings.source));
  const { period, fast, slow, signal, smoothK, smoothD, deviations } = periods(settings);
  const line = (key: string, series: Sequence, style: IndicatorLine['kind'] = 'line') => {
    const points: IndicatorLine['points'] = [];
    series.forEach((value, index) => {
      if (value !== undefined && Number.isFinite(value)) points.push({ t: visible[index].t, value });
    });
    result.lines.push({ key, kind: style, points });
  };
  switch (kind) {
    case 'SMA':
      line('sma', simple(values, period));
      break;
    case 'EMA':
      line('ema', exponential(values, period));
      break;
    case 'BB': {
      const [middle, upper, lower] = bands(values, period, deviations);
      line('middle', middle);
      line('upper', upper);
      line('lower', lower);
      break;
    }
    case 'RSI':
      line('rsi', relativeStrength(values, period));
      break;
    case 'ATR': {
      const trueRanges = visible.map((bar, index) =>
        index === 0
          ? bar.h - bar.l
          : Math.max(
              bar.h - bar.l,
              Math.abs(bar.h - values[index - 1]),
              Math.abs(bar.l - values[index - 1]),
            ),
      );
      line('atr', smoothed(trueRanges, period, 1 / period));
      break;
    }
    case 'MACD': {
      const rapid = exponential(values, fast);
      const patient = exponential(values, slow);
      const main = patient.map((value, index) =>
        value === undefined ? undefined : (rapid[index] ?? value) - value,
      );
      const signalLine = aligned(main, signal, 'exponential');
      line('macd', main);
      line('signal', signalLine);
      line(
        'histogram',
        signalLine.map((value, index) =>
          value === undefined ? undefined : (main[index] ?? value) - value,
        ),
        'histogram',
      );
      break;
    }
    case 'STOCH': {
      const k = aligned(stochastic(visible, values, period), smoothK, 'simple');
      line('k', k);
      line('d', aligned(k, smoothD, 'simple'));
      break;
    }
  }
  return result;
}

export function calculateIndicators(
  bars: readonly Bar[],
  settings: readonly IndicatorSettings[],
  cutoff?: number,
): IndicatorResult[] {
  return settings.filter((entry) => entry.enabled).map((entry) => calculateIndicator(bars, entry, cutoff));
}
