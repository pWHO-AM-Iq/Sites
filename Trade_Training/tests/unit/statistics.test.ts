import { describe, expect, it } from 'vitest';
import type { Bar, Question } from '../../src/data/schema';
import { evaluatePosition, type PositionSettings } from '../../src/engines/position';
import { makePositionRecord, parseRecord, summarizePositions } from '../../src/engines/statistics';
import { exportProfileResults, importProfileResults } from '../../src/stores/profile';

function minute(t: number, o: number, h = o, l = o, c = o): Bar {
  return { t, end: t + 60, o, h, l, c };
}

const anchor = minute(540, 100);
const future = [minute(600, 100), minute(660, 100)];
const question: Question = {
  id: 'EURUSD:M1:600', symbol: 'EURUSD', base: 'M1', at: 600, anchor, past: [anchor],
  future, source: 'fixture', version: 'test',
};
const order: PositionSettings = {
  side: 'LONG', orderKind: 'limit', entry: 98, tp: 102, sl: 96, maxBars: 2, risk: 100,
  spread: 0, cost: 0, mixedHit: 'ambiguous',
};

describe('archived position records', () => {
  const legacy = {
    id: 'legacy-position', questionId: 'EURUSD:M1:600', symbol: 'EURUSD', frame: 'M1',
    mode: 'position', recordedAt: 1,
    result: { side: 'LONG', entry: 100, exit: 104, outcome: 'tp', reason: 'target', at: 600, end: 660,
      pnl: 200, r: 2, rr: 2, maxBars: 2 },
  } as const;

  it('restores v1 immediate-entry data with no invented pending order fields', () => {
    const file = JSON.stringify({ version: 1, source: 'histdata', records: [legacy] });
    const restored = importProfileResults(file, 'histdata');
    expect(restored).toEqual([legacy]);
    expect(JSON.parse(exportProfileResults(restored, 'histdata'))).toEqual(JSON.parse(file));
    expect(summarizePositions(restored)).toMatchObject({
      orders: 1, total: 1, completed: 1, expired: 0, uncertain: 0, wins: 1, cumulativePnl: 200,
    });
  });

  it('preserves direction percentages rounded by earlier v1 builds', () => {
    const direction = {
      ...legacy,
      mode: 'direction',
      answerMs: 250,
      result: {
        choice: 'LONG', horizon: 1, outcome: 'correct', actual: 'up',
        entry: 3, exit: 4, delta: 1, changePct: 100 / 3, at: 600, end: 660,
      },
    };
    expect(direction.result.changePct).not.toBe(100 * (1 / 3));
    expect(parseRecord(direction)).toEqual(direction);
  });

  it('round-trips new filled, unfilled and uncertain orders and keeps them distinct in realized statistics', () => {
    const filled = evaluatePosition(question, order, [minute(600, 98), minute(660, 103)]);
    const expired = evaluatePosition(question, order, future);
    const unknownFill = evaluatePosition(question, order, []);
    const unknownExit = evaluatePosition(question, order, [minute(600, 98)]);
    const loss = evaluatePosition(question, order, [minute(600, 98), minute(660, 95)]);
    const records = [filled, expired, unknownFill, unknownExit, loss]
      .map((result, index) => makePositionRecord(question, result, index + 2));
    expect(filled).toMatchObject({ entryStatus: 'filled', fillPrice: 98, outcome: 'tp' });
    expect(expired).toMatchObject({ entryStatus: 'unfilled', outcome: 'expired', fillPrice: null });
    expect(unknownFill).toMatchObject({ entryStatus: 'uncertain', outcome: 'ambiguous', fillAt: null });
    expect(unknownExit).toMatchObject({ entryStatus: 'filled', outcome: 'ambiguous', fillPrice: 98 });
    const restored = importProfileResults(exportProfileResults(records, 'fixture'), 'fixture');
    expect(restored).toEqual(records);
    expect(summarizePositions(restored)).toMatchObject({
      orders: 5, total: 3, completed: 2, expired: 1, uncertain: 1, ambiguous: 1,
      wins: 1, losses: 1, breakeven: 0, winRate: 0.5, avgRR: 2,
      cumulativePnl: 100, profitFactor: 5 / 3,
    });
    expect(summarizePositions([records[1], records[2]])).toMatchObject({
      total: 0, completed: 0, expired: 1, uncertain: 1, winRate: null, profitFactor: null, avgRR: null,
    });
    expect(parseRecord({ ...records[1], result: { ...expired, fillPrice: 98 } })).toBeNull();
    expect(parseRecord({ ...records[0], result: { ...filled, fillAt: 599 } })).toBeNull();
    expect(parseRecord({ ...legacy, result: { ...legacy.result, entryStatus: 'filled' } })).toBeNull();
  });

  it('retains the observable fill for an entry gap without inventing actual risk or P/L', () => {
    const gap = evaluatePosition(question, order, [minute(600, 95)]);
    const record = makePositionRecord(question, gap);
    expect(gap).toMatchObject({
      entryStatus: 'filled', fillPrice: 95, fillAt: 660, outcome: 'ambiguous', reason: 'entry-gap',
      actualRisk: null, pnl: null, r: null,
    });
    expect(parseRecord(record)).toEqual(record);
    expect(summarizePositions([record])).toMatchObject({ total: 1, completed: 0, ambiguous: 1, profitFactor: null });
  });
});
