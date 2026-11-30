import { ObjectCache, objectCache, RequestPool } from '../cache';
import { decodeWire, unpack } from '../codecs/gzip';
import { seriousFlags } from '../quality';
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
import { ProviderError, requireOk } from './local';
import { aggregatePrefix, bucket } from './time';
import { anyInstrument } from './random';
import { publicHorizonLimit, validatePublicSample } from './samplePolicy';

interface Chunk {
  symbol: string;
  timeframe: Frame;
  start: number;
  end: number;
  rows: number;
  bytes: number;
  path: string;
  sha256: string;
  rawSha256: string;
  period?: string;
}

type StaticIndex = {
  version: string;
  format: 'json-gzip';
  schema: 1;
  source: 'histdata' | 'fixture';
  instruments: Instrument[];
  chunks: Chunk[];
  gaps: Record<string, [number, number][]>;
};
const FOUR_DAYS = 4 * 86400;

function readIndex(data: StaticIndex): StaticIndex {
  if (
    data.schema !== 1 ||
    data.format !== 'json-gzip' ||
    typeof data.version !== 'string' ||
    !Array.isArray(data.chunks) ||
    !Array.isArray(data.instruments) ||
    !data.gaps
  ) {
    throw new ProviderError('static_index', 'Invalid market data index');
  }
  for (const chunk of data.chunks) {
    if (
      !/^[a-z0-9_-]+(\/[a-z0-9_-]+)*\/[0-9]+\.json\.gz$/i.test(chunk.path) ||
      !/^[a-f0-9]{64}$/.test(chunk.sha256) ||
      !/^[a-f0-9]{64}$/.test(chunk.rawSha256) ||
      !(chunk.rows > 0 && chunk.rows <= 20000 && chunk.start < chunk.end)
    ) {
      throw new ProviderError('static_index', 'Invalid chunk identity or bounds');
    }
  }
  return data;
}

function spanOk(rows: Bar[], frame: Frame, gaps: [number, number][]): boolean {
  if (!rows.length) return false;
  if (gaps.some(([from, until]) => from < rows.at(-1)!.end && until > rows[0].t)) return false;
  const maximum = frame === 'MN1' || frame === 'W1' ? 0 : FOUR_DAYS;
  return rows.every(
    (row, index) =>
      !((row.flags ?? 0) & seriousFlags) && (!index || row.t - rows[index - 1].end <= maximum),
  );
}

export class StaticProvider implements MarketDataProvider {
  private readonly indexRequests = new RequestPool<StaticIndex>();
  private readonly chunks = new RequestPool<Bar[]>();
  private index?: StaticIndex;
  private readonly series = new Map<string, Chunk[]>();
  private readonly indexUrl: URL;

  constructor(
    indexUrl = '/market-data/index.json',
    private readonly cache: ObjectCache = objectCache,
  ) {
    this.indexUrl = new URL(indexUrl, globalThis.location?.href ?? 'http://127.0.0.1');
    if (!['http:', 'https:'].includes(this.indexUrl.protocol))
      throw new ProviderError('static_index', 'Invalid index URL');
  }

  private async getIndex(signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (this.index) return this.index;
    return this.indexRequests.request(
      this.indexUrl.href,
      async (current) => {
        const response = await fetch(this.indexUrl, { signal: current, cache: 'no-cache' });
        await requireOk(response);
        const index = readIndex((await response.json()) as StaticIndex);
        for (const chunk of index.chunks) {
          const key = chunk.symbol + ':' + chunk.timeframe;
          const group = this.series.get(key) ?? [];
          if (!group.length) this.series.set(key, group);
          group.push(chunk);
        }
        for (const group of this.series.values()) group.sort((a, b) => a.start - b.start);
        this.index = index;
        return index;
      },
      signal,
    );
  }

  private matching(symbol: string, frame: Frame) {
    const entries = this.series.get(symbol + ':' + frame);
    if (!entries?.length)
      throw new ProviderError('series_unavailable', 'No data for this instrument and timeframe.');
    return entries;
  }

  private async chunk(index: StaticIndex, chunk: Chunk, signal?: AbortSignal): Promise<Bar[]> {
    const url = new URL(chunk.path, this.indexUrl);
    const key = ['static', index.version, chunk.sha256, url.href].join(':');
    return this.chunks.request(
      key,
      async (current) => {
        const decode = async (bytes: ArrayBuffer) => {
          const wire = await unpack(bytes, chunk.sha256, chunk.rawSha256);
          if (
            !Array.isArray(wire) ||
            wire.some((row) => !Array.isArray(row) || row[1] !== chunk.symbol || row[2] !== chunk.timeframe)
          ) {
            throw new ProviderError('chunk_identity', 'Chunk has unexpected symbol or timeframe.');
          }
          const rows = decodeWire(wire);
          if (
            rows.length !== chunk.rows ||
            rows[0]?.t * 1000 !== chunk.start ||
            rows.at(-1)!.end * 1000 !== chunk.end
          ) {
            throw new ProviderError('chunk_identity', 'Chunk has unexpected row count or dates.');
          }
          return rows;
        };
        const cached = await this.cache.get(key);
        current.throwIfAborted();
        if (cached) {
          try {
            return await decode(cached);
          } catch {
            await this.cache.delete(key);
          }
        }
        const response = await fetch(url, { signal: current });
        await requireOk(response);
        const bytes = await response.arrayBuffer();
        if (bytes.byteLength !== chunk.bytes && new Uint8Array(bytes)[0] === 0x1f) {
          throw new ProviderError('chunk_identity', 'Chunk has unexpected byte size.');
        }
        let rows: Bar[];
        try {
          rows = await decode(bytes);
        } catch (error) {
          throw new ProviderError(
            'chunk_integrity',
            error instanceof Error ? error.message : 'Invalid chunk.',
          );
        }
        current.throwIfAborted();
        void this.cache.set(key, bytes);
        return rows;
      },
      signal,
    );
  }

  private async range(
    index: StaticIndex,
    chunks: Chunk[],
    start: number,
    end: number,
    signal?: AbortSignal,
  ) {
    const bars: Bar[] = [];
    for (const chunk of chunks) {
      if (chunk.start >= end * 1000) break;
      if (chunk.end <= start * 1000) continue;
      bars.push(
        ...(await this.chunk(index, chunk, signal)).filter((row) => row.t >= start && row.end <= end),
      );
    }
    return bars;
  }

  private async offset(
    index: StaticIndex,
    chunks: Chunk[],
    offsets: number[],
    first: number,
    end: number,
    signal?: AbortSignal,
  ) {
    const rows: Bar[] = [];
    for (let i = 0; i < chunks.length; i++) {
      const start = i ? offsets[i - 1] : 0;
      if (start >= end) break;
      if (offsets[i] <= first) continue;
      rows.push(
        ...(await this.chunk(index, chunks[i], signal)).slice(Math.max(0, first - start), end - start),
      );
    }
    return rows;
  }

  async instruments(signal?: AbortSignal) {
    return (await this.getIndex(signal)).instruments;
  }

  async frames(symbol: string, signal?: AbortSignal): Promise<Frame[]> {
    const item = (await this.instruments(signal)).find((item) => item.symbol === symbol);
    return FRAMES.filter((frame) => item?.frames[frame] !== undefined);
  }

  async periods(symbol: string, frame: Frame, signal?: AbortSignal): Promise<AvailabilityPeriod[]> {
    await this.getIndex(signal);
    const periods = new Map<string, AvailabilityPeriod>();
    for (const chunk of this.matching(symbol, frame)) {
      const key = chunk.period ?? chunk.path;
      const period = periods.get(key) ?? { start: chunk.start / 1000, end: chunk.end / 1000, rows: 0 };
      period.end = Math.max(period.end, chunk.end / 1000);
      period.rows += chunk.rows;
      periods.set(key, period);
    }
    return [...periods.values()];
  }

  private async plan(req: SampleRequest, signal?: AbortSignal) {
    const index = await this.getIndex(signal);
    const chunks = this.matching(req.symbol, req.base),
      offsets: number[] = [];
    const pastCount = req.history + req.warmup;
    const excluded = new Set(req.exclude);
    if (
      ![req.history, req.warmup, req.horizon].every(Number.isSafeInteger) ||
      req.history < 1 ||
      req.warmup < 0 ||
      req.horizon < 1 ||
      pastCount > 10000 ||
      req.horizon > publicHorizonLimit(req) ||
      (req.start ?? -Infinity) >= (req.end ?? Infinity)
    )
      throw new ProviderError('invalid_request', 'Invalid sample bounds.');
    const options: { start: number; end: number }[] = [];
    let total = 0;
    for (const chunk of chunks) {
      total += chunk.rows;
      offsets.push(total);
    }
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      if (chunk.end / 1000 < (req.start ?? -Infinity) || chunk.start / 1000 >= (req.end ?? Infinity))
        continue;
      const offset = i ? offsets[i - 1] : 0;
      let start = Math.max(offset, pastCount - 1);
      let end = Math.min(offsets[i], total - req.horizon);
      if (
        (req.start !== undefined && chunk.start / 1000 < req.start) ||
        (req.end !== undefined && chunk.end / 1000 >= req.end)
      ) {
        const rows = await this.chunk(index, chunk, signal);
        if (req.start !== undefined) {
          const first = rows.findIndex((row) => row.end >= req.start!);
          if (first < 0) continue;
          start = Math.max(start, offset + first);
        }
        if (req.end !== undefined) {
          const last = rows.findIndex((row) => row.end >= req.end!);
          if (last >= 0) end = Math.min(end, offset + last);
        }
      }
      if (start < end) options.push({ start, end });
    }
    const count = options.reduce((sum, { start, end }) => sum + end - start, 0);
    return { index, chunks, offsets, pastCount, excluded, options, count };
  }

  async eligible(req: SampleRequest, signal?: AbortSignal): Promise<boolean> {
    validatePublicSample(req);
    const index = await this.getIndex(signal);
    if (req.symbol === '*') {
      for (const item of index.instruments) {
        const frame = item.frames[req.base];
        if (
          frame &&
          frame.rows >= req.history + req.warmup + req.horizon &&
          frame.start < (req.end ?? Infinity) &&
          frame.end >= (req.start ?? -Infinity) &&
          (await this.eligible({ ...req, symbol: item.symbol }, signal))
        )
          return true;
      }
      return false;
    }
    if (!this.series.get(req.symbol + ':' + req.base)?.length) return false;
    const { chunks, offsets, pastCount, excluded, options } = await this.plan(req, signal);
    const width = pastCount + req.horizon;
    for (const option of options) {
      for (let start = option.start; start < option.end; start += 1000) {
        const end = Math.min(option.end, start + 1000);
        const rows = await this.offset(
          index,
          chunks,
          offsets,
          start - pastCount + 1,
          end + req.horizon,
          signal,
        );
        for (let position = 0; position < end - start; position++) {
          const anchor = rows[position + pastCount - 1];
          if (!anchor || excluded.has(req.symbol + ':' + req.base + ':' + anchor.end)) continue;
          const window = rows.slice(position, position + width);
          if (window.length === width && spanOk(window, req.base, index.gaps[req.symbol] ?? []))
            return true;
        }
      }
    }
    return false;
  }

  async random(req: SampleRequest, signal?: AbortSignal): Promise<Question> {
    validatePublicSample(req);
    if (req.symbol === '*') {
      const selected = await anyInstrument(
        await this.instruments(signal),
        req,
        this.random.bind(this),
        signal,
      );
      if (selected) return selected;
      throw new ProviderError('no_eligible_window', 'No instrument has enough data in the static slice.');
    }
    const { index, chunks, offsets, pastCount, excluded, options, count } = await this.plan(req, signal);
    const seen = new Set<number>();
    for (let attempt = 0; count && attempt < Math.min(80, count * 5); attempt++) {
      signal?.throwIfAborted();
      let pick = Math.floor(Math.random() * count);
      let position = -1;
      for (const option of options) {
        if (pick < option.end - option.start) {
          position = option.start + pick;
          break;
        }
        pick -= option.end - option.start;
      }
      if (position < 0 || seen.has(position)) continue;
      seen.add(position);
      const rows = await this.offset(
        index,
        chunks,
        offsets,
        position - pastCount + 1,
        position + 1 + req.horizon,
        signal,
      );
      const anchor = rows[pastCount - 1];
      if (!anchor || rows.length !== pastCount + req.horizon) continue;
      const at = anchor.end,
        id = req.symbol + ':' + req.base + ':' + at;
      if (excluded.has(id) || at < (req.start ?? -Infinity) || at >= (req.end ?? Infinity)) continue;
      if (!spanOk(rows, req.base, index.gaps[req.symbol] ?? [])) continue;
      return {
        id,
        anchor,
        at,
        symbol: req.symbol,
        base: req.base,
        version: index.version,
        source: index.source,
        past: rows.slice(0, pastCount),
        future: rows.slice(pastCount),
      };
    }
    throw new ProviderError(
      'no_eligible_window',
      'The static slice has no eligible non-repeated setup for this selection.',
    );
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
    const index = await this.getIndex(signal);
    if (q.version !== index.version)
      throw new ProviderError('version_changed', 'Market data changed.', 409);
    if (!Number.isSafeInteger(history) || history < 1 || history > 10000) {
      throw new ProviderError('invalid_request', 'Invalid history bound.');
    }
    const chunks = this.matching(q.symbol, frame);
    const result: Bar[] = [];
    for (let i = chunks.length - 1; i >= 0 && result.length < history; i--) {
      const chunk = chunks[i];
      if (chunk.start >= at * 1000) continue;
      const rows = await this.chunk(index, chunk, signal);
      result.unshift(...rows.filter((row) => row.end <= at && !((row.flags ?? 0) & seriousFlags)));
    }
    if (includePartial && frame !== 'M1') {
      const [start] = bucket(at, frame);
      const minutes = this.series.get(q.symbol + ':M1');
      if (
        start < at &&
        minutes?.length &&
        minutes[0].start <= start * 1000 &&
        at - minutes.at(-1)!.end / 1000 <= FOUR_DAYS &&
        !(index.gaps[q.symbol] ?? []).some(([left, right]) => left < at && right > start)
      ) {
        const rows = await this.range(index, minutes, start, at, signal);
        const partial = aggregatePrefix(rows, start, at);
        if (partial && !((partial.flags ?? 0) & (seriousFlags & ~1))) result.push(partial);
      }
    }
    return result.slice(-history);
  }

  async future(q: Question, frame: Frame, at: number, count: number, signal?: AbortSignal): Promise<Bar[]> {
    const index = await this.getIndex(signal);
    if (q.version !== index.version)
      throw new ProviderError('version_changed', 'Market data changed.', 409);
    if (!Number.isSafeInteger(count) || count < 1 || count > 10000) {
      throw new ProviderError('invalid_request', 'Invalid future bound.');
    }
    const result: Bar[] = [];
    for (const chunk of this.matching(q.symbol, frame)) {
      if (chunk.end <= at * 1000) continue;
      const rows = await this.chunk(index, chunk, signal);
      result.push(
        ...rows.filter((row) => row.t >= at && !((row.flags ?? 0) & 1)).slice(0, count - result.length),
      );
      if (result.length === count) break;
    }
    return result;
  }

  async minutes(q: Question, until: number, signal?: AbortSignal): Promise<Bar[]> {
    const index = await this.getIndex(signal);
    if (q.version !== index.version)
      throw new ProviderError('version_changed', 'Market data changed.', 409);
    if (until < q.at) throw new ProviderError('invalid_request', 'Replay cutoff precedes decision.');
    if (until - q.at > 100000 * 60)
      throw new ProviderError('minute_window_too_large', 'Minute replay requires a smaller range.', 413);
    return this.range(index, this.matching(q.symbol, 'M1'), q.at, until, signal);
  }

  async quality(symbol: string, frame: Frame, version: string, signal?: AbortSignal): Promise<Quality> {
    const index = await this.getIndex(signal);
    if (index.version !== version) throw new ProviderError('version_changed', 'Market data changed.', 409);
    const [{ start }, ...chunks] = this.matching(symbol, frame);
    return {
      version,
      symbol,
      frame,
      first: start / 1000,
      last: (chunks.at(-1)?.end ?? this.matching(symbol, frame)[0].end) / 1000,
      majorGaps: index.gaps[symbol] ?? [],
      excludedFlags: ['incomplete', 'conflicting_timestamp', 'large_price_jump'],
      priceBasis: index.source === 'fixture' ? 'synthetic' : 'bid',
      hasVolume: false,
    };
  }
}
