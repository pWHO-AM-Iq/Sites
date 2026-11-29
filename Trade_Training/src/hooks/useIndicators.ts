import { useEffect, useMemo, useState } from 'react';
import type { Bar } from '../data/schema';
import { calculateIndicators, type IndicatorResult, type IndicatorSettings } from '../engines/indicators';

/** Only the chart's causal input crosses the worker boundary. */
export function useIndicators(bars: Bar[], settings: IndicatorSettings[]) {
  const task = useMemo(() => {
    const active = settings.filter((i) => i.enabled);
    return {
      bars,
      settings: active,
      heavy: typeof Worker !== 'undefined' && bars.length * active.length >= 12000,
    };
  }, [bars, settings]);
  const immediate = useMemo(
    () => (task.heavy ? null : calculateIndicators(task.bars, task.settings)),
    [task],
  );
  const [asyncResult, setAsyncResult] = useState<{ task: typeof task; value: IndicatorResult[] }>();
  useEffect(() => {
    if (!task.heavy) return;
    const worker = new Worker(new URL('../workers/indicators.ts', import.meta.url), { type: 'module' });
    let live = true;
    worker.onmessage = (e: MessageEvent<IndicatorResult[]>) => {
      if (live) setAsyncResult({ task, value: e.data });
    };
    worker.onerror = () => {
      if (live) setAsyncResult({ task, value: calculateIndicators(task.bars, task.settings) });
    };
    worker.postMessage({ bars: task.bars, settings: task.settings });
    return () => {
      live = false;
      worker.terminate();
    };
  }, [task]);
  return immediate ?? (asyncResult?.task === task ? asyncResult.value : []);
}
