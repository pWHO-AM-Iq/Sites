import { describe, expect, it } from "vitest";
import type { Bar, Frame, Question } from "../../src/data/schema";
import {
  calculateIndicator, calculateIndicators, commitDirection, defaultIndicator, evaluatePosition,
  evaluatePositionPages, exportRecords, gradeDirection, importRecords, indicatorWarmup, inferOrderKind, initPosition,
  makeDirectionRecord, makePositionRecord, mergeRecords, orderQuotePrecision, parseRecord, positionMetrics, rebuildPartial,
  replayCutoffs, summarizeDirection, summarizePositions, validatePosition, validatePositionExits, visibleBars,
  type IndicatorKind, type MinutePage, type PositionSettings,
} from "../../src/engines";

function minute(t: number, c: number, o = c, h = Math.max(o, c), l = Math.min(o, c)): Bar {
  return { t, end: t + 60, o, h, l, c };
}

function question(future: Bar[], base: Frame = "M1"): Question {
  const anchor = minute(540, 100);
  return { id: "test", symbol: "EURUSD", base, at: 600, anchor, past: [anchor], future, version: "fixture", source: "fixture" };
}

const settings: PositionSettings = {
  side: "LONG", orderKind: "limit", entry: 100, tp: 104, sl: 98, maxBars: 3,
  risk: 100, spread: 0, cost: 0, mixedHit: "ambiguous",
};
const closes = (prices: number[]) => prices.map((price, index) => minute(600 + index * 60, price));
const q = question(closes([102, 99, 100, 101, 105]));
const withReference = (question: Question, value: number): Question => ({
  ...question, anchor: minute(question.anchor.t, value),
});
const positionQ = withReference(q, 101);

describe("Direction Training", () => {
  it("uses the indicated existing candle, including after a market gap", () => {
    const market = question([minute(600, 101), minute(9900, 95)]);
    expect(gradeDirection(market, "LONG", 1)).toMatchObject({ outcome: "correct", entry: 100, exit: 101, delta: 1, changePct: 1 });
    expect(gradeDirection(market, "SHORT", 2)).toMatchObject({ outcome: "correct", actual: "down", exit: 95, end: 9960 });
    expect(gradeDirection(market, "LONG", 2).outcome).toBe("incorrect");
    expect(() => gradeDirection(market, "LONG", 3)).toThrow(RangeError);
  });

  it("preserves STAY separately from flat ties and never changes a committed choice", () => {
    const locked = commitDirection(q, null, "STAY", 1);
    expect(locked).toMatchObject({ outcome: "stay", actual: "up", delta: 2 });
    expect(commitDirection(q, locked, "SHORT", 2)).toBe(locked);
    expect(gradeDirection(q, "SHORT", 3)).toMatchObject({ outcome: "tie", actual: "flat", delta: 0 });
    expect(gradeDirection(q, "STAY", 3).outcome).toBe("stay");
  });

  it("requires a closed anchor and overlapping or partial future data cannot score", () => {
    expect(() => gradeDirection({ ...q, at: 599 }, "LONG", 1)).toThrow("unclosed-anchor");
    expect(() => gradeDirection(question([{ ...minute(600, 100), partial: true }]), "LONG", 1)).toThrow("invalid-future-bars");
    expect(() => gradeDirection(question([minute(600, 101), minute(610, 102)]), "LONG", 2)).toThrow("invalid-future-bars");
  });
});

describe("Position Training", () => {
  it("reports only legally processed M1 observations and marks the actual fill once", () => {
    const observed: [number, boolean][] = [];
    const first = minute(600, 101);
    const fill = minute(660, 101, 101, 101, 100);
    const malformed = { ...minute(720, 97), partial: true };
    const result = evaluatePosition(positionQ, settings, [malformed, fill, first], {
      onObservedMinute: (bar, filledHere) => observed.push([bar.end, filledHere]),
    });
    expect(observed).toEqual([[660, false], [720, true]]);
    expect(result).toMatchObject({ outcome: "ambiguous", reason: "missing", end: 720, fillAt: 720 });
    expect(result).not.toHaveProperty("onObservedMinute");
  });

  it("validates both sides and calculates distance, percent, pips and net simulated amounts", () => {
    expect(initPosition(q, "LONG")).toMatchObject({ orderKind: "limit", entry: 99, mixedHit: "ambiguous" });
    expect(positionMetrics(initPosition(q, "SHORT")).rr).toBeCloseTo(2);
    expect(validatePosition({ ...settings, tp: 99 })).toBe("position-levels");
    expect(validatePosition({ ...settings, side: "SHORT" })).toBe("position-levels");
    expect(validatePosition({ ...settings, maxBars: 1.5 })).toBe("position-horizon");
    expect(validatePosition({ ...settings, spread: -1 })).toBe("position-cost");
    expect(validatePosition({ ...settings, riskPercent: 2 })).toBe("position-risk");
    expect(positionMetrics({ ...settings, riskPercent: 2, equity: 5000, spread: 0.3, cost: 0.2 }, 0.5)).toMatchObject({
      gain: 4, loss: 2, gainPct: 4, lossPct: 2, gainPips: 8, lossPips: 4, rr: 2,
      riskAmount: 100, units: 50, profit: 175, lossAmount: 125,
    });
    expect(positionMetrics(settings, null).gainPips).toBeNull();
    expect(validatePosition(settings, 101)).toBeNull();
    expect(validatePosition(settings, 100)).toBe("position-trigger");
    expect(validatePosition(settings, 99)).toBe("position-trigger");
  });

  it.each([
    [1.08421, 0.00004, 5], [147.123, 0.004, 3], [41234.5, 0.5, 1],
    [67.41, 0.04, 2], [-37.63, 0.04, 2], [0, 0, 2],
  ])("uses visible ranges and observed precision at %s", (reference, range, precision) => {
    const round = (value: number) => Number(value.toFixed(precision));
    const anchor = minute(540, reference, reference, round(reference + range), reference);
    const past = [minute(480, reference, reference, round(reference + range), reference), anchor];
    const local = { ...q, anchor, past };
    const long = initPosition(local, "LONG", "limit", precision);
    const noisy = { ...local, past: [...past, ...q.future], future: q.future.map(bar => ({ ...bar, h: 1e8 })) };
    expect(initPosition(noisy, "LONG", "limit", precision)).toEqual(long);
    const scale = 10 ** precision;
    expect(long.entry).toBe(round(reference - Math.max(1, Math.round(range * scale / 2)) / scale));
    expect(long.tp).toBe(round(long.entry + 2 * Math.max(10 ** -precision, range)));
    expect(long.sl).toBe(round(long.entry - Math.max(10 ** -precision, range)));
    expect(validatePosition(long, reference)).toBeNull();
    expect(orderQuotePrecision(noisy, precision)).toBe(precision);
    if (reference !== 0) expect(orderQuotePrecision(noisy)).toBe(precision);
    expect(validatePosition(initPosition(local, "SHORT", "stop", precision), reference)).toBeNull();
  });

  it("derives kind from price and fills equal-reference market orders at the next observed open", () => {
    expect(inferOrderKind("LONG", 100, 101)).toBe("limit");
    expect(inferOrderKind("LONG", 102, 101)).toBe("stop");
    expect(inferOrderKind("SHORT", 102, 101)).toBe("limit");
    expect(inferOrderKind("SHORT", 100, 101)).toBe("stop");
    expect(inferOrderKind("SHORT", 101, 101)).toBe("market");
    const market = { ...settings, orderKind: "market" as const, entry: 101, tp: 105, sl: 99 };
    expect(evaluatePosition(positionQ, market, [minute(600, 102), minute(660, 105, 103)])).toMatchObject({
      orderKind: "market", entry: 101, fillPrice: 102, fillAt: 660, outcome: "tp", pnl: 150, actualRisk: 150, r: 1,
    });
    expect(evaluatePosition(positionQ, market, [minute(660, 102)])).toMatchObject({
      outcome: "ambiguous", reason: "gap", fillPrice: null,
    });
  });

  it("applies bracket edits only after the visible cutoff and retains original sizing and risk", () => {
    const minutes = [minute(600, 102, 100, 103.5, 100), minute(660, 103, 102)];
    const adjustments = [{ at: 660, tp: 103, sl: 101 }];
    expect(validatePositionExits("LONG", 103, 101, 102)).toBeNull();
    expect(evaluatePosition(positionQ, settings, minutes, { amendments: adjustments })).toMatchObject({
      outcome: "tp", end: 720, exit: 103, tp: 104, sl: 98, initialTp: 104, initialSl: 98,
      finalTp: 103, finalSl: 101, amendments: adjustments, pnl: 150, actualRisk: 100, r: 1.5,
    });
    expect(() => evaluatePosition(positionQ, settings, minutes, { amendments: [{ at: 660, tp: 102, sl: 101 }] })).toThrow("position-levels");
    expect(() => evaluatePosition(positionQ, settings, minutes, { amendments: [{ at: 659, tp: 103, sl: 101 }] })).toThrow("position-amendment-time");
  });

  it("allows pending bracket edits from decision and uses active brackets at the later fill", () => {
    const edits = [{ at: 600, tp: 100.5, sl: 95 }, { at: 660, tp: 103, sl: 96 }];
    const waiting = minute(600, 102, 101);
    const gap = minute(660, 102, 98);
    expect(evaluatePosition(positionQ, settings, [waiting, gap], { amendments: edits, manualExitAt: 720 })).toMatchObject({
      amendments: edits, initialSl: 98, finalSl: 96, entryStatus: "filled", fillPrice: 98, actualRisk: 100,
      outcome: "manual", pnl: 200, r: 2,
    });
    expect(evaluatePosition(positionQ, settings, [waiting, minute(660, 102, 97)], { amendments: edits, manualExitAt: 720 }))
      .toMatchObject({ fillPrice: 97, actualRisk: 50, outcome: "manual", pnl: 250, r: 5 });
    expect(() => evaluatePosition(positionQ, settings, [waiting], { manualExitAt: 660 })).toThrow("position-manual-unfilled");
    expect(() => evaluatePosition(positionQ, settings, [waiting], { amendments: [{ at: 600, tp: 99, sl: 95 }] }))
      .toThrow("position-levels");
  });

  it("closes manually at the last M1 visible close, preserving amendments and natural outcomes", async () => {
    const filled = minute(600, 102, 100, 103, 100);
    const options = {
      amendments: [{ at: 660, tp: 103, sl: 101 }, { at: 660, tp: 103.5, sl: 101 }],
      manualExitAt: 660,
    };
    const withFees = { ...settings, cost: 0.25, spread: 0.25 };
    const result = evaluatePosition(positionQ, withFees, [filled, minute(660, -100)], options);
    expect(result).toMatchObject({
      outcome: "manual", reason: "manual", fillAt: 660, end: 660, exit: 102, pnl: 75,
      r: 0.75, amendments: options.amendments, finalTp: 103.5, finalSl: 101,
    });
    async function* pages(): AsyncIterable<MinutePage> {
      yield { start: 600, end: 660, bars: [filled] };
      throw new Error("Manual close must stop before the next page");
    }
    expect(await evaluatePositionPages(positionQ, withFees, pages(), options)).toEqual(result);
    expect(evaluatePosition(positionQ, settings, [minute(600, 104, 100)], options)).toMatchObject({
      outcome: "tp", amendments: [], finalTp: 104, exit: 104,
    });
  });

  it.each([
    ["LONG", "limit", 98], ["LONG", "stop", 102], ["SHORT", "limit", 102], ["SHORT", "stop", 98],
  ] as const)("fills %s %s only at the proper trigger direction", (side, orderKind, entry) => {
    const direction = side === "LONG" ? 1 : -1;
    const tp = entry + direction * 4;
    const sl = entry - direction * 4;
    const config = { ...settings, side, orderKind, entry, tp, sl };
    expect(validatePosition(config, 100)).toBeNull();
    expect(validatePosition({ ...config, entry: 100 }, 100)).toBe("position-trigger");
    expect(validatePosition({ ...config, entry: 200 - entry }, 100)).toBe("position-trigger");
    expect(validatePosition(initPosition(q, side, orderKind), 100)).toBeNull();
    const enter = minute(600, entry, 100);
    const exit = minute(660, tp, entry);
    expect(evaluatePosition(q, config, [exit, enter])).toMatchObject({
      orderKind, referencePrice: 100, entry, tp, sl, fillPrice: entry, fillAt: 660, entryStatus: "filled",
      outcome: "tp", reason: "target", end: 720, exit: tp, pnl: 100, actualRisk: 100, r: 1,
    });
  });

  it("ignores prefill exits and distinguishes expiry from holding timeout at the same cap", () => {
    const first = minute(600, 105, 101);
    const second = minute(660, 101, 105);
    expect(evaluatePosition(positionQ, settings, [first, second, minute(720, 105, 101), minute(780, 100)])).toMatchObject({
      outcome: "expired", reason: "expired", end: 780, maxBars: 3, entryStatus: "unfilled",
      fillAt: null, fillPrice: null, exit: null, pnl: null, r: null,
    });
    expect(evaluatePosition(positionQ, settings, [first, second, minute(720, 101, 101, 101, 100), minute(780, 104)])).toMatchObject({
      outcome: "timeout", reason: "timeout", end: 780, fillAt: 780, maxBars: 3, entryStatus: "filled", exit: 101, pnl: 50,
    });
    const stopOrder = { ...settings, orderKind: "stop" as const, entry: 102, tp: 104, sl: 98 };
    expect(evaluatePosition(positionQ, stopOrder, [minute(600, 97, 101), minute(660, 101, 97), minute(720, 101)])).toMatchObject({
      outcome: "expired", entryStatus: "unfilled",
    });
  });

  it("reports ambiguous post-entry order when an opposite extreme could have occurred before trigger", () => {
    const ambiguous = evaluatePosition(positionQ, settings, [minute(600, 101, 101, 104, 99)]);
    expect(ambiguous).toMatchObject({ outcome: "ambiguous", reason: "entry-mixed", fillAt: 660, fillPrice: 100, exit: null, r: null });
    expect(evaluatePosition(positionQ, settings, [minute(600, 104, 101, 104, 99)])).toMatchObject({ outcome: "tp", exit: 104 });
    expect(evaluatePosition(positionQ, settings, [minute(600, 100, 101, 101, 98)])).toMatchObject({ outcome: "sl", exit: 98 });
    const stopOrder = { ...settings, orderKind: "stop" as const, entry: 102, tp: 104, sl: 98 };
    expect(evaluatePosition(positionQ, stopOrder, [minute(600, 101, 101, 103, 98)])).toMatchObject({ outcome: "ambiguous", reason: "entry-mixed" });
    expect(evaluatePosition(positionQ, stopOrder, [minute(600, 98, 101, 103, 98)])).toMatchObject({ outcome: "sl" });
    const both = minute(600, 101, 101, 105, 97);
    expect(evaluatePosition(positionQ, settings, [both])).toMatchObject({ outcome: "ambiguous", reason: "entry-mixed", entryStatus: "filled" });
    expect(evaluatePosition(positionQ, { ...settings, mixedHit: "stop-first", spread: 0.25, cost: 0.25 }, [both])).toMatchObject({
      outcome: "sl", reason: "mixed", exit: 98, pnl: -125, r: -1.25,
    });
  });

  it("prices observed opening gaps and computes actual risk without resizing the locked order", () => {
    const fees = { ...settings, spread: 0.25, cost: 0.25 };
    expect(evaluatePosition(positionQ, fees, [minute(600, 99), minute(660, 104, 101)])).toMatchObject({
      outcome: "tp", fillPrice: 99, fillAt: 660, exit: 104, actualRisk: 50, pnl: 225, r: 4.5,
    });
    expect(evaluatePosition(positionQ, settings, [minute(600, 100), minute(660, 100, 96, 106, 96)])).toMatchObject({
      outcome: "sl", exit: 96, pnl: -200, r: -2,
    });
    expect(evaluatePosition(positionQ, settings, [minute(600, 98)])).toMatchObject({
      outcome: "ambiguous", reason: "entry-gap", fillPrice: 98, actualRisk: null, exit: null,
    });
    const stopOrder = { ...settings, orderKind: "stop" as const, entry: 102, tp: 104, sl: 98 };
    expect(evaluatePosition(positionQ, stopOrder, [minute(600, 105)])).toMatchObject({
      outcome: "ambiguous", reason: "entry-gap", fillPrice: 105, actualRisk: null, pnl: null,
    });
    expect(evaluatePosition(withReference(q, -10), { ...settings, side: "SHORT", orderKind: "stop", entry: -12, tp: -16, sl: -8 },
      [minute(600, -13), minute(660, -16, -13)])).toMatchObject({ outcome: "tp", fillPrice: -13, actualRisk: 125, pnl: 75, r: 0.6 });
  });

  it("times out at the last selected base bar close; gaps, invalid and missing minutes stay uncertain", () => {
    const base = withReference(question([{ ...minute(600, 140), end: 900 }, { ...minute(900, 140), end: 1200 }], "M5"), 101);
    const history = [minute(600, 101, 100), minute(660, 101), minute(720, 101), minute(780, 100), minute(840, 102)];
    expect(evaluatePosition(base, { ...settings, maxBars: 1 }, [...history, minute(900, 105)])).toMatchObject({
      outcome: "timeout", end: 900, exit: 102, pnl: 100,
    });
    expect(evaluatePosition(base, { ...settings, maxBars: 1 }, [history[0], ...history.slice(2)])).toMatchObject({
      outcome: "ambiguous", reason: "gap", end: 660, exit: null, entryStatus: "filled", fillAt: 660,
    });
    expect(evaluatePosition(base, { ...settings, maxBars: 1 }, [history[0]])).toMatchObject({
      outcome: "ambiguous", reason: "missing", end: 660, pnl: null,
    });
    expect(evaluatePosition(positionQ, settings, [{ ...minute(600, 105), flags: 1 << 5 }])).toMatchObject({
      outcome: "ambiguous", reason: "missing", end: 600, entryStatus: "uncertain",
    });
    expect(evaluatePosition(positionQ, settings, [minute(600, 105), minute(600, 99)])).toMatchObject({
      outcome: "ambiguous", reason: "missing", end: 600,
    });
    expect(evaluatePosition(positionQ, settings, [minute(600, 101), minute(720, 100)])).toMatchObject({
      outcome: "ambiguous", reason: "gap", end: 660, entryStatus: "uncertain", fillAt: null,
    });
  });

  it("streams the same answers across chunk boundaries and returns without reading after a hit", async () => {
    const bars = [minute(600, 101), minute(660, 104, 101, 104, 100), minute(720, 97)];
    async function* pages(): AsyncIterable<MinutePage> {
      yield { start: 600, end: 660, bars: bars.slice(0, 1) };
      yield { start: 660, end: 720, bars: bars.slice(1, 2) };
      throw new Error("The resolved simulation must stop reading");
    }
    expect(await evaluatePositionPages(positionQ, settings, pages())).toEqual(evaluatePosition(positionQ, settings, bars));
  });

  it("preserves both ordinary missing intervals and weekend gaps when stream pages change", async () => {
    for (const resume of [720, 600 + 3 * 86400]) {
      const local = withReference(question([minute(600, 100), minute(resume, 107)]), 101);
      const bars = [minute(600, 100), minute(resume, 107)];
      async function* pages(): AsyncIterable<MinutePage> {
        yield { start: 600, end: 660, bars: [bars[0]] };
        yield { start: 660, end: resume, bars: [] };
        yield { start: resume, end: resume + 60, bars: [bars[1]] };
      }
      const configuration = { ...settings, maxBars: 2 };
      const result = await evaluatePositionPages(local, configuration, pages());
      expect(result).toEqual(evaluatePosition(local, configuration, bars));
      expect(result).toMatchObject({ outcome: "ambiguous", reason: "gap", end: 660 });
    }
  });
});

describe("Causal replay and indicators", () => {
  const indicators: IndicatorKind[] = ["SMA", "EMA", "BB", "RSI", "MACD", "ATR", "STOCH"];

  it("filters by close time and rebuilds higher partials using only completed minutes", () => {
    const source = [minute(600, 10, 9, 11, 8), minute(660, 12, 10, 14, 7), minute(720, 999, 12, 1000, -1000)];
    const finished = { ...minute(300, 8), end: 600 };
    const completeFuture = { ...minute(600, 999, 9, 1000, -1000), end: 900 };
    const cutoff = 750;
    const partial = rebuildPartial(source, 600, 900, cutoff);
    expect(partial).toMatchObject({ t: 600, end: cutoff, o: 9, h: 14, l: 7, c: 12, count: 2, partial: true });
    expect(visibleBars([finished, completeFuture], cutoff, partial)).toEqual([finished, partial]);
    expect(visibleBars([finished, completeFuture, partial!], cutoff)).toEqual([finished]);
    expect(visibleBars([finished], cutoff - 1, partial)).toEqual([finished]);
    expect(rebuildPartial([source[0], source[2]], 600, 900, cutoff)).toBeNull();
    expect(rebuildPartial(source, 600, 900, 659)).toBeNull();
    expect(visibleBars(source, cutoff)).toEqual(source.slice(0, 2));
    expect(replayCutoffs(q, 756)).toEqual([660, 720, 756]);
  });

  it("does not expose artificial future OHLC via indicators or visible data at the initial/replay cutoff", () => {
    const candles = closes(Array.from({ length: 40 }, (_, index) => index + 1));
    const changed = candles.map((bar, index) => index > 34 ? { ...bar, h: 1e9, l: -1e9, c: 1e8 } : bar);
    const configurations = indicators.map((kind) => defaultIndicator(kind, kind));
    for (const cutoff of [candles[34].end, candles[34].end + 20]) {
      expect(visibleBars(changed, cutoff)).toEqual(visibleBars(candles, cutoff));
      expect(calculateIndicators(changed, configurations, cutoff)).toEqual(calculateIndicators(candles, configurations, cutoff));
    }
    expect(calculateIndicators(changed, configurations)).not.toEqual(calculateIndicators(candles, configurations));
  });

  it("matches manually checked SMA, EMA and population Bollinger samples", () => {
    const sample = closes([1, 2, 4, 8]);
    const series = (kind: IndicatorKind) => calculateIndicator(sample, { ...defaultIndicator(kind, kind), period: 2 }).lines
      .map((line) => line.points.map((point) => point.value));
    expect(series("SMA")[0]).toEqual([1.5, 3, 6]);
    expect(series("EMA")[0][0]).toBe(1.5);
    expect(series("EMA")[0][1]).toBeCloseTo(19 / 6);
    expect(series("EMA")[0][2]).toBeCloseTo(115 / 18);
    expect(series("BB")).toEqual([[1.5, 3, 6], [2.5, 5, 10], [0.5, 1, 2]]);
  });

  it("matches Wilder RSI and ATR known values, including RSI flat-series policy", () => {
    const rsi = { ...defaultIndicator("RSI", "rsi"), period: 2 };
    const points = calculateIndicator(closes([10, 12, 11, 13]), rsi).lines[0].points;
    expect(indicatorWarmup(rsi)).toBe(3);
    expect(points[0].value).toBeCloseTo(200 / 3);
    expect(points[1].value).toBeCloseTo(600 / 7);
    expect(calculateIndicator(closes([10, 10, 10]), rsi).lines[0].points[0].value).toBe(50);
    expect(calculateIndicator(closes([10, 11, 12]), rsi).lines[0].points[0].value).toBe(100);
    const atr = { ...defaultIndicator("ATR", "atr"), period: 2 };
    const prices = [minute(600, 10, 10, 11, 9), minute(660, 13, 13, 14, 12), minute(720, 12, 12, 14, 11)];
    expect(calculateIndicator(prices, atr).lines[0].points.map((point) => point.value)).toEqual([3, 3]);
  });

  it("aligns MACD signal and smoothed Stochastic and accepts distinct configured instances", () => {
    const macd = { ...defaultIndicator("MACD", "macd"), period: 3, fast: 2, signal: 2 };
    const stoch = { ...defaultIndicator("STOCH", "stoch"), period: 3, smoothK: 2, smoothD: 2 };
    const input = [1, 2, 3, 4, 5].map((value, index) => minute(600 + index * 60, value, value, value + 1, value - 1));
    const lines = calculateIndicator(input, macd).lines;
    expect(indicatorWarmup(macd)).toBe(4);
    expect(lines.map(({ points }) => points.map(({ value }) => value))).toEqual([[0.5, 0.5, 0.5], [0.5, 0.5], [0, 0]]);
    expect(lines[2].kind).toBe("histogram");
    expect(indicatorWarmup(stoch)).toBe(5);
    expect(calculateIndicator(input, stoch).lines.map(({ points }) => points.map(({ value }) => value))).toEqual([[75, 75], [75]]);
    const emaHigh = { ...defaultIndicator("EMA", "emaHigh"), period: 2, source: "high" as const };
    const emaClose = { ...defaultIndicator("EMA", "emaClose"), period: 2 };
    const outputs = calculateIndicators(input, [emaHigh, emaClose, { ...macd, enabled: false }]);
    expect(outputs.map(({ id, lines }) => [id, lines[0].points[0].value])).toEqual([["emaHigh", 2.5], ["emaClose", 1.5]]);
  });
});

describe("Training records and statistics", () => {
  it("uses the right denominators, tracks response times and groups direction by symbol and frame", () => {
    const records = [
      makeDirectionRecord(q, gradeDirection(q, "LONG", 1), 100, 1),
      makeDirectionRecord(q, gradeDirection(q, "SHORT", 2), 200, 2),
      makeDirectionRecord(q, gradeDirection(q, "LONG", 2), 300, 3),
      makeDirectionRecord({ ...q, symbol: "USDJPY", base: "M5" }, gradeDirection(q, "STAY", 1), 400, 4),
      makeDirectionRecord(q, gradeDirection(q, "LONG", 3), 500, 5),
    ];
    const summary = summarizeDirection([...records].reverse());
    expect(summary).toMatchObject({
      total: 5, correct: 2, incorrect: 1, stay: 1, tie: 1, accuracy: 2 / 3, stayRate: 0.2,
      longestStreak: 2, currentStreak: 0, avgAnswerMs: 300, avgStayAbsChangePct: 2,
      bySymbol: { EURUSD: { total: 4 }, USDJPY: { total: 1, accuracy: null } },
      byFrame: { M1: { total: 4 }, M5: { total: 1 } },
    });
    expect(summarizeDirection([])).toMatchObject({ accuracy: null, stayRate: null, avgAnswerMs: null });
  });

  it("tracks P/L, realized equity drawdown and PF without counting unresolved trades in realized averages", () => {
    const target = evaluatePosition(positionQ, settings, [minute(600, 104, 100)]);
    const stop = evaluatePosition(positionQ, settings, [minute(600, 98, 100)]);
    const flat = evaluatePosition(positionQ, { ...settings, maxBars: 1 }, [minute(600, 100)]);
    const missing = evaluatePosition(positionQ, settings, []);
    const expired = evaluatePosition(positionQ, { ...settings, maxBars: 1 }, [minute(600, 101)]);
    const mixed = evaluatePosition(positionQ, settings, [minute(600, 101, 101, 105, 97)]);
    const records = [target, stop, missing, expired, mixed, stop, target, flat].map((result, index) => makePositionRecord(q, result, index + 1));
    expect(summarizePositions(records)).toMatchObject({
      orders: 8, total: 6, completed: 5, expired: 1, uncertain: 1,
      wins: 2, losses: 2, breakeven: 1, winRate: 0.4, avgProfit: 200, avgLoss: -100,
      cumulativePnl: 200, cumulativeR: 2, avgRR: 2, profitFactor: 2, expectancy: 40,
      maxDrawdown: 200, maxWinStreak: 1, maxLossStreak: 2, tp: 2, sl: 2, timeout: 1, ambiguous: 1,
    });
    expect(summarizePositions([records[0]]).profitFactor).toBeNull();
    expect(summarizePositions([records[2]])).toMatchObject({ winRate: null, expectancy: null, cumulativePnl: 0 });
  });

  it("round-trips versioned data, sanitizes unrelated properties, deduplicates IDs and rejects malformed payloads", () => {
    const direction = makeDirectionRecord(q, gradeDirection(q, "STAY", 1), 500, 1);
    const position = makePositionRecord(positionQ, evaluatePosition(positionQ, settings, []), 2);
    expect(importRecords(exportRecords([position, direction, direction]))).toEqual([direction, position]);
    expect(mergeRecords([direction], [{ ...direction, answerMs: 100 }, position])).toEqual([direction, position]);
    expect(parseRecord({ ...direction, hidden: "irrelevant" })).toEqual(direction);
    expect(() => importRecords(JSON.stringify({ version: 2, records: [] }))).toThrow("history-schema");
    expect(() => importRecords(JSON.stringify({ version: 1, records: [{ ...direction, frame: "Y1" }] }))).toThrow("history-record");
    expect(() => importRecords(JSON.stringify({ version: 1, records: [{ ...direction, result: { ...direction.result, outcome: "correct" } }] }))).toThrow("history-record");
    expect(() => importRecords(JSON.stringify({ version: 1, records: [{ ...position, result: { ...position.result, pnl: 1 } }] }))).toThrow("history-record");
  });
});
