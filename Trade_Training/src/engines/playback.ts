import type { Question } from '../data/schema';

export type Playback = 'paused' | 'normal' | 'fast';

/** A position result certifies contiguous observed M1 data up to its replay endpoint. */
export function nextReplayCutoff(
  question: Question, cutoff: number, end: number, fast: boolean, fillAt?: number | null,
): number {
  if (end <= cutoff) return cutoff;
  const nextBase = question.future.find((bar) => bar.end > cutoff);
  let next = Math.min(end, nextBase?.end ?? end);
  if (!fast || fillAt === undefined) return next;

  const first = question.future[0];
  if (first && first.t === question.at && cutoff >= first.t && cutoff < first.end) {
    const minute = first.t + (Math.floor((cutoff - first.t) / 60) + 1) * 60;
    if (minute <= first.t + 3 * 60) next = Math.min(next, minute);
  }
  if (fillAt !== null && fillAt > cutoff) next = Math.min(next, fillAt);
  return next;
}

export function replayDelayMs(playback: Exclude<Playback, 'paused'>, speed: number, atEnd: boolean): number {
  if (atEnd) return 650;
  const factor = Number.isFinite(speed) && speed > 0 ? speed : 1;
  const normal = Math.max(45, 450 / factor);
  return playback === 'fast' ? Math.min(normal, Math.max(90, 300 / factor)) : normal;
}
