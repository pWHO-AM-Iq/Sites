import type { Question } from '../data/schema';
import { baseHorizonEnd } from './replay';

export type Side = 'LONG' | 'SHORT';
export type DirectionChoice = Side | 'STAY';
export type DirectionOutcome = 'correct' | 'incorrect' | 'stay' | 'tie';

export interface DirectionResult {
  readonly choice: DirectionChoice;
  readonly horizon: number;
  readonly outcome: DirectionOutcome;
  readonly actual: 'up' | 'down' | 'flat';
  readonly entry: number;
  readonly exit: number;
  readonly delta: number;
  readonly changePct: number | null;
  readonly at: number;
  readonly end: number;
}

export function gradeDirection(
  question: Question,
  choice: DirectionChoice,
  horizon: number,
): DirectionResult {
  if (choice !== 'LONG' && choice !== 'SHORT' && choice !== 'STAY') {
    throw new RangeError('direction-choice');
  }
  const end = baseHorizonEnd(question, horizon);
  const entry = question.anchor.c;
  const exit = question.future[horizon - 1].c;
  if (!Number.isFinite(entry) || !Number.isFinite(exit)) throw new RangeError('invalid-price');
  const delta = exit - entry;
  const changePct = entry === 0 ? null : 100 * (delta / Math.abs(entry));
  if (!Number.isFinite(delta) || (changePct !== null && !Number.isFinite(changePct)))
    throw new RangeError('invalid-price');
  const actual = delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat';
  const correct = (choice === 'LONG' && actual === 'up') || (choice === 'SHORT' && actual === 'down');
  const outcome =
    choice === 'STAY' ? 'stay' : actual === 'flat' ? 'tie' : correct ? 'correct' : 'incorrect';
  return { choice, horizon, outcome, actual, entry, exit, delta, changePct, at: question.at, end };
}

export function commitDirection(
  question: Question,
  current: DirectionResult | null,
  choice: DirectionChoice,
  horizon: number,
): DirectionResult {
  return current ?? gradeDirection(question, choice, horizon);
}
