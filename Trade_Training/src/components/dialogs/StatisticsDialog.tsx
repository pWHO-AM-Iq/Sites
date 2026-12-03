import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  summarizeDirection,
  summarizePositions,
  type DirectionMetrics,
  type DirectionSummary,
  type PositionSummary,
} from '../../engines/statistics';
import {
  exportProfileResults,
  importProfileResults,
  profileSource,
  useProfile,
} from '../../stores/profile';
import { Dialog, useDialogText } from './Dialog';
import type { DialogText, DialogTextKey } from './text';

type Format = (value: number | null) => string;
type Metrics = [DialogTextKey, number | null, Format?][];

function MetricGrid({ metrics, text, number }: { metrics: Metrics; text: DialogText; number: Format }) {
  return (
    <dl className="tt-metrics">
      {metrics.map(([key, value, format = number]) => (
        <div key={key}>
          <dt>{text[key]}</dt>
          <dd>{format(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

function DirectionBreakdown({
  title,
  items,
  text,
  number,
  percent,
}: {
  title: string;
  items: Record<string, DirectionMetrics | undefined>;
  text: DialogText;
  number: Format;
  percent: Format;
}) {
  const rows = Object.entries(items);
  if (rows.length === 0) return null;
  return (
    <details className="tt-results">
      <summary>{title}</summary>
      <div className="tt-results-table">
        <table aria-label={title}>
          <thead>
            <tr>
              <th scope="col">{title}</th>
              <th scope="col">{text.answers}</th>
              <th scope="col">{text.correct}</th>
              <th scope="col">{text.incorrect}</th>
              <th scope="col">{text.skipped}</th>
              <th scope="col">{text.draws}</th>
              <th scope="col">{text.accuracy}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(
              ([key, value]) =>
                value && (
                  <tr key={key}>
                    <th scope="row">{key}</th>
                    {[value.total, value.correct, value.incorrect, value.stay, value.tie].map(
                      (count, index) => (
                        <td key={index}>{number(count)}</td>
                      ),
                    )}
                    <td>{percent(value.accuracy)}</td>
                  </tr>
                ),
            )}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function DirectionStats({
  data,
  text,
  number,
  percent,
  seconds,
}: {
  data: DirectionSummary;
  text: DialogText;
  number: Format;
  percent: Format;
  seconds: Format;
}) {
  const metrics: Metrics = [
    ['answers', data.total],
    ['correct', data.correct],
    ['incorrect', data.incorrect],
    ['skipped', data.stay],
    ['draws', data.tie],
    ['accuracy', data.accuracy, percent],
    ['skipRate', data.stayRate, percent],
    ['streak', data.currentStreak],
    ['bestStreak', data.longestStreak],
    ['averageTime', data.avgAnswerMs, seconds],
    ['averageStayMove', data.avgStayAbsChangePct === null ? null : data.avgStayAbsChangePct / 100, percent],
  ];
  return (
    <>
      <MetricGrid metrics={metrics} text={text} number={number} />
      <DirectionBreakdown
        title={text.bySymbol}
        items={data.bySymbol}
        text={text}
        number={number}
        percent={percent}
      />
      <DirectionBreakdown
        title={text.byFrame}
        items={data.byFrame}
        text={text}
        number={number}
        percent={percent}
      />
    </>
  );
}

function PositionStats({
  data,
  text,
  number,
  percent,
}: {
  data: PositionSummary;
  text: DialogText;
  number: Format;
  percent: Format;
}) {
  const metrics: Metrics = [
    ['orders', data.orders],
    ['trades', data.total],
    ['completedTrades', data.completed],
    ['expiredOrders', data.expired],
    ['uncertainOrders', data.uncertain],
    ['winRate', data.winRate, percent],
    ['averageWin', data.avgProfit],
    ['averageLoss', data.avgLoss],
    ['net', data.cumulativePnl],
    ['cumulativeR', data.cumulativeR],
    ['averageRR', data.avgRR],
    ['profitFactor', data.profitFactor],
    ['expectancy', data.expectancy],
    ['drawdown', data.maxDrawdown],
    ['longestWins', data.maxWinStreak],
    ['longestLosses', data.maxLossStreak],
    ['tp', data.tp],
    ['sl', data.sl],
    ['timeout', data.timeout],
    ['uncertainExits', data.ambiguous],
  ];
  if (data.manual > 0) metrics.push(['manualExits', data.manual]);
  return <MetricGrid metrics={metrics} text={text} number={number} />;
}

export function StatisticsDialog({ onClose }: { onClose: () => void }) {
  const [mode, setMode] = useState<'direction' | 'position'>('direction');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [status, setStatus] = useState<'badFile' | 'importComplete' | 'wrongSource' | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const cancelDelete = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (confirmDelete) cancelDelete.current?.focus();
  }, [confirmDelete]);
  const results = useProfile((state) => state.results);
  const importResults = useProfile((state) => state.importResults);
  const clearResults = useProfile((state) => state.clearResults);
  const persistenceError = useProfile((state) => state.persistenceError);
  const language = useProfile((state) => state.settings.language);
  const text = useDialogText();
  const direction = useMemo(() => summarizeDirection(results), [results]);
  const positions = useMemo(() => summarizePositions(results), [results]);
  const numberFormat = new Intl.NumberFormat(language, { maximumFractionDigits: 2 });
  const percentFormat = new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 2 });
  const secondsFormat = new Intl.NumberFormat(language, {
    style: 'unit',
    unit: 'second',
    maximumFractionDigits: 2,
  });
  const number: Format = (value) =>
    value === null || !Number.isFinite(value) ? '—' : numberFormat.format(value);
  const percent: Format = (value) =>
    value === null || !Number.isFinite(value) ? '—' : percentFormat.format(value);
  const seconds: Format = (value) =>
    value === null || !Number.isFinite(value) ? '—' : secondsFormat.format(value / 1000);

  function download() {
    const url = URL.createObjectURL(
      new Blob([exportProfileResults(results)], { type: 'application/json' }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = `trade-training-${profileSource}-results.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    try {
      if (file.size > 16_000_000) throw new RangeError('history-size');
      importResults(importProfileResults(await file.text()));
      setStatus('importComplete');
    } catch (error) {
      setStatus(
        error instanceof RangeError && error.message === 'history-source' ? 'wrongSource' : 'badFile',
      );
    }
  }

  return (
    <Dialog title={text.stats} onClose={onClose}>
      <div className="tt-dialog-body">
        <p className="tt-muted">
          {text[profileSource === 'fixture' ? 'fixtureResults' : 'historicalResults']}
        </p>
        <p className="tt-muted">{text.localHistory}</p>
        <div className="tt-segment">
          {(['direction', 'position'] as const).map((value) => (
            <button key={value} type="button" aria-pressed={mode === value} onClick={() => setMode(value)}>
              {text[value]}
            </button>
          ))}
        </div>
        {mode === 'direction' ? (
          <DirectionStats
            data={direction}
            text={text}
            number={number}
            percent={percent}
            seconds={seconds}
          />
        ) : (
          <PositionStats data={positions} text={text} number={number} percent={percent} />
        )}
        {status && (
          <p
            role={status === 'importComplete' ? 'status' : 'alert'}
            className={status === 'importComplete' ? undefined : 'tt-error'}
          >
            {text[status]}
          </p>
        )}
        {persistenceError && (
          <p role="alert" className="tt-error">
            {text.storageError}
          </p>
        )}
        {confirmDelete && (
          <div className="tt-clear-results">
            <p className="tt-error" role="alert">
              {text.clearConfirm}
            </p>
            <div className="tt-segment">
              <button type="button" ref={cancelDelete} onClick={() => setConfirmDelete(false)}>
                {text.cancel}
              </button>
              <button
                type="button"
                className="tt-danger"
                onClick={() => {
                  clearResults();
                  setStatus(null);
                  setConfirmDelete(false);
                }}
              >
                {text.clearAll}
              </button>
            </div>
          </div>
        )}
      </div>
      <footer className="tt-dialog-footer">
        <button type="button" onClick={download}>
          {text.export}
        </button>
        <input ref={fileInput} type="file" accept=".json,application/json" hidden onChange={upload} />
        <button type="button" onClick={() => fileInput.current?.click()}>
          {text.import}
        </button>
        <button
          type="button"
          className="tt-danger"
          disabled={results.length === 0 || confirmDelete}
          onClick={() => setConfirmDelete(true)}
        >
          {text.clear}
        </button>
      </footer>
    </Dialog>
  );
}
