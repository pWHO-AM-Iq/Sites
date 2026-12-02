import { create } from 'zustand';
import type { Frame, Instrument, Question, SampleRequest } from '../data/schema';
import { getProvider } from '../data/providers';
import { DEFAULT_SET_LENGTHS, setLength } from '../app/setPolicy';
import { trackSetEvent } from '../app/setMetrics';
import { loadTrainingAccess, localAccess, resolvePositionBars, validatePositionBars, type TrainingAccess } from '../app/subscription';
import {
  inferOrderKind,
  orderQuotePrecision,
  gradeDirection,
  initPosition,
  makeDirectionRecord,
  makePositionRecord,
  indicatorWarmup,
  validatePosition,
  validatePositionExits,
  type DirectionRecord,
  type PositionRecord,
  type PositionResult,
  type PositionSettings,
  type TrainingRecord,
} from '../engines';
import { useProfile } from './profile';
import { PositionReplay } from './positionReplay';

export type Mode = 'direction' | 'position';
export type Choice = 'LONG' | 'SHORT' | 'STAY';
type Phase = 'loading' | 'decision' | 'grading' | 'replay' | 'result' | 'set-summary' | 'error';

interface Session {
  access: TrainingAccess;
  instruments: Instrument[];
  question: Question | null;
  mode: Mode;
  phase: Phase;
  cutoff: number;
  playing: boolean;
  index: number;
  setId: string;
  setLength: number;
  quotePrecision: number;
  history: TrainingRecord[];
  pending: DirectionRecord | PositionRecord<PositionResult> | null;
  position: PositionSettings | null;
  started: number;
  error: string;
  notice: string;
  chosen: Choice | null;
  width: number;
  initialize(): Promise<void>;
  load(reset?: boolean): Promise<void>;
  setMode(mode: Mode): void;
  setSide(side: 'LONG' | 'SHORT'): void;
  setPosition(edit: Partial<Omit<PositionSettings, 'side' | 'orderKind'>>): void;
  setWidth(width: number): void;
  answer(choice: Choice): void;
  confirmPosition(): Promise<void>;
  beginExitEdit(): void;
  amendExits(edit: {tp?: number; sl?: number}): boolean;
  closePosition(): Promise<void>;
  showSetSummary(): void;
  setPlaying(value: boolean): void;
  advance(instant?: boolean): void;
  clearNotice(): void;
}

const provider = getProvider();
let active: AbortController | undefined;
let nextItem: { key: string; request: Promise<Question | null>; abort: AbortController } | undefined;
let seen: string[] = [];
let initialized: Promise<void> | undefined;
let replay: PositionReplay | undefined;
let pendingAction: symbol | undefined;
let lastValidEntry: number | undefined;

function quoted(value: number, decimals: number) {
  return Number(value.toFixed(decimals));
}

function moveClock(store: Session, pending: NonNullable<Session['pending']>, instant: boolean) {
  const end = pending.result.end;
  const question = store.question!;
  const tick = instant ? end : Math.min(question.future.find(bar => bar.end > store.cutoff)?.end ?? end, end);
  if (tick < end) {
    useSession.setState({ cutoff: tick, pending, notice: '' });
    return;
  }
  useSession.setState({ phase: 'result', cutoff: end, playing: false, pending, history: [...store.history, pending], notice: '' });
  useProfile.getState().recordResult(pending, question.source);
  if (store.index === store.setLength) trackSetEvent(store.setId, store.mode, 'completed');
}

async function regradeAndMove(store: Session, instant: boolean, manual = false) {
  const order = replay;
  const record = store.pending;
  if (!order || record?.mode !== 'position') return;
  const action = Symbol();
  pendingAction = action;
  const current = () => pendingAction === action && replay === order && useSession.getState().phase === 'replay';
  try {
    const result = await order.evaluate(manual ? store.cutoff : undefined);
    if (!current()) return;
    order.dirty = false;
    moveClock(useSession.getState(), { ...record, result }, instant);
  } catch (error) {
    if (current()) useSession.setState({ playing: false, notice: errorCode(error) });
  } finally {
    if (pendingAction === action) pendingAction = undefined;
  }
}

export function questionHorizon(mode: Mode, access: TrainingAccess, directionBars: number): number {
  return mode === 'position' ? resolvePositionBars(access) : directionBars;
}

function sampleRequest(mode: Mode, access: TrainingAccess): SampleRequest {
  const { settings, indicators } = useProfile.getState();
  const start = settings.sampleStart ? Date.parse(settings.sampleStart + 'T00:00:00Z') / 1000 : undefined;
  const end = settings.sampleEnd ? Date.parse(settings.sampleEnd + 'T00:00:00Z') / 1000 + 86400 : undefined;
  const warmup = Math.max(settings.warmup, ...indicators.filter((i) => i.enabled).map(indicatorWarmup));
  return {
    symbol: settings.randomSymbol ? '*' : settings.symbol,
    base: settings.baseFrame,
    history: settings.history,
    warmup,
    purpose: mode,
    horizon: questionHorizon(mode, access, settings.prediction),
    start,
    end,
  };
}

function errorCode(err: unknown) {
  if (err && typeof err === 'object' && 'code' in err) return String(err.code);
  return err instanceof Error ? err.message : 'request_failed';
}

function prefetch(request: SampleRequest) {
  nextItem?.abort.abort();
  const abort = new AbortController();
  nextItem = {
    key: JSON.stringify(request),
    abort,
    request: provider.random({ ...request, exclude: seen.slice(-150) }, abort.signal).catch(() => null),
  };
}

export const useSession = create<Session>((set, get) => ({
  access: localAccess,
  instruments: [],
  question: null,
  mode: 'direction',
  phase: 'loading',
  cutoff: 0,
  playing: false,
  index: 0,
  setId: '',
  setLength: DEFAULT_SET_LENGTHS.directionSetLength,
  quotePrecision: 5,
  history: [],
  pending: null,
  position: null,
  started: 0,
  error: '',
  notice: '',
  chosen: null,
  width: 24,
  initialize() {
    return (initialized ??= (async () => {
      await useProfile.getState().hydrate();
      await get().load(true);
    })());
  },
  async load(reset = false) {
    const current = get();
    if (!reset && (current.phase === 'set-summary' || (current.phase === 'result' && current.index >= current.setLength))) {
      current.showSetSummary();
      return;
    }
    active?.abort();
    replay = undefined;
    pendingAction = undefined;
    lastValidEntry = undefined;
    const controller = new AbortController();
    active = controller;
    if (reset) seen = [];
    set({
      phase: 'loading',
      question: null,
      playing: false,
      pending: null,
      cutoff: 0,
      chosen: null,
      error: '',
      notice: '',
      position: null,
      ...(reset || !current.setId ? {
        index: 0, history: [], setId: crypto.randomUUID(), setLength: setLength(useProfile.getState().settings, current.mode),
      } : {}),
    });
    const existing = nextItem;
    nextItem = undefined;
    if (reset) existing?.abort.abort();
    try {
      const access = current.mode === 'position' || reset
        ? await loadTrainingAccess(controller.signal)
        : current.access;
      if (controller.signal.aborted) {
        existing?.abort.abort();
        return;
      }
      set({ access });
      const request = sampleRequest(current.mode, access);
      const reusable = existing && !reset && existing.key === JSON.stringify(request);
      if (!reusable) existing?.abort.abort();
      if (!current.instruments.length) {
        const instruments = await provider.instruments(controller.signal);
        if (controller.signal.aborted) return;
        set({ instruments });
      }
      let question = reusable ? await existing.request : null;
      if (controller.signal.aborted) return;
      if (!question || seen.includes(question.id)) {
        question = await provider.random({ ...request, exclude: seen.slice(-150) }, controller.signal);
      }
      if (controller.signal.aborted) return;
      if (question.future.length !== request.horizon) throw new Error('no_eligible_window');
      seen.push(question.id);
      if (seen.length > 180) seen = seen.slice(-150);
      const instrument = get().instruments.find(item => item.symbol === question.symbol);
      const quotePrecision = orderQuotePrecision(question, instrument?.precision);
      const position = {
        ...initPosition(question, 'LONG', 'limit', quotePrecision),
        mixedHit: useProfile.getState().settings.ambiguity,
      };
      lastValidEntry = position.entry;
      set({
        question,
        position,
        quotePrecision,
        phase: 'decision',
        cutoff: question.at,
        started: performance.now(),
        index: reset ? 1 : current.history.length + 1,
        width: 24,
      });
      useProfile.getState().rememberSymbol(question.symbol);
      if (get().index === 1) trackSetEvent(get().setId, current.mode, 'started');
      if (get().index < get().setLength) prefetch(request);
    } catch (err) {
      existing?.abort.abort();
      if (!controller.signal.aborted) set({ phase: 'error', error: errorCode(err) });
    }
  },
  setMode(mode) {
    if (get().mode !== mode) {
      set({ mode });
      void get().load(true);
    }
  },
  setSide(side) {
    const { question, mode, phase, position, quotePrecision } = get();
    if (!question || !position || mode !== 'position' || phase !== 'decision' || position.side === side) return;
    const { tp, sl } = position;
    const entry = Number.isFinite(position.entry) ? position.entry : lastValidEntry;
    if (entry === undefined) return;
    const orderKind = inferOrderKind(side, entry, question.anchor.c);
    set({
      position: { ...position, side, orderKind, tp: quoted(entry + (entry - tp), quotePrecision),
        sl: quoted(entry + (entry - sl), quotePrecision) },
      notice: '',
    });
  },
  setPosition(edit) {
    const { mode, phase, position, access, question, quotePrecision } = get();
    if (mode !== 'position' || phase !== 'decision' || !position || !question) return;
    const draft = { ...position, ...edit };
    const quote = (price: number) => quoted(price, quotePrecision);
    if (edit.entry !== undefined && Number.isFinite(edit.entry)) {
      const reference = question.anchor.c;
      draft.entry = quote(edit.entry) === quote(reference) ? reference : quote(edit.entry);
      const delta = draft.entry - (lastValidEntry ?? draft.entry);
      if (edit.tp === undefined) draft.tp = quote(position.tp + delta);
      if (edit.sl === undefined) draft.sl = quote(position.sl + delta);
      lastValidEntry = draft.entry;
    }
    if (edit.tp !== undefined) draft.tp = quote(edit.tp);
    if (edit.sl !== undefined) draft.sl = quote(edit.sl);
    if (Number.isFinite(draft.entry)) draft.orderKind = inferOrderKind(draft.side, draft.entry, question.anchor.c);
    if (access.subscription === 'free') draft.maxBars = access.position.freeBars;
    set({ position: draft, notice: '' });
  },
  setWidth(width) {
    if (get().phase === 'decision') set({ width });
  },
  answer(choice) {
    const { phase, question, mode, started } = get();
    if (phase !== 'decision' || mode !== 'direction' || !question) return;
    const result = gradeDirection(question, choice, question.future.length);
    set({
      chosen: choice,
      phase: 'replay',
      playing: true,
      pending: makeDirectionRecord(question, result, performance.now() - started),
    });
  },
  async confirmPosition() {
    const { mode, phase, position, question, access } = get();
    if (mode !== 'position' || phase !== 'decision' || !position || !question) return;
    const invalid = validatePosition(position, question.anchor.c);
    if (invalid) {
      set({ notice: invalid });
      return;
    }
    const signal = active?.signal;
    const currentOrder = () => !signal?.aborted && get().question === question && get().phase === 'grading';
    set({ phase: 'grading', notice: '' });
    try {
      validatePositionBars(access, position.maxBars);
      let evaluating = question;
      if (position.maxBars > question.future.length) {
        // Pin the existing decision while the sampler checks coverage, quality and operator policy.
        const extended = await provider.random({
          symbol: question.symbol, base: question.base, purpose: 'position',
          start: question.at, end: question.at + 1, history: 1, warmup: 0, horizon: position.maxBars,
        }, signal);
        if (!currentOrder()) return;
        if (
          extended.id !== question.id || extended.at !== question.at || extended.version !== question.version ||
          extended.anchor.c !== question.anchor.c || extended.future.length !== position.maxBars
        ) {
          set({ phase: 'decision', notice: 'no_eligible_window' });
          return;
        }
        evaluating = { ...question, future: extended.future };
      }
      const order = new PositionReplay(provider, evaluating, position, signal);
      const result = await order.evaluate();
      if (!currentOrder()) return;
      replay = order;
      set({
        question: evaluating,
        phase: 'replay',
        chosen: position.side,
        playing: false,
        pending: makePositionRecord(evaluating, result),
      });
    } catch (err) {
      if (currentOrder()) set({ phase: 'decision', notice: errorCode(err) });
    }
  },
  beginExitEdit() {
    if (get().phase !== 'replay' || !replay) return;
    pendingAction = undefined;
    set({ playing: false });
  },
  amendExits(edit) {
    const state = get();
    const order = replay;
    const { position, cutoff, quotePrecision } = state;
    if (state.phase !== 'replay' || !order || !position) return false;
    state.beginExitEdit();
    const tp = quoted(edit.tp ?? position.tp, quotePrecision);
    const sl = quoted(edit.sl ?? position.sl, quotePrecision);
    const basis = revealedPositionFill(state) ? order.closeAt(cutoff) : position.entry;
    const invalid = validatePositionExits(position.side, tp, sl, basis ?? NaN);
    if (invalid) {
      set({ notice: invalid });
      return false;
    }
    if (tp !== position.tp || sl !== position.sl) order.amend(cutoff, tp, sl);
    set({ position: { ...position, tp, sl }, notice: '' });
    return true;
  },
  async closePosition() {
    const state = get();
    if (state.phase !== 'replay' || !revealedPositionFill(state)) return;
    set({ playing: false });
    await regradeAndMove(state, true, true);
  },
  showSetSummary() {
    const state = get();
    if (state.phase === 'result' && state.history.length === state.setLength) set({ phase: 'set-summary' });
  },
  setPlaying(playing) {
    if (get().phase !== 'replay') return;
    if (!playing) pendingAction = undefined;
    set({ playing });
  },
  advance(instant = false) {
    const state = get();
    if (state.phase !== 'replay' || !state.question || !state.pending || pendingAction) return;
    if (replay?.dirty) void regradeAndMove(state, instant);
    else moveClock(state, state.pending, instant);
  },
  clearNotice() {
    set({ notice: '' });
  },
}));

export function revealedPositionFill(session: Session): { at: number; price: number } | null {
  const { pending, phase, cutoff } = session;
  if ((phase !== 'replay' && phase !== 'result' && phase !== 'set-summary') || pending?.mode !== 'position') return null;
  const { fillAt, fillPrice } = pending.result;
  return fillAt !== null && fillPrice !== null && fillAt <= cutoff ? { at: fillAt, price: fillPrice } : null;
}

export function elapsedPositionBars({ question, position, cutoff, mode }: Session): number {
  if (mode !== 'position' || !question || !position) return 0;
  let elapsed = 0;
  for (const bar of question.future) {
    if (bar.end > cutoff || elapsed >= position.maxBars) break;
    elapsed++;
  }
  return elapsed;
}

export function frameEligible(instrument: Instrument | undefined, frame: Frame, required: number) {
  return (instrument?.frames[frame]?.rows ?? 0) >= required;
}
