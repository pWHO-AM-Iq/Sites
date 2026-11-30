export const FRAMES = [
  'M1',
  'M3',
  'M5',
  'M10',
  'M15',
  'M30',
  'H1',
  'H2',
  'H3',
  'H4',
  'H6',
  'H8',
  'H12',
  'D1',
  'W1',
  'MN1',
] as const;
export type Frame = (typeof FRAMES)[number];
export interface AvailabilityPeriod {
  start: number;
  end: number;
  rows: number;
}
export interface Quality {
  version: string;
  symbol: string;
  frame: Frame;
  first: number;
  last: number;
  majorGaps: [number, number][];
  priceBasis: string;
  hasVolume: boolean;
  excludedFlags: string[];
}
/** UTC epoch seconds. end is the exclusive close instant. */
export interface Bar {
  t: number;
  end: number;
  o: number;
  h: number;
  l: number;
  c: number;
  flags?: number;
  count?: number;
  partial?: boolean;
}
export interface Instrument {
  symbol: string;
  name: string;
  assetClass: string;
  precision: number | null;
  pip: number | null;
  frames: Partial<Record<Frame, AvailabilityPeriod>>;
}
export interface Question {
  id: string;
  symbol: string;
  base: Frame;
  at: number;
  anchor: Bar;
  past: Bar[];
  future: Bar[];
  version: string;
  source: 'histdata' | 'fixture';
}
export interface SampleRequest {
  symbol: string;
  base: Frame;
  history: number;
  warmup: number;
  horizon: number;
  purpose?: 'direction' | 'position';
  start?: number;
  end?: number;
  exclude?: string[];
}
export interface MarketDataProvider {
  instruments(signal?: AbortSignal): Promise<Instrument[]>;
  frames(symbol: string, signal?: AbortSignal): Promise<Frame[]>;
  periods(symbol: string, frame: Frame, signal?: AbortSignal): Promise<AvailabilityPeriod[]>;
  eligible(request: SampleRequest, signal?: AbortSignal): Promise<boolean>;
  random(request: SampleRequest, signal?: AbortSignal): Promise<Question>;
  past(question: Question, frame: Frame, at: number, count: number, signal?: AbortSignal): Promise<Bar[]>;
  /** Actual finalized bars starting at or after at. Check timestamps and flags for gaps. */
  future(question: Question, frame: Frame, at: number, count: number, signal?: AbortSignal): Promise<Bar[]>;
  asOf(question: Question, frame: Frame, at: number, count: number, signal?: AbortSignal): Promise<Bar[]>;
  view(question: Question, frame: Frame, at: number, history: number, signal?: AbortSignal): Promise<Bar[]>;
  minutes(question: Question, until: number, signal?: AbortSignal): Promise<Bar[]>;
  quality(symbol: string, frame: Frame, version: string, signal?: AbortSignal): Promise<Quality>;
}
