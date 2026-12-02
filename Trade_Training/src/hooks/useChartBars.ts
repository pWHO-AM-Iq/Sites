import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Bar, Frame, Question } from '../data/schema';
import { getProvider } from '../data/providers';
import { visibleBars } from '../engines/replay';

const empty: Bar[] = [];

interface ChartSnapshot {
  scope: string;
  cutoff: number;
  bars: Bar[];
}

interface ChartLoad {
  snapshot?: ChartSnapshot;
  failure?: { scope: string; cutoff: number; attempt: number; message: string };
}

export function compatibleSnapshot(snapshot: ChartSnapshot | undefined, scope: string, cutoff: number) {
  return snapshot?.scope === scope && snapshot.cutoff <= cutoff ? snapshot : undefined;
}

export function mergeChartBars(
  cutoff: number, known: readonly Bar[], retained: readonly Bar[], fresh: readonly Bar[] = empty,
  limit?: number, pending = false,
): Bar[] {
  const closed = new Map<number, Bar>();
  for (const bars of [retained, known, fresh]) {
    for (const bar of bars) {
      if (!bar.partial && bar.t < bar.end && bar.end <= cutoff) closed.set(bar.t, bar);
    }
  }
  const result = [...closed.values()].sort((a, b) => a.t - b.t);
  const partial = (pending ? retained : fresh).at(-1);
  // A newer closed observation supersedes any partial in the same interval.
  if (partial?.partial && partial.t < partial.end && (pending ? partial.end <= cutoff : partial.end === cutoff)
    && (result.at(-1)?.end ?? -Infinity) <= partial.t) result.push(partial);
  return limit === undefined ? result : result.slice(-limit);
}

/** Keep a causal view during a forward request without treating it as the requested candle state. */
export function useChartBars(q: Question | null, frame: Frame, cutoff: number, history: number) {
  const scope = q ? JSON.stringify([q.id, q.version, q.source, q.symbol, q.base, q.at, frame, history]) : '';
  const base = q !== null && frame === q.base;
  const known = useMemo(() => {
    if (!q || !base) return empty;
    return visibleBars([...q.past.slice(-history), ...q.future], cutoff);
  }, [q, base, cutoff, history]);
  const local = q && base && history <= q.past.length
    && (cutoff === q.at || known.at(-1)?.end === cutoff) ? known : null;
  const [load, setLoad] = useState<ChartLoad>({});
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt(value => value + 1), []);

  useEffect(() => {
    if (!q || local) return;
    const controller = new AbortController();
    getProvider().view(q, frame, cutoff, history, controller.signal)
      .then((bars) => {
        if (controller.signal.aborted) return;
        setLoad(current => controller.signal.aborted ? current : ({
          snapshot: {
            scope, cutoff,
            bars: mergeChartBars(cutoff, known, compatibleSnapshot(current.snapshot, scope, cutoff)?.bars ?? empty,
              bars, base ? undefined : history),
          },
        }));
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const message = error instanceof Error ? error.message : String(error);
        setLoad(current => controller.signal.aborted ? current : ({ ...current, failure: { scope, cutoff, attempt, message } }));
      });
    return () => controller.abort();
  }, [q, base, cutoff, frame, history, known, local, scope, attempt]);

  const retained = compatibleSnapshot(load.snapshot, scope, cutoff);
  const exact = retained?.cutoff === cutoff ? retained : undefined;
  const failure = load.failure?.scope === scope && load.failure.cutoff === cutoff
    && load.failure.attempt === attempt ? load.failure : undefined;
  const bars = useMemo(() => local ?? exact?.bars ?? (
    retained
      ? mergeChartBars(cutoff, known, retained.bars, empty, base ? undefined : history, true)
      : known
  ), [base, cutoff, exact, history, known, local, retained]);
  return {
    bars,
    loading: !!q && !local && !exact && !failure,
    error: !local ? failure?.message ?? '' : '',
    retry,
  };
}
