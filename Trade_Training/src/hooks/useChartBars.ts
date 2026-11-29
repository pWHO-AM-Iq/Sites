import { useEffect, useMemo, useState } from 'react';
import type { Bar, Frame, Question } from '../data/schema';
import { getProvider } from '../data/providers';
import { visibleBars } from '../engines/replay';

const empty: Bar[] = [];

/** A response is only rendered while its entire request key matches the active decision. */
export function useChartBars(q: Question | null, frame: Frame, cutoff: number, history: number) {
  const local = useMemo(() => {
    if (!q || frame !== q.base || history > q.past.length) return null;
    const bars = [...q.past.slice(-history), ...q.future.filter((b) => b.end <= cutoff)].filter(
      (b) => b.end <= cutoff,
    );
    if (cutoff !== q.at && bars.at(-1)?.end !== cutoff) return null;
    return bars;
  }, [q, frame, cutoff, history]);
  const key = q ? [q.id, q.version, frame, cutoff, history].join('/') : '';
  const [loaded, setLoaded] = useState<{ key: string; bars: Bar[]; error: string }>();
  useEffect(() => {
    if (!q || local) return;
    const controller = new AbortController();
    getProvider()
      .view(q, frame, cutoff, history, controller.signal)
      .then((bars) => {
        if (!controller.signal.aborted)
          setLoaded({ key, bars: visibleBars(bars, cutoff, bars.at(-1)), error: '' });
      })
      .catch((err: Error) => {
        if (!controller.signal.aborted) setLoaded({ key, bars: [], error: err.message });
      });
    return () => controller.abort();
  }, [q, frame, cutoff, history, key, local]);
  return {
    bars: local ?? (loaded?.key === key ? loaded.bars : empty),
    loading: !!q && !local && loaded?.key !== key,
    error: loaded?.key === key ? loaded.error : '',
  };
}
