import type { Mode } from '../stores/session';

/** A future account adapter can supply this value without changing the training engine. */
export type Subscription = 'free' | 'paid';
export interface TrainingAccess {
  subscription: Subscription;
  modes: readonly Mode[];
}
export function trainingAccess(subscription: Subscription): TrainingAccess {
  return { subscription, modes: ['direction', 'position'] };
}
export const localAccess = trainingAccess('free');
