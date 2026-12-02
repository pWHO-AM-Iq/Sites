import { describe, expect, it } from 'vitest';
import { formatPrice, logicalAtTime, positionWithValue, timeAtLogical, visiblePoints, visibleRange } from '../../src/components/chart/model';

describe('chart model', () => {
  it('limits initial logical range to 200 candles plus right padding', () => {
    expect(visibleRange(500, 200)).toEqual({ from: 300, to: 502 });
    expect(visibleRange(9, 200)).toEqual({ from: 0, to: 11 });
  });

  it('does not register markers or indicator points outside the present candle times', () => {
    const allowed = new Set([120, 180]);
    const input = [{ t: 60, value: 0 }, { t: 120, value: 1 }, { t: 150, value: 2 },
      { t: 180, value: 3 }, { t: 240, value: 100000 }];
    expect(visiblePoints(input, allowed)).toEqual([{ t: 120, value: 1 }, { t: 180, value: 3 }]);
    expect(visiblePoints(input.map(p => p.t === 240 ? { ...p, value: -100000 } : p), allowed))
      .toEqual(visiblePoints(input, allowed));
  });

  it('maps time and price drawing anchors on real bars without snapping beyond the last candle', () => {
    const times = [120, 180, 240, 540];
    expect(logicalAtTime(times, 390)).toBe(2.5);
    expect(logicalAtTime(times, 180)).toBe(1);
    expect(logicalAtTime(times, 600)).toBeNull();
    expect(timeAtLogical(times, 2.9)).toBe(540);
    expect(timeAtLogical(times, 3.65)).toBeNull();
    expect(timeAtLogical(times, -1)).toBeNull();
  });

  it('retains negative prices and renders known fractional precision', () => {
    expect(formatPrice(-12.5, 4)).toBe('-12.5000');
    expect(formatPrice(0.0004567)).toBe('0.0004567');
  });

  it('updates only the selected order price, exit level or width while editable', () => {
    const base = { t: 180, entry: 5, tp: 6, sl: 4, width: 10 };
    expect(positionWithValue(base, 'entry', 5.1254, 3)).toEqual({ ...base, entry: 5.125 });
    expect(positionWithValue(base, 'tp', 6.55545, 3)).toEqual({ ...base, tp: 6.555 });
    expect(positionWithValue(base, 'sl', 3.9)).toEqual({ ...base, sl: 3.9 });
    expect(positionWithValue(base, 'width', 0)).toEqual({ ...base, width: 2 });
    const locked = { ...base, locked: true };
    expect(positionWithValue(locked, 'entry', 5.2)).toBe(locked);
    expect(positionWithValue(locked, 'tp', 10)).toBe(locked);
    const replay = { ...base, exitsOnly: true };
    expect(positionWithValue(replay, 'entry', 10)).toBe(replay);
    expect(positionWithValue(replay, 'width', 100)).toBe(replay);
    expect(positionWithValue(replay, 'tp', 10)).toEqual({ ...replay, tp: 10 });
    expect(positionWithValue(base, 'tp', Infinity)).toBe(base);
  });
});
