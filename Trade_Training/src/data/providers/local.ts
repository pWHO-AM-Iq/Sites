import { ObjectCache, objectCache, RequestPool } from '../cache';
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
import { anyInstrument } from './random';

export class ProviderError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 422,
  ) {
    super(message);
  }
}

export async function requireOk(response: Response) {
  if (response.ok) return;
  let body: { code?: string; message?: string } = {};
  try {
    body = (await response.json()) as typeof body;
  } catch {
    /* unavailable runtime */
  }
  throw new ProviderError(
    body.code ?? 'data_unavailable',
    body.message ?? 'Unable to load market data',
    response.status,
  );
}

export class LocalProvider implements MarketDataProvider {
  private readonly requests = new RequestPool<ArrayBuffer>();
  constructor(
    private readonly base = '/api',
    private readonly cache: ObjectCache = objectCache,
  ) {}

  private async get<T>(
    route: string,
    args: Record<string, string | number>,
    signal?: AbortSignal,
    store = true,
  ): Promise<T> {
    const query = new URLSearchParams(Object.entries(args).map(([key, value]) => [key, String(value)]));
    const url = this.base + '/' + route + (query.size ? '?' + query.toString() : '');
    const data = await this.requests.request(
      'local:' + url,
      async (current) => {
        const cached = store ? await this.cache.get('local:' + url) : undefined;
        current.throwIfAborted();
        if (cached) return cached;
        const response = await fetch(url, { signal: current });
        await requireOk(response);
        const bytes = await response.arrayBuffer();
        if (store) void this.cache.set('local:' + url, bytes);
        return bytes;
      },
      signal,
    );
    return JSON.parse(new TextDecoder().decode(data)) as T;
  }

  async instruments(signal?: AbortSignal): Promise<Instrument[]> {
    const data = await this.get<{ version: string; instruments: Instrument[] }>(
      'instruments',
      {},
      signal,
      false,
    );
    return data.instruments;
  }

  async frames(symbol: string, signal?: AbortSignal): Promise<Frame[]> {
    const item = (await this.instruments(signal)).find((item) => item.symbol === symbol);
    return FRAMES.filter((frame) => item?.frames[frame] !== undefined);
  }

  periods(symbol: string, frame: Frame, signal?: AbortSignal): Promise<AvailabilityPeriod[]> {
    return this.get('periods', { symbol, frame }, signal, false);
  }

  async eligible(req: SampleRequest, signal?: AbortSignal): Promise<boolean> {
    if (req.symbol === '*') {
      for (const item of await this.instruments(signal)) {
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
    const response = await fetch(this.base + '/eligible', {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    });
    await requireOk(response);
    return response.json() as Promise<boolean>;
  }

  async random(req: SampleRequest, signal?: AbortSignal): Promise<Question> {
    if (req.symbol === '*') {
      const selected = await anyInstrument(
        await this.instruments(signal),
        req,
        this.random.bind(this),
        signal,
      );
      if (selected) return selected;
      throw new ProviderError('no_eligible_window', 'No instrument has enough data for this selection.');
    }
    const response = await fetch(this.base + '/random', {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    });
    await requireOk(response);
    return response.json() as Promise<Question>;
  }

  view(q: Question, frame: Frame, at: number, history: number, signal?: AbortSignal): Promise<Bar[]> {
    return this.asOf(q, frame, at, history, signal);
  }

  asOf(q: Question, frame: Frame, at: number, history: number, signal?: AbortSignal): Promise<Bar[]> {
    return this.get('view', { symbol: q.symbol, frame, at, history, version: q.version }, signal);
  }

  past(q: Question, frame: Frame, at: number, count: number, signal?: AbortSignal): Promise<Bar[]> {
    return this.get('past', { symbol: q.symbol, frame, at, count, version: q.version }, signal);
  }

  future(q: Question, frame: Frame, at: number, count: number, signal?: AbortSignal): Promise<Bar[]> {
    return this.get('future', { symbol: q.symbol, frame, at, count, version: q.version }, signal);
  }
  minutes(q: Question, until: number, signal?: AbortSignal): Promise<Bar[]> {
    return this.get('minutes', { symbol: q.symbol, start: q.at, until, version: q.version }, signal);
  }

  quality(symbol: string, frame: Frame, version: string, signal?: AbortSignal): Promise<Quality> {
    return this.get('quality', { symbol, frame, version }, signal);
  }
}
