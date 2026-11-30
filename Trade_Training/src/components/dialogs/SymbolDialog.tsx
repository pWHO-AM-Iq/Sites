import { useEffect, useRef, useState } from 'react';
import { getProvider } from '../../data/providers';
import type { Instrument } from '../../data/schema';
import type { Mode } from '../../stores/session';
import { indicatorWarmup } from '../../engines/indicators';
import { type Settings, useProfile } from '../../stores/profile';
import { Dialog, useDialogText } from './Dialog';
import type { DialogTextKey } from './text';

export function symbolUnavailability(instrument: Instrument, settings: Settings, warmup = settings.warmup) {
  const coverage = instrument.frames[settings.baseFrame];
  if (!coverage) return 'noFrame';
  const display = instrument.frames[settings.displayFrame];
  if (!display) return 'noDisplay';
  if (coverage.rows < settings.history + warmup + settings.prediction) return 'tooFew';
  const start = settings.sampleStart ? Date.parse(settings.sampleStart) / 1000 : -Infinity;
  const end = settings.sampleEnd ? Date.parse(settings.sampleEnd) / 1000 + 86_400 : Infinity;
  if (Math.max(coverage.start, display.start, start) >= Math.min(coverage.end, display.end, end))
    return 'noOverlap';
  return null;
}

const assetLabels: Record<string, DialogTextKey> = {
  fx: 'fx',
  forex: 'fx',
  metal: 'metals',
  metals: 'metals',
  precious_metals: 'metals',
  index: 'index',
  indices: 'index',
  equity_index: 'index',
  stock_index: 'index',
  oil: 'oil',
  energy: 'oil',
  other: 'other',
};

export function SymbolDialog({
  instruments,
  settings,
  purpose,
  onSelect,
  onClose,
}: {
  instruments: readonly Instrument[];
  settings: Settings;
  purpose: Mode;
  onSelect: (symbol: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [asset, setAsset] = useState('');
  const [view, setView] = useState<'all' | 'favorites' | 'recent'>('all');
  const [rejected, setRejected] = useState(() => new Set<string>());
  const [checking, setChecking] = useState<string | undefined>();
  const [checkError, setCheckError] = useState(false);
  const active = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => active.current?.abort(), []);
  const favorites = useProfile((state) => state.favorites);
  const recent = useProfile((state) => state.recent);
  const toggleFavorite = useProfile((state) => state.toggleFavorite);
  const indicators = useProfile((state) => state.indicators);
  const text = useDialogText();
  const assetClasses = Array.from(new Set(instruments.map((item) => item.assetClass))).sort();
  const term = query.trim().toLowerCase();
  const assets = instruments.filter((item) => !asset || item.assetClass === asset);
  const rows =
    view === 'recent'
      ? recent.flatMap((symbol) => assets.filter((item) => item.symbol === symbol))
      : assets;
  const filtered = rows.filter(
    (item) =>
      (view !== 'favorites' || favorites.includes(item.symbol)) &&
      (item.symbol.toLowerCase().includes(term) || item.name?.toLowerCase().includes(term)),
  );
  const warmup = Math.max(
    settings.warmup,
    ...indicators.filter(({ enabled }) => enabled).map(indicatorWarmup),
  );
  const available = filtered.filter(
    (item) => !symbolUnavailability(item, settings, warmup) && !rejected.has(item.symbol),
  );
  const assetLabel = (value: string) => text[assetLabels[value.toLowerCase()] ?? 'other'];
  async function validate(symbols: string[]) {
    const controller = new AbortController();
    active.current?.abort();
    active.current = controller;
    setCheckError(false);
    try {
      while (symbols.length) {
        const [symbol] = symbols.splice(Math.floor(Math.random() * symbols.length), 1);
        setChecking(symbol);
        const result = await getProvider().eligible(
          {
            symbol,
            base: settings.baseFrame,
            history: settings.history,
            warmup,
            purpose,
            horizon: settings.prediction,
            start: settings.sampleStart
              ? Date.parse(settings.sampleStart + 'T00:00:00Z') / 1000
              : undefined,
            end: settings.sampleEnd
              ? Date.parse(settings.sampleEnd + 'T00:00:00Z') / 1000 + 86_400
              : undefined,
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        if (result) {
          onSelect(symbol);
          return;
        }
        setRejected((previous) => new Set([...previous, symbol]));
      }
    } catch {
      if (!controller.signal.aborted) setCheckError(true);
    } finally {
      if (!controller.signal.aborted) setChecking(undefined);
    }
  }

  return (
    <Dialog title={text.market} onClose={onClose}>
      <div className="tt-dialog-body">
        <div className="tt-form-grid">
          <label>
            {text.search}
            <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} />
          </label>
          <label>
            {text.assetClass}
            <select value={asset} onChange={(event) => setAsset(event.target.value)}>
              <option value="">{text.allAssets}</option>
              {assetClasses.map((value) => (
                <option key={value} value={value}>
                  {assetLabel(value)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="tt-dialog-controls">
          <div className="tt-segment">
            {(['all', 'favorites', 'recent'] as const).map((key) => (
              <button key={key} type="button" aria-pressed={view === key} onClick={() => setView(key)}>
                {text[key]}
              </button>
            ))}
          </div>
          <button
            type="button"
            disabled={!available.length || Boolean(checking)}
            onClick={() => void validate(available.map((item) => item.symbol))}
          >
            {text.random}
          </button>
        </div>
        {checking && (
          <p className="tt-muted" role="status">
            {text.checkingWindow}
          </p>
        )}
        {checkError && (
          <p className="tt-muted" role="alert">
            {text.eligibilityError}
          </p>
        )}
        {filtered.length === 0 && (
          <p className="tt-muted" role="status">
            {text.noSymbols}
          </p>
        )}
        <ul className="tt-symbols">
          {filtered.map((item) => {
            const favorite = favorites.includes(item.symbol);
            const reason =
              symbolUnavailability(item, settings, warmup) ??
              (rejected.has(item.symbol) ? 'noEligible' : null);
            return (
              <li key={item.symbol} className="tt-symbol-row">
                <button
                  type="button"
                  className="tt-symbol-select"
                  disabled={reason !== null || Boolean(checking)}
                  aria-current={item.symbol === settings.symbol ? 'true' : undefined}
                  onClick={() => void validate([item.symbol])}
                >
                  <strong>{item.symbol}</strong>
                  <span>
                    {item.name || '—'}
                    <small>{assetLabel(item.assetClass)}</small>
                  </span>
                  {reason && <small className="tt-symbol-reason">{text[reason]}</small>}
                </button>
                <button
                  type="button"
                  className="tt-dialog-icon tt-favorite"
                  aria-pressed={favorite}
                  aria-label={`${favorite ? text.favoriteRemove : text.favoriteAdd}: ${item.symbol}`}
                  onClick={() => toggleFavorite(item.symbol)}
                >
                  {favorite ? '★' : '☆'}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </Dialog>
  );
}
