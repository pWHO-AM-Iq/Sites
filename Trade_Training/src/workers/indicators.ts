import { calculateIndicators, type IndicatorSettings } from '../engines/indicators';
import type { Bar } from '../data/schema';

self.onmessage = (event: MessageEvent<{ bars: Bar[]; settings: IndicatorSettings[] }>) => {
  self.postMessage(calculateIndicators(event.data.bars, event.data.settings));
};
