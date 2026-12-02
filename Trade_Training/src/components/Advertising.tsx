import { useRef, useState, type ReactNode } from 'react';
import { createInterstitialGate, localInterstitialEnabled } from '../app/interstitialPolicy';
import type { TrainingAccess } from '../app/subscription';
import { Dialog } from './dialogs/Dialog';

export function Advertising({ access, render }: { access: TrainingAccess; render?: () => ReactNode }) {
  return access.subscription === 'free' && render ? render() : null;
}

const LAST_SHOWN = 'trade-training:interstitial:last-shown';
const cooldown = {
  read() {
    try {
      const stored = localStorage.getItem(LAST_SHOWN);
      if (stored === null || !/^\d+$/.test(stored)) return undefined;
      const at = Number(stored);
      return Number.isSafeInteger(at) ? at : undefined;
    } catch { return undefined; }
  },
  write(at: number) {
    try { localStorage.setItem(LAST_SHOWN, String(at)); } catch { /* Memory policy still applies. */ }
  },
};

const copy = {
  en: {
    title: 'Interstitial demo',
    body: 'Local test placement. This screen has no advertiser or network request.',
    next: 'Skip and start the next set',
  },
  ja: {
    title: 'セット間の広告枠デモ',
    body: 'ローカルの表示テストです。広告配信や通信は行いません。',
    next: 'スキップして次のセットへ',
  },
};

export function useNextSetInterstitial({ access, language }: { access: TrainingAccess; language: 'ja' | 'en' }) {
  const gate = useRef<ReturnType<typeof createInterstitialGate> | null>(null);
  gate.current ??= createInterstitialGate(undefined, cooldown);
  const pending = useRef<(() => void) | null>(null);
  const [open, setOpen] = useState(false);
  const text = copy[language];

  function nextSet(setId: string, onContinue: () => void) {
    if (pending.current) return;
    const providerReady = localInterstitialEnabled(
      import.meta.env.DEV, import.meta.env.VITE_TRADE_TRAINING_AD_DEMO, globalThis.location?.hostname ?? '',
    );
    if (!gate.current?.claim({
      setId, providerReady, subscription: access.subscription, online: globalThis.navigator?.onLine !== false,
    })) {
      onContinue();
      return;
    }
    pending.current = onContinue;
    setOpen(true);
  }

  function finish() {
    const callback = pending.current;
    pending.current = null;
    setOpen(false);
    callback?.();
  }

  const interstitial = open ? (
    <Dialog title={text.title} onClose={finish}>
      <div className="tt-dialog-body"><p>{text.body}</p></div>
      <footer className="tt-dialog-footer">
        <button className="tt-accent" type="button" data-testid="ad-demo-skip" onClick={finish}>{text.next}</button>
      </footer>
    </Dialog>
  ) : null;
  return { nextSet, interstitial };
}
