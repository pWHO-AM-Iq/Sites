import { useState } from 'react';
import {
  defaultIndicator,
  INDICATOR_KINDS,
  PRICE_SOURCES,
  validateIndicator,
  type IndicatorKind,
  type IndicatorSettings,
  type PriceSource,
} from '../../engines/indicators';
import { useProfile } from '../../stores/profile';
import { Dialog, useDialogText } from './Dialog';

const names: Record<IndicatorKind, string> = {
  SMA: 'SMA',
  EMA: 'EMA',
  BB: 'Bollinger Bands',
  RSI: 'RSI',
  MACD: 'MACD',
  ATR: 'ATR',
  STOCH: 'Stochastic Oscillator',
};

function IndicatorEditor({
  indicator,
  onSave,
  onRemove,
}: {
  indicator: IndicatorSettings;
  onSave: (value: IndicatorSettings) => void;
  onRemove: () => void;
}) {
  const [draft, setDraft] = useState(indicator);
  const text = useDialogText();
  const valid = validateIndicator(draft);
  const dirty = Object.keys(draft).some(
    (key) => draft[key as keyof IndicatorSettings] !== indicator[key as keyof IndicatorSettings],
  );

  function change<K extends keyof IndicatorSettings>(key: K, value: IndicatorSettings[K]) {
    setDraft((previous) => ({ ...previous, [key]: value }));
  }

  function numeric(
    key: 'period' | 'deviations' | 'fast' | 'slow' | 'signal' | 'smoothK' | 'smoothD',
    label: string,
    fallback?: number,
  ) {
    const value = draft[key] ?? fallback;
    return (
      <label>
        {label}
        <input
          type="number"
          required
          min={key === 'deviations' ? 0.01 : 1}
          max={10000}
          step={key === 'deviations' ? 'any' : 1}
          value={Number.isNaN(value) ? '' : value}
          onChange={(event) => change(key, event.currentTarget.valueAsNumber)}
        />
      </label>
    );
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) onSave(draft);
      }}
    >
      <fieldset>
        <legend>
          {names[indicator.kind]} {indicator.slow ?? indicator.period}
        </legend>
        <div className="tt-form-grid">
          {draft.kind === 'MACD' ? (
            <>
              {numeric('fast', text.fast, 12)}
              {numeric('slow', text.slow, draft.period)}
              {numeric('signal', text.signal, 9)}
            </>
          ) : (
            numeric('period', text.period)
          )}
          {draft.kind === 'BB' && numeric('deviations', text.stdDev, 2)}
          {draft.kind === 'STOCH' && (
            <>
              {numeric('smoothK', `%K · ${text.smoothing}`, 3)}
              {numeric('smoothD', `%D · ${text.smoothing}`, 3)}
            </>
          )}
          <label>
            {text.source}
            <select
              value={draft.source}
              onChange={(event) => change('source', event.target.value as PriceSource)}
            >
              {PRICE_SOURCES.map((source) => (
                <option key={source} value={source}>
                  {text[source === 'close' ? 'closePrice' : source]}
                </option>
              ))}
            </select>
          </label>
          <label>
            {text.color}
            <input
              type="color"
              value={draft.color}
              onChange={(event) => change('color', event.target.value)}
            />
          </label>
          <label>
            {text.width}
            <select value={draft.width} onChange={(event) => change('width', Number(event.target.value))}>
              {[1, 2, 3, 4].map((width) => (
                <option key={width}>{width}</option>
              ))}
            </select>
          </label>
          <label className="tt-checkbox">
            <input
              type="checkbox"
              checked={draft.enabled}
              onChange={(event) => {
                change('enabled', event.target.checked);
                onSave({ ...indicator, enabled: event.target.checked });
              }}
            />
            {text.visible}
          </label>
        </div>
        {!valid && (
          <p className="tt-error" role="alert">
            {text.invalidIndicator}
          </p>
        )}
        <div className="tt-dialog-controls tt-indicator-actions">
          <button type="button" className="tt-danger" onClick={onRemove}>
            {text.remove}
          </button>
          <button type="submit" className="tt-accent" disabled={!valid || !dirty}>
            {text.saveIndicator}
          </button>
        </div>
      </fieldset>
    </form>
  );
}

export function IndicatorsDialog({ onClose }: { onClose: () => void }) {
  const [kind, setKind] = useState<IndicatorKind>('EMA');
  const indicators = useProfile((state) => state.indicators);
  const setIndicators = useProfile((state) => state.setIndicators);
  const text = useDialogText();
  return (
    <Dialog title={text.indicators} onClose={onClose}>
      <div className="tt-dialog-body">
        <form
          className="tt-dialog-controls"
          onSubmit={(event) => {
            event.preventDefault();
            setIndicators([...indicators, defaultIndicator(kind)]);
          }}
        >
          <label>
            {text.indicators}
            <select value={kind} onChange={(event) => setKind(event.target.value as IndicatorKind)}>
              {INDICATOR_KINDS.map((value) => (
                <option key={value} value={value}>
                  {names[value]}
                </option>
              ))}
            </select>
          </label>
          <button className="tt-accent" type="submit">
            {text.add}
          </button>
        </form>
        {indicators.length === 0 && <p className="tt-muted">{text.noIndicators}</p>}
        {indicators.map((indicator) => (
          <IndicatorEditor
            key={indicator.id}
            indicator={indicator}
            onSave={(value) =>
              setIndicators(indicators.map((item) => (item.id === value.id ? value : item)))
            }
            onRemove={() => setIndicators(indicators.filter((item) => item.id !== indicator.id))}
          />
        ))}
        <p className="tt-muted">{text.volumeUnavailable}</p>
      </div>
    </Dialog>
  );
}
