import { create } from 'zustand';
import type { Frame, Instrument, Question, SampleRequest } from '../data/schema';
import { getProvider, minutePages } from '../data/providers';
import {
  evaluatePositionPages,
  gradeDirection,
  initPosition,
  makeDirectionRecord,
  makePositionRecord,
  indicatorWarmup,
  validatePosition,
  type PositionSettings,
  type TrainingRecord,
} from '../engines';
import { useProfile } from './profile';

export type Mode = 'direction' | 'position';
export type Choice = 'LONG' | 'SHORT' | 'STAY';
type Phase = 'loading' | 'decision' | 'grading' | 'replay' | 'result' | 'error';

interface Session {
  instruments: Instrument[];
  question: Question | null;
  mode: Mode;
  phase: Phase;
  cutoff: number;
  playing: boolean;
  index: number;
  history: TrainingRecord[];
  pending: TrainingRecord | null;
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

function sampleRequest(): SampleRequest {
  const { settings, indicators } = useProfile.getState();
  const start = settings.sampleStart ? Date.parse(settings.sampleStart + 'T00:00:00Z') / 1000 : undefined;
  const end = settings.sampleEnd ? Date.parse(settings.sampleEnd + 'T00:00:00Z') / 1000 + 86400 : undefined;
  const warmup = Math.max(settings.warmup, ...indicators.filter((i) => i.enabled).map(indicatorWarmup));
  return {
    symbol: settings.randomSymbol ? '*' : settings.symbol,
    base: settings.baseFrame,
    history: settings.history,
    warmup,
    horizon: settings.prediction,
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
    const request = sampleRequest();
    const existing = nextItem;
    nextItem = undefined;
    const reusable = existing && !reset && existing.key === JSON.stringify(request);
    if (!reusable) existing?.abort.abort();
    try {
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
      seen.push(question.id);
      if (seen.length > 180) seen = seen.slice(-150);
      const position = {
        ...initPosition(question, 'LONG'),
        maxBars: request.horizon,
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
    const { question, phase, position } = get();
    if (!question || !position || phase !== 'decision' || position.side === side) return;
    set({
      position: {
        ...position,
        side,
        tp: position.entry + (position.entry - position.tp),
        sl: position.entry + (position.entry - position.sl),
      },
    });
  },
  setPosition(edit) {
    const { phase, position } = get();
    if (phase === 'decision' && position) set({ position: { ...position, ...edit }, notice: '' });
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
    const { mode, phase, position, question } = get();
    if (mode !== 'position' || phase !== 'decision' || !position || !question) return;
    const invalid = validatePosition(position);
    if (invalid) {
      set({ notice: invalid });
      return;
    }
    set({ phase: 'grading', notice: '' });
    try {
      let evaluating = question;
      if (position.maxBars > question.future.length) {
        const future = await provider.future(
          question,
          question.base,
          question.at,
          position.maxBars,
          active?.signal,
        );
        if (get().question?.id !== question.id || get().phase !== 'grading') return;
        if (future.length < position.maxBars) {
          set({ phase: 'decision', notice: 'no_eligible_window' });
          return;
        }
        evaluating = { ...question, future };
      }
      const last = evaluating.future[position.maxBars - 1];
      const result = await evaluatePositionPages(
        evaluating,
        position,
        minutePages(provider, evaluating, last.end, active?.signal),
      );
      if (get().question?.id !== question.id || get().phase !== 'grading') return;
      set({
        question: evaluating,
        phase: 'replay',
        chosen: position.side,
        playing: true,
        pending: makePositionRecord(evaluating, result),
      });
    } catch (err) {
      if (get().question?.id === question.id && get().phase === 'grading') {
        set({ phase: 'decision', notice: errorCode(err) });
      }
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

export function frameEligible(instrument: Instrument | undefined, frame: Frame, required: number) {
  return (instrument?.frames[frame]?.rows ?? 0) >= required;
}
