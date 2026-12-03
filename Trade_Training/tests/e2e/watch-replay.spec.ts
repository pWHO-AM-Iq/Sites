import { expect, test } from '@playwright/test';
import type { Question } from '../../src/data/schema';

test('Direction starts automatically, toggles speed and holds the tenth painted candle before grading', async ({ page }) => {
  await page.goto('/?provider=fixture');
  const work = page.getByTestId('workbench');
  await expect(work).toHaveAttribute('data-ready', 'true');
  const start = Number(await work.getAttribute('data-cutoff'));
  const chart = page.getByTestId('training-chart');
  const initialCount = Number(await chart.getAttribute('data-bar-count'));
  const samples = await work.evaluateHandle(el => {
    const frames: { at: number; bars: number; phase: string; playback: string; held: boolean; ready: boolean; time: number }[] = [];
    const sample = () => {
      frames.push({
        at: Number(el.dataset.cutoff),
        bars: Number(el.querySelector('[data-testid="training-chart"]')?.getAttribute('data-bar-count')),
        phase: el.dataset.phase!, playback: el.dataset.playback!, held: el.dataset.replayEnd === 'true',
        ready: el.dataset.ready === 'true', time: performance.now(),
      });
    };
    new MutationObserver(sample).observe(el, {
      attributes: true, subtree: true,
      attributeFilter: ['data-cutoff', 'data-phase', 'data-playback', 'data-replay-end', 'data-ready', 'data-bar-count'],
    });
    return frames;
  });
  await page.getByTestId('answer-LONG').click();
  const fast = page.getByTestId('replay-end');
  await expect(work).toHaveAttribute('data-playback', 'normal');
  await expect(page.getByTestId('replay-step')).toHaveCount(0);
  await expect(page.getByTestId('replay-toggle')).toHaveCount(0);
  await fast.click();
  await expect(work).toHaveAttribute('data-playback', 'fast');
  await expect(page.getByTestId('grade')).toHaveCount(0);
  await expect.poll(async () => Number(await work.getAttribute('data-cutoff'))).toBeGreaterThan(start);
  await fast.click();
  await expect(work).toHaveAttribute('data-playback', 'normal');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const beforeSpace = Number(await work.getAttribute('data-cutoff'));
  await page.keyboard.press('Space');
  await expect(work).toHaveAttribute('data-playback', 'normal');
  await expect.poll(async () => Number(await work.getAttribute('data-cutoff'))).toBeGreaterThan(beforeSpace);
  await fast.click();
  await page.waitForFunction(() => document.querySelector<HTMLElement>('[data-testid="workbench"]')?.dataset.replayEnd === 'true');
  await expect(page.getByTestId('direction-bars-progress')).toHaveText('10 / 10');
  await expect(page.getByTestId('grade')).toHaveCount(0);
  await expect(work).toHaveAttribute('data-phase', 'result');
  const states = await samples.jsonValue();
  expect(states.filter(s => s.phase === 'replay').every(s => s.playback === 'normal' || s.playback === 'fast')).toBe(true);
  const steps = states.filter(s => s.phase === 'replay' && s.ready && s.at > start);
  expect([...new Set(steps.map(s => s.at))]).toEqual(Array.from({ length: 10 }, (_, i) => start + 300 * (i + 1)));
  for (const step of steps) expect(step.bars).toBe(initialCount + (step.at - start) / 300);
  const finalCandle = steps.find(s => s.held)!;
  expect(states.find(s => s.phase === 'result')!.time - finalCandle.time).toBeGreaterThanOrEqual(600);
  await samples.dispose();
});

test('a delayed and failed gold chart view retries the same M1 cutoff and resumes without another playback click', async ({ page }) => {
  test.skip(process.env.TRADE_REAL_DATA !== '1', 'Requires the private local market catalog.');
  const at = Date.parse('2024-01-10T08:00:00Z') / 1000;
  let exercise: Question | undefined;
  await page.route('**/api/random', async route => {
    const request = route.request().postDataJSON();
    if (request.purpose !== 'position' || request.exclude?.length) return route.continue();
    const response = await route.fetch({ postData: JSON.stringify({ ...request, start: at, end: at + 1 }) });
    exercise = await response.json();
    await route.fulfill({ response });
  });
  let unblock!: () => void;
  const gate = new Promise<void>(resolve => { unblock = resolve; });
  let attempts = 0;
  await page.route('**/api/view?**', async route => {
    const params = new URL(route.request().url()).searchParams;
    if (Number(params.get('at')) !== at + 60 || params.get('frame') !== 'M5' || ++attempts > 1) return route.continue();
    await gate;
    await route.fulfill({ status: 503, json: { code: 'temporarily_unavailable' } });
  });
  try {
    await page.goto('/?provider=local');
    const work = page.getByTestId('workbench');
    await expect(work).toHaveAttribute('data-ready', 'true');
    await page.getByTestId('mode-position').click();
    await page.getByTestId('confirm-change').click();
    await expect(work).toHaveAttribute('data-cutoff', String(at));
    const q = exercise!;
    expect(q.symbol).toBe('XAUUSD');
    await page.getByTestId('use-decision-price').click();
    await page.getByTestId('input-tp').fill(String(q.anchor.c * 1.2));
    await page.getByTestId('input-sl').fill(String(q.anchor.c * 0.8));
    await page.getByTestId('confirm-position').click();
    await expect(work).toHaveAttribute('data-phase', 'replay');
    await expect(work).toHaveAttribute('data-playback', 'normal');
    await expect(page.getByTestId('replay-step')).toHaveCount(0);
    await expect(page.getByTestId('close-position')).toHaveCount(0);
    const chart = page.getByTestId('training-chart');
    const before = await chart.getAttribute('data-bar-count');
    await expect(work).toHaveAttribute('data-cutoff', String(at + 60));
    await expect(work).toHaveAttribute('data-ready', 'false');
    await expect(chart).toHaveAttribute('data-bar-count', before!);
    await expect(page.getByTestId('position-entry-status')).toHaveAttribute('data-state', 'waiting');
    await expect(page.getByTestId('grade')).toHaveCount(0);
    await page.waitForTimeout(750);
    await expect(work).toHaveAttribute('data-cutoff', String(at + 60));
    unblock();
    const retry = page.getByRole('button', { name: '再試行' });
    await expect(retry).toBeVisible();
    await expect(work).toHaveAttribute('data-cutoff', String(at + 60));
    await expect(chart).toHaveAttribute('data-bar-count', before!);
    await retry.click();
    await expect(work).toHaveAttribute('data-ready', 'true');
    await expect(chart).toHaveAttribute('data-bar-count', String(Number(before) + 1));
    await expect(work).toHaveAttribute('data-playback', 'normal');
    await expect(page.getByTestId('position-entry-status')).toHaveAttribute('data-state', 'filled');
    await expect.poll(async () => Number(await work.getAttribute('data-cutoff'))).toBeGreaterThan(at + 60);
    expect(attempts).toBe(2);
  } finally {
    unblock();
    await page.unrouteAll({ behavior: 'wait' });
  }
});
