import config from '../../configs/training-access.json' with { type: 'json' };
import type { Mode } from '../stores/session';

export type Subscription = 'free' | 'paid';
export interface PositionLimits {
  readonly freeBars: number;
  readonly paidMaxBars: number;
  readonly technicalMaxBars: number;
}

export interface TrainingAccess {
  readonly subscription: Subscription;
  readonly modes: readonly Mode[];
  readonly position: PositionLimits;
}

const modes: readonly Mode[] = Object.freeze(['direction', 'position']);
const absoluteMaxBars = 5000;

function validatedLimits(value: PositionLimits): PositionLimits {
  const { freeBars, paidMaxBars, technicalMaxBars } = value;
  if (
    ![freeBars, paidMaxBars, technicalMaxBars].every(Number.isSafeInteger) ||
    freeBars < 1 ||
    freeBars > paidMaxBars ||
    paidMaxBars > technicalMaxBars ||
    technicalMaxBars > absoluteMaxBars
  ) {
    throw new Error('Invalid operator position limits.');
  }
  return Object.freeze({ freeBars, paidMaxBars, technicalMaxBars });
}

/** Build an operating policy. Subscription is supplied by an operator or trusted adapter. */
export function trainingAccess(subscription: Subscription, limits = config.position): TrainingAccess {
  if (subscription !== 'free' && subscription !== 'paid') throw new Error('Invalid subscription.');
  return Object.freeze({ subscription, modes, position: validatedLimits(limits) });
}

export const localAccess = trainingAccess('free');

export class PositionAccessError extends Error {
  readonly code = 'position_horizon_not_allowed';
}

/** Validate at confirmation/execution boundaries so a modified horizon is never accepted. */
export function validatePositionBars(access: TrainingAccess, bars: unknown): number {
  if (typeof bars !== 'number' || !Number.isSafeInteger(bars)) {
    throw new PositionAccessError('Position horizon must be a whole number.');
  }
  if (access.subscription === 'free' && bars !== access.position.freeBars) {
    throw new PositionAccessError('The free position horizon is fixed by the operator.');
  }
  if (access.subscription === 'paid' && (bars < 1 || bars > access.position.paidMaxBars)) {
    throw new PositionAccessError('Position horizon exceeds the operator limits.');
  }
  return bars;
}

/** Resolve defaults for editing. Use validatePositionBars to approve a submitted value. */
export function resolvePositionBars(access: TrainingAccess, requested?: number): number {
  if (access.subscription === 'free' || requested === undefined) return access.position.freeBars;
  return validatePositionBars(access, requested);
}

/**
 * Only the local development API supplies entitlements. Static and fixture builds
 * use free policy, regardless of URL or stored browser preferences.
 */
export async function loadTrainingAccess(signal?: AbortSignal): Promise<TrainingAccess> {
  signal?.throwIfAborted();
  const location = globalThis.location;
  if (!location || !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(location.hostname)) {
    return localAccess;
  }
  const provider = new URLSearchParams(location.search).get('provider');
  if (provider !== 'local' && (provider !== null || !import.meta.env.DEV)) return localAccess;

  try {
    const response = await fetch('/api/access', { signal, cache: 'no-store', redirect: 'error' });
    if (!response.ok) return localAccess;
    const result = await response.json() as TrainingAccess;
    if (!result?.position || typeof result.position !== 'object') return localAccess;
    return trainingAccess(result.subscription, result.position);
  } catch {
    signal?.throwIfAborted();
    return localAccess;
  }
}
