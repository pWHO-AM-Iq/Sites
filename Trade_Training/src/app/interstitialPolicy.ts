import config from '../../configs/training-access.json';
import type { Subscription } from './subscription';

export const INTERSTITIAL_COOLDOWN_SECONDS = config.advertising.cooldownSeconds;

export function localInterstitialEnabled(development: boolean, switchValue: string | undefined, hostname: string) {
  return development && switchValue === '1' && ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(hostname);
}

type Opportunity = {
  setId: string;
  subscription: Subscription;
  online: boolean;
  providerReady: boolean;
};

type Cooldown = { read(): number | undefined; write(at: number): void };

export function createInterstitialGate(
  cooldownSeconds = INTERSTITIAL_COOLDOWN_SECONDS,
  cooldown?: Cooldown,
  clock: () => number = Date.now,
) {
  const shown = new Set<string>();
  let lastSeen: number | undefined;
  const valid = Number.isSafeInteger(cooldownSeconds) && cooldownSeconds >= 0 && cooldownSeconds * 1000 <= Number.MAX_SAFE_INTEGER;
  return {
    claim({ setId, subscription, providerReady, online }: Opportunity): boolean {
      if (!valid || !setId || !providerReady || !online || subscription !== 'free' || shown.has(setId)) return false;
      const now = clock();
      const stored = cooldown?.read();
      const last = Math.max(lastSeen ?? -Infinity, stored ?? -Infinity);
      if (now - last < cooldownSeconds * 1000) return false;
      shown.add(setId);
      lastSeen = now;
      cooldown?.write(now);
      return true;
    },
  };
}
