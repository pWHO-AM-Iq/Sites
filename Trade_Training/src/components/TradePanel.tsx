import {
  Activity,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  ChevronRight,
  Flag,
  Keyboard,
  Pause,
  Play,
  FastForward,
  StepForward,
  Target,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { useState } from 'react';
import { positionMetrics, summarizeDirection, summarizePositions, validatePosition,
  type PositionReason, type PositionSettings, type TrainingRecord } from '../engines';
import { validatePositionBars } from '../app/subscription';
import { copy, type Labels } from '../i18n/workspace';
import { useProfile } from '../stores/profile';
import { elapsedReplayBars, revealedPositionFill, useSession, type Mode, type Choice } from '../stores/session';
import type { Instrument } from '../data/schema';

import { price, priceDifference } from './prices';
function orderName(kind: PositionSettings['orderKind'], t: Labels) {
  return kind === 'limit' ? t.orderLimit : kind === 'stop' ? t.orderStop : t.orderMarket;
}
export function outcome(record: TrainingRecord, t: Labels) {
  const labels = {
    correct: t.correct,
    incorrect: t.incorrect,
    stay: t.skipped,
    tie: t.tie,
    tp: t.good,
    sl: t.stopped,
    timeout: t.timeout,
    manual: t.manualExit,
    expired: t.expired,
    ambiguous: t.ambiguous,
  };
  return labels[record.result.outcome];
}
function priceInput(value: number, precision: number) {
  if (!Number.isFinite(value)) return '';
  const text = value.toFixed(precision);
  return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
}

function PriceField({ label, id, value, precision, onDraft, onApply, onBegin, invalidText, disabled }: {
  label: string;
  id: string;
  value: number;
  precision: number;
  onDraft?: (value: number) => void;
  onApply?: (value: number) => boolean;
  onBegin?: () => void;
  invalidText?: string;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const parse = (text: string) => {
    const input = text.normalize('NFKC').trim().replace('−', '-');
    if (!/^-?(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?|\.\d+)$/.test(input)) return NaN;
    return Number(input.replaceAll(',', ''));
  };
  return (
    <label className={`number-field price-field${id === 'entry' ? ' price-field--entry' : ''}`}>
      <span>{label}</span>
      <input data-testid={'input-' + id} type="text" inputMode="decimal" value={draft ?? priceInput(value, precision)}
        aria-invalid={invalid || undefined} disabled={disabled}
        onPointerDown={onBegin} onFocus={onBegin}
        onChange={event => {
          const text = event.currentTarget.value;
          setDraft(text);
          setInvalid(false);
          onDraft?.(parse(text));
        }}
        onBlur={() => {
          if (draft !== null && onApply) {
            const next = parse(draft);
            if (!Number.isFinite(next) || !onApply(next)) {
              setDraft(null);
              setInvalid(true);
              return;
            }
          }
          setDraft(null);
          setInvalid(false);
        }}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            event.preventDefault();
            event.currentTarget.blur();
          } else if (event.key === 'Escape' && onApply) {
            setDraft(null);
            setInvalid(false);
          }
        }} />
      {invalid && <small className="error-line" role="alert">{invalidText}</small>}
    </label>
  );
}
function Numeric({
  label,
  id,
  value,
  onChange,
  step = 'any',
  min,
  max,
}: {
  label: string;
  id: string;
  value: number | undefined;
  onChange: (n: number) => void;
  step?: string;
  min?: number;
  max?: number;
}) {
  return (
    <label className="number-field">
      <span>{label}</span>
      <input
        type="number"
        data-testid={'input-' + id}
        step={step}
        min={min}
        max={max}
        value={value == null || Number.isNaN(value) ? '' : value}
        onChange={(e) => onChange(e.currentTarget.valueAsNumber)}
      />
    </label>
  );
}
function PositionEditor({ instrument, t }: { instrument?: Instrument; t: Labels }) {
  const session = useSession(),
    p = session.position;
  if (!p) return null;
  const reference = session.question?.anchor.c;
  const edit = (delta: Partial<PositionSettings>) => session.setPosition(delta);
  const free = session.access.subscription === 'free';
  const maxBars = session.access.position.paidMaxBars;
  let m = null;
  try {
    validatePositionBars(session.access, p.maxBars);
    if (!validatePosition(p, reference)) m = positionMetrics(p, instrument?.pip);
  } catch {
    // An incomplete draft or an overflowing risk calculation has no usable preview.
  }
  const problem = m === null;
  const num = (x: number | null | undefined) => price(x, 2);
  return (
    <div className="position-editor">
      <div className="order-heading">
        <h3>{t.pendingOrder}</h3>
        <small>{t.pendingPrompt}</small>
      </div>
      <div className="order-choices">
        <div className="side-switch" role="group" aria-label={t.direction}>
          {(['LONG', 'SHORT'] as const).map((side) => (
            <button
              type="button"
              key={side}
              data-testid={'side-' + side}
              aria-pressed={p.side === side}
              className={p.side === side ? side.toLowerCase() : ''}
              onClick={() => session.setSide(side)}
            >
              {side}
            </button>
          ))}
        </div>
      </div>
      <PriceField label={t.plannedEntry} id="entry" value={p.entry} precision={session.quotePrecision}
        onDraft={entry => edit({ entry })} />
      <div className="order-kind-note">
        <small data-testid="automatic-order-kind">{t.orderKind} · {
          Number.isFinite(p.entry) ? orderName(p.orderKind, t) : '—'}</small>
        {reference !== undefined && <button type="button" data-testid="use-decision-price"
          onClick={() => edit({ entry: reference })}>{t.useDecisionPrice}</button>}
      </div>
      <div className="field-pair">
        <PriceField label={t.tpLabel} id="tp" value={p.tp} precision={session.quotePrecision} onDraft={tp => edit({ tp })} />
        <PriceField label={t.slLabel} id="sl" value={p.sl} precision={session.quotePrecision} onDraft={sl => edit({ sl })} />
      </div>
      <div className="evaluation-window">
        {free ? (
          <div className="fixed-horizon" data-testid="fixed-position-horizon">
            <span>{t.holding}</span>
            <strong>{session.access.position.freeBars}{t.bars}</strong>
            <small>{t.freeHorizon}</small>
          </div>
        ) : (
          <Numeric label={t.holding} id="max-bars" min={1} max={maxBars} step="1" value={p.maxBars}
            onChange={(maxBars) => edit({ maxBars })} />
        )}
        <small>{t.horizonScope}</small>
      </div>
      <div className="risk-summary">
        <span>{t.rr}</span>
        <strong>{m ? '1 : ' + num(m.rr) : '—'}</strong>
      </div>
      {m && (
        <div className="position-values">
          <div>
            <span>TP</span> +{price(m.gain, session.quotePrecision)} ({num(m.gainPct)}%){' '}
            {m.gainPips != null && ' / ' + num(m.gainPips) + ' pips'}
          </div>
          <div>
            <span>SL</span> −{price(m.loss, session.quotePrecision)} ({num(m.lossPct)}%){' '}
            {m.lossPips != null && ' / ' + num(m.lossPips) + ' pips'}
          </div>
          <div>
            {t.potential}{' '}
            <b>
              +{num(m.profit)} / −{num(m.lossAmount)}
            </b>
          </div>
        </div>
      )}
      <details className="cost-details">
        <summary>{t.costs}</summary>
        <label className="number-field">
          <span>{t.riskMode}</span>
          <select
            value={p.riskPercent != null ? 'ratio' : 'fixed'}
            onChange={(e) =>
              edit(
                e.target.value === 'fixed'
                  ? { riskPercent: undefined, equity: undefined }
                  : { riskPercent: 1, equity: 10000 },
              )
            }
          >
            <option value="fixed">{t.fixed}</option>
            <option value="ratio">{t.rate}</option>
          </select>
        </label>
        {p.riskPercent != null ? (
          <div className="field-pair">
            <Numeric
              label={t.equity}
              id="equity"
              value={p.equity}
              onChange={(equity) => edit({ equity })}
            />
            <Numeric
              label={t.riskRate}
              id="risk-rate"
              value={p.riskPercent}
              onChange={(riskPercent) => edit({ riskPercent })}
            />
          </div>
        ) : (
          <Numeric label={t.risk} id="risk" value={p.risk} onChange={(risk) => edit({ risk })} />
        )}
        <Numeric label={t.spread} id="spread" value={p.spread} onChange={(spread) => edit({ spread })} />
        <Numeric label={t.fee} id="fee" value={p.cost} onChange={(cost) => edit({ cost })} />
        <small>{t.positionInfo}</small>
      </details>
      {problem && <p className="error-line">{t.invalidPosition}</p>}
      <button
        className="action-primary"
        data-testid="confirm-position"
        disabled={!!problem}
        onClick={() => void session.confirmPosition()}
      >
        <Flag size={15} />
        {t.confirm}
      </button>
      <small className="muted">{t.simulated}</small>
    </div>
  );
}

const utc = (timestamp: number) => new Date(timestamp * 1000).toISOString();
const utcText = (timestamp: number) => utc(timestamp).slice(0, 16).replace('T', ' ') + ' UTC';

function PositionPlayback({ session, t, visibleThrough, viewPending }: {
  session: ReturnType<typeof useSession.getState>;
  t: Labels;
  visibleThrough: number;
  viewPending: boolean;
}) {
  const p = session.position;
  if (!p) return null;
  const fill = revealedPositionFill(session, visibleThrough);
  const elapsed = elapsedReplayBars(session, visibleThrough);
  const status = fill ? t.filledOrder : t.waitingFill;
  const editable = session.phase === 'replay';
  const disabled = viewPending || session.atReplayEnd;
  return (
    <div className="order-playback" data-testid="locked-position">
      <div className="order-status">
        <strong role="status" data-testid="position-entry-status" data-state={fill ? 'filled' : 'waiting'}>
          {status}
        </strong>
        <span>{t.lockedOrder}</span>
      </div>
      <div className="order-boundary">
        <span>{t.elapsedBars}</span>
        <strong data-testid="position-bars-progress">{elapsed} / {p.maxBars}</strong>
      </div>
      <progress aria-label={t.elapsedBars} max={p.maxBars} value={elapsed} />
      <div className="order-planned">
        <span>{p.side} · {orderName(p.orderKind, t)}</span>
        <strong>{price(p.entry, session.quotePrecision)}</strong>
        <span>{p.riskPercent == null ? t.risk : t.riskRate}</span>
        <strong>{price(p.riskPercent ?? p.risk, 2)}{p.riskPercent == null ? '' : '%'}</strong>
        {fill && (
          <>
            <span>{t.actualFill}</span>
            <strong data-testid="revealed-fill-price">{price(fill.price, session.quotePrecision)}</strong>
          </>
        )}
      </div>
      {editable && (
        <>
          <div className="field-pair">
            <PriceField label={t.tpLabel} id="replay-tp" value={p.tp} precision={session.quotePrecision}
              onBegin={session.beginExitEdit} onApply={tp => session.amendExits({ tp })} invalidText={t.invalidExitEdit} disabled={disabled} />
            <PriceField label={t.slLabel} id="replay-sl" value={p.sl} precision={session.quotePrecision}
              onBegin={session.beginExitEdit} onApply={sl => session.amendExits({ sl })} invalidText={t.invalidExitEdit} disabled={disabled} />
          </div>
          <small>{fill ? t.filledExitEdit : t.pendingExitEdit}</small>
          {fill && <button type="button" className="action-primary" data-testid="close-position" disabled={disabled}
            onClick={() => session.closePosition()}>{t.closePosition}</button>}
        </>
      )}
    </div>
  );
}
export function TradePanel({
  instrument,
  viewPending,
  visibleThrough,
  requestMode,
  openSettings,
  requestNextSet,
}: {
  instrument?: Instrument;
  viewPending: boolean;
  visibleThrough: number;
  requestMode: (m: Mode) => void;
  openSettings: () => void;
  requestNextSet: () => void;
}) {
  const s = useSession(),
    settings = useProfile((v) => v.settings),
    update = useProfile((v) => v.updateSettings);
  const t = copy[settings.language],
    q = s.question,
    done = s.phase === 'result',
    replay = s.phase === 'replay';
  const can = s.phase === 'decision',
    label = done
      ? t.result
      : replay
        ? t.replay
        : can
          ? t.decision
          : s.phase === 'grading'
            ? t.grading
            : t.working;
  const displayPrecision = s.mode === 'position' ? s.quotePrecision : instrument?.precision;
  const c = q?.anchor.c,
    result = done ? s.pending : null;
  const setLength = s.setLength;
  const setDone = s.index >= setLength;
  if (s.phase === 'set-summary') {
    const records = s.history.filter(record => record.mode === s.mode).slice(-setLength);
    const direction = summarizeDirection(records);
    const positions = summarizePositions(records);
    return (
      <aside className="control-panel" aria-label={t.setSummary}>
        <section className="outcome-card set-summary" data-testid="set-summary">
          <h2>{t.setSummary}</h2>
          <p>{s.mode === 'direction' ? t.directionSetCompleted : t.positionSetCompleted} · {setLength}</p>
          <div className="result-facts">
            {s.mode === 'direction'
              ? <><span>{t.accuracy}</span><strong>{direction.accuracy == null ? '—' : `${Math.round(100 * direction.accuracy)}%`}</strong></>
              : <><span>{t.netR}</span><strong>{price(positions.cumulativeR, 2)}</strong>
                <span>{t.expired}</span><strong>{positions.expired}</strong></>}
          </div>
          <button className="action-primary" data-testid="next-set" onClick={requestNextSet}>
            {t.nextSet}<ArrowRight size={16} />
          </button>
        </section>
      </aside>
    );
  }
  const positionNotes: Partial<Record<PositionReason, string>> = {
    mixed: t.fillMixed, gap: t.fillGap, missing: t.fillMissing, 'entry-gap': t.entryGap, 'entry-mixed': t.entryMixed,
  };
  const positionNote = result?.mode === 'position' ? positionNotes[result.result.reason] : undefined;
  const horizon = s.mode === 'position'
    ? (s.position?.maxBars ?? s.access.position.freeBars)
    : (q?.future.length ?? settings.prediction);
  return (
    <aside className="control-panel">
      <div className="panel-heading">
        <span className="panel-icon">
          <Target size={18} />
        </span>
        <h2>{t.controls}</h2>
      </div>
      <div className="mode-switch" aria-label={t.mode}>
        <button
          data-testid="mode-direction"
          aria-pressed={s.mode === 'direction'}
          onClick={() => requestMode('direction')}
        >
          <TrendingUp size={15} />
          {t.direction}
        </button>
        <button
          data-testid="mode-position"
          aria-pressed={s.mode === 'position'}
          onClick={() => requestMode('position')}
        >
          <Wallet size={15} />
          {t.position}
        </button>
      </div>
      <section className="question-card">
        <div className="question-label">
          <span>
            {t.exercise} <b>{String(s.index || 1).padStart(2, '0')}</b>{' '}
            <i>/ {String(setLength).padStart(2, '0')}</i>
          </span>
          <span className={'phase-label phase-' + s.phase}>
            <i />
            {label}
          </span>
        </div>
        <div className="progress-track">
          <span style={{ width: Math.min(100, (100 * (s.index || 1)) / setLength) + '%' }} />
        </div>
        <div className="question-facts">
          <span>{t.current}</span>
          <strong data-testid="decision-price">{price(c, displayPrecision)}</strong>
          {s.mode === 'position' && done && (
            <>
              <span>{t.holding}</span>
              <strong>{horizon}{t.bars}</strong>
            </>
          )}
          {s.mode === 'direction' && (
            <>
              <span>{t.horizon}</span>
              <button onClick={openSettings}>
                {horizon}
                {t.bars}
                <ChevronRight size={13} />
              </button>
            </>
          )}
        </div>
      </section>
      {can && s.mode === 'direction' && (
        <section className="decision-block">
          <h3>{t.pick}</h3>
          <p>
            {horizon}
            {t.prompt}
          </p>
          <div className="answer-buttons">
            {(
              [
                ['LONG', t.long, ArrowUpRight],
                ['SHORT', t.short, ArrowDownRight],
                ['STAY', t.stay, ArrowRight],
              ] as const
            ).map(([choice, label, Icon], i) => (
              <button
                className={'answer ' + choice.toLowerCase()}
                key={choice}
                data-testid={'answer-' + choice}
                onClick={() => s.answer(choice as Choice)}
              >
                <span className="answer-icon">
                  <Icon size={21} />
                </span>
                <span>
                  <strong>{choice}</strong>
                  <small>{label}</small>
                </span>
                <kbd>{i + 1}</kbd>
              </button>
            ))}
          </div>
        </section>
      )}
      {can && s.mode === 'position' && <PositionEditor instrument={instrument} t={t} />}
      {s.phase === 'grading' && (
        <>
          <div className="working-note" role="status">
            <Activity size={16} />
            {t.grading}
          </div>
          {s.mode === 'position' && <PositionPlayback session={s} t={t} visibleThrough={visibleThrough} viewPending={viewPending} />}
        </>
      )}
      {replay && (
        <section className="replay-card">
          <h3>
            <Play size={16} />
            {t.replay} <span>{s.chosen}</span>
          </h3>
          {s.mode === 'position'
            ? <PositionPlayback session={s} t={t} visibleThrough={visibleThrough} viewPending={viewPending} />
            : <div className="order-boundary">
                <span>{t.elapsedBars}</span>
                <strong data-testid="direction-bars-progress">{elapsedReplayBars(s, visibleThrough)} / {horizon}</strong>
              </div>}
          <div className="replay-controls">
            <button
              data-testid="replay-toggle"
              aria-label={s.playback === 'paused' ? t.replayPlay : t.pause}
              onClick={() => s.setPlayback(s.playback === 'paused' ? 'normal' : 'paused')}
            >
              {s.playback === 'paused' ? <Play /> : <Pause />}
            </button>
            <button
              data-testid="replay-step"
              aria-label={t.step}
              disabled={viewPending}
              onClick={() => {
                s.setPlayback('paused');
                s.advance();
              }}
            >
              <StepForward />
            </button>
            <select
              aria-label={t.speed}
              value={settings.speed}
              onChange={(e) => update({ speed: Number(e.target.value) })}
            >
              {[0.25, 0.5, 1, 2, 4, 8].map((x) => (
                <option key={x} value={x}>
                  {x}×
                </option>
              ))}
            </select>
          </div>
          <button className="action-primary" data-testid="replay-end" aria-pressed={s.playback === 'fast'}
            onClick={() => s.setPlayback(s.playback === 'fast' ? 'paused' : 'fast')}>
            {s.playback === 'fast' ? <Pause size={16} /> : <FastForward size={16} />}
            {s.playback === 'fast' ? t.pauseFastForward : t.fastForward}
          </button>
        </section>
      )}
      {result && (
        <section className="outcome-card" aria-live="polite">
          <div className="result-caption">
            {t.result} · {s.chosen}
          </div>
          <h3 data-testid="grade">{outcome(result, t)}</h3>
          <div className="result-facts">
            {result.mode === 'direction' && (
              <>
                <span>{t.endPrice}</span>
                <strong>{price(result.result.exit, instrument?.precision)}</strong>
                <span>{t.change}</span>
                <strong>{priceDifference(result.result.exit, result.result.entry, instrument?.precision)}</strong>
                <span>%</span>
                <strong>{price(result.result.changePct, 3)}%</strong>
              </>
            )}
            {result.mode === 'position' && (
              <>
                <span>{t.orderKind}</span>
                <strong>{orderName(result.result.orderKind, t)}</strong>
                <span>{t.plannedEntry}</span>
                <strong data-testid="result-planned-entry">{price(result.result.entry, displayPrecision)}</strong>
                {result.result.entryStatus === 'filled' && result.result.fillAt !== null && (
                  <>
                    <span>{t.actualFill}</span>
                    <strong data-testid="result-fill-price">{price(result.result.fillPrice, displayPrecision)}</strong>
                    <span>{t.fillTime}</span>
                    <time data-testid="result-fill-time" dateTime={utc(result.result.fillAt)}>{utcText(result.result.fillAt)}</time>
                  </>
                )}
                {result.result.entryStatus === 'uncertain' && <strong className="result-uncertain">{t.uncertainFill}</strong>}
                <span>{t.finishedAt}</span>
                <time data-testid="result-end-time" dateTime={utc(result.result.end)}>{utcText(result.result.end)}</time>
                {result.result.exit !== null && <><span>{t.endPrice}</span><strong>{price(result.result.exit, displayPrecision)}</strong></>}
                {result.result.r !== null && <><span>R</span><strong>{price(result.result.r, 2)}</strong></>}
                {result.result.pnl !== null && <><span>{t.potential}</span><strong>{price(result.result.pnl, 2)}</strong></>}
              </>
            )}
          </div>
          {positionNote && <p className="fill-note">{positionNote}</p>}
          <button
            className="action-primary"
            data-testid="next-question"
            onClick={() => setDone ? s.showSetSummary() : void s.load()}
          >
            {setDone ? t.setSummary : t.next}
            <ArrowRight size={16} />
          </button>
        </section>
      )}
      {s.notice && (
        <p className="error-line" role="alert">
          {s.notice.startsWith('position') ? t.invalidPosition : /eligible|horizon|range/.test(s.notice) ? t.eligible : t.localError}
        </p>
      )}
      {s.mode === 'direction' && (
        <div className="panel-end">
          <Keyboard size={13} />
          <span>{t.keyboardHint}</span>
        </div>
      )}
    </aside>
  );
}
