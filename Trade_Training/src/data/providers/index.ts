import type { Bar, MarketDataProvider, Question } from '../schema';
import { FixtureProvider } from './fixture';
import { LocalProvider, ProviderError } from './local';
import { StaticProvider } from './static';

export { FixtureProvider, LocalProvider, StaticProvider, ProviderError };

let provider: ReturnType<typeof providerFor> | undefined;

function providerFor() {
  const options = new URLSearchParams(globalThis.location?.search ?? '');
  const selected = options.get('provider');
  if (selected === 'fixture') return new FixtureProvider();
  if (selected === 'local' || (!selected && import.meta.env.DEV)) return new LocalProvider();
  return new StaticProvider(options.get('data') ?? undefined);
}

export function getProvider() {
  return (provider ??= providerFor());
}

export async function* minutePages(
  data: Pick<MarketDataProvider, 'minutes'>,
  q: Question,
  until: number,
  signal?: AbortSignal,
): AsyncGenerator<{ bars: Bar[]; start: number; end: number }, void, undefined> {
  // Chunk by elapsed time so a closed market never causes an oversize response.
  const horizon = 10000 * 60;
  if (until < q.at) throw new ProviderError('invalid_request', 'Replay cutoff precedes decision.');
  for (let start = q.at; start < until; start += horizon) {
    signal?.throwIfAborted();
    const end = Math.min(start + horizon, until);
    const bars = await data.minutes({ ...q, at: start }, end, signal);
    yield { bars, start, end };
  }
}
