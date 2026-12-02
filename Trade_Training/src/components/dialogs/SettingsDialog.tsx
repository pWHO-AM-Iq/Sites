import { useState } from 'react';
import { FRAMES, type Frame } from '../../data/schema';
import { indicatorWarmup } from '../../engines/indicators';
import {
  PREDICTIONS,
  REPLAY_SPEEDS,
  SETTINGS_LIMITS,
  type Settings,
  useProfile,
  validSettings,
} from '../../stores/profile';
import { Dialog, useDialogText } from './Dialog';
import type { Mode } from '../../stores/session';

export function SettingsDialog({
  mode,
  orderLocked,
  onClose,
  onSave,
}: {
  mode: Mode;
  orderLocked: boolean;
  onClose: () => void;
  onSave: (settings: Settings) => void;
}) {
  const stored = useProfile((state) => state.settings);
  const indicators = useProfile((state) => state.indicators);
  const [initial] = useState(stored);
  const [draft, setDraft] = useState(initial);
  const text = useDialogText();
  const invalidDates = Boolean(draft.sampleStart && draft.sampleEnd && draft.sampleStart > draft.sampleEnd);
  const recommendedWarmup = Math.max(
    0,
    ...indicators.filter(({ enabled }) => enabled).map((indicator) => indicatorWarmup(indicator) - 1),
  );
  function change<K extends keyof Settings>(key: K, value: Settings[K]) {
    setDraft((previous) => ({ ...previous, [key]: value }));
  }

  const numeric = (key: keyof typeof SETTINGS_LIMITS) => (
    <label>
      {text[key]}
      <input
        type="number"
        required
        {...SETTINGS_LIMITS[key]}
        value={Number.isNaN(draft[key]) ? '' : draft[key]}
        onChange={(event) => change(key, event.currentTarget.valueAsNumber)}
      />
    </label>
  );

  return (
    <Dialog title={text.settings} onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (invalidDates) return;
          const edited = Object.entries(draft).filter(
            ([key, value]) => initial[key as keyof Settings] !== value,
          );
          const latest = useProfile.getState().settings;
          const settings = { ...latest, ...Object.fromEntries(edited) };
          if (validSettings(settings)) onSave(settings);
        }}
      >
        <div className="tt-dialog-body">
          <fieldset>
            <legend>{text.appearance}</legend>
            <div className="tt-form-grid">
              <label>
                {text.language}
                <select
                  value={draft.language}
                  onChange={(event) => change('language', event.target.value as Settings['language'])}
                >
                  <option value="ja" lang="ja">
                    日本語
                  </option>
                  <option value="en" lang="en">
                    English
                  </option>
                </select>
              </label>
              <label>
                {text.theme}
                <select
                  value={draft.theme}
                  onChange={(event) => change('theme', event.target.value as Settings['theme'])}
                >
                  <option value="dark">{text.dark}</option>
                  <option value="light">{text.light}</option>
                </select>
              </label>
            </div>
          </fieldset>
          <fieldset>
            <legend>{text.training}</legend>
            <div className="tt-form-grid">
              {(['baseFrame', 'displayFrame'] as const).map((key) => (
                <label key={key}>
                  {text[key]}
                  <select value={draft[key]} onChange={(event) => change(key, event.target.value as Frame)}>
                    {FRAMES.map((frame) => (
                      <option key={frame}>{frame}</option>
                    ))}
                  </select>
                </label>
              ))}
              {numeric('history')}
              {numeric('warmup')}
              {mode === 'direction' && (
                <label>
                  {text.prediction}
                  <select
                    value={draft.prediction}
                    onChange={(event) => change('prediction', Number(event.target.value))}
                  >
                    {PREDICTIONS.map((period) => (
                      <option key={period}>{period}</option>
                    ))}
                  </select>
                </label>
              )}
              {numeric('directionSetLength')}
              {numeric('positionSetLength')}
              <label>
                {text.speed}
                <select
                  value={draft.speed}
                  onChange={(event) => change('speed', Number(event.target.value))}
                >
                  {REPLAY_SPEEDS.map((speed) => (
                    <option key={speed} value={speed}>
                      {speed}×
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {text.ambiguity}
                <select
                  value={draft.ambiguity}
                  disabled={orderLocked}
                  onChange={(event) => change('ambiguity', event.target.value as Settings['ambiguity'])}
                >
                  <option value="ambiguous">{text.ambiguous}</option>
                  <option value="stop-first">{text.stopFirst}</option>
                </select>
              </label>
              <label className="tt-checkbox">
                <input
                  type="checkbox"
                  checked={draft.hideTime}
                  onChange={(event) => change('hideTime', event.target.checked)}
                />
                {text.hideTime}
              </label>
            </div>
            {(draft.directionSetLength !== stored.directionSetLength || draft.positionSetLength !== stored.positionSetLength) && (
              <p className="tt-muted">{text.nextSetLength}</p>
            )}
            {draft.warmup < recommendedWarmup && (
              <p className="tt-muted">{text.warmupWarning(recommendedWarmup)}</p>
            )}
          </fieldset>
          <fieldset>
            <legend>{text.sampling}</legend>
            <div className="tt-form-grid">
              <label>
                {text.sampleStart}
                <input
                  type="date"
                  value={draft.sampleStart}
                  onChange={(event) => change('sampleStart', event.target.value)}
                />
              </label>
              <label>
                {text.sampleEnd}
                <input
                  type="date"
                  value={draft.sampleEnd}
                  onChange={(event) => change('sampleEnd', event.target.value)}
                />
              </label>
            </div>
            <p className={invalidDates ? 'tt-error' : 'tt-muted'} role={invalidDates ? 'alert' : undefined}>
              {invalidDates ? text.rangeError : text.dates}
            </p>
            <label className="tt-checkbox">
              <input
                type="checkbox"
                checked={draft.randomSymbol}
                onChange={(event) => change('randomSymbol', event.target.checked)}
              />
              {text.randomSymbol}
            </label>
          </fieldset>
        </div>
        <footer className="tt-dialog-footer">
          <button type="button" onClick={onClose}>
            {text.cancel}
          </button>
          <button className="tt-accent" type="submit" disabled={invalidDates}>
            {text.apply}
          </button>
        </footer>
      </form>
    </Dialog>
  );
}
