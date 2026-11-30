import type { Bar, Question } from '../data/schema';
import { seriousFlags } from '../data/quality';
import type { Side } from './direction';
import { baseHorizonEnd } from './replay';

export type OrderKind = 'limit' | 'stop';
export type EntryStatus = 'filled' | 'unfilled' | 'uncertain';

export interface PositionSettings {
  readonly side: Side;
  readonly orderKind: OrderKind;
  readonly entry: number;
  readonly tp: number;
  readonly sl: number;
  readonly maxBars: number;
  readonly risk: number;
  readonly riskPercent?: number;
  readonly equity?: number;
  readonly spread: number;
  readonly cost: number;
  readonly mixedHit: 'ambiguous' | 'stop-first';
}

export interface PositionMetrics {
  readonly gain: number;
  readonly loss: number;
  readonly gainPct: number | null;
  readonly lossPct: number | null;
  readonly gainPips: number | null;
  readonly lossPips: number | null;
  readonly rr: number;
  readonly riskAmount: number;
  readonly units: number;
  readonly profit: number;
  readonly lossAmount: number;
}

export type PositionOutcome = 'tp' | 'sl' | 'timeout' | 'ambiguous' | 'expired';
export type PositionReason =
  | 'target' | 'stop' | 'mixed' | 'gap' | 'missing' | 'timeout' | 'expired' | 'entry-gap' | 'entry-mixed';

export interface PositionResult {
  readonly side: Side;
  readonly orderKind: OrderKind;
  readonly entry: number;
  readonly referencePrice: number;
  readonly tp: number;
  readonly sl: number;
  readonly entryStatus: EntryStatus;
  readonly fillPrice: number | null;
  readonly fillAt: number | null;
  readonly exit: number | null;
  readonly outcome: PositionOutcome;
  readonly reason: PositionReason;
  readonly at: number;
  readonly end: number;
  readonly pnl: number | null;
  readonly r: number | null;
  readonly rr: number;
  readonly actualRisk: number | null;
  readonly maxBars: number;
}

export function initPosition(question: Question, side: Side, orderKind: OrderKind = 'limit'): PositionSettings {
  const reference = question.anchor.c;
  const direction = side === 'LONG' ? 1 : -1;
  const distance = Math.max(Math.abs(reference) * 0.003, (question.anchor.h - question.anchor.l) / 2, 1e-8);
  const entry = reference + direction * distance * (orderKind === 'stop' ? 1 : -1);
  return {
    side,
    orderKind,
    entry,
    tp: entry + direction * distance * 2,
    sl: entry - direction * distance,
    maxBars: Math.max(1, question.future.length),
    risk: 100,
    spread: 0,
    cost: 0,
    mixedHit: 'ambiguous',
  };
}

export type PositionError =
  | 'position-number'
  | 'position-side'
  | 'position-order-kind'
  | 'position-trigger'
  | 'position-levels'
  | 'position-horizon'
  | 'position-risk'
  | 'position-cost'
  | 'position-policy';

export function validatePosition(settings: PositionSettings, referencePrice?: number): PositionError | null {
  const { side, orderKind, entry, tp, sl, maxBars, risk, riskPercent, equity, spread, cost, mixedHit } = settings;
  if (![entry, tp, sl].every(Number.isFinite)) return 'position-number';
  if (side !== 'LONG' && side !== 'SHORT') return 'position-side';
  if (orderKind !== 'limit' && orderKind !== 'stop') return 'position-order-kind';
  if (referencePrice !== undefined) {
    if (!Number.isFinite(referencePrice)) return 'position-number';
    const risesToEntry = (side === 'LONG') === (orderKind === 'stop');
    if (risesToEntry ? entry <= referencePrice : entry >= referencePrice) return 'position-trigger';
  }
  if (side === 'LONG' ? !(tp > entry && entry > sl) : !(tp < entry && entry < sl)) return 'position-levels';
  if (!Number.isFinite(tp - entry) || !Number.isFinite(entry - sl)) return 'position-number';
  if (!Number.isSafeInteger(maxBars) || maxBars < 1) return 'position-horizon';
  if (riskPercent === undefined) {
    if (!Number.isFinite(risk) || risk <= 0) return 'position-risk';
  } else if (
    !Number.isFinite(riskPercent) ||
    riskPercent <= 0 ||
    riskPercent > 100 ||
    equity === undefined ||
    !Number.isFinite(equity) ||
    equity <= 0
  ) {
    return 'position-risk';
  }
  if (
    !Number.isFinite(spread) ||
    spread < 0 ||
    !Number.isFinite(cost) ||
    cost < 0 ||
    !Number.isFinite(spread + cost)
  )
    return 'position-cost';
  if (mixedHit !== 'ambiguous' && mixedHit !== 'stop-first') return 'position-policy';
  return null;
}

export function positionMetrics(settings: PositionSettings, pip?: number | null): PositionMetrics {
  const error = validatePosition(settings);
  if (error) throw new RangeError(error);
  const { entry, tp, sl, spread, cost } = settings;
  const gain = Math.abs(tp - entry);
  const loss = Math.abs(entry - sl);
  const riskAmount =
    settings.riskPercent === undefined
      ? settings.risk
      : (settings.equity ?? 0) * (settings.riskPercent / 100);
  const units = riskAmount / loss;
  const fees = spread + cost;
  const denominator = Math.abs(entry);
  const pipSize = typeof pip === 'number' && Number.isFinite(pip) && pip > 0 ? pip : null;
  const metrics: PositionMetrics = {
    gain,
    loss,
    gainPct: denominator ? (100 * gain) / denominator : null,
    lossPct: denominator ? (100 * loss) / denominator : null,
    gainPips: pipSize ? gain / pipSize : null,
    lossPips: pipSize ? loss / pipSize : null,
    rr: gain / loss,
    riskAmount,
    units,
    profit: (gain - fees) * units,
    lossAmount: (loss + fees) * units,
  };
  if (
    Object.values(metrics).some((value) => value !== null && !Number.isFinite(value)) ||
    riskAmount <= 0
  ) {
    throw new RangeError('position-number');
  }
  return metrics;
}

function prepareEvaluation(question: Question, settings: PositionSettings) {
  const referencePrice = question.anchor.c;
  const error = validatePosition(settings, referencePrice);
  if (error) throw new RangeError(error);
  const metrics = positionMetrics(settings);
  const { at } = question;
  const { side, orderKind, entry, maxBars, tp, sl, spread, cost, mixedHit } = settings;
  const horizon = baseHorizonEnd(question, maxBars);
  const direction = side === 'LONG' ? 1 : -1;
  const risesToEntry = (side === 'LONG') === (orderKind === 'stop');
  let fillPrice: number | null = null;
  let fillAt: number | null = null;
  let actualRisk: number | null = null;
  const result = (
    outcome: PositionOutcome,
    reason: PositionReason,
    end: number,
    exit: number | null,
  ): PositionResult => {
    const pnl = exit === null || fillPrice === null ? null : (direction * (exit - fillPrice) - spread - cost) * metrics.units;
    const entryStatus = fillPrice !== null ? 'filled' : outcome === 'expired' ? 'unfilled' : 'uncertain';
    return {
      side,
      orderKind,
      entry,
      referencePrice,
      tp,
      sl,
      entryStatus,
      fillPrice,
      fillAt,
      exit,
      outcome,
      reason,
      at,
      end,
      pnl,
      r: pnl === null || actualRisk === null ? null : pnl / actualRisk,
      rr: metrics.rr,
      actualRisk,
      maxBars,
    };
  };
  const triggered = (value: number) => risesToEntry ? value >= entry : value <= entry;
  const target = (value: number) => direction * (value - tp) >= 0;
  const stop = (value: number) => direction * (value - sl) <= 0;
  let expected = at;
  const setFill = (price: number) => {
    fillPrice = price;
    fillAt = expected;
    if (target(price) || stop(price)) return false;
    const risk = Math.abs(price - sl) * metrics.units;
    if (!(risk > 0 && Number.isFinite(risk))) return false;
    actualRisk = risk;
    return true;
  };
  const finishMinute = (bar: Bar) =>
    expected !== horizon ? null : fillPrice === null
      ? result('expired', 'expired', expected, null)
      : result('timeout', 'timeout', expected, bar.c);
  const resolveIntraminute = (bar: Bar, enteredInside: boolean): PositionResult | null => {
    const hitsTarget = target(side === 'LONG' ? bar.h : bar.l);
    const hitsStop = stop(side === 'LONG' ? bar.l : bar.h);
    if (hitsTarget && hitsStop) {
      return mixedHit === 'stop-first'
        ? result('sl', 'mixed', expected, sl)
        : result('ambiguous', enteredInside ? 'entry-mixed' : 'mixed', expected, null);
    }
    // Along the direction that reached the trigger, an outer barrier is necessarily after entry.
    // The opposite extreme may already have happened. A close beyond that barrier proves a return.
    if (hitsTarget) {
      if (enteredInside && orderKind === 'limit' && !target(bar.c)) return result('ambiguous', 'entry-mixed', expected, null);
      return result('tp', 'target', expected, tp);
    }
    if (hitsStop) {
      if (enteredInside && orderKind === 'stop' && !stop(bar.c)) return result('ambiguous', 'entry-mixed', expected, null);
      return result('sl', 'stop', expected, sl);
    }
    return finishMinute(bar);
  };
  const consume = (bar: Bar, duplicate: boolean): PositionResult | null => {
    if (bar.t !== expected) return result('ambiguous', 'gap', expected, null);
    const malformed =
      bar.end !== bar.t + 60 ||
      bar.partial ||
      bar.end > horizon ||
      Boolean((bar.flags ?? 0) & seriousFlags) ||
      ![bar.o, bar.h, bar.l, bar.c].every(Number.isFinite) ||
      bar.l > Math.min(bar.o, bar.c) ||
      bar.h < Math.max(bar.o, bar.c);
    if (malformed || duplicate) return result('ambiguous', 'missing', expected, null);
    expected = bar.end;
    if (fillPrice !== null) {
      if (target(bar.o)) return result('tp', 'target', expected, bar.o);
      if (stop(bar.o)) return result('sl', 'stop', expected, bar.o);
      return resolveIntraminute(bar, false);
    }
    if (triggered(bar.o)) {
      if (!setFill(bar.o)) return result('ambiguous', 'entry-gap', expected, null);
      return resolveIntraminute(bar, false);
    }
    if (!triggered(risesToEntry ? bar.h : bar.l)) return finishMinute(bar);
    if (!setFill(entry)) return result('ambiguous', 'entry-gap', expected, null);
    return resolveIntraminute(bar, true);
  };
  return {
    horizon,
    consume,
    finish: (reason: 'missing' | 'gap' = 'missing') => result('ambiguous', reason, expected, null),
  };
}

function eligibleMinutes(minutes: readonly Bar[], start: number, end: number): Bar[] {
  const eligible = minutes.filter((bar) => bar.t >= start && bar.t < end);
  if (eligible.some((bar, index) => index > 0 && eligible[index - 1].t > bar.t)) {
    eligible.sort((left, right) => left.t - right.t);
  }
  return eligible;
}

function scanPage(
  evaluation: ReturnType<typeof prepareEvaluation>,
  minutes: readonly Bar[],
  start: number,
  end: number,
): PositionResult | null {
  const eligible = eligibleMinutes(minutes, start, end);
  for (let index = 0; index < eligible.length; index += 1) {
    const bar = eligible[index];
    const result = evaluation.consume(bar, eligible[index + 1]?.t === bar.t);
    if (result) return result;
  }
  return null;
}

export function evaluatePosition(
  question: Question,
  settings: PositionSettings,
  minutes: readonly Bar[],
): PositionResult {
  const evaluation = prepareEvaluation(question, settings);
  return scanPage(evaluation, minutes, question.at, evaluation.horizon) ?? evaluation.finish();
}

export interface MinutePage {
  readonly start: number;
  readonly end: number;
  readonly bars: readonly Bar[];
}

export async function evaluatePositionPages(
  question: Question,
  settings: PositionSettings,
  pages: AsyncIterable<MinutePage>,
): Promise<PositionResult> {
  const evaluation = prepareEvaluation(question, settings);
  let previousEnd = question.at;
  for await (const page of pages) {
    if (
      !Number.isSafeInteger(page.start) ||
      !Number.isSafeInteger(page.end) ||
      page.start < previousEnd ||
      page.end <= page.start
    )
      return evaluation.finish('gap');
    const result = scanPage(evaluation, page.bars, page.start, Math.min(page.end, evaluation.horizon));
    if (result) return result;
    previousEnd = page.end;
    if (previousEnd >= evaluation.horizon) break;
  }
  return evaluation.finish();
}
