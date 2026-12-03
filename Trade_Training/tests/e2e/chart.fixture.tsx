import { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { TrainingChart } from '../../src/components/chart';
import type { ChartHandle, ChartPosition, ChartTool } from '../../src/components/chart';
import type { Bar } from '../../src/data/schema';

const bars: Bar[] = Array.from({ length: 372 }, (_, index) => {
  const o = 100 + Math.sin(index / 11) * 5 + index / 50;
  return { t: 946857600 + index * 60, end: 946857660 + index * 60, o, h: o + 1, l: o - 1, c: o + .2 };
});
const entry = bars[369];
const initial = { t: entry.t, entry: entry.c, tp: entry.c + 2, sl: entry.c - 1, width: 12 };

function App() {
  const chart = useRef<ChartHandle>(null);
  const [tool, setTool] = useState<ChartTool>('cursor');
  const [position, setPosition] = useState<ChartPosition | null>(null);
  const [showDates, setShowDates] = useState(false);
  const [futurePrice, setFuturePrice] = useState(9999);
  const [theme, setTheme] = useState<'light' | 'dark'>('dark');
  const revealed = bars.slice(0, 370);
  return <>
    <div>
      {(['cursor', 'horizontal', 'vertical', 'trend', 'rectangle', 'fibonacci', 'measure', 'delete'] as const)
        .map(item => <button data-testid={`fixture-${item}`} key={item} onClick={() => setTool(item)}>{item}</button>)}
      <button data-testid="fixture-zoom-in" onClick={() => chart.current?.zoomIn()}>Zoom</button>
      <button data-testid="fixture-reset" onClick={() => chart.current?.resetView()}>Reset</button>
      <button data-testid="fixture-position" onClick={() => setPosition(initial)}>Position</button>
      <button data-testid="fixture-breakeven" onClick={() => setPosition({ ...initial, locked: true,
        sl: initial.entry, entryState: 'filled', fillAt: entry.end, fillPrice: entry.c })}>Locked filled position</button>
      <button data-testid="fixture-position-wait" onClick={() => setPosition({ ...initial, locked: true, entryState: 'waiting' })}>Wait</button>
      <button data-testid="fixture-position-future" onClick={() => setPosition({ ...initial, locked: true, entryState: 'filled',
        fillPrice: 50000, fillAt: bars[370].end })}>Future fill</button>
      <button data-testid="fixture-dates" onClick={() => setShowDates(value => !value)}>Dates</button>
      <button data-testid="fixture-future" onClick={() => setFuturePrice(value => -value * 17)}>Change future</button>
      <button data-testid="fixture-theme" onClick={() => setTheme(value => value === 'dark' ? 'light' : 'dark')}>Theme</button>
      {position && <output data-testid="fixture-position-output">{JSON.stringify(position)}</output>}
    </div>
    <div style={{ width: '100%', height: 560 }}>
      <TrainingChart ref={chart} bars={revealed} symbol="FIXTURE" frame="M1" visibleCount={200}
        language="en" theme={theme} hideDates={!showDates} tool={tool} onToolChange={setTool}
        position={position} onPositionChange={setPosition}
        indicators={[
          { id: 'ma', label: 'Mock MA', series: [{ id: 'ma-1', color: '#a675f9',
            points: [...revealed.map(bar => ({ t: bar.t, value: bar.c - .3 })),
              { t: bars[370].t, value: futurePrice }] }] },
          { id: 'osc', label: 'Mock Oscillator', pane: 'osc', series: [{ id: 'osc-1', color: '#009aff',
            points: [...revealed.map(bar => ({ t: bar.t, value: 4 * Math.sin(bar.c) })),
              { t: bars[370].t, value: -futurePrice }] }] },
        ]}
        markers={[{ t: bars[370].t, color: '#ffa500', text: String(futurePrice) }]} />
    </div>
  </>;
}

createRoot(document.getElementById('root')!).render(<App />);
