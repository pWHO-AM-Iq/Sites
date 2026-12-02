import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  ChartCandlestick,
  ChevronDown,
  ChevronRight,
  Clock3,
  Eye,
  EyeOff,
  History,
  Layers3,
  ListChecks,
  Maximize,
  Minus,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Wifi,
  X,
  XCircle,
} from 'lucide-react';
import { Header, DrawingRail, IconButton } from '../components/Toolbar';
import { TradePanel, outcome } from '../components/TradePanel';
import { price, priceDifference } from '../components/prices';
import { useNextSetInterstitial } from '../components/Advertising';
import { trackSetEvent } from './setMetrics';
import { getProvider } from '../data/providers';
import {
  TrainingChart,
  type ChartHandle,
  type ChartIndicator,
  type ChartMarker,
  type ChartPosition,
  type ChartTool,
} from '../components/chart';
import { FRAMES, type Frame, type Instrument } from '../data/schema';
import { indicatorWarmup, summarizeDirection, summarizePositions } from '../engines';
import { replayDelayMs } from '../engines/playback';
import { useChartBars } from '../hooks/useChartBars';
import { useIndicators } from '../hooks/useIndicators';
import { copy } from '../i18n/workspace';
import { useProfile, type Settings } from '../stores/profile';
import { frameEligible, questionHorizon, revealedPositionFill, sampleSymbol, useSession } from '../stores/session';
import '../styles/workspace.css';

const quick: Frame[] = ['M1', 'M5', 'M15', 'H1', 'H4', 'D1'];
const signs: Record<string, string> = {
  EUR: '€',
  USD: '$',
  JPY: '¥',
  GBP: '£',
  AUD: 'A$',
  CAD: 'C$',
  NZD: 'N$',
  CHF: 'Fr',
};
const pad = (n: number) => String(n).padStart(2, '0');
function PairMark({ instrument, symbol }: { instrument?: Instrument; symbol: string }) {
  if (instrument?.assetClass.toLowerCase() !== 'fx')
    return (
      <span className="asset-mark">
        <ChartCandlestick size={22} />
      </span>
    );
  return (
    <span className="pair-mark" aria-hidden="true">
      <i>{signs[symbol.slice(0, 3)] ?? symbol.slice(0, 3)}</i>
      <i>{signs[symbol.slice(3)] ?? symbol.slice(3)}</i>
    </span>
  );
}
type DialogKey = 'settings' | 'statistics' | 'symbols' | 'indicators' | null;
const SettingsDialog = lazy(() =>
  import('../components/dialogs/SettingsDialog').then((m) => ({ default: m.SettingsDialog })),
);
const StatisticsDialog = lazy(() =>
  import('../components/dialogs/StatisticsDialog').then((m) => ({ default: m.StatisticsDialog })),
);
const SymbolDialog = lazy(() =>
  import('../components/dialogs/SymbolDialog').then((m) => ({ default: m.SymbolDialog })),
);
const IndicatorsDialog = lazy(() =>
  import('../components/dialogs/IndicatorsDialog').then((m) => ({ default: m.IndicatorsDialog })),
);
export default function App() {
  const profile = useProfile(),
    settings = profile.settings,
    s = useSession(),
    t = copy[settings.language],
    q = s.question;
  const { nextSet, interstitial } = useNextSetInterstitial({ access: s.access, language: settings.language });
  function requestNextSet() {
    const state = useSession.getState();
    if (state.phase !== 'set-summary') return;
    const id = state.setId;
    trackSetEvent(id, state.mode, 'next');
    nextSet(id, () => {
      const current = useSession.getState();
      if (current.phase === 'set-summary' && current.setId === id) void current.load(true);
    });
  }
  const [dialog, open] = useState<DialogKey>(null);
  const [confirm, setConfirm] = useState<{ text: string; title: string; go: () => void } | null>(null);
  const confirmDialog = useRef<HTMLDialogElement>(null);
  const [tool, setTool] = useState<ChartTool>('cursor');
  const chart = useRef<ChartHandle>(null);
  const [showTools, setShowTools] = useState(false);
  const [eligibilityError, setEligibilityError] = useState<'eligible' | 'localError' | null>(null);
  const eligibilityCheck = useRef<AbortController | null>(null);
  const viewPrefetch = useRef<{ timer?: number; abort?: AbortController }>({});
  const symbol = q?.symbol ?? settings.symbol;
  const instrument = s.instruments.find((i) => i.symbol === symbol);
  const sampleHorizon = questionHorizon(s.mode, s.access, settings.prediction);
  const historyCount =
    settings.history +
    Math.max(settings.warmup, ...profile.indicators.filter((i) => i.enabled).map(indicatorWarmup));
  useEffect(
    () => () => {
      clearTimeout(viewPrefetch.current.timer);
      viewPrefetch.current.abort?.abort();
      viewPrefetch.current = {};
    },
    [q?.id, s.cutoff],
  );
  function primeFrame(frame: Frame) {
    clearTimeout(viewPrefetch.current.timer);
    if (!q || frame === settings.displayFrame || frame === q.base || s.phase !== 'decision') return;
    viewPrefetch.current.timer = window.setTimeout(() => {
      viewPrefetch.current.abort?.abort();
      const abort = new AbortController();
      viewPrefetch.current.abort = abort;
      void getProvider()
        .view(q, frame, s.cutoff, historyCount, abort.signal)
        .catch(() => {
          /* Clicking the frame will retry. */
        });
    }, 150);
  }
  const {
    bars,
    loading: viewLoading,
    error: viewError,
    retry: retryView,
  } = useChartBars(q, settings.displayFrame, s.cutoff, historyCount);
  const viewPending = viewLoading || !!viewError;
  const visibleThrough = viewPending ? Math.min(s.cutoff, bars.at(-1)?.end ?? q?.at ?? 0) : s.cutoff;
  const fill = revealedPositionFill(s, visibleThrough);
  const fillTime = fill?.at;
  const indicatorResults = useIndicators(bars, profile.indicators);
  const calculated = useMemo<ChartIndicator[]>(() => {
    return indicatorResults.map((result) => {
      const cfg = profile.indicators.find((i) => i.id === result.id)!;
      return {
        id: result.id,
        label: cfg.kind + ' ' + cfg.period,
        pane: result.pane === 'main' ? undefined : result.id,
        series: result.lines.map((line, i) => ({
          id: line.key,
          color: i === 0 ? cfg.color : i === 1 ? '#8ca7e0' : '#cf8d94',
          width: cfg.width,
          kind: line.kind,
          points: line.points,
        })),
      };
    });
  }, [indicatorResults, profile.indicators]);
  useEffect(() => {
    void useSession.getState().initialize();
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme;
    document.documentElement.lang = settings.language;
  }, [settings.theme, settings.language]);
  useEffect(() => {
    const element = confirmDialog.current;
    if (!confirm || !element) return;
    element.showModal();
    return () => element.close();
  }, [confirm]);
  useEffect(() => {
    setTool('cursor');
  }, [q?.id]);
  useEffect(() => {
    const { phase, playback, cutoff, atReplayEnd, question } = s;
    if (phase !== 'replay' || playback === 'paused' || viewPending || dialog || confirm) return;
    const delay = replayDelayMs(playback, settings.speed, atReplayEnd);
    let frame = 0;
    let timer = 0;
    function cancel() {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    }
    function schedule() {
      cancel();
      if (document.hidden) return;
      frame = window.requestAnimationFrame(() => {
        timer = window.setTimeout(() => {
          const current = useSession.getState();
          if (!document.hidden && current.phase === 'replay' && current.playback === playback
            && current.question === question && current.cutoff === cutoff && current.atReplayEnd === atReplayEnd) {
            current.advance();
          }
        }, delay);
      });
    }
    schedule();
    document.addEventListener('visibilitychange', schedule);
    return () => {
      cancel();
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [s.phase, s.playback, s.question, s.cutoff, s.atReplayEnd, settings.speed, settings.displayFrame, viewPending, dialog, confirm]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && confirm) {
        setConfirm(null);
        return;
      }
      const target = e.target as HTMLElement;
      if (
        dialog ||
        confirm ||
        e.repeat ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        target.closest('input,select,textarea,button,[contenteditable="true"]')
      )
        return;
      const choice = ({ '1': 'LONG', '2': 'SHORT', '3': 'STAY' } as const)[e.key as '1' | '2' | '3'];
      if (choice) useSession.getState().answer(choice);
      if (e.code === 'Space' && useSession.getState().phase === 'replay') {
        e.preventDefault();
        const current = useSession.getState();
        current.setPlayback(current.playback === 'paused' ? 'normal' : 'paused');
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [dialog, confirm]);
  const guard = (fn: () => void) => {
    if (q && (s.phase === 'decision' || s.phase === 'replay' || s.phase === 'grading'))
      setConfirm({ text: t.discard, title: t.discardTitle, go: fn });
    else fn();
  };
  async function ifEligible(next: Settings, apply: () => void) {
    eligibilityCheck.current?.abort();
    const controller = new AbortController();
    eligibilityCheck.current = controller;
    const initialQuestion = useSession.getState().question?.id;
    setEligibilityError(null);
    const start = next.sampleStart ? Date.parse(next.sampleStart + 'T00:00:00Z') / 1000 : undefined;
    const end = next.sampleEnd ? Date.parse(next.sampleEnd + 'T00:00:00Z') / 1000 + 86400 : undefined;
    try {
      const ok = await getProvider().eligible(
        {
          symbol: sampleSymbol(next, s.instruments),
          base: next.baseFrame,
          history: next.history,
          warmup: Math.max(
            next.warmup,
            ...profile.indicators.filter((i) => i.enabled).map(indicatorWarmup),
          ),
          purpose: s.mode,
          horizon: questionHorizon(s.mode, s.access, next.prediction),
          start,
          end,
        },
        controller.signal,
      );
      if (controller.signal.aborted || useSession.getState().question?.id !== initialQuestion) return;
      if (ok) guard(apply);
      else setEligibilityError('eligible');
    } catch {
      if (!controller.signal.aborted) setEligibilityError('localError');
    }
  }
  function changeSettings(next: Settings) {
    const definition = (x: Settings) =>
      [
        x.symbol,
        x.baseFrame,
        questionHorizon(s.mode, s.access, x.prediction),
        x.history,
        x.warmup,
        x.sampleStart,
        x.sampleEnd,
        x.randomSymbol,
      ].join('|');
    const reset = definition(next) !== definition(settings);
    const apply = () => {
      profile.updateSettings(next);
      open(null);
      if (reset) void s.load(true);
      else if (next.ambiguity !== settings.ambiguity) s.setPosition({ mixedHit: next.ambiguity });
    };
    if (reset) void ifEligible(next, apply);
    else apply();
  }
  const setDisplay = (displayFrame: Frame) => profile.updateSettings({ displayFrame });
  const full = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen?.().catch(() => chart.current?.toggleFullscreen());
  };
  const onPositionChange = useCallback(({ entry, tp, sl, width }: ChartPosition) => {
    const store = useSession.getState();
    const draft = store.position;
    if (!draft) return;
    if (store.phase === 'replay') {
      if (tp !== draft.tp || sl !== draft.sl) store.amendExits({ tp, sl });
    } else if (store.phase === 'decision') {
      if (entry !== draft.entry) store.setPosition({ entry });
      else if (tp !== draft.tp || sl !== draft.sl) store.setPosition({ tp, sl });
      if (width !== store.width) store.setWidth(width);
    }
  }, []);
  const markers = useMemo<ChartMarker[]>(() => {
    if (!q || !s.chosen) return [];
    const at = (u: number) => {
      for (let i = bars.length - 1; i >= 0; i--) if (bars[i].t < u) return bars[i].t;
    };
    const decision = at(q.at);
    const out: ChartMarker[] =
      decision === undefined
        ? []
        : [
            {
              t: decision,
              text: t.decisionPoint,
              color: '#e6b96e',
              position: 'belowBar',
              shape: 'arrowUp',
            },
          ];
    if (fillTime !== undefined) {
      const time = at(fillTime);
      if (time !== undefined)
        out.push({ t: time, text: t.filledOrder, color: '#64c9a3', position: 'belowBar', shape: 'circle' });
    }
    if ((s.phase === 'result' || s.phase === 'set-summary') && s.pending) {
      const end = at(s.pending.result.end);
      if (end !== undefined)
        out.push({ t: end, text: t.replayPoint, color: '#9caed0', position: 'aboveBar', shape: 'circle' });
    }
    return out;
  }, [bars, q, s.chosen, s.phase, s.pending, fillTime, t]);
  const hidden = settings.hideTime && s.phase !== 'result' && s.phase !== 'set-summary';
  const shownName = instrument?.name || symbol;
  const last = bars.at(-1),
    prior = bars.at(-2),
    diff = last && prior ? last.c - prior.c : null;
  const dstat = useMemo(() => summarizeDirection(s.history), [s.history]);
  const pstat = useMemo(() => summarizePositions(s.history), [s.history]);
  const source = q?.source === 'fixture' ? t.synthetic : 'HistData';
  const ready = !!q && !viewPending && !!bars.length;
  const kept = s.history.slice(-3).reverse();
  return (
    <div className="app-shell">
      <Header
        t={t}
        theme={settings.theme}
        lang={settings.language}
        onStats={() => open('statistics')}
        onSettings={() => open('settings')}
        onLang={() => profile.updateSettings({ language: settings.language === 'ja' ? 'en' : 'ja' })}
        onTheme={() => profile.updateSettings({ theme: settings.theme === 'dark' ? 'light' : 'dark' })}
        onFullscreen={full}
      />
      <main
        id="workbench"
        tabIndex={-1}
        data-testid="workbench"
        data-question={q?.id ?? ''}
        data-phase={s.phase}
        data-playback={s.playback}
        data-replay-end={s.atReplayEnd}
        data-base={q?.base ?? settings.baseFrame}
        data-frame={settings.displayFrame}
        data-cutoff={s.cutoff}
        data-ready={ready}
      >
        <section className="workspace-heading">
          <div className="workspace-title">
            <span className="workspace-glyph">
              <Layers3 size={20} strokeWidth={1.65} />
            </span>
            <h1>{t.workspace}</h1>
          </div>
          <div className="workspace-meta">
            <span className={'source-state ' + (q ? 'online' : '')}>
              <i />
              {q ? source : t.checking}
            </span>
            <span className="meta-separator" />
            <button
              onClick={() => profile.updateSettings({ hideTime: !settings.hideTime })}
              className="clock-button"
            >
              {hidden ? <EyeOff size={15} /> : <Eye size={15} />}
              <span>{hidden ? t.clockHidden : t.clockShown}</span>
            </button>
          </div>
        </section>
        <div className="workspace-grid">
          <section className="chart-panel" aria-label={t.chart}>
            <div className="instrument-head">
              <button
                data-testid="symbol-picker"
                className="instrument-pick"
                onClick={() => open('symbols')}
                aria-label={t.symbol}
              >
                <PairMark instrument={instrument} symbol={symbol} />
                <span>
                  <strong>{symbol}</strong>
                  <small>{shownName}</small>
                </span>
                <ChevronDown size={16} />
              </button>
              <span className="head-rule" />
              <div className="last-quote">
                <strong data-testid="visible-price">{price(last?.c, instrument?.precision)}</strong>
                {diff != null && last && prior && (
                  <span className={diff < 0 ? 'negative' : 'positive'}>
                    {diff < 0 ? <ArrowDownRight size={13} /> : <ArrowUpRight size={13} />}
                    {diff >= 0 ? '+' : ''}
                    {priceDifference(last.c, prior.c, instrument?.precision)}
                  </span>
                )}
              </div>
              <label className="base-control">
                <span>{t.base}</span>
                <select
                  data-testid="base-frame"
                  value={q?.base ?? settings.baseFrame}
                  onChange={(e) => {
                    const frame = e.target.value as Frame;
                    void ifEligible({ ...settings, baseFrame: frame }, () => {
                      profile.updateSettings({ baseFrame: frame, displayFrame: frame });
                      void s.load(true);
                    });
                  }}
                >
                  {FRAMES.map((f) => {
                    const disabled =
                      !!instrument && !frameEligible(instrument, f, historyCount + sampleHorizon);
                    return (
                      <option key={f} disabled={disabled} value={f}>
                        {f}
                        {disabled ? ' · ' + t.nA : ''}
                      </option>
                    );
                  })}
                </select>
              </label>
            </div>
            <div className="framebar">
              <span className="frame-label">{t.display}</span>
              <div className="quick-frames">
                {quick.map((f) => (
                  <button
                    key={f}
                    data-testid={'display-' + f}
                    aria-pressed={settings.displayFrame === f}
                    onPointerEnter={() => primeFrame(f)}
                    onFocus={() => primeFrame(f)}
                    onPointerLeave={() => clearTimeout(viewPrefetch.current.timer)}
                    onBlur={() => clearTimeout(viewPrefetch.current.timer)}
                    onClick={() => {
                      clearTimeout(viewPrefetch.current.timer);
                      setDisplay(f);
                    }}
                  >
                    {f}
                  </button>
                ))}
              </div>
              <label className="more-frame" title={t.more}>
                <span>
                  {quick.includes(settings.displayFrame) ? '···' : settings.displayFrame}{' '}
                  <ChevronDown size={10} />
                </span>
                <select
                  aria-label={t.more}
                  data-testid="display-more"
                  value={settings.displayFrame}
                  onChange={(e) => setDisplay(e.target.value as Frame)}
                >
                  {FRAMES.map((f) => (
                    <option disabled={!!instrument && !instrument.frames[f]} key={f}>
                      {f}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className="indicator-button"
                data-testid="indicators"
                onClick={() => open('indicators')}
              >
                <Activity size={16} />
                <span>{t.indicators}</span>
              </button>
            </div>
            <div className={'plot-area' + (showTools ? ' tools-shown' : '')}>
              <DrawingRail
                t={t}
                tool={tool}
                onTool={setTool}
                onDelete={() => chart.current?.deleteDrawing()}
                onClear={() =>
                  setConfirm({
                    title: t.clearTitle,
                    text: t.clearConfirm,
                    go: () => chart.current?.clearDrawings(),
                  })
                }
              />
              <div className="plot-wrap">
                <TrainingChart
                  ref={chart}
                  bars={bars}
                  frame={settings.displayFrame}
                  symbol={symbol}
                  theme={settings.theme}
                  language={settings.language}
                  hideDates={hidden}
                  visibleCount={settings.history}
                  tool={tool}
                  onToolChange={setTool}
                  indicators={calculated}
                  markers={markers}
                  precision={s.mode === 'position' ? s.quotePrecision : instrument?.precision}
                  sessionKey={q?.id ?? 'loading'}
                  position={
                    s.mode === 'position' && q && s.position
                      ? {
                          t: q.at,
                          entry: s.position.entry,
                          tp: s.position.tp,
                          sl: s.position.sl,
                          width: s.width,
                          locked: s.phase !== 'decision' && (s.phase !== 'replay' || s.atReplayEnd || viewPending),
                          exitsOnly: s.phase === 'replay',
                          entryState: fill ? 'filled' : s.phase === 'decision' ? 'planned' : 'waiting',
                          fillAt: fill?.at,
                          fillPrice: fill?.price,
                        }
                      : null
                  }
                  onPositionChange={onPositionChange}
                  onPositionDragStart={s.beginExitEdit}
                />
                {(!q || !bars.length || viewError) && (
                  <div className="chart-message" role="status">
                    {s.phase === 'error' || viewError ? <XCircle size={23} /> : <Activity size={24} />}
                    <strong>
                      {s.phase === 'error'
                        ? t.error
                        : viewError
                          ? t.error
                          : viewLoading
                            ? t.loadingChart
                            : q
                              ? t.noView
                              : t.loading}
                    </strong>
                    {(s.phase === 'error' || viewError) && (
                      <>
                        <p>
                          {/eligible|insufficient|range/i.test(s.error || viewError)
                            ? t.eligible
                            : t.localError}
                        </p>
                        <button onClick={() => viewError ? retryView() : void s.load()}>{t.retry}</button>
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
            <div className="chart-foot">
              <div>
                <span className="feed-led" />
                <b>{source}</b>
                <span className="foot-divider" />
                <span>{q?.source === 'fixture' ? 'Fixture' : 'Bid OHLC'}</span>
                {!hidden && q && (
                  <time>{new Date(visibleThrough * 1000).toISOString().replace('T', ' ').slice(0, 16)} UTC</time>
                )}
              </div>
              <div className="chart-utilities">
                <button
                  className="mobile-tools"
                  onClick={() => setShowTools(!showTools)}
                  aria-label={t.cursor}
                >
                  <SlidersHorizontal size={15} />
                </button>
                <IconButton label={t.zoomOut} Icon={Minus} onClick={() => chart.current?.zoomOut()} />
                <IconButton label={t.zoomIn} Icon={Plus} onClick={() => chart.current?.zoomIn()} />
                <IconButton label={t.reset} Icon={RotateCcw} onClick={() => chart.current?.resetView()} />
                <IconButton
                  label={t.expand}
                  Icon={Maximize}
                  onClick={() => chart.current?.toggleFullscreen()}
                />
              </div>
            </div>
          </section>
          <TradePanel
            instrument={instrument}
            viewPending={viewPending}
            visibleThrough={visibleThrough}
            requestNextSet={requestNextSet}
            requestMode={(mode) => {
              if (mode !== s.mode) guard(() => s.setMode(mode));
            }}
            openSettings={() => open('settings')}
          />
        </div>
        <section className="session-summary">
          <div className="session-heading">
            <div>
              <History size={18} />
              <h2>{t.currentSession}</h2>
            </div>
            <button onClick={() => open('statistics')}>
              {t.detail}
              <ChevronRight size={14} />
            </button>
          </div>
          <div className="session-content">
            <div className="session-metrics">
              <div>
                <span>{s.mode === 'direction' ? t.answered : t.tradeCount}</span>
                <strong>{pad(s.mode === 'direction' ? dstat.total : pstat.total)}</strong>
              </div>
              <div>
                <span>{s.mode === 'direction' ? t.accuracy : t.netR}</span>
                <strong>
                  {s.mode === 'direction'
                    ? dstat.accuracy == null
                      ? '—'
                      : Math.round(dstat.accuracy * 100) + '%'
                    : pstat.cumulativeR.toFixed(2)}
                </strong>
              </div>
              <div>
                <span>{s.mode === 'direction' ? t.streak : t.good}</span>
                <strong>{s.mode === 'direction' ? dstat.currentStreak : pstat.tp}</strong>
              </div>
            </div>
            <div className="recent-answers">
              {kept.length === 0 ? (
                <span>
                  <ListChecks size={17} />
                  {t.historyEmpty}
                </span>
              ) : (
                kept.map((r) => (
                  <div key={r.id}>
                    <span>
                      {r.symbol} · {r.frame}
                    </span>
                    <b>{outcome(r, t)}</b>
                  </div>
                ))
              )}
            </div>
          </div>
        </section>
        <footer className="workspace-footer">
          <span>
            <Wifi size={13} />
            {q?.source === 'fixture'
              ? t.synthetic
              : (new URLSearchParams(location.search).get('provider') ??
                    (import.meta.env.DEV ? 'local' : 'static')) === 'static'
                ? t.object
                : t.local}
          </span>
          <span>
            <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">
              TradingView Lightweight Charts™ · © 2025 TradingView, Inc.
            </a>
            <a href="./licenses/TradingView-NOTICE.txt" target="_blank" rel="noreferrer">
              NOTICE
            </a>
          </span>
        </footer>
        {interstitial}
        {profile.persistenceError && <div role="alert">{t.noPersist}</div>}
      </main>
      <Suspense fallback={null}>
        {dialog === 'symbols' && (
          <SymbolDialog
            instruments={s.instruments}
            settings={{ ...settings, prediction: sampleHorizon }}
            purpose={s.mode}
            onClose={() => open(null)}
            onSelect={(selected) => {
              const apply = () => {
                profile.updateSettings({ symbol: selected, randomSymbol: false });
                open(null);
                void s.load(true);
              };
              if (selected === q?.symbol && !settings.randomSymbol) {
                if (selected !== settings.symbol) profile.updateSettings({ symbol: selected });
                open(null);
              } else guard(apply);
            }}
          />
        )}
        {dialog === 'settings' && (
          <SettingsDialog
            mode={s.mode}
            orderLocked={s.mode === 'position' && s.phase !== 'decision'}
            onClose={() => open(null)}
            onSave={changeSettings}
          />
        )}
        {dialog === 'statistics' && <StatisticsDialog onClose={() => open(null)} />}
        {dialog === 'indicators' && <IndicatorsDialog onClose={() => open(null)} />}
      </Suspense>
      {eligibilityError && (
        <EligibilityMessage
          text={t[eligibilityError]}
          close={t.keep}
          onClose={() => setEligibilityError(null)}
        />
      )}
      {confirm && (
        <dialog
          ref={confirmDialog}
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="confirm-title"
          className="confirm-dialog"
          onCancel={(e) => {
            e.preventDefault();
            setConfirm(null);
          }}
        >
          <button className="close-confirm" aria-label={t.hide} onClick={() => setConfirm(null)}>
            <X size={17} />
          </button>
          <h2 id="confirm-title">{confirm.title}</h2>
          <p>{confirm.text}</p>
          <div>
            <button autoFocus data-testid="cancel-change" onClick={() => setConfirm(null)}>
              {t.keep}
            </button>
            <button
              className="confirm-yes"
              data-testid="confirm-change"
              onClick={() => {
                const fn = confirm.go;
                setConfirm(null);
                fn();
              }}
            >
              {t.proceed}
            </button>
          </div>
        </dialog>
      )}
    </div>
  );
}

function EligibilityMessage({
  text,
  close,
  onClose,
}: {
  text: string;
  close: string;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    d?.showModal();
    return () => d?.close();
  }, []);
  return (
    <dialog
      role="alertdialog"
      aria-label={text}
      ref={ref}
      className="confirm-dialog"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <p>{text}</p>
      <div>
        <button onClick={onClose} autoFocus>
          {close}
        </button>
      </div>
    </dialog>
  );
}
