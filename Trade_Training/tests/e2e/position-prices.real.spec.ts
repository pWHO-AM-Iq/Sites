import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import type { Bar, Question } from '../../src/data/schema';

test('real market order edits settle once at the last visible minute using original risk', async ({ page }) => {
  test.skip(process.env.TRADE_REAL_DATA !== '1', 'Requires the private local market catalog.');
  const at = Date.parse('2024-01-10T08:00:00Z') / 1000;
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
  expect(q.source).toBe('histdata');
  const displayed = (await page.getByTestId('decision-price').innerText()).replaceAll(',', '');
  const places = displayed.split('.')[1]?.length ?? 0;
  const quote = (number: number) => Number(number.toFixed(places));
  const initialEntry = Number(await page.getByTestId('input-entry').inputValue());
  const recent = [...q.past.filter(b => b.end <= at && !b.partial && b.t !== q.anchor.t), q.anchor].slice(-20);
  const ranges = recent.map(b => b.h - b.l).sort((a, b) => a - b);
  const actualOffset = Math.abs(initialEntry - q.anchor.c);
  expect(actualOffset).toBeLessThanOrEqual(ranges[Math.floor(ranges.length / 2)] / 2 + 10 ** -places);
  expect(initialEntry).toBeLessThan(q.anchor.c);
  await page.getByTestId('side-SHORT').click();
  await expect(page.getByTestId('automatic-order-kind')).toContainText('逆指値');
  expect(Number(await page.getByTestId('input-entry').inputValue())).toBe(initialEntry);
  await page.getByTestId('side-LONG').click();
  await page.getByTestId('use-decision-price').click();
  await expect(page.getByTestId('automatic-order-kind')).toContainText('成行');
  const tp = quote(q.anchor.c * 1.2), sl = quote(q.anchor.c * 0.8);
  await page.getByTestId('input-tp').fill(String(tp));
  await page.getByTestId('input-sl').fill(String(sl));
  await page.getByTestId('confirm-position').click();
  await expect(page.getByTestId('close-position')).toHaveCount(0);
  const edit = async (field: 'tp' | 'sl', value: number) => {
    const input = page.getByTestId('input-replay-' + field);
    await input.fill(String(value));
    await input.press('Enter');
    await expect(input).not.toHaveAttribute('aria-invalid', 'true');
  };
  const revisedTp = quote(q.anchor.c * 1.1);
  await edit('tp', quote(q.anchor.c * 1.12));
  await edit('tp', revisedTp);
  await expect(work).toHaveAttribute('data-cutoff', String(at));
  await page.getByTestId('replay-step').click();
  const cutoff = q.future[0].end;
  await expect(work).toHaveAttribute('data-cutoff', String(cutoff));
  await expect(page.getByTestId('position-entry-status')).toHaveAttribute('data-state', 'filled');
  const minutesReply = await page.request.get('/api/minutes', {
    params: { symbol: q.symbol, version: q.version, start: at, until: cutoff },
  });
  expect(minutesReply.ok()).toBe(true);
  const minutes: Bar[] = await minutesReply.json();
  const fill = minutes[0].o, close = minutes.at(-1)!.c;
  expect(minutes.at(-1)!.end).toBe(cutoff);
  const revisedSl = quote(close * 0.95);
  await edit('sl', revisedSl);
  await page.getByTestId('close-position').evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await expect(work).toHaveAttribute('data-phase', 'result');
  await expect(work).toHaveAttribute('data-cutoff', String(cutoff));
  await expect(page.getByTestId('grade')).toHaveText('手動決済');
  await page.getByTestId('nav-stats').click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '成績をエクスポート' }).click();
  const archive = JSON.parse(await readFile((await (await download).path())!, 'utf8'));
  expect(archive.records).toHaveLength(1);
  const { result } = archive.records[0];
  expect(result).toMatchObject({
    orderKind: 'market', outcome: 'manual', entry: q.anchor.c, fillAt: minutes[0].end, fillPrice: fill,
    exit: close, end: cutoff, maxBars: 100, initialTp: tp, initialSl: sl, finalTp: revisedTp, finalSl: revisedSl,
    amendments: [{ at, tp: revisedTp, sl }, { at: cutoff, tp: revisedTp, sl: revisedSl }],
  });
  expect(result.r).toBeCloseTo((close - fill) / Math.abs(fill - sl), 10);
});
