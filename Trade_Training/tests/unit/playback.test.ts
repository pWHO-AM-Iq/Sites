import { describe, expect, it } from 'vitest';
import type { Bar, Question } from '../../src/data/schema';
import { nextReplayCutoff, replayDelayMs } from '../../src/engines/playback';
import type { PositionSettings } from '../../src/engines/position';
import { PositionReplay } from '../../src/stores/positionReplay';

const candle = (t: number, end: number, c = 101, l = c): Bar => ({ t, end, o: c, h: c, l, c });
const setup = (future: Bar[]): Question => ({
  id: 'clock', symbol: 'EURUSD', base: 'H1', at: 600, anchor: candle(540, 600),
  past: [], future, source: 'fixture', version: 'test',
});

describe('Replay clock', () => {
  const question = setup([candle(600, 4200), candle(4200, 7800)]);

  it('advances normal, step and fast direction at base cadence', () => {
    expect(nextReplayCutoff(question, 600, 7700, false, 2100)).toBe(4200);
    expect(nextReplayCutoff(question, 600, 7700, true)).toBe(4200);
    expect(nextReplayCutoff(question, 4200, 7700, true)).toBe(7700);
  });

  it('shows up to three closed minutes then reveals a distinct entry cutoff in fast Position', () => {
    const result: number[] = [];
    let cutoff = 600;
    while (cutoff < 7700) {
      cutoff = nextReplayCutoff(question, cutoff, 7700, true, 2100);
      result.push(cutoff);
    }
    expect(result).toEqual([660, 720, 780, 2100, 4200, 7700]);
    expect(nextReplayCutoff(question, 600, 7700, true, null)).toBe(660);
    expect(nextReplayCutoff(question, 780, 7700, true, null)).toBe(4200);
  });

  it('honors early gaps, small first bars and terminal cutoffs without rewinding or inventing minutes', () => {
    expect(nextReplayCutoff(question, 600, 600, true, null)).toBe(600);
    expect(nextReplayCutoff(question, 720, 660, true, null)).toBe(720);
    expect(nextReplayCutoff(question, 600, 660, true, null)).toBe(660);
    const gap = setup([candle(1200, 4800)]);
    expect(nextReplayCutoff(gap, 600, 600, true, null)).toBe(600);
    const small = setup([candle(600, 660), candle(660, 720)]);
    expect(nextReplayCutoff(small, 600, 720, true, 660)).toBe(660);
    expect(nextReplayCutoff(small, 660, 720, true, 660)).toBe(720);
  });

  it('honors speed while preserving a final 650ms dwell in either playback mode', () => {
    expect(replayDelayMs('normal', 1, false)).toBe(450);
    expect(replayDelayMs('fast', 1, false)).toBe(300);
    expect(replayDelayMs('fast', 0.5, false)).toBe(600);
    expect(replayDelayMs('fast', 4, false)).toBe(90);
    expect(replayDelayMs('fast', 8, false)).toBe(56.25);
    expect(replayDelayMs('fast', 8, true)).toBe(650);
    expect(replayDelayMs('normal', 0.25, true)).toBe(650);
  });
});

const order: PositionSettings = {
  side: 'LONG', orderKind: 'limit', entry: 100, tp: 104, sl: 98, maxBars: 1,
  risk: 100, spread: 0, cost: 0, mixedHit: 'ambiguous',
};

describe('Observed closes retained by PositionReplay', () => {
  it('retains the intro, fill and base close while limiting requests to the exercised pages', async () => {
    let calls = 0;
    const end = 600 + 90001 * 60;
    const replay = new PositionReplay({
      async minutes(page, until) {
        calls += 1;
        return Array.from({ length: (until - page.at) / 60 }, (_, i) => {
          const t = page.at + i * 60;
          return t === 900 ? candle(t, t + 60, 100.5, 100) : candle(t, t + 60);
        });
      },
    }, setup([candle(600, end)]), order);
    const result = await replay.evaluate();
    expect(result).toMatchObject({ outcome: 'timeout', fillAt: 960, fillPrice: 100, end });
    expect(calls).toBe(10);
    expect([660, 720, 780].map((at) => replay.closeAt(at))).toEqual([101, 101, 101]);
    expect(replay.closeAt(900)).toBeUndefined();
    expect(replay.closeAt(960)).toBe(100.5);
    expect(replay.closeAt(end)).toBe(101);
  });

  it('retains a terminal close inside a base candle without another fetch', async () => {
    let calls = 0;
    const replay = new PositionReplay({
      async minutes() {
        calls += 1;
        return [candle(600, 660, 100), candle(660, 720), candle(720, 780), candle(780, 840, 105), candle(4140, 4200)];
      },
    }, setup([candle(600, 4200)]), order);
    const result = await replay.evaluate();
    expect(result).toMatchObject({ outcome: 'tp', end: 840 });
    expect(replay.closeAt(840)).toBe(105);
    expect(replay.closeAt(4200)).toBeUndefined();
    expect(calls).toBe(1);
  });
});
