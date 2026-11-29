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
import { positionMetrics, validatePosition, type PositionSettings, type TrainingRecord } from '../engines';
import { copy, type Labels } from '../i18n/workspace';
import { useProfile } from '../stores/profile';
import { useSession, type Mode, type Choice } from '../stores/session';
import type { Instrument } from '../data/schema';

export function price(value: number | null | undefined, precision?: number | null) {
  if (value == null || !Number.isFinite(value)) return '—';
  return value.toLocaleString(
    'en-US',
    precision == null
      ? { maximumSignificantDigits: 12 }
      : { minimumFractionDigits: Math.min(precision, 12), maximumFractionDigits: Math.min(precision, 12) },
  );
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
  const problem = validatePosition(p);
  const m = problem ? null : positionMetrics(p, instrument?.pip);
  const num = (x: number | null | undefined) => price(x, 2);
  return (
    <div className="position-editor">
      <div className="side-switch">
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
      <Numeric label={t.entry} id="entry" value={p.entry} onChange={(entry) => edit({ entry })} />
      <div className="field-pair">
        <Numeric label={t.tpLabel} id="tp" value={p.tp} onChange={(tp) => edit({ tp })} />
        <Numeric label={t.slLabel} id="sl" value={p.sl} onChange={(sl) => edit({ sl })} />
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
        <Numeric
          label={t.holding}
          id="max-bars"
          min={1}
          max={5000}
          step="1"
          value={p.maxBars}
          onChange={(maxBars) => edit({ maxBars })}
        />
        <Numeric label={t.spread} id="spread" value={p.spread} onChange={(spread) => edit({ spread })} />
        <Numeric label={t.fee} id="fee" value={p.cost} onChange={(cost) => edit({ cost })} />
        <small>{t.positionInfo}</small>
      </details>
      {(problem || p.maxBars > 5000) && <p className="error-line">{t.invalidPosition}</p>}
      <button
        className="action-primary"
        data-testid="confirm-position"
        disabled={!!problem || p.maxBars > 5000}
        onClick={() => void session.confirmPosition()}
      >
        <Flag size={15} />
        {t.confirm}
      </button>
      <small className="muted">{t.simulated}</small>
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
  const horizon =
    s.mode === 'position' && s.position ? s.position.maxBars : (q?.future.length ?? settings.prediction);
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
          <span>{s.mode === 'position' ? t.holding : t.horizon}</span>
          <button onClick={openSettings}>
            {horizon}
            {t.bars}
            <ChevronRight size={13} />
          </button>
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
        <div className="working-note" role="status">
          <Activity size={16} />
          {t.grading}
        </div>
      )}
      {replay && (
        <section className="replay-card">
          <h3>
            <Play size={16} />
            {t.replay} <span>{s.chosen}</span>
          </h3>
          <div className="replay-controls">
            <button
              aria-label={s.playing ? t.pause : t.replayPlay}
              onClick={() => s.setPlaying(!s.playing)}
            >
              {s.playing ? <Pause /> : <Play />}
            </button>
            <button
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
            <span>{t.endPrice}</span>
            <strong>{price(result.result.exit, instrument?.precision)}</strong>
            <span>{result.mode === 'direction' ? t.change : 'R'}</span>
            <strong>
              {result.mode === 'direction'
                ? price(result.result.delta, instrument?.precision)
                : price(result.result.r, 2)}
            </strong>
            {result.mode === 'direction' && (
              <>
                <span>%</span>
                <strong>{price(result.result.changePct, 3)}%</strong>
              </>
            )}
            {result.mode === 'position' && (
              <>
                <span>{t.potential}</span>
                <strong>{price(result.result.pnl, 2)}</strong>
              </>
            )}
          </div>
          {result.mode === 'position' && ['mixed', 'gap', 'missing'].includes(result.result.reason) && (
            <p className="fill-note">
              {result.result.reason === 'mixed'
                ? t.fillMixed
                : result.result.reason === 'gap'
                  ? t.fillGap
                  : t.fillMissing}
            </p>
          )}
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
          {s.notice.startsWith('position-') ? t.invalidPosition : t.eligible}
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
