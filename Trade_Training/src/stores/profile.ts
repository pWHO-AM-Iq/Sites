import { create } from 'zustand';
import { FRAMES, type Frame } from '../data/schema';
import { defaultIndicator, validateIndicator, type IndicatorSettings } from '../engines/indicators';
import { importRecords, mergeRecords, parseRecord, type TrainingRecord } from '../engines/statistics';
import { profileSource, readProfile, updateProfile } from './profile-db';
import { DEFAULT_SET_LENGTHS, migrateSetLengths, SET_LENGTH_LIMITS, type SetLengths } from '../app/setPolicy';
export { profileSource } from './profile-db';

export interface Settings extends SetLengths {
  language: 'ja' | 'en';
  theme: 'dark' | 'light';
  symbol: string;
  baseFrame: Frame;
  displayFrame: Frame;
  history: number;
  warmup: number;
  prediction: number;
  hideTime: boolean;
  speed: number;
  sampleStart: string;
  sampleEnd: string;
  randomSymbol: boolean;
  ambiguity: 'ambiguous' | 'stop-first';
}

export const DEFAULT_SETTINGS: Settings = {
  language: 'ja',
  theme: 'dark',
  symbol: 'XAUUSD',
  baseFrame: 'M5',
  displayFrame: 'M5',
  history: 200,
  warmup: 100,
  prediction: 10,
  ...DEFAULT_SET_LENGTHS,
  hideTime: true,
  speed: 1,
  sampleStart: '',
  sampleEnd: '',
  randomSymbol: false,
  ambiguity: 'ambiguous',
};
export const SETTINGS_LIMITS = {
  history: { min: 1, max: 5000 },
  warmup: { min: 0, max: 5000 },
  directionSetLength: SET_LENGTH_LIMITS,
  positionSetLength: SET_LENGTH_LIMITS,
} as const;
export const PREDICTIONS = [1, 3, 5, 10, 20, 50];
export const REPLAY_SPEEDS = [0.25, 0.5, 1, 2, 4, 8];
export const DEFAULT_INDICATORS = [
  { ...defaultIndicator('EMA', 'initial-ema'), color: '#e5b76c' },
  defaultIndicator('RSI', 'initial-rsi'),
];

interface ProfileData {
  settings: Settings;
  indicators: IndicatorSettings[];
  results: TrainingRecord[];
  resultsEpoch: number;
  favorites: string[];
  recent: string[];
}

interface Profile extends ProfileData {
  hydrated: boolean;
  persistenceError: boolean;
  hydrate: () => Promise<void>;
  updateSettings: (patch: Partial<Settings>) => void;
  setIndicators: (indicators: IndicatorSettings[]) => void;
  recordResult: (result: TrainingRecord, source?: typeof profileSource) => void;
  toggleFavorite: (symbol: string) => void;
  rememberSymbol: (symbol: string) => void;
  clearResults: () => void;
  importResults: (results: TrainingRecord[]) => void;
}

const object = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value));
export function exportProfileResults(records: readonly TrainingRecord[], source = profileSource) {
  return JSON.stringify({ version: 1, source, records }, null, 2);
}

export function importProfileResults(text: string, source = profileSource) {
  if (text.length > 16_000_000) throw new RangeError('history-size');
  const document: unknown = JSON.parse(text);
  if (!object(document) || document.version !== 1 || !Array.isArray(document.records))
    throw new RangeError('history-schema');
  if (document.source !== source) throw new RangeError('history-source');
  return importRecords(text);
}

const symbolCode = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Z0-9_.-]{1,32}$/.test(value);
function date(value: unknown): value is string {
  if (value === '') return true;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().startsWith(value);
}

export function validSettings(value: unknown): value is Settings {
  if (!object(value)) return false;
  return (
    (value.language === 'ja' || value.language === 'en') &&
    (value.theme === 'dark' || value.theme === 'light') &&
    symbolCode(value.symbol) &&
    FRAMES.includes(value.baseFrame as Frame) &&
    FRAMES.includes(value.displayFrame as Frame) &&
    Object.entries(SETTINGS_LIMITS).every(([key, { min, max }]) => {
      const number = value[key];
      return typeof number === 'number' && Number.isSafeInteger(number) && number >= min && number <= max;
    }) &&
    PREDICTIONS.includes(value.prediction as number) &&
    REPLAY_SPEEDS.includes(value.speed as number) &&
    typeof value.hideTime === 'boolean' &&
    typeof value.randomSymbol === 'boolean' &&
    date(value.sampleStart) &&
    date(value.sampleEnd) &&
    (!value.sampleStart || !value.sampleEnd || value.sampleStart <= value.sampleEnd) &&
    (value.ambiguity === 'ambiguous' || value.ambiguity === 'stop-first')
  );
}

function validIndicator(value: unknown): value is IndicatorSettings {
  return (
    object(value) &&
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    typeof value.enabled === 'boolean' &&
    typeof value.color === 'string' &&
    /^#[0-9a-f]{6}$/i.test(value.color) &&
    validateIndicator(value as unknown as IndicatorSettings)
  );
}

function symbols(value: unknown): string[] {
  return Array.isArray(value) ? Array.from(new Set(value.filter(symbolCode))) : [];
}

const defaults: ProfileData = {
  settings: DEFAULT_SETTINGS,
  indicators: DEFAULT_INDICATORS,
  results: [],
  resultsEpoch: 0,
  favorites: [],
  recent: [],
};
type Mutation = (profile: ProfileData) => Partial<ProfileData> | undefined;
type Storage = {
  read: () => Promise<unknown>;
  update: (transform: (previous: unknown) => unknown) => Promise<unknown>;
  listen?: (onChange: () => void) => void;
  notify?: () => void;
};

function decode(value: unknown): ProfileData {
  if (!object(value) || value.version !== 1) return defaults;
  let settings: unknown = DEFAULT_SETTINGS;
  if (object(value.settings)) {
    const { questionCount, ...saved } = value.settings;
    settings = {
      ...DEFAULT_SETTINGS,
      ...saved,
      symbol: symbolCode(saved.symbol) ? saved.symbol : DEFAULT_SETTINGS.symbol,
      ...migrateSetLengths({ ...saved, questionCount }),
    };
  }
  return {
    settings: validSettings(settings) ? settings : DEFAULT_SETTINGS,
    indicators: Array.isArray(value.indicators)
      ? Array.from(new Map(value.indicators.filter(validIndicator).map((item) => [item.id, item])).values())
      : DEFAULT_INDICATORS,
    results: Array.isArray(value.results)
      ? mergeRecords(
          [],
          value.results.map(parseRecord).filter((item) => item !== null),
        )
      : [],
    resultsEpoch:
      typeof value.resultsEpoch === 'number' &&
      Number.isSafeInteger(value.resultsEpoch) &&
      value.resultsEpoch >= 0
        ? value.resultsEpoch
        : 0,
    favorites: symbols(value.favorites),
    recent: symbols(value.recent).slice(0, 12),
  };
}

function apply(profile: ProfileData, edit: Mutation): ProfileData {
  const patch = edit(profile);
  return patch ? { ...profile, ...patch } : profile;
}

export function createProfileStore(storage: Storage = { read: readProfile, update: updateProfile }) {
  return create<Profile>((set, get) => {
    let hydration: Promise<void> | undefined;
    let writes = Promise.resolve();
    const pending: Mutation[] = [];

    function reflect(value: unknown) {
      set(pending.reduce(apply, decode(value)));
    }

    async function flush() {
      try {
        while (pending.length) {
          const edit = pending[0];
          const saved = await storage.update((value) => {
            if (object(value) && value.version !== 1) throw new Error('Unsupported profile version');
            return { version: 1, ...apply(decode(value), edit) };
          });
          pending.shift();
          reflect(saved);
          set({ persistenceError: false });
          storage.notify?.();
        }
      } catch {
        set({ persistenceError: true });
      }
    }

    function update(prepare: (profile: ProfileData) => Mutation | undefined) {
      function commit() {
        const edit = prepare(get());
        if (!edit) return;
        const patch = edit(get());
        if (!patch) return;
        set(patch);
        pending.push(edit);
        writes = writes.then(flush);
      }
      if (get().hydrated) commit();
      else void get().hydrate().then(commit);
    }

    storage.listen?.(() => {
      if (!hydration) return;
      writes = writes.then(async () => {
        try {
          await hydration;
          reflect(await storage.read());
        } catch {
          set({ persistenceError: true });
        }
      });
    });

    return {
      ...defaults,
      hydrated: false,
      persistenceError: false,
      hydrate: () =>
        (hydration ??= Promise.resolve()
          .then(storage.read)
          .then(reflect)
          .catch(() => set({ persistenceError: true }))
          .finally(() => set({ hydrated: true }))),
      updateSettings: (patch) =>
        update((profile) => {
          const changes = Object.fromEntries(
            Object.entries(patch).filter(
              ([key, value]) => profile.settings[key as keyof Settings] !== value,
            ),
          );
          if (!Object.keys(changes).length) return;
          return (latest) => {
            const settings = { ...latest.settings, ...changes };
            if (validSettings(settings)) return { settings };
          };
        }),
      setIndicators: (indicators) =>
        update((profile) => {
          const valid = indicators.filter(validIndicator);
          const previous = new Map(profile.indicators.map((indicator) => [indicator.id, indicator]));
          const incoming = new Map(valid.map((indicator) => [indicator.id, indicator]));
          const removed = new Set([...previous.keys()].filter((id) => !incoming.has(id)));
          const changed = new Map([...incoming].filter(([id, value]) => previous.get(id) !== value));
          if (!removed.size && !changed.size) return;
          return (latest) => {
            const merged = new Map(
              latest.indicators.filter(({ id }) => !removed.has(id)).map((item) => [item.id, item]),
            );
            for (const [id, value] of changed) {
              if (merged.has(id) || !previous.has(id)) merged.set(id, value);
            }
            return { indicators: [...merged.values()] };
          };
        }),
      recordResult: (result, source = profileSource) =>
        update(({ resultsEpoch }) => {
          if (source !== profileSource) return;
          const parsed = parseRecord(result);
          if (parsed)
            return (profile) =>
              profile.resultsEpoch !== resultsEpoch || profile.results.some((item) => item.id === parsed.id)
                ? undefined
                : { results: [...profile.results, parsed] };
        }),
      toggleFavorite: (symbol) =>
        update((profile) => {
          if (!symbolCode(symbol)) return;
          const enable = !profile.favorites.includes(symbol);
          return (latest) => ({
            favorites: enable
              ? [...new Set([...latest.favorites, symbol])]
              : latest.favorites.filter((item) => item !== symbol),
          });
        }),
      rememberSymbol: (symbol) =>
        update(() => (profile) => {
          if (symbolCode(symbol) && profile.recent[0] !== symbol)
            return {
              recent: [symbol, ...profile.recent.filter((item) => item !== symbol)].slice(0, 12),
            };
        }),
      clearResults: () =>
        update(() => ({ resultsEpoch }) => ({ results: [], resultsEpoch: resultsEpoch + 1 })),
      importResults: (results) =>
        update(() => (profile) => ({ results: mergeRecords(profile.results, results) })),
    };
  });
}

const channel =
  typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined'
    ? new BroadcastChannel('trade-training-profile-updates-' + profileSource)
    : undefined;
export const useProfile = createProfileStore({
  read: readProfile,
  update: updateProfile,
  listen: (onChange) => channel?.addEventListener('message', onChange),
  notify: () => channel?.postMessage('changed'),
});
