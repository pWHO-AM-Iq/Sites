import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  loadTrainingAccess, localAccess, resolvePositionBars, trainingAccess, validatePositionBars,
} from '../src/app/subscription';
import { FixtureProvider, StaticProvider } from '../src/data/providers';
import type { SampleRequest } from '../src/data/schema';

const request: SampleRequest = {
  symbol: 'EURUSD', base: 'M5', purpose: 'position', history: 20, warmup: 5, horizon: 100,
};
afterEach(() => vi.unstubAllGlobals());

describe('operator-controlled position limits', () => {
  it('fixes free at the operator value and rejects submitted overrides', () => {
    expect(localAccess.position.freeBars).toBe(100);
    expect(resolvePositionBars(localAccess, 7)).toBe(100);
    expect(validatePositionBars(localAccess, 100)).toBe(100);
    for (const bars of [1, 99, 101, 500, '100', undefined, true]) {
      expect(() => validatePositionBars(localAccess, bars)).toThrow();
    }
    const changed = trainingAccess('free', { freeBars: 123, paidMaxBars: 700, technicalMaxBars: 5000 });
    expect(resolvePositionBars(changed)).toBe(123);
    expect(() => validatePositionBars(changed, 100)).toThrow();
  });

  it('lets paid use 1 through the configured cap, starting at the free limit', () => {
    const paid = trainingAccess('paid');
    expect(resolvePositionBars(paid)).toBe(100);
    expect(validatePositionBars(paid, 1)).toBe(1);
    expect(validatePositionBars(paid, 500)).toBe(500);
    for (const bars of [0, 1.5, 501, Infinity, '500']) {
      expect(() => validatePositionBars(paid, bars)).toThrow();
    }
    expect(validatePositionBars(trainingAccess('paid', {
      freeBars: 100, paidMaxBars: 5000, technicalMaxBars: 5000,
    }), 5000)).toBe(5000);
    expect(() => trainingAccess('free', {
      freeBars: 100, paidMaxBars: 5001, technicalMaxBars: 5001,
    })).toThrow();
  });

  it('uses only a validated loopback response and ignores URL upgrade flags', async () => {
    const fetch = vi.fn(async () => Response.json(trainingAccess('paid')));
    vi.stubGlobal('fetch', fetch);
    for (const url of [
      'http://127.0.0.1:5173/?provider=fixture&plan=paid',
      'http://127.0.0.1:5173/?provider=static&paid=true',
      'https://example.com/?provider=local&plan=paid',
    ]) {
      vi.stubGlobal('location', new URL(url));
      expect(await loadTrainingAccess()).toEqual(localAccess);
    }
    expect(fetch).not.toHaveBeenCalled();
    vi.stubGlobal('location', new URL('http://127.0.0.1:5173/?provider=local&plan=free'));
    expect((await loadTrainingAccess()).subscription).toBe('paid');
    expect(fetch).toHaveBeenCalledWith('/api/access', expect.objectContaining({cache: 'no-store'}));
    fetch.mockImplementationOnce(async () => Response.json({subscription: 'paid'}));
    expect(await loadTrainingAccess()).toEqual(localAccess);
  });

  it('enforces free on fixture and static position requests without changing generic queries', async () => {
    const fixture = new FixtureProvider();
    expect((await fixture.random(request)).future).toHaveLength(100);
    expect((await fixture.random({...request, purpose: 'direction', horizon: 3})).future).toHaveLength(3);
    for (const provider of [fixture, new StaticProvider('http://127.0.0.1/index.json')]) {
      await expect(provider.eligible({...request, horizon: 99}))
        .rejects.toMatchObject({code: 'position_horizon_not_allowed'});
      await expect(provider.random({...request, horizon: 101}))
        .rejects.toMatchObject({code: 'position_horizon_not_allowed'});
      const forged: SampleRequest & {plan: string} = {...request, plan: 'paid'};
      await expect(provider.random(forged)).rejects.toMatchObject({code: 'operator_controls_forbidden'});
    }
  });
});
