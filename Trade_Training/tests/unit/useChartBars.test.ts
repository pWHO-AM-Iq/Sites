import { describe, expect, it } from 'vitest';
import type { Bar } from '../../src/data/schema';
import { compatibleSnapshot, mergeChartBars } from '../../src/hooks/useChartBars';

function row(t: number, end: number, c: number, partial = false): Bar {
  return { t, end, o: c, h: c, l: c, c, partial };
}

const before = row(0, 300, 10);
const anchor = row(300, 600, 11);
const partial = row(600, 660, 12, true);
const closed = row(600, 900, 99);

describe('causal chart snapshots', () => {
  it('retains the same scope while moving forward, and rejects a rewind or changed scope', () => {
    const snapshot = { scope: 'question/v1/M5/history-2', cutoff: 660, bars: [before, anchor, partial] };
    expect(compatibleSnapshot(snapshot, snapshot.scope, 660)).toBe(snapshot);
    expect(compatibleSnapshot(snapshot, snapshot.scope, 720)).toBe(snapshot);
    expect(compatibleSnapshot(snapshot, snapshot.scope, 600)).toBeUndefined();
    for (const scope of ['next/v1/M5/history-2', 'question/v2/M5/history-2', 'question/v1/M1/history-2', 'question/v1/M5/history-3']) {
      expect(compatibleSnapshot(snapshot, scope, 720)).toBeUndefined();
    }
  });

  it('integrates a sparse fresh partial with known closes while excluding unrevealed bars', () => {
    expect(mergeChartBars(660, [anchor, closed], [before, anchor], [closed, partial]))
      .toEqual([before, anchor, partial]);
    expect(mergeChartBars(660, [before, anchor], [], [row(600, 720, 999, true)]))
      .toEqual([before, anchor]);
  });

  it('keeps a causal partial during a pending request but only accepts a current partial on completion', () => {
    const retained = [before, anchor, partial];
    expect(mergeChartBars(720, [], retained, [], undefined, true)).toEqual(retained);
    expect(mergeChartBars(720, [], retained, [partial])).toEqual([before, anchor]);
    const updated = row(600, 720, 14, true);
    expect(mergeChartBars(720, [], retained, [updated])).toEqual([before, anchor, updated]);
  });

  it('replaces an overlapping partial with a closed candle and applies the history limit', () => {
    const retained = [before, anchor, partial];
    expect(mergeChartBars(900, [closed], retained, [], 2, true)).toEqual([anchor, closed]);
    expect(mergeChartBars(900, [], retained, [closed], 2)).toEqual([anchor, closed]);
  });
});
