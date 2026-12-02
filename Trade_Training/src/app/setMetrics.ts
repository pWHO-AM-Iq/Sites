export type SetMetricMode = 'direction' | 'position';
export type SetEvent = 'started' | 'completed' | 'next';

export interface SetCounters {
  started: number;
  completed: number;
  next: number;
  /** Completed sets divided by starts, when there is at least one start. */
  completionRate: number | null;
  /** Explicit next-set requests divided by completions, when there is one. */
  nextRate: number | null;
}

type Metrics = Record<SetMetricMode, SetCounters>;
type StorageKeys = Pick<Storage, 'length' | 'key' | 'setItem'>;
const prefix = 'trade-training:set-event:v1:';

function localStorageKeys(): StorageKeys | undefined {
  try { return globalThis.localStorage; } catch { return undefined; }
}

function empty(): SetCounters {
  return { started: 0, completed: 0, next: 0, completionRate: null, nextRate: null };
}

function isMode(value: string): value is SetMetricMode {
  return value === 'direction' || value === 'position';
}

function isEvent(value: string): value is SetEvent {
  return value === 'started' || value === 'completed' || value === 'next';
}

export function createSetTracker(storage: () => StorageKeys | undefined = localStorageKeys) {
  const memory = new Set<string>();

  function track(setId: string, mode: SetMetricMode, event: SetEvent): void {
    if (!setId || setId.length > 256 || !isMode(mode) || !isEvent(event)) return;
    const key = prefix + mode + ':' + event + ':' + setId;
    if (memory.has(key)) return;
    memory.add(key);
    try {
      // One key per event avoids lost increments across browser tabs. A replayed
      // event writes the same key, independent of prior reads or page reloads.
      storage()?.setItem(key, '1');
    } catch { /* A disabled or full store still keeps counts for this page. */ }
  }

  function read(): Metrics {
    const keys = new Set(memory);
    try {
      const stored = storage();
      for (let i = 0; stored && i < stored.length; i++) {
        const key = stored.key(i);
        if (key?.startsWith(prefix)) keys.add(key);
      }
    } catch { /* Local storage is optional. */ }
    const result = { direction: empty(), position: empty() };
    for (const key of keys) {
      const [mode, event] = key.slice(prefix.length).split(':', 2);
      if (isMode(mode) && isEvent(event) && key.length > prefix.length + mode.length + event.length + 2) {
        result[mode][event]++;
      }
    }
    for (const counters of Object.values(result)) {
      counters.completionRate = counters.started ? counters.completed / counters.started : null;
      counters.nextRate = counters.completed ? counters.next / counters.completed : null;
    }
    return result;
  }

  return { track, read };
}

const tracker = createSetTracker();
export const trackSetEvent = tracker.track;
export const readSetMetrics = tracker.read;
