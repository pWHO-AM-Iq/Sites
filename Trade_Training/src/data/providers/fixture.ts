import {
  FRAMES,
  type AvailabilityPeriod,
  type Bar,
  type Frame,
  type Instrument,
  type MarketDataProvider,
  type Quality,
  type Question,
  type SampleRequest,
} from '../schema';
import { ProviderError } from './local';
import { bucket } from './time';
import { anyInstrument } from './random';
import { publicHorizonLimit, validatePublicSample } from './samplePolicy';

const VERSION = 'fixture-v1';
const FIRST = Date.UTC(1975, 0, 1, 5) / 1000;
const LAST = Date.UTC(2026, 0, 1, 5) / 1000;
const BASE: Record<string, number> = { EURUSD: 1.09, USDJPY: 150, XAUUSD: 2350, JPXJPY: 34000 };
const ASSET: Record<string, string> = { EURUSD: 'fx', USDJPY: 'fx', XAUUSD: 'metals', JPXJPY: 'index' };
// Display convention for the synthetic generator, which produces continuous floating-point values.
const FIXTURE_PRECISION: Record<string, number> = { EURUSD: 5, USDJPY: 3, XAUUSD: 2, JPXJPY: 2 };
const HALF = 720;
const CYCLE = HALF * 2;
const market = Object.keys(BASE).map((symbol) => ({
  symbol,
  name: symbol + ' (synthetic)',
  assetClass: ASSET[symbol],
  pip: null,
  precision: FIXTURE_PRECISION[symbol],
  frames: Object.fromEntries(
    FRAMES.map((frame) => {
      const [, first] = bucket(FIRST - 1, frame);
      const start = first === FIRST ? FIRST : bucket(FIRST, frame)[1];
      const end = bucket(LAST, frame)[0];
      const rows = frame === 'MN1' ? 612 : Math.floor((end - start) / (bucket(start, frame)[1] - start));
      return [frame, { start, end, rows }];
    }),
  ),
})) as Instrument[];

function symbolValue(symbol: string) {
  const value = BASE[symbol];
  if (value === undefined)
    throw new ProviderError('series_unavailable', 'The fixture does not contain this instrument.');
  return value;
}

function atPrice(base: number, minute: number) {
  const phase = (((minute + Math.round(base * 113)) % CYCLE) + CYCLE) % CYCLE;
  return base * (1 + (Math.min(phase, CYCLE - phase) / HALF) * 0.027);
}

function bar(base: number, start: number, end: number, partial = false): Bar {
  const begin = start / 60,
    finish = end / 60;
  const o = atPrice(base, begin),
    c = atPrice(base, finish);
  const offset = Math.round(base * 113);
  let h = Math.max(o, c),
    l = Math.min(o, c);
  if (Math.ceil((begin + offset - HALF) / CYCLE) <= Math.floor((finish + offset - HALF) / CYCLE))
    h = base * 1.027;
  if (Math.ceil((begin + offset) / CYCLE) <= Math.floor((finish + offset) / CYCLE)) l = base;
  return {
    t: start,
    end,
    o,
    h: h + base * 0.000012,
    l: l - base * 0.000011,
    c,
    count: (end - start) / 60,
    flags: partial ? 1 : 0,
    partial,
  };
}

function anchors(req: SampleRequest) {
  const range = market.find((item) => item.symbol === req.symbol)?.frames[req.base];
  const past = req.history + req.warmup;
  if (
    !range ||
    ![req.history, req.warmup, req.horizon].every(Number.isSafeInteger) ||
    req.history < 1 ||
    req.warmup < 0 ||
    past > 10000 ||
    req.horizon < 1 ||
    req.horizon > publicHorizonLimit(req)
  )
    return;
  const start = req.start ?? -Infinity,
    end = req.end ?? Infinity;
  const id = (at: number) => req.symbol + ':' + req.base + ':' + at;
  if (req.base === 'MN1') {
    const values = [range.start];
    while (values.at(-1)! < range.end) values.push(bucket(values.at(-1)!, 'MN1')[1]);
    const candidates = values
      .slice(past, values.length - req.horizon)
      .filter((at) => at >= start && at < end && !req.exclude?.includes(id(at)));
    return { size: candidates.length, select: (n: number) => candidates[n] };
  }
  const step = bucket(range.start, req.base)[1] - range.start;
  const earliest = range.start + past * step;
  const latest = range.end - req.horizon * step;
  const low = Math.max(0, Math.ceil((start - earliest) / step));
  const high = Math.min(Math.floor((latest - earliest) / step) + 1, Math.ceil((end - earliest) / step));
  const removed = [
    ...new Set(
      (req.exclude ?? []).flatMap((value) => {
        const at = Number(value.split(':').at(-1));
        const ordinal = (at - earliest) / step;
        return Number.isSafeInteger(ordinal) && ordinal >= low && ordinal < high && id(at) === value
          ? [ordinal]
          : [];
      }),
    ),
  ].sort((a, b) => a - b);
  return {
    size: Math.max(0, high - low - removed.length),
    select(n: number) {
      let pos = low + n;
      for (const excluded of removed) {
        if (excluded > pos) break;
        pos++;
      }
      return earliest + pos * step;
    },
  };
}

export class FixtureProvider implements MarketDataProvider {
  async instruments(signal?: AbortSignal) {
    signal?.throwIfAborted();
    return market;
  }

  async frames(symbol: string, signal?: AbortSignal): Promise<Frame[]> {
    signal?.throwIfAborted();
    return market.some((item) => item.symbol === symbol) ? [...FRAMES] : [];
  }

  async periods(symbol: string, frame: Frame, signal?: AbortSignal): Promise<AvailabilityPeriod[]> {
    signal?.throwIfAborted();
    const range = market.find((item) => item.symbol === symbol)?.frames[frame];
    if (!range) throw new ProviderError('series_unavailable', 'The fixture does not contain this series.');
    return [range];
  }

  async eligible(req: SampleRequest, signal?: AbortSignal): Promise<boolean> {
    signal?.throwIfAborted();
    validatePublicSample(req);
    if (req.symbol === '*') {
      return market.some((item) => (anchors({ ...req, symbol: item.symbol })?.size ?? 0) > 0);
    }
    return (anchors(req)?.size ?? 0) > 0;
  }

  async random(req: SampleRequest, signal?: AbortSignal): Promise<Question> {
    signal?.throwIfAborted();
    validatePublicSample(req);
    if (req.symbol === '*') {
      const selected = await anyInstrument(market, req, this.random.bind(this), signal);
      if (selected) return selected;
      throw new ProviderError('no_eligible_window', 'No instrument has enough synthetic data.');
    }
    const base = symbolValue(req.symbol);
    const count = req.history + req.warmup;
    if (
      ![req.history, req.warmup, req.horizon].every(Number.isSafeInteger) ||
      req.history < 1 ||
      req.warmup < 0 ||
      count > 10000 ||
      req.horizon < 1 ||
      req.horizon > publicHorizonLimit(req)
    ) {
      throw new ProviderError('invalid_request', 'Invalid sample bounds.');
    }
    const options = anchors(req);
    if (options?.size) {
      const at = options.select(Math.floor(Math.random() * options.size));
      const id = req.symbol + ':' + req.base + ':' + at;
      let start = at;
      const past: Bar[] = [],
        future: Bar[] = [];
      for (let i = 0; i < count && start > FIRST; i++) {
        const [open] = bucket(start - 1, req.base);
        if (open < FIRST) break;
        past.push(bar(base, open, start));
        start = open;
      }
      start = at;
      for (let i = 0; i < req.horizon; i++) {
        const [, end] = bucket(start, req.base);
        if (end > LAST) break;
        future.push(bar(base, start, end));
        start = end;
      }
      past.reverse();
      return {
        id,
        symbol: req.symbol,
        base: req.base,
        at,
        anchor: past.at(-1)!,
        past,
        future,
        version: VERSION,
        source: 'fixture',
      };
    }
    throw new ProviderError('no_eligible_window', 'No eligible synthetic window for this selection.');
  }

  view(q: Question, frame: Frame, at: number, history: number, signal?: AbortSignal): Promise<Bar[]> {
    return this.asOf(q, frame, at, history, signal);
  }

  asOf(q: Question, frame: Frame, at: number, count: number, signal?: AbortSignal): Promise<Bar[]> {
    return this.history(q, frame, at, count, true, signal);
  }

  past(q: Question, frame: Frame, at: number, count: number, signal?: AbortSignal): Promise<Bar[]> {
    return this.history(q, frame, at, count, false, signal);
  }

  private async history(
    q: Question,
    frame: Frame,
    at: number,
    history: number,
    includePartial: boolean,
    signal?: AbortSignal,
  ): Promise<Bar[]> {
    signal?.throwIfAborted();
    if (q.version !== VERSION) throw new ProviderError('version_changed', 'Fixture changed.', 409);
    if (!Number.isSafeInteger(history) || history < 1 || history > 10000) {
      throw new ProviderError('invalid_request', 'Invalid history bound.');
    }
    const base = symbolValue(q.symbol),
      result: Bar[] = [];
    const [open] = bucket(at, frame);
    const partialEnd = Math.floor(at / 60) * 60;
    if (includePartial && frame !== 'M1' && open >= FIRST && open < partialEnd && partialEnd <= LAST) {
      result.push(bar(base, open, partialEnd, true));
    }
    let cursor = Math.min(open, bucket(LAST, frame)[0]);
    while (result.length < history && cursor > FIRST) {
      const [start] = bucket(cursor - 1, frame);
      if (start < FIRST) break;
      result.push(bar(base, start, cursor));
      cursor = start;
    }
    return result.reverse();
  }

  async future(q: Question, frame: Frame, at: number, count: number, signal?: AbortSignal): Promise<Bar[]> {
    signal?.throwIfAborted();
    if (q.version !== VERSION) throw new ProviderError('version_changed', 'Fixture changed.', 409);
    if (!Number.isSafeInteger(count) || count < 1 || count > 10000) {
      throw new ProviderError('invalid_request', 'Invalid future bound.');
    }
    const base = symbolValue(q.symbol),
      result: Bar[] = [];
    let [start, end] = bucket(Math.max(at, FIRST), frame);
    if (start < Math.max(at, FIRST)) [start, end] = bucket(end, frame);
    while (result.length < count && end <= LAST) {
      result.push(bar(base, start, end));
      start = end;
      end = bucket(start, frame)[1];
    }
    return result;
  }

  async minutes(q: Question, until: number, signal?: AbortSignal): Promise<Bar[]> {
    signal?.throwIfAborted();
    if (q.version !== VERSION) throw new ProviderError('version_changed', 'Fixture changed.', 409);
    const base = symbolValue(q.symbol);
    if (until < q.at) throw new ProviderError('invalid_request', 'Replay cutoff precedes decision.');
    if (until - q.at > 100000 * 60)
      throw new ProviderError('minute_window_too_large', 'Minute replay requires a smaller range.', 413);
    const bars: Bar[] = [];
    for (let start = q.at; start + 60 <= until && start + 60 <= LAST; start += 60)
      bars.push(bar(base, start, start + 60));
    return bars;
  }

  async quality(symbol: string, frame: Frame, version: string, signal?: AbortSignal): Promise<Quality> {
    signal?.throwIfAborted();
    if (version !== VERSION) throw new ProviderError('version_changed', 'Fixture changed.', 409);
    const [period] = await this.periods(symbol, frame, signal);
    return {
      version,
      symbol,
      frame,
      first: period.start,
      last: period.end,
      majorGaps: [],
      excludedFlags: [],
      priceBasis: 'synthetic',
      hasVolume: false,
    };
  }
}
