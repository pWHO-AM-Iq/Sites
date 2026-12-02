import { describe, expect, it } from 'vitest';
import { createInterstitialGate, INTERSTITIAL_COOLDOWN_SECONDS, localInterstitialEnabled } from '../src/app/interstitialPolicy';
import { DEFAULT_SET_LENGTHS, migrateSetLengths, setLength } from '../src/app/setPolicy';
import { createProfileStore, DEFAULT_SETTINGS } from '../src/stores/profile';

describe('training set configuration', () => {
  it('migrates the old shared default to 5 questions and 3 trades', async () => {
    const { directionSetLength, positionSetLength, ...previousSettings } = DEFAULT_SETTINGS;
    const old = { version: 1, settings: { ...previousSettings, theme: 'light', questionCount: 10 } };
    const store = createProfileStore({ read: async () => old, update: async (update) => update(old) });
    await store.getState().hydrate();
    const settings = store.getState().settings;
    expect(settings).toMatchObject({ ...DEFAULT_SET_LENGTHS, theme: 'light' });
    expect(settings).not.toHaveProperty('questionCount');
    expect(setLength(settings, 'direction')).toBe(5);
    expect(setLength(settings, 'position')).toBe(3);
  });

  it('preserves valid individual counts and carries forward deliberate shared edits', () => {
    expect(migrateSetLengths({ questionCount: 7 })).toEqual({ directionSetLength: 7, positionSetLength: 7 });
    expect(migrateSetLengths({ questionCount: 7, directionSetLength: 4, positionSetLength: -1 }))
      .toEqual({ directionSetLength: 4, positionSetLength: 7 });
    expect(migrateSetLengths({ questionCount: 10, directionSetLength: 10, positionSetLength: 10 }))
      .toEqual({ directionSetLength: 10, positionSetLength: 10 });
  });
});

describe('optional local interstitial', () => {
  const opportunity = { setId: 'one', subscription: 'free' as const, providerReady: true, online: true };
  it('is allowed only in explicit local development', () => {
    expect(localInterstitialEnabled(true, '1', '127.0.0.1')).toBe(true);
    expect(localInterstitialEnabled(true, undefined, '127.0.0.1')).toBe(false);
    expect(localInterstitialEnabled(false, '1', '127.0.0.1')).toBe(false);
    expect(localInterstitialEnabled(true, '1', 'example.org')).toBe(false);
  });

  it('bypasses paid, unavailable and offline without claiming the finished set', () => {
    const gate = createInterstitialGate(300);
    expect(gate.claim({ ...opportunity, subscription: 'paid' })).toBe(false);
    expect(gate.claim({ ...opportunity, providerReady: false })).toBe(false);
    expect(gate.claim({ ...opportunity, online: false })).toBe(false);
    expect(gate.claim(opportunity)).toBe(true);
  });

  it('uses the five minute operator default across mounts and never repeats within a set', () => {
    expect(INTERSTITIAL_COOLDOWN_SECONDS).toBe(300);
    let now = 100, last: number | undefined;
    const stored = { read: () => last, write: (time: number) => { last = time; } };
    const gate = createInterstitialGate(undefined, stored, () => now);
    expect(gate.claim(opportunity)).toBe(true);
    now += 299_999;
    const newMount = createInterstitialGate(undefined, stored, () => now);
    expect(newMount.claim({ ...opportunity, setId: 'two' })).toBe(false);
    now += 1;
    expect(gate.claim(opportunity)).toBe(false);
    expect(newMount.claim({ ...opportunity, setId: 'two' })).toBe(true);
    now += 300_000;
    expect(newMount.claim({ ...opportunity, setId: 'two' })).toBe(false);
  });
});
