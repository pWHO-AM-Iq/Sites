import type { Bar, Question } from '../data/schema';
import { seriousFlags } from '../data/quality';
import type { Side } from './direction';
import { baseHorizonEnd } from './replay';

export type OrderKind = 'limit' | 'stop' | 'market';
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

export type PositionOutcome = 'tp' | 'sl' | 'timeout' | 'ambiguous' | 'expired' | 'manual';
export type PositionReason =
  | 'target' | 'stop' | 'mixed' | 'gap' | 'missing' | 'timeout' | 'expired' | 'entry-gap' | 'entry-mixed' | 'manual';

export interface PositionAmendment {
  readonly at: number;
  readonly tp: number;
  readonly sl: number;
}

export interface PositionReplayOptions {
  readonly amendments?: readonly PositionAmendment[];
  readonly manualExitAt?: number;
  readonly onObservedMinute?: (bar: Readonly<Bar>, filledHere: boolean) => void;
}

export interface PositionResult {
  readonly side: Side;
  readonly orderKind: OrderKind;
  readonly entry: number;
  readonly referencePrice: number;
  readonly tp: number;
  readonly sl: number;
  readonly initialTp: number;
  readonly initialSl: number;
  readonly finalTp: number;
  readonly finalSl: number;
  readonly amendments: readonly PositionAmendment[];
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

export function inferOrderKind(side: Side, entry: number, referencePrice: number): OrderKind {
  if (entry === referencePrice) return 'market';
  return (entry > referencePrice) === (side === 'LONG') ? 'stop' : 'limit';
}

function decimalPlaces(value: number): number {
  const [digits, exponent = '0'] = String(value).split('e');
  return Math.max(0, (digits.split('.')[1]?.length ?? 0) - Number(exponent));
}

function recentBars(question: Question): Bar[] {
  return [
    ...question.past.filter((bar) => !bar.partial && bar.end <= question.at && bar.t !== question.anchor.t),
    question.anchor,
  ].slice(-20);
}

function quotePrecision(bars: readonly Bar[], known?: number | null): number {
  if (typeof known === 'number' && Number.isInteger(known) && known >= 0 && known <= 12) return known;
  return Math.min(12, Math.max(0, ...bars.flatMap(({ o, h, l, c }) => [o, h, l, c].map(decimalPlaces))));
}

export function orderQuotePrecision(question: Question, known?: number | null): number {
  return quotePrecision(recentBars(question), known);
}

export function initPosition(
  question: Question,
  side: Side,
  orderKind: OrderKind = 'limit',
  precision?: number | null,
): PositionSettings {
  const reference = question.anchor.c;
  const direction = side === 'LONG' ? 1 : -1;
  const visible = recentBars(question);
  const places = quotePrecision(visible, precision);
  const scale = 10 ** places;
  const quote = (price: number) => Math.round(price * scale) / scale;
  const ranges = visible.map((bar) => bar.h - bar.l).filter((range) => Number.isFinite(range) && range >= 0).sort((a, b) => a - b);
  const middle = Math.floor(ranges.length / 2);
  const typicalRange = ranges.length
    ? (ranges[Math.floor((ranges.length - 1) / 2)] + ranges[middle]) / 2 : 0;
  const distance = Math.max(1, Math.round(typicalRange * scale)) / scale;
  const offset = Math.max(1, Math.round(typicalRange * scale / 2)) / scale;
  const entry = orderKind === 'market' ? reference
    : quote(reference + direction * offset * (orderKind === 'stop' ? 1 : -1));
  return {
    side,
    orderKind,
    entry,
    tp: quote(entry + direction * distance * 2),
    sl: quote(entry - direction * distance),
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

export function validatePositionExits(
  side: Side, tp: number, sl: number, visibleClose: number,
): 'position-number' | 'position-levels' | null {
  if (![tp, sl, visibleClose, tp - visibleClose, sl - visibleClose].every(Number.isFinite)) return 'position-number';
  if (side === 'LONG' ? !(tp > visibleClose && visibleClose > sl) : !(tp < visibleClose && visibleClose < sl)) {
    return 'position-levels';
  }
  return null;
}

export function validatePosition(settings: PositionSettings, referencePrice?: number): PositionError | null {
  const { side, orderKind, entry, tp, sl, maxBars, risk, riskPercent, equity, spread, cost, mixedHit } = settings;
  if (![entry, tp, sl].every(Number.isFinite)) return 'position-number';
  if (side !== 'LONG' && side !== 'SHORT') return 'position-side';
  if (orderKind !== 'limit' && orderKind !== 'stop' && orderKind !== 'market') return 'position-order-kind';
  if (referencePrice !== undefined) {
    if (!Number.isFinite(referencePrice)) return 'position-number';
    if (inferOrderKind(side, entry, referencePrice) !== orderKind) return 'position-trigger';
  }
  const levels = validatePositionExits(side, tp, sl, entry);
  if (levels) return levels;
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

function prepareEvaluation(question: Question, settings: PositionSettings, options: PositionReplayOptions = {}) {
  const referencePrice = question.anchor.c;
  const error = validatePosition(settings, referencePrice);
  if (error) throw new RangeError(error);
  const metrics = positionMetrics(settings);
  const { at } = question;
  const { side, orderKind, entry, maxBars, spread, cost, mixedHit } = settings;
  const { tp: initialTp, sl: initialSl } = settings;
  let tp = initialTp;
  let sl = initialSl;
  const horizon = baseHorizonEnd(question, maxBars);
  const { manualExitAt } = options;
  const amendments = (options.amendments ?? []).map((entry) => ({ ...entry }));
  const effectiveTime = (value: number) =>
    Number.isSafeInteger(value) && value >= at && value <= horizon && (value - at) % 60 === 0;
  if (amendments.some((entry, index) => !effectiveTime(entry.at) || (index > 0 && entry.at < amendments[index - 1].at))) {
    throw new RangeError('position-amendment-time');
  }
  if (manualExitAt !== undefined && (manualExitAt === at || !effectiveTime(manualExitAt))) throw new RangeError('position-manual-time');
  let applied = 0;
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
      tp: initialTp,
      sl: initialSl,
      initialTp,
      initialSl,
      finalTp: tp,
      finalSl: sl,
      amendments: amendments.slice(0, applied),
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
  const applyAmendments = (close: number) => {
    while (amendments[applied]?.at === expected) {
      const amendment = amendments[applied];
      const invalid = validatePositionExits(side, amendment.tp, amendment.sl, fillPrice === null ? entry : close);
      if (invalid) throw new RangeError(invalid);
      tp = amendment.tp;
      sl = amendment.sl;
      applied += 1;
    }
  };
  applyAmendments(referencePrice);
  const setFill = (price: number) => {
    fillPrice = price;
    fillAt = expected;
    if (target(price) || stop(price)) return false;
    const risk = Math.abs(price - initialSl) * metrics.units;
    if (!Number.isFinite(risk)) return false;
    actualRisk = risk || metrics.riskAmount;
    return true;
  };
  const finishMinute = (bar: Bar): PositionResult | null => {
    if (expected === horizon) {
      return fillPrice === null
        ? result('expired', 'expired', expected, null)
        : result('timeout', 'timeout', expected, bar.c);
    }
    applyAmendments(bar.c);
    if (manualExitAt === expected) {
      if (fillPrice === null) throw new RangeError('position-manual-unfilled');
      return result('manual', 'manual', expected, bar.c);
    }
    return null;
  };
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
  const evaluateObserved = (bar: Bar): PositionResult | null => {
    if (fillPrice !== null) {
      if (target(bar.o)) return result('tp', 'target', expected, bar.o);
      if (stop(bar.o)) return result('sl', 'stop', expected, bar.o);
      return resolveIntraminute(bar, false);
    }
    if (orderKind === 'market' || triggered(bar.o)) {
      if (!setFill(bar.o)) return result('ambiguous', 'entry-gap', expected, null);
      return resolveIntraminute(bar, false);
    }
    if (!triggered(risesToEntry ? bar.h : bar.l)) return finishMinute(bar);
    if (!setFill(entry)) return result('ambiguous', 'entry-gap', expected, null);
    return resolveIntraminute(bar, true);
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
    const outcome = evaluateObserved(bar);
    options.onObservedMinute?.(bar, fillAt === bar.end);
    return outcome;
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
  options?: PositionReplayOptions,
): PositionResult {
  const evaluation = prepareEvaluation(question, settings, options);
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
  options?: PositionReplayOptions,
): Promise<PositionResult> {
  const evaluation = prepareEvaluation(question, settings, options);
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
