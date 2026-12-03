import { describe, expect, it } from 'vitest';
import type { Bar, Question } from '../../src/data/schema';
import { nextReplayCutoff, replayDelayMs } from '../../src/engines/playback';
import { evaluatePositionPages, type PositionSettings } from '../../src/engines/position';
import { minutePages } from '../../src/data/providers';

const candle = (t: number, end: number, c = 101, l = c): Bar => ({ t, end, o: c, h: c, l, c });
const setup = (future: Bar[]): Question => ({
  id: 'clock', symbol: 'EURUSD', base: 'H1', at: 600, anchor: candle(540, 600),
  past: [], future, source: 'fixture', version: 'test',
});

describe('Replay clock', () => {
  const question = setup([candle(600, 4200), candle(4200, 7800)]);

  it('reveals a direction prediction one base candle at a time', () => {
    expect(nextReplayCutoff(question, 600, 7700)).toBe(4200);
    expect(nextReplayCutoff(question, 4200, 7700)).toBe(7700);
  });

  it('reveals the first minutes and the observed fill in order at either playback speed', () => {
    const result: number[] = [];
    let cutoff = 600;
    while (cutoff < 7700) {
      cutoff = nextReplayCutoff(question, cutoff, 7700, 2100);
      result.push(cutoff);
    }
    expect(result).toEqual([660, 720, 780, 2100, 4200, 7700]);
    expect(nextReplayCutoff(question, 600, 7700, null)).toBe(660);
    expect(nextReplayCutoff(question, 780, 7700, null)).toBe(4200);
  });

  it('honors early gaps, small first bars and terminal cutoffs without rewinding or inventing minutes', () => {
    expect(nextReplayCutoff(question, 600, 600, null)).toBe(600);
    expect(nextReplayCutoff(question, 720, 660, null)).toBe(720);
    expect(nextReplayCutoff(question, 600, 660, null)).toBe(660);
    const gap = setup([candle(1200, 4800)]);
    expect(nextReplayCutoff(gap, 600, 600, null)).toBe(600);
    const small = setup([candle(600, 660), candle(660, 720)]);
    expect(nextReplayCutoff(small, 600, 720, 660)).toBe(660);
    expect(nextReplayCutoff(small, 660, 720, 660)).toBe(720);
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

describe('Fixed-order evaluation', () => {
  it('streams each required page once, keeping the original fill through a long deadline', async () => {
    const starts: number[] = [];
    const end = 600 + 90001 * 60;
    const q = setup([candle(600, end)]);
    const pages = minutePages({
      async minutes(page, until) {
        starts.push(page.at);
        return Array.from({ length: (until - page.at) / 60 }, (_, i) => {
          const t = page.at + i * 60;
          return t === 900 ? candle(t, t + 60, 100.5, 100) : candle(t, t + 60);
        });
      },
    }, q, end);
    const result = await evaluatePositionPages(q, order, pages);
    expect(result).toMatchObject({ outcome: 'timeout', fillAt: 960, fillPrice: 100, end });
    expect(starts).toEqual(Array.from({ length: 10 }, (_, i) => q.at + i * 10000 * 60));
  });

  it('only requests the first page when TP is reached in the first base candle', async () => {
    let calls = 0;
    const end = 600 + 20000 * 60;
    const q = setup([candle(600, end)]);
    const pages = minutePages({
      async minutes() {
        calls += 1;
        return [candle(600, 660, 100), candle(660, 720), candle(720, 780), candle(780, 840, 105), candle(4140, 4200)];
      },
    }, q, end);
    const result = await evaluatePositionPages(q, order, pages);
    expect(result).toMatchObject({ outcome: 'tp', end: 840 });
    expect(calls).toBe(1);
  });
});
