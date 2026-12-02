import { FRAMES, type Frame, type Question } from '../data/schema';
import type { DirectionResult } from './direction';
import { inferOrderKind, type PositionAmendment, type PositionResult } from './position';

interface RecordMeta {
  readonly id: string;
  readonly questionId: string;
  readonly symbol: string;
  readonly frame: Frame;
  readonly recordedAt: number;
}

export interface DirectionRecord extends RecordMeta {
  readonly mode: 'direction';
  readonly result: DirectionResult;
  readonly answerMs: number;
}

type LegacyPositionOutcome = Exclude<PositionResult['outcome'], 'expired' | 'manual'>;
type LegacyPositionReason = Extract<
  PositionResult['reason'],
  'target' | 'stop' | 'mixed' | 'gap' | 'missing' | 'timeout'
>;
type PositionCore = Pick<
  PositionResult,
  'side' | 'entry' | 'exit' | 'at' | 'end' | 'pnl' | 'r' | 'rr' | 'maxBars'
>;
type LegacyPositionCore = PositionCore & { outcome: LegacyPositionOutcome; reason: LegacyPositionReason };
type LegacyPositionResult = LegacyPositionCore &
  Partial<Record<Exclude<keyof PositionResult, keyof LegacyPositionCore>, never>>;
const managementFields = ['initialTp', 'initialSl', 'finalTp', 'finalSl', 'amendments'] as const;
type ManagementField = (typeof managementFields)[number];
type PendingPositionResult = Omit<PositionResult, ManagementField | 'orderKind' | 'outcome' | 'reason'> & {
  orderKind: Exclude<PositionResult['orderKind'], 'market'>;
  outcome: Exclude<PositionResult['outcome'], 'manual'>;
  reason: Exclude<PositionResult['reason'], 'manual'>;
} & Partial<Record<ManagementField, never>>;
type ArchivedPositionResult = PositionResult | PendingPositionResult | LegacyPositionResult;

export interface PositionRecord<Result extends ArchivedPositionResult = ArchivedPositionResult>
  extends RecordMeta {
  readonly mode: 'position';
  readonly result: Result;
}

export type TrainingRecord = DirectionRecord | PositionRecord;

function metadata(question: Question, recordedAt: number): RecordMeta {
  return {
    id: crypto.randomUUID(),
    questionId: question.id,
    symbol: question.symbol,
    frame: question.base,
    recordedAt,
  };
}

export function makeDirectionRecord(
  question: Question,
  result: DirectionResult,
  answerMs: number,
  recordedAt = Date.now(),
): DirectionRecord {
  return { ...metadata(question, recordedAt), mode: 'direction', result, answerMs: Math.max(0, answerMs) };
}

export function makePositionRecord(
  question: Question,
  result: PositionResult,
  recordedAt = Date.now(),
): PositionRecord<PositionResult> {
  return { ...metadata(question, recordedAt), mode: 'position', result };
}

export interface DirectionMetrics {
  total: number;
  correct: number;
  incorrect: number;
  stay: number;
  tie: number;
  accuracy: number | null;
  stayRate: number | null;
  currentStreak: number;
  longestStreak: number;
  avgAnswerMs: number | null;
  avgStayAbsChangePct: number | null;
}

export interface DirectionSummary extends DirectionMetrics {
  bySymbol: Record<string, DirectionMetrics>;
  byFrame: Partial<Record<Frame, DirectionMetrics>>;
}

function sorted<T extends RecordMeta>(records: T[]): T[] {
  return records.sort((first, second) => first.recordedAt - second.recordedAt);
}

function ratio(total: number, count: number): number | null {
  if (!count) return null;
  const result = total / count;
  return Number.isFinite(result) ? result : null;
}

function directionMetrics(records: readonly DirectionRecord[]): DirectionMetrics {
  const outcomes = { correct: 0, incorrect: 0, stay: 0, tie: 0 };
  let currentStreak = 0;
  let longestStreak = 0;
  let totalAnswerMs = 0;
  let stayChanges = 0;
  let stayWithPrice = 0;
  for (const record of records) {
    const { outcome } = record.result;
    outcomes[outcome] += 1;
    totalAnswerMs += record.answerMs;
    if (outcome === 'stay' && record.result.changePct !== null) {
      stayChanges += Math.abs(record.result.changePct);
      stayWithPrice += 1;
    }
    currentStreak = outcome === 'correct' ? currentStreak + 1 : 0;
    longestStreak = Math.max(longestStreak, currentStreak);
  }
  const total = records.length;
  return {
    ...outcomes,
    total,
    currentStreak,
    longestStreak,
    avgAnswerMs: ratio(totalAnswerMs, total),
    avgStayAbsChangePct: ratio(stayChanges, stayWithPrice),
    accuracy: ratio(outcomes.correct, outcomes.correct + outcomes.incorrect),
    stayRate: ratio(outcomes.stay, total),
  };
}

function byDirection<Key extends string>(
  records: DirectionRecord[],
  key: (record: DirectionRecord) => Key,
): Partial<Record<Key, DirectionMetrics>> {
  const buckets = new Map<Key, DirectionRecord[]>();
  for (const record of records) {
    const label = key(record);
    const bucket = buckets.get(label);
    if (bucket) bucket.push(record);
    else buckets.set(label, [record]);
  }
  return Object.fromEntries(
    [...buckets].map(([label, bucket]) => [label, directionMetrics(bucket)]),
  ) as Partial<Record<Key, DirectionMetrics>>;
}

export function summarizeDirection(records: readonly TrainingRecord[]): DirectionSummary {
  const direction = sorted(
    records.filter((record): record is DirectionRecord => record.mode === 'direction'),
  );
  return {
    ...directionMetrics(direction),
    bySymbol: byDirection(direction, (record) => record.symbol) as Record<string, DirectionMetrics>,
    byFrame: byDirection(direction, (record) => record.frame),
  };
}

export interface PositionSummary {
  orders: number;
  total: number;
  completed: number;
  expired: number;
  uncertain: number;
  wins: number;
  losses: number;
  breakeven: number;
  winRate: number | null;
  avgProfit: number | null;
  avgLoss: number | null;
  cumulativePnl: number;
  cumulativeR: number;
  avgRR: number | null;
  profitFactor: number | null;
  expectancy: number | null;
  maxDrawdown: number;
  maxWinStreak: number;
  maxLossStreak: number;
  tp: number;
  sl: number;
  timeout: number;
  manual: number;
  ambiguous: number;
}

export function summarizePositions(records: readonly TrainingRecord[]): PositionSummary {
  const positions = sorted(
    records.filter((record): record is PositionRecord => record.mode === 'position'),
  );
  const outcomes = { tp: 0, sl: 0, timeout: 0, manual: 0, ambiguous: 0, expired: 0, uncertain: 0 };
  let fills = 0;
  let wins = 0;
  let losses = 0;
  let breakeven = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let cumulativePnl = 0;
  let cumulativeR = 0;
  let totalRR = 0;
  let equityPeak = 0;
  let maxDrawdown = 0;
  let winStreak = 0;
  let lossStreak = 0;
  let maxWinStreak = 0;
  let maxLossStreak = 0;
  for (const { result } of positions) {
    if (result.entryStatus === 'uncertain') {
      outcomes.uncertain += 1;
      continue;
    }
    outcomes[result.outcome] += 1;
    if (result.outcome === 'expired') continue;
    fills += 1;
    totalRR += result.rr;
    if (result.pnl === null || result.r === null) continue;
    const { pnl, r } = result;
    if (pnl > 0) {
      wins += 1;
      grossProfit += pnl;
    } else if (pnl < 0) {
      losses += 1;
      grossLoss += pnl;
    } else breakeven += 1;
    winStreak = pnl > 0 ? winStreak + 1 : 0;
    lossStreak = pnl < 0 ? lossStreak + 1 : 0;
    maxWinStreak = Math.max(maxWinStreak, winStreak);
    maxLossStreak = Math.max(maxLossStreak, lossStreak);
    cumulativePnl += pnl;
    cumulativeR += r;
    equityPeak = Math.max(equityPeak, cumulativePnl);
    maxDrawdown = Math.max(maxDrawdown, equityPeak - cumulativePnl);
  }
  const resolved = wins + losses + breakeven;
  return {
    ...outcomes,
    orders: positions.length,
    total: fills,
    completed: resolved,
    wins,
    losses,
    breakeven,
    winRate: ratio(wins, resolved),
    avgProfit: ratio(grossProfit, wins),
    avgLoss: ratio(grossLoss, losses),
    cumulativePnl,
    cumulativeR,
    avgRR: ratio(totalRR, fills),
    profitFactor: ratio(grossProfit, -grossLoss),
    expectancy: ratio(cumulativePnl, resolved),
    maxDrawdown,
    maxWinStreak,
    maxLossStreak,
  };
}

type UnknownRecord = Record<string, unknown>;
const isObject = (value: unknown): value is UnknownRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 256;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const bounded = (value: unknown): value is number => finite(value) && Math.abs(value) <= 1e100;
const positiveInteger = (value: unknown): value is number =>
  finite(value) && Number.isSafeInteger(value) && value > 0;
const nullable = (value: unknown): value is number | null => value === null || bounded(value);
const timestamp = (value: unknown): value is number => finite(value) && Number.isSafeInteger(value);

function parseDirection(value: unknown): DirectionResult | null {
  if (!isObject(value)) return null;
  const { choice, horizon, outcome, actual, entry, exit, delta, changePct, at, end } = value;
  if (
    (choice !== 'LONG' && choice !== 'SHORT' && choice !== 'STAY') ||
    !positiveInteger(horizon) ||
    !bounded(entry) ||
    !bounded(exit) ||
    !bounded(delta) ||
    !nullable(changePct) ||
    !timestamp(at) ||
    !timestamp(end) ||
    end <= at
  )
    return null;
  const move = exit - entry;
  const observed = move > 0 ? 'up' : move < 0 ? 'down' : 'flat';
  const correct = (choice === 'LONG' && observed === 'up') || (choice === 'SHORT' && observed === 'down');
  const scored =
    choice === 'STAY' ? 'stay' : observed === 'flat' ? 'tie' : correct ? 'correct' : 'incorrect';
  const pctMatches = entry === 0
    ? changePct === null
    : changePct === 100 * (delta / Math.abs(entry)) || changePct === (100 * delta) / Math.abs(entry);
  if (
    delta !== move ||
    actual !== observed ||
    outcome !== scored ||
    !pctMatches
  )
    return null;
  return { choice, horizon, outcome: scored, actual: observed, entry, exit, delta, changePct, at, end };
}

const pendingFields = [
  'orderKind', 'referencePrice', 'tp', 'sl', 'entryStatus', 'fillPrice', 'fillAt', 'actualRisk',
] as const;

function parseManagement(
  value: UnknownRecord,
  order: { tp: number; sl: number; at: number; entry: number; fillAt: number | null; end: number; side: PositionResult['side'] },
): Pick<PositionResult, ManagementField> | undefined | null {
  if (!managementFields.some((field) => Object.hasOwn(value, field))) return undefined;
  const { initialTp, initialSl, finalTp, finalSl, amendments } = value;
  if (initialTp !== order.tp || initialSl !== order.sl || !Array.isArray(amendments)) return null;
  const sanitized: PositionAmendment[] = [];
  let previous = order.at;
  let activeTp = order.tp;
  let activeSl = order.sl;
  for (const amendment of amendments) {
    if (!isObject(amendment)) return null;
    const { at, tp, sl } = amendment;
    if (
      !timestamp(at) || at < previous || at > order.end || (at - order.at) % 60 !== 0 ||
      !bounded(tp) || !bounded(sl) || (order.side === 'LONG' ? tp <= sl : tp >= sl)
    ) return null;
    if ((order.fillAt === null || at < order.fillAt) &&
      (order.side === 'LONG' ? !(tp > order.entry && order.entry > sl) : !(tp < order.entry && order.entry < sl))
    ) return null;
    previous = at;
    activeTp = tp;
    activeSl = sl;
    sanitized.push({ at, tp, sl });
  }
  if (finalTp !== activeTp || finalSl !== activeSl) return null;
  return { initialTp, initialSl, finalTp, finalSl, amendments: sanitized };
}

function parsePosition(value: unknown): ArchivedPositionResult | null {
  if (!isObject(value)) return null;
  const { side, entry, exit, outcome, reason, at, end, pnl, r, rr, maxBars } = value;
  if (
    (side !== 'LONG' && side !== 'SHORT') ||
    !bounded(entry) ||
    !nullable(exit) ||
    !timestamp(at) ||
    !timestamp(end) ||
    end < at ||
    !nullable(pnl) ||
    !nullable(r) ||
    !bounded(rr) ||
    rr <= 0 ||
    !positiveInteger(maxBars)
  ) return null;

  const core = { side, entry, exit, at, end, pnl, r, rr, maxBars } satisfies PositionCore;
  const unresolved = exit === null && pnl === null && r === null;
  const resolved =
    exit !== null && pnl !== null && r !== null && end > at && Math.sign(pnl) === Math.sign(r);
  const validExit =
    (outcome === 'tp' && reason === 'target') ||
    (outcome === 'sl' && (reason === 'stop' || reason === 'mixed')) ||
    (outcome === 'timeout' && reason === 'timeout');
  const legacyAmbiguity = outcome === 'ambiguous' &&
    (reason === 'mixed' || reason === 'gap' || reason === 'missing');

  if (![...pendingFields, ...managementFields].some((field) => Object.hasOwn(value, field))) {
    if ((unresolved && legacyAmbiguity) || (resolved && validExit)) return { ...core, outcome, reason };
    return null;
  }

  const { orderKind, referencePrice, tp, sl, entryStatus, fillPrice, fillAt, actualRisk } = value;
  if (
    (orderKind !== 'limit' && orderKind !== 'stop' && orderKind !== 'market') ||
    !bounded(referencePrice) || !bounded(tp) || !bounded(sl) ||
    !nullable(fillPrice) || !nullable(actualRisk) ||
    (fillAt !== null && (!timestamp(fillAt) || fillAt <= at || fillAt > end)) ||
    (actualRisk !== null && actualRisk <= 0)
  ) return null;
  const long = side === 'LONG';
  const risesToEntry = long === (orderKind === 'stop');
  if (
    inferOrderKind(side, entry, referencePrice) !== orderKind ||
    (long ? !(tp > entry && entry > sl) : !(tp < entry && entry < sl))
  ) return null;

  const order = { ...core, orderKind, referencePrice, tp, sl, fillPrice, fillAt, actualRisk } as const;
  const management = parseManagement(value, order);
  if (management === null || (orderKind === 'market' && management === undefined)) return null;
  if (management && rr !== Math.abs(tp - entry) / Math.abs(entry - sl)) return null;
  function archive(
    entryStatus: PositionResult['entryStatus'],
    outcome: PositionResult['outcome'],
    reason: PositionResult['reason'],
  ): ArchivedPositionResult | null {
    if (management) return { ...order, ...management, entryStatus, outcome, reason };
    if (order.orderKind === 'market' || outcome === 'manual' || reason === 'manual') return null;
    return { ...order, orderKind: order.orderKind, entryStatus, outcome, reason };
  }
  const noFill = fillPrice === null && fillAt === null && actualRisk === null;
  if (entryStatus === 'unfilled') {
    return orderKind !== 'market' && unresolved && noFill && end > at && outcome === 'expired' && reason === 'expired'
      ? archive(entryStatus, outcome, reason) : null;
  }
  if (entryStatus === 'uncertain') {
    return unresolved && noFill && outcome === 'ambiguous' && (reason === 'gap' || reason === 'missing')
      ? archive(entryStatus, outcome, reason) : null;
  }
  if (
    entryStatus !== 'filled' || fillPrice === null || fillAt === null ||
    (management !== undefined && (fillAt - at) % 60 !== 0) ||
    (orderKind === 'market' ? fillAt !== at + 60 : (risesToEntry ? fillPrice < entry : fillPrice > entry))
  ) return null;

  const originalRiskPnl = exit !== null && pnl !== null && r !== null && actualRisk !== null &&
    Math.sign(pnl) === Math.sign(r) && r === pnl / actualRisk;
  const manualExit = outcome === 'manual' && reason === 'manual' && management !== undefined &&
    (end - at) % 60 === 0 && exit !== null &&
    (long ? management.finalSl < exit && exit < management.finalTp
      : management.finalTp < exit && exit < management.finalSl);
  if (originalRiskPnl && resolved && (validExit || manualExit)) {
    return archive(entryStatus, outcome, reason);
  }
  const filledAmbiguity = outcome === 'ambiguous' &&
    (legacyAmbiguity || reason === 'entry-gap' || reason === 'entry-mixed');
  if (unresolved && filledAmbiguity && (actualRisk !== null || reason === 'entry-gap')) {
    return archive(entryStatus, outcome, reason);
  }
  return null;
}

export function parseRecord(value: unknown): TrainingRecord | null {
  if (!isObject(value)) return null;
  const { id, questionId, symbol, frame, recordedAt, mode, result } = value;
  if (
    !isText(id) ||
    !isText(questionId) ||
    !isText(symbol) ||
    !/^[A-Z0-9_-]+$/i.test(symbol) ||
    !isText(frame) ||
    !FRAMES.includes(frame as Frame) ||
    !positiveInteger(recordedAt)
  )
    return null;
  const meta: RecordMeta = { id, questionId, symbol, frame: frame as Frame, recordedAt };
  if (mode === 'direction' && finite(value.answerMs) && value.answerMs >= 0 && value.answerMs < 1e15) {
    const parsed = parseDirection(result);
    if (parsed) return { ...meta, mode, result: parsed, answerMs: value.answerMs };
  }
  if (mode === 'position') {
    const parsed = parsePosition(result);
    if (parsed) return { ...meta, mode, result: parsed };
  }
  return null;
}

export function exportRecords(records: readonly TrainingRecord[]): string {
  return JSON.stringify({ version: 1, records }, null, 2);
}

export function importRecords(text: string): TrainingRecord[] {
  if (text.length > 16_000_000) throw new RangeError('history-size');
  const document: unknown = JSON.parse(text);
  if (
    !isObject(document) ||
    document.version !== 1 ||
    !Array.isArray(document.records) ||
    document.records.length > 100_000
  )
    throw new RangeError('history-schema');
  const records = document.records.map((entry) => {
    const record = parseRecord(entry);
    if (!record) throw new RangeError('history-record');
    return record;
  });
  return mergeRecords([], records);
}

export function mergeRecords(
  existing: readonly TrainingRecord[],
  incoming: readonly TrainingRecord[],
): TrainingRecord[] {
  const byId = new Map<string, TrainingRecord>();
  for (const record of [...existing, ...incoming]) if (!byId.has(record.id)) byId.set(record.id, record);
  return sorted([...byId.values()]);
}
