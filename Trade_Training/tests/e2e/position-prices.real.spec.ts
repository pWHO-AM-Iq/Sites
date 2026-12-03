import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import type { Bar, Question } from '../../src/data/schema';
import { finishReplay, freezeReplayClock } from './replay-clock';

const at = Date.parse('2024-01-10T08:00:00Z') / 1000;
const labels = { tp: 'TP到達', sl: 'SL到達', timeout: '約定後の時間切れ', expired: '未約定で失効' };

for (const outcome of ['tp', 'sl', 'timeout', 'expired'] as const) {
  test(`real XAUUSD settles an untouched order automatically: ${outcome}`, async ({ page }) => {
    test.skip(process.env.TRADE_REAL_DATA !== '1', 'Requires the private local market catalog.');
    test.setTimeout(120_000);
    let exercise: Question | undefined;
    await page.route('**/api/random', async route => {
      const req = route.request().postDataJSON();
      if (req.purpose !== 'position' || req.exclude?.length || req.start !== undefined) return route.continue();
      const response = await route.fetch({ postData: JSON.stringify({ ...req, start: at, end: at + 1 }) });
      exercise = await response.json();
      await route.fulfill({ response });
    });
    await page.goto('/?provider=local');
    const work = page.getByTestId('workbench');
    await expect(work).toHaveAttribute('data-ready', 'true');
    await page.getByTestId('mode-position').click();
    await page.getByTestId('confirm-change').click();
    await expect(work).toHaveAttribute('data-cutoff', String(at));
    const q = exercise!;
    expect(q).toMatchObject({ source: 'histdata', symbol: 'XAUUSD', base: 'M5' });
    expect(q.future).toHaveLength(100);
    const horizon = q.future[99].end;
    expect(horizon - at).toBe(100 * 5 * 60);
    const id = await work.getAttribute('data-question');
    await page.getByTestId('display-more').selectOption('M1');
    await expect(work).toHaveAttribute('data-frame', 'M1');
    await expect(work).toHaveAttribute('data-base', 'M5');
    await expect(work).toHaveAttribute('data-question', id!);
    await expect(work).toHaveAttribute('data-ready', 'true');

    const minutesReply = await page.request.get('/api/minutes', {
      params: { symbol: q.symbol, version: q.version, start: at, until: horizon },
    });
    expect(minutesReply.ok()).toBe(true);
    const minutes: Bar[] = await minutesReply.json();
    expect(minutes.map(bar => bar.end)).toEqual(Array.from({ length: (horizon - at) / 60 }, (_, i) => at + 60 * (i + 1)));
    const fill = minutes[0].o;
    const decision = (await page.getByTestId('decision-price').innerText()).replaceAll(',', '');
    const places = decision.split('.')[1]?.length ?? 0;
    const scale = 10 ** places;
    const upper = (value: number) => (Math.floor(value * scale + 1e-7) + 1) / scale;
    const lower = (value: number) => (Math.ceil(value * scale - 1e-7) - 1) / scale;
    const high = Math.max(q.anchor.c, ...minutes.map(bar => bar.h));
    const low = Math.min(q.anchor.c, ...minutes.map(bar => bar.l));
    const entry = outcome === 'expired' ? lower(low) : q.anchor.c;
    const tp = outcome === 'tp' ? upper(Math.max(q.anchor.c, fill)) : upper(high);
    const sl = outcome === 'sl' ? lower(Math.min(q.anchor.c, fill)) : lower(Math.min(low, entry));
    const hit = outcome === 'tp' ? minutes.find(bar => bar.h >= tp)
      : outcome === 'sl' ? minutes.find(bar => bar.l <= sl) : minutes.at(-1);
    expect(hit).toBeDefined();
    const exit = outcome === 'expired' ? null : outcome === 'tp' ? Math.max(hit!.o, tp)
      : outcome === 'sl' ? Math.min(hit!.o, sl) : hit!.c;

    if (outcome === 'expired') {
      await page.getByTestId('input-entry').fill(String(entry));
      await expect(page.getByTestId('automatic-order-kind')).toContainText('指値');
    } else {
      await page.getByTestId('use-decision-price').click();
      await expect(page.getByTestId('automatic-order-kind')).toContainText('成行');
    }
    await page.getByTestId('input-tp').fill(String(tp));
    await page.getByTestId('input-sl').fill(String(sl));
    await freezeReplayClock(page);
    await page.getByTestId('confirm-position').click();
    await expect(work).toHaveAttribute('data-phase', 'replay');
    await expect(work).toHaveAttribute('data-playback', 'normal');
    await expect(page.getByTestId('position-horizon')).toContainText('100');
    await expect(page.getByTestId('position-horizon')).toContainText('M5');
    await expect(page.getByTestId('position-bars-progress')).toHaveText('0 / 100');
    await expect(page.getByTestId('replay-step')).toHaveCount(0);
    await expect(page.getByTestId('replay-toggle')).toHaveCount(0);
    await expect(page.getByTestId('close-position')).toHaveCount(0);
    await expect(page.getByTestId('input-replay-tp')).toHaveCount(0);
    await expect(page.getByTestId('input-replay-sl')).toHaveCount(0);
    for (const [field, value] of [['tp', tp], ['sl', sl]] as const) {
      expect(Number((await page.getByTestId('replay-' + field).innerText()).replaceAll(',', ''))).toBe(value);
    }
    if (outcome === 'timeout' || outcome === 'expired') {
      // Keep API time and the browser scheduler in sync for all 100 real M1 view requests.
      await page.getByTestId('replay-speed').selectOption('8');
      await page.getByTestId('replay-end').click();
      await page.clock.resume();
      await expect(work).toHaveAttribute('data-phase', 'result', { timeout: 90_000 });
    } else {
      await finishReplay(page);
    }
    await expect(work).toHaveAttribute('data-cutoff', String(hit!.end));
    await expect(page.getByTestId('grade')).toHaveText(labels[outcome]);

    if (outcome === 'timeout') {
      await page.reload();
      await expect(work).toHaveAttribute('data-ready', 'true');
    }
    await page.getByTestId('nav-stats').click();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: '成績をエクスポート' }).click();
    const archive = JSON.parse(await readFile((await (await download).path())!, 'utf8'));
    expect(archive.records).toHaveLength(1);
    expect(archive.records[0]).toMatchObject({ symbol: 'XAUUSD', frame: 'M5' });
    const { result } = archive.records[0];
    expect(result).toMatchObject({
      orderKind: outcome === 'expired' ? 'limit' : 'market', outcome, entry, exit,
      fillAt: outcome === 'expired' ? null : minutes[0].end,
      fillPrice: outcome === 'expired' ? null : fill, end: hit!.end, maxBars: 100,
      initialTp: tp, initialSl: sl, finalTp: tp, finalSl: sl, amendments: [],
    });
    if (exit === null) {
      expect(result).toMatchObject({ entryStatus: 'unfilled', pnl: null, r: null });
    } else {
      expect(result.pnl).toBeCloseTo((exit - fill) * (100 / (entry - sl)), 10);
      expect(result.r).toBeCloseTo((exit - fill) / Math.abs(fill - sl), 10);
    }
  });
}
