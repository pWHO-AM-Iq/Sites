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
  SkipForward,
  StepForward,
  Target,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { positionMetrics, validatePosition, type PositionReason, type PositionSettings, type TrainingRecord } from '../engines';
import { validatePositionBars } from '../app/subscription';
import { copy, type Labels } from '../i18n/workspace';
import { useProfile } from '../stores/profile';
import { elapsedPositionBars, revealedPositionFill, useSession, type Mode, type Choice } from '../stores/session';
import type { Instrument } from '../data/schema';

import { price, priceDifference } from './prices';
export function outcome(record: TrainingRecord, t: Labels) {
  const labels = {
    correct: t.correct,
    incorrect: t.incorrect,
    stay: t.skipped,
    tie: t.tie,
    tp: t.good,
    sl: t.stopped,
    timeout: t.timeout,
    expired: t.expired,
    ambiguous: t.ambiguous,
  };
  return labels[record.result.outcome];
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
  const edit = (delta: Partial<PositionSettings>) => session.setPosition(delta);
  const free = session.access.subscription === 'free';
  const maxBars = session.access.position.paidMaxBars;
  let m = null;
  try {
    validatePositionBars(session.access, p.maxBars);
    if (!validatePosition(p, session.question?.anchor.c)) m = positionMetrics(p, instrument?.pip);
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
        <div className="side-switch" role="group" aria-label={t.orderKind}>
          {(['limit', 'stop'] as const).map((kind) => (
            <button
              type="button"
              key={kind}
              data-testid={'order-' + kind}
              aria-pressed={p.orderKind === kind}
              className={p.orderKind === kind ? 'order-selected' : ''}
              onClick={() => session.setOrderKind(kind)}
            >
              {kind === 'limit' ? t.orderLimit : t.orderStop}
            </button>
          ))}
        </div>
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
      <Numeric label={t.plannedEntry} id="entry" value={p.entry} onChange={(entry) => edit({ entry })} />
      <small>{(p.side === 'LONG') === (p.orderKind === 'stop') ? t.triggerAbove : t.triggerBelow}</small>
      <div className="field-pair">
        <Numeric label={t.tpLabel} id="tp" value={p.tp} onChange={(tp) => edit({ tp })} />
        <Numeric label={t.slLabel} id="sl" value={p.sl} onChange={(sl) => edit({ sl })} />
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
            <span>TP</span> +{price(m.gain, instrument?.precision)} ({num(m.gainPct)}%){' '}
            {m.gainPips != null && ' / ' + num(m.gainPips) + ' pips'}
          </div>
          <div>
            <span>SL</span> −{price(m.loss, instrument?.precision)} ({num(m.lossPct)}%){' '}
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

function PositionPlayback({ session, instrument, t }: {
  session: ReturnType<typeof useSession.getState>;
  instrument?: Instrument;
  t: Labels;
}) {
  const p = session.position;
  if (!p) return null;
  const fill = revealedPositionFill(session);
  const elapsed = elapsedPositionBars(session);
  const status = fill ? t.filledOrder : t.waitingFill;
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
        <span>{p.side} · {p.orderKind === 'limit' ? t.orderLimit : t.orderStop}</span>
        <strong>{price(p.entry, instrument?.precision)}</strong>
        <span>{t.tpLabel}</span>
        <strong>{price(p.tp, instrument?.precision)}</strong>
        <span>{t.slLabel}</span>
        <strong>{price(p.sl, instrument?.precision)}</strong>
        <span>{p.riskPercent == null ? t.risk : t.riskRate}</span>
        <strong>{price(p.riskPercent ?? p.risk, 2)}{p.riskPercent == null ? '' : '%'}</strong>
        {fill && (
          <>
            <span>{t.actualFill}</span>
            <strong data-testid="revealed-fill-price">{price(fill.price, instrument?.precision)}</strong>
          </>
        )}
      </div>
    </div>
  );
}
export function TradePanel({
  instrument,
  requestMode,
  openSettings,
}: {
  instrument?: Instrument;
  requestMode: (m: Mode) => void;
  openSettings: () => void;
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
  const c = q?.anchor.c,
    result = done ? s.pending : null;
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
            <i>/ {String(settings.questionCount).padStart(2, '0')}</i>
          </span>
          <span className={'phase-label phase-' + s.phase}>
            <i />
            {label}
          </span>
        </div>
        <div className="progress-track">
          <span style={{ width: Math.min(100, (100 * (s.index || 1)) / settings.questionCount) + '%' }} />
        </div>
        <div className="question-facts">
          <span>{t.current}</span>
          <strong data-testid="decision-price">{price(c, instrument?.precision)}</strong>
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
          {s.mode === 'position' && <PositionPlayback session={s} instrument={instrument} t={t} />}
        </>
      )}
      {replay && (
        <section className="replay-card">
          <h3>
            <Play size={16} />
            {t.replay} <span>{s.chosen}</span>
          </h3>
          {s.mode === 'position' && <PositionPlayback session={s} instrument={instrument} t={t} />}
          <div className="replay-controls">
            <button
              data-testid="replay-toggle"
              aria-label={s.playing ? t.pause : t.replayPlay}
              onClick={() => s.setPlaying(!s.playing)}
            >
              {s.playing ? <Pause /> : <Play />}
            </button>
            <button
              data-testid="replay-step"
              aria-label={t.step}
              onClick={() => {
                s.setPlaying(false);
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
          <button className="action-primary" data-testid="replay-end" onClick={() => s.advance(true)}>
            <SkipForward size={16} />
            {t.instant}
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
                <strong>{result.result.orderKind === 'limit' ? t.orderLimit : t.orderStop}</strong>
                <span>{t.plannedEntry}</span>
                <strong data-testid="result-planned-entry">{price(result.result.entry, instrument?.precision)}</strong>
                {result.result.entryStatus === 'filled' && result.result.fillAt !== null && (
                  <>
                    <span>{t.actualFill}</span>
                    <strong data-testid="result-fill-price">{price(result.result.fillPrice, instrument?.precision)}</strong>
                    <span>{t.fillTime}</span>
                    <time data-testid="result-fill-time" dateTime={utc(result.result.fillAt)}>{utcText(result.result.fillAt)}</time>
                  </>
                )}
                {result.result.entryStatus === 'uncertain' && <strong className="result-uncertain">{t.uncertainFill}</strong>}
                <span>{t.finishedAt}</span>
                <time data-testid="result-end-time" dateTime={utc(result.result.end)}>{utcText(result.result.end)}</time>
                {result.result.exit !== null && <><span>{t.endPrice}</span><strong>{price(result.result.exit, instrument?.precision)}</strong></>}
                {result.result.r !== null && <><span>R</span><strong>{price(result.result.r, 2)}</strong></>}
                {result.result.pnl !== null && <><span>{t.potential}</span><strong>{price(result.result.pnl, 2)}</strong></>}
              </>
            )}
          </div>
          {positionNote && <p className="fill-note">{positionNote}</p>}
          <button
            className="action-primary"
            data-testid="next-question"
            onClick={() => void s.load(s.index >= settings.questionCount)}
          >
            {s.index >= settings.questionCount ? t.restart : t.next}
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
