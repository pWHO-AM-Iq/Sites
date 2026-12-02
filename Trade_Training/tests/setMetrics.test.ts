import { describe, expect, it } from 'vitest';
import { createSetTracker } from '../src/app/setMetrics';

function sharedStorage() {
  const keys = new Map<string, string>();
  return {
    get length() { return keys.size; },
    key: (index: number) => [...keys.keys()][index] ?? null,
    setItem: (key: string, value: string) => { keys.set(key, value); },
  };
}

describe('local set metrics', () => {
  it('counts each event once per set across calls, tabs and reloads', () => {
    const storage = sharedStorage();
    storage.setItem('unrelated-app:started', '1');
    const first = createSetTracker(() => storage), second = createSetTracker(() => storage);
    first.track('set-one', 'direction', 'started');
    first.track('set-one', 'direction', 'started');
    second.track('set-one', 'direction', 'started');
    second.track('set-one', 'direction', 'completed');
    first.track('set-one', 'direction', 'next');
    second.track('set-one', 'direction', 'next');
    second.track('set-two', 'direction', 'started');
    first.track('set-three', 'position', 'started');
    const reloaded = createSetTracker(() => storage);
    expect(reloaded.read()).toEqual({
      direction: { started: 2, completed: 1, next: 1, completionRate: 0.5, nextRate: 1 },
      position: { started: 1, completed: 0, next: 0, completionRate: 0, nextRate: null },
    });
  });

  it('keeps page-local totals without throwing when browser storage fails', () => {
    const tracker = createSetTracker(() => { throw new Error('storage disabled'); });
    tracker.track('test', 'position', 'started');
    tracker.track(':test', 'position', 'completed');
    tracker.track(':test', 'position', 'completed');
    tracker.track('', 'position', 'next');
    expect(tracker.read().position).toEqual({
      started: 1, completed: 1, next: 0, completionRate: 1, nextRate: 0,
    });
  });
});
