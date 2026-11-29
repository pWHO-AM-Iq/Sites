import type { Bar, Question } from '../data/schema';
import { seriousFlags } from '../data/quality';

export function baseHorizonEnd(question: Question, horizon: number): number {
  if (!Number.isSafeInteger(horizon) || horizon < 1 || horizon > question.future.length)
    throw new RangeError('future-horizon');
  let end = question.at;
  if (!Number.isSafeInteger(end) || question.anchor.end !== end || question.anchor.partial)
    throw new RangeError('unclosed-anchor');
  for (let index = 0; index < horizon; index += 1) {
    const bar = question.future[index];
    if (
      bar.partial ||
      !Number.isSafeInteger(bar.end) ||
      !Number.isSafeInteger(bar.t) ||
      bar.t < end ||
      bar.end <= bar.t
    )
      throw new RangeError('invalid-future-bars');
    end = bar.end;
  }
  return end;
}

/** The partial must be independently reconstructed for this cutoff from closed M1 bars. */
export function visibleBars(closed: readonly Bar[], cutoff: number, partial?: Bar | null): Bar[] {
  const visible = closed.filter((bar) => bar.end <= cutoff && !bar.partial);
  if (
    partial?.partial &&
    partial.t < cutoff &&
    partial.end === cutoff &&
    (visible.length === 0 || visible[visible.length - 1].end <= partial.t)
  ) {
    visible.push(partial);
  }
  return visible;
}

export function replayCutoffs(question: Question, through: number): number[] {
  const cutoffs: number[] = [];
  let last = question.at;
  for (const bar of question.future) {
    if (bar.end > through) break;
    if (bar.partial || bar.t < last || bar.end <= bar.t) throw new RangeError('invalid-future-bars');
    cutoffs.push(bar.end);
    last = bar.end;
  }
  // Position fills can end inside an unfinished base bar.
  if (through > last && question.future.some((bar) => bar.t <= through && through < bar.end))
    cutoffs.push(through);
  return cutoffs;
}

export function rebuildPartial(
  minutes: readonly Bar[],
  bucketStart: number,
  bucketEnd: number,
  cutoff: number,
): Bar | null {
  if (!(bucketStart < cutoff && cutoff < bucketEnd)) return null;
  const usableThrough = bucketStart + Math.floor((cutoff - bucketStart) / 60) * 60;
  if (usableThrough <= bucketStart) return null;
  let cursor = bucketStart;
  let aggregate: Bar | null = null;
  for (const bar of minutes) {
    if (bar.t < bucketStart) continue;
    if (bar.t >= usableThrough) break;
    if (
      bar.partial ||
      bar.t !== cursor ||
      bar.end !== bar.t + 60 ||
      bar.end > usableThrough ||
      Boolean((bar.flags ?? 0) & seriousFlags)
    )
      return null;
    cursor = bar.end;
    if (aggregate === null) {
      aggregate = { ...bar, t: bucketStart, end: cutoff, count: bar.count ?? 1, partial: true };
    } else {
      aggregate.h = Math.max(aggregate.h, bar.h);
      aggregate.l = Math.min(aggregate.l, bar.l);
      aggregate.c = bar.c;
      aggregate.flags = (aggregate.flags ?? 0) | (bar.flags ?? 0);
      aggregate.count = (aggregate.count ?? 0) + (bar.count ?? 1);
    }
  }
  return cursor === usableThrough ? aggregate : null;
}
