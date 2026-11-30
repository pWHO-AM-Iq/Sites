import { create } from 'zustand';
import type { Frame, Instrument, Question, SampleRequest } from '../data/schema';
import { getProvider, minutePages } from '../data/providers';
import { loadTrainingAccess, localAccess, resolvePositionBars, validatePositionBars, type TrainingAccess } from '../app/subscription';
import {
  evaluatePositionPages,
  gradeDirection,
  initPosition,
  makeDirectionRecord,
  makePositionRecord,
  indicatorWarmup,
  validatePosition,
  type DirectionRecord,
  type OrderKind,
  type PositionRecord,
  type PositionResult,
  type PositionSettings,
  type TrainingRecord,
} from '../engines';
import { useProfile } from './profile';

export type Mode = 'direction' | 'position';
export type Choice = 'LONG' | 'SHORT' | 'STAY';
type Phase = 'loading' | 'decision' | 'grading' | 'replay' | 'result' | 'error';

interface Session {
  access: TrainingAccess;
  instruments: Instrument[];
  question: Question | null;
  mode: Mode;
  phase: Phase;
  cutoff: number;
  playing: boolean;
  index: number;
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
  setOrderKind(kind: OrderKind): void;
  setPosition(edit: Partial<PositionSettings>): void;
  setWidth(width: number): void;
  answer(choice: Choice): void;
  confirmPosition(): Promise<void>;
  setPlaying(value: boolean): void;
  advance(instant?: boolean): void;
  clearNotice(): void;
}

const provider = getProvider();
let active: AbortController | undefined;
let nextItem: { key: string; request: Promise<Question | null>; abort: AbortController } | undefined;
let seen: string[] = [];
let initialized: Promise<void> | undefined;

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
    active?.abort();
    const controller = new AbortController();
    active = controller;
    if (reset) seen = [];
    const current = get();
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
      ...(reset ? { index: 0, history: [] } : {}),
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
      const position = {
        ...initPosition(question, 'LONG'),
        mixedHit: useProfile.getState().settings.ambiguity,
      };
      set({
        question,
        position,
        phase: 'decision',
        cutoff: question.at,
        started: performance.now(),
        index: reset ? 1 : current.index + 1,
        width: 24,
      });
      useProfile.getState().rememberSymbol(question.symbol);
      if (get().index < useProfile.getState().settings.questionCount) prefetch(request);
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
    const { question, mode, phase, position } = get();
    if (!question || !position || mode !== 'position' || phase !== 'decision' || position.side === side) return;
    const { entry, tp, sl } = initPosition(question, side, position.orderKind);
    set({ position: { ...position, side, entry, tp, sl }, notice: '' });
  },
  setOrderKind(orderKind) {
    const { question, mode, phase, position } = get();
    if (!question || !position || mode !== 'position' || phase !== 'decision' || position.orderKind === orderKind) return;
    const { entry, tp, sl } = initPosition(question, position.side, orderKind);
    set({ position: { ...position, orderKind, entry, tp, sl }, notice: '' });
  },
  setPosition(edit) {
    const { mode, phase, position, access } = get();
    if (mode !== 'position' || phase !== 'decision' || !position) return;
    const draft = { ...position, ...edit };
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
      const last = evaluating.future[position.maxBars - 1];
      const result = await evaluatePositionPages(
        evaluating,
        position,
        minutePages(provider, evaluating, last.end, signal),
      );
      if (!currentOrder()) return;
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
  setPlaying(playing) {
    if (get().phase === 'replay') set({ playing });
  },
  advance(instant = false) {
    const { phase, question, pending, cutoff, history } = get();
    if (phase !== 'replay' || !question || !pending) return;
    const end = pending.result.end;
    const tick = instant ? end : Math.min(question.future.find((b) => b.end > cutoff)?.end ?? end, end);
    if (tick >= end) {
      set({ phase: 'result', cutoff: end, playing: false, history: [...history, pending] });
      useProfile.getState().recordResult(pending, question.source);
    } else set({ cutoff: tick });
  },
  clearNotice() {
    set({ notice: '' });
  },
}));

export function revealedPositionFill(session: Session): { at: number; price: number } | null {
  const { pending, phase, cutoff } = session;
  if ((phase !== 'replay' && phase !== 'result') || pending?.mode !== 'position') return null;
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
