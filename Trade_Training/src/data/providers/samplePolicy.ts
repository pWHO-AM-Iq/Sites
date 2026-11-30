import { localAccess, validatePositionBars } from '../../app/subscription';
import type { SampleRequest } from '../schema';
import { ProviderError } from './local';

const operatorControls = [
  'subscription', 'plan', 'access', 'position', 'entitlement', 'positionBars',
  'freeBars', 'paidMaxBars', 'technicalMaxBars',
];

/** Fixture and static providers have no trusted billing adapter and always use free policy. */
export function validatePublicSample(req: SampleRequest): void {
  if (operatorControls.some((key) => Object.hasOwn(req, key))) {
    throw new ProviderError('operator_controls_forbidden', 'Position access controls are operator-managed.', 400);
  }
  if (req.purpose === 'position') {
    validatePositionBars(localAccess, req.horizon);
  } else if (req.purpose !== undefined && req.purpose !== 'direction') {
    throw new ProviderError('invalid_request', 'Unexpected training request purpose.', 400);
  }
}

export function publicHorizonLimit(req: SampleRequest): number {
  return req.purpose === 'position' ? localAccess.position.freeBars : 500;
}
