import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { finishReplay, freezeReplayClock } from './replay-clock';

const route = '/tests/e2e/chart.fixture.html';
const chart = (page: Page) => page.getByTestId('training-chart');
const canvas = (page: Page) => page.getByTestId('chart-canvas');

async function openFixture(page: Page) {
  await page.goto(route);
  await expect(chart(page)).toHaveAttribute('data-bar-count', '370');
  await expect(canvas(page)).toHaveAttribute('data-logical-to', /[0-9]/);
}

async function attribute(locator: Locator, name: string): Promise<number> {
  const value = await locator.getAttribute(`data-${name}`);
  if (value === null) throw new Error(`No chart attribute ${name}`);
  return Number(value);
}

async function plot(page: Page) {
  const locator = canvas(page);
  const bounds = await locator.boundingBox();
  if (!bounds) throw new Error('Missing chart plot');
  return { x: bounds.x, y: bounds.y, w: await attribute(locator, 'plot-width'), h: await attribute(locator, 'plot-height') };
}

test('zooms, pans and restores the initial 200-candle window', async ({ page }) => {
  await openFixture(page);
  const locator = canvas(page);
  const originalFrom = await attribute(locator, 'logical-from');
  expect(Math.round(originalFrom)).toBe(170);
  const range = async () => (await attribute(locator, 'logical-to')) - (await attribute(locator, 'logical-from'));
  const initialWidth = await range();
  await page.getByTestId('fixture-zoom-in').click();
  await expect.poll(range).toBeLessThan(initialWidth - 30);
  const box = await plot(page);
  const fromBeforePan = await attribute(locator, 'logical-from');
  await page.mouse.move(box.x + box.w * .4, box.y + box.h * .5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.w * .65, box.y + box.h * .5, { steps: 10 });
  await page.mouse.up();
  await expect.poll(() => attribute(locator, 'logical-from')).toBeLessThan(fromBeforePan - 5);
  await page.getByTestId('fixture-reset').click();
  await expect.poll(() => attribute(locator, 'logical-from')).toBeCloseTo(originalFrom, 0);
});

test('creates, selects, moves and deletes chart drawings independently of symbol data', async ({ page }) => {
  await openFixture(page);
  const box = await plot(page);
  const x = box.x + box.w * .35;
  const y = box.y + box.h * .45;
  await page.getByTestId('fixture-horizontal').click();
  await page.mouse.click(x, y);
  await expect(chart(page)).toHaveAttribute('data-drawing-count', '1');
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 25, y + 36, { steps: 10 });
  await page.mouse.up();
  await page.getByTestId('fixture-delete').click();
  await page.mouse.click(x, y);
  await expect(chart(page)).toHaveAttribute('data-drawing-count', '1');
  await page.mouse.click(x + 25, y + 36);
  await expect(chart(page)).toHaveAttribute('data-drawing-count', '0');
  await page.getByTestId('fixture-trend').click();
  await page.mouse.click(x, y);
  await page.mouse.click(x + 70, y - 40);
  await expect(chart(page)).toHaveAttribute('data-drawing-count', '1');
  await page.keyboard.press('Delete');
  await expect(chart(page)).toHaveAttribute('data-drawing-count', '0');
});

test('future marker and indicator mutations do not affect the OHLC, plot scale, or canvas', async ({ page }) => {
  await openFixture(page);
  await expect(canvas(page)).toHaveAttribute('data-price-min', /[0-9]/);
  await expect(page.getByTestId('chart-date')).toHaveCount(0);
  const bounds = await Promise.all(['price-min', 'price-max', 'logical-from', 'logical-to'].map(key => attribute(canvas(page), key)));
  const ohlc = await page.getByTestId('chart-ohlc').textContent();
  const before = await chart(page).screenshot();
  await page.getByTestId('fixture-future').click();
  await expect(page.getByTestId('chart-ohlc')).toHaveText(ohlc!);
  await expect.poll(() => Promise.all(['price-min', 'price-max', 'logical-from', 'logical-to'].map(key => attribute(canvas(page), key))))
    .toEqual(bounds);
  const after = await chart(page).screenshot();
  expect(after.equals(before)).toBe(true);
  await page.getByTestId('fixture-dates').click();
  await expect(page.getByTestId('chart-date')).toContainText('UTC');
  await page.getByTestId('fixture-theme').click();
  await expect(chart(page)).toHaveClass(/training-chart--light/);
});

test('a fill beyond visible bars leaves the locked order and price scale unchanged', async ({ page }) => {
  await openFixture(page);
  await page.getByTestId('fixture-position-wait').click();
  await expect(chart(page)).toHaveAttribute('data-position', 'locked');
  await expect(canvas(page)).not.toHaveAttribute('data-handle-tp-y', /.+/);
  const before = await chart(page).screenshot();
  const priceMax = await attribute(canvas(page), 'price-max');
  await page.getByTestId('fixture-position-future').click();
  await expect.poll(() => attribute(canvas(page), 'price-max')).toEqual(priceMax);
  expect((await chart(page).screenshot()).equals(before)).toBe(true);
});

test('a filled position locks its entry, break-even stop, target, and width on the canvas', async ({ page }) => {
  await openFixture(page);
  await page.getByTestId('fixture-position').click();
  await expect(canvas(page)).toHaveAttribute('data-handle-entry-y', /[0-9]/);
  const bounds = await plot(page);
  const x = bounds.x + await attribute(canvas(page), 'handle-x');
  const entryY = bounds.y + await attribute(canvas(page), 'handle-entry-y');
  const targetY = bounds.y + await attribute(canvas(page), 'handle-tp-y');
  await page.getByTestId('fixture-breakeven').click();
  await expect(chart(page)).toHaveAttribute('data-position', 'locked');
  await expect(canvas(page)).not.toHaveAttribute('data-handle-sl-y', /.+/);
  const state = async () => JSON.parse((await page.getByTestId('fixture-position-output').innerText()));
  const before = await state();
  expect(before.sl).toBe(before.entry);
  for (const [y, dx, dy] of [[entryY, 0, 12], [targetY, 0, -12], [(entryY + targetY) / 2, 28, 0]]) {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 5 });
    await page.mouse.up();
    expect(await state()).toEqual(before);
  }
});

test('drags entry, TP, SL and position width on the canvas with mouse and touch', async ({ page, browser }) => {
  await openFixture(page);
  const launch = async (p: Page) => {
    await p.getByTestId('fixture-position').click();
    await expect(canvas(p)).toHaveAttribute('data-handle-tp-y', /[0-9]/);
  };
  const position = async (p: Page) => JSON.parse((await p.getByTestId('fixture-position-output').textContent())!);
  const handle = async (p: Page, kind: 'tp' | 'sl' | 'entry') => {
    const box = await plot(p);
    return { x: box.x + await attribute(canvas(p), 'handle-x'), y: box.y + await attribute(canvas(p), `handle-${kind}-y`) };
  };
  const drag = async (kind: 'tp' | 'sl' | 'entry', dx: number, dy: number) => {
    const point = await handle(page, kind);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.mouse.move(point.x + dx, point.y + dy, { steps: 10 });
    await page.mouse.up();
  };
  await launch(page);
  const original = await position(page);
  await drag('tp', 0, -30);
  expect((await position(page)).tp).toBeGreaterThan(original.tp);
  await drag('sl', 0, 28);
  expect((await position(page)).sl).toBeLessThan(original.sl);
  await drag('entry', -22, 0);
  const resized = await position(page);
  expect(resized.width).toBeLessThan(original.width);
  expect(resized.entry).toBe(original.entry);
  await drag('entry', 1, -20);
  const moved = await position(page);
  expect(moved.entry).toBeGreaterThan(original.entry);
  expect(moved).toEqual({ ...resized, entry: moved.entry });

  const mobile = await browser.newContext({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 850 } });
  try {
    const phone = await mobile.newPage();
    await openFixture(phone);
    await launch(phone);
    const initial = await position(phone);
    const point = await handle(phone, 'tp');
    const client = await mobile.newCDPSession(phone);
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...point, id: 1 }] });
    for (let step = 1; step <= 5; step++) {
      await client.send('Input.dispatchTouchEvent', {
        type: 'touchMove', touchPoints: [{ x: point.x, y: point.y - step * 5, id: 1 }],
      });
    }
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(async () => (await position(phone)).tp).toBeGreaterThan(initial.tp);
    const beforeEntry = await position(phone);
    const entryPoint = await handle(phone, 'entry');
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...entryPoint, id: 1 }] });
    for (let step = 1; step <= 5; step++) {
      await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [
        { x: entryPoint.x + 1, y: entryPoint.y + step * 3, id: 1 },
      ] });
    }
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(async () => (await position(phone)).entry).toBeLessThan(beforeEntry.entry);
    const afterEntry = await position(phone);
    expect(afterEntry).toEqual({ ...beforeEntry, entry: afterEntry.entry });
    const phonePlot = await plot(phone);
    const centre = phonePlot.x + phonePlot.w * .45;
    const pinchY = phonePlot.y + phonePlot.h * .45;
    const openSpan = async () => (await attribute(canvas(phone), 'logical-to')) - (await attribute(canvas(phone), 'logical-from'));
    const initialSpan = await openSpan();
    const fingers = (distance: number) => [
      { x: centre - distance, y: pinchY, id: 1 }, { x: centre + distance, y: pinchY, id: 2 },
    ];
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(34) });
    for (let step = 1; step <= 6; step++) {
      await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(34 + step * 6) });
    }
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(openSpan).toBeLessThan(initialSpan - 5);
  } finally {
    await mobile.close();
  }
});

test('dragging the entry line edits the pending order used by the workbench', async ({ page }) => {
  await page.goto('/?provider=fixture');
  const work = page.getByTestId('workbench');
  await expect(work).toHaveAttribute('data-ready', 'true');
  await page.getByTestId('mode-position').click();
  await page.getByTestId('confirm-change').click();
  await expect(canvas(page)).toHaveAttribute('data-handle-entry-y', /[0-9]/);

  const entry = page.getByTestId('input-entry');
  const initial = Number(await entry.inputValue());
  const tp = await page.getByTestId('input-tp').inputValue();
  const sl = await page.getByTestId('input-sl').inputValue();
  const bounds = await plot(page);
  const y = await attribute(canvas(page), 'handle-entry-y');
  const move = Math.min(12, (await attribute(canvas(page), 'handle-sl-y') - y) / 3);
  const x = bounds.x + await attribute(canvas(page), 'handle-x') - 22;
  await page.mouse.move(x, bounds.y + y);
  await page.mouse.down();
  await page.mouse.move(x, bounds.y + y + move, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => Number(await entry.inputValue()), { timeout: 3000 }).toBeLessThan(initial);
  const planned = Number(await entry.inputValue());
  expect(Number(await page.getByTestId('input-tp').inputValue()) - planned).toBeCloseTo(Number(tp) - initial, 5);
  expect(Number(await page.getByTestId('input-sl').inputValue()) - planned).toBeCloseTo(Number(sl) - initial, 5);
  const lockedY = bounds.y + await attribute(canvas(page), 'handle-entry-y');
  await page.getByTestId('confirm-position').click();
  await expect(work).toHaveAttribute('data-phase', 'replay');
  const lockedPlan = page.getByTestId('locked-position');
  const plannedTerms = await lockedPlan.locator('.order-planned').innerText();
  await page.mouse.move(x, lockedY);
  await page.mouse.down();
  await page.mouse.move(x, lockedY - 25, { steps: 5 });
  await page.mouse.up();
  expect(await lockedPlan.locator('.order-planned').innerText()).toBe(plannedTerms);
  await expect(canvas(page)).not.toHaveAttribute('data-handle-entry-y', /.+/);
  await finishReplay(page);
  const displayed = await page.getByTestId('result-planned-entry').innerText();
  expect(Number(displayed.replaceAll(',', ''))).toBeCloseTo(planned, 5);
});

test('workbench wires its drawing tools and position inputs to the chart', async ({ page }) => {
  await page.goto('/?provider=fixture');
  await expect(page.getByTestId('workbench')).toHaveAttribute('data-ready', 'true');
  await expect(canvas(page)).toHaveAttribute('data-logical-to', /[0-9]/);
  const box = await plot(page);
  await page.getByTestId('tool-horizontal').click();
  await page.mouse.click(box.x + box.w * .4, box.y + box.h * .4);
  await expect(chart(page)).toHaveAttribute('data-drawing-count', '1');
  await page.keyboard.press('Delete');
  await expect(chart(page)).toHaveAttribute('data-drawing-count', '0');
  await page.getByTestId('mode-position').click();
  await page.getByTestId('confirm-change').click();
  await expect(page.getByTestId('workbench')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByTestId('fixed-position-horizon')).toContainText('100');
  await expect(page.getByTestId('input-max-bars')).toHaveCount(0);
  await expect(page.getByTestId('order-stop')).toHaveCount(0);
  await expect(page.getByTestId('order-limit')).toHaveCount(0);
  await expect(page.getByTestId('automatic-order-kind')).toContainText(/指値|Limit/);
  const entryInput = page.getByTestId('input-entry');
  const previousEntry = await entryInput.inputValue();
  for (const side of ['SHORT', 'LONG', 'SHORT', 'LONG']) {
    await page.getByTestId('side-' + side).click();
    await expect(entryInput).toHaveCount(1);
    await expect(entryInput).toHaveValue(previousEntry);
    await expect(page.getByTestId('input-tp')).toHaveCount(1);
    await expect(page.getByTestId('input-sl')).toHaveCount(1);
  }
  await page.getByTestId('use-decision-price').click();
  await expect(page.getByTestId('automatic-order-kind')).toContainText(/成行|Market/);
  const decisionEntry = Number(await entryInput.inputValue());
  await entryInput.fill(String(decisionEntry + Math.max(0.02, Math.abs(decisionEntry * 0.02))));
  await expect(page.getByTestId('automatic-order-kind')).toContainText(/逆指値|Stop/);
  await entryInput.fill(previousEntry);
  await entryInput.press('Enter');
  const tp = page.getByTestId('input-tp');
  await expect(tp).toBeVisible();
  await expect(canvas(page)).toHaveAttribute('data-handle-tp-y', /[0-9]/);
  const old = Number(await tp.inputValue());
  const next = await plot(page);
  const x = next.x + await attribute(canvas(page), 'handle-x');
  const y = next.y + await attribute(canvas(page), 'handle-tp-y');
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 21, { steps: 9 });
  await page.mouse.up();
  await expect.poll(async () => Number(await tp.inputValue())).toBeGreaterThan(old);
  await freezeReplayClock(page);
  const work = page.getByTestId('workbench');
  const orderAt = Number(await work.getAttribute('data-cutoff'));
  await page.getByTestId('confirm-position').click();
  await expect(work).toHaveAttribute('data-phase', 'replay');
  await expect(work).toHaveAttribute('data-playback', 'normal');
  await expect(page.getByTestId('position-entry-status')).toHaveAttribute('data-state', 'waiting');
  await expect(page.getByTestId('position-bars-progress')).toHaveText('0 / 100');
  await expect(page.getByTestId('revealed-fill-price')).toHaveCount(0);
  await expect(page.getByTestId('result-fill-time')).toHaveCount(0);
  await expect(tp).toHaveCount(0);
  await expect(chart(page)).toHaveAttribute('data-position', 'locked');
  await expect(page.getByTestId('input-replay-tp')).toHaveCount(0);
  await expect(page.getByTestId('input-replay-sl')).toHaveCount(0);
  await expect(page.getByTestId('replay-toggle')).toHaveCount(0);
  await expect(page.getByTestId('replay-step')).toHaveCount(0);
  await expect(page.getByTestId('close-position')).toHaveCount(0);
  const replayTP = page.getByTestId('replay-tp');
  const replaySL = page.getByTestId('replay-sl');
  const immutableTP = await replayTP.innerText();
  const immutableSL = await replaySL.innerText();
  await page.clock.runFor(50);
  await page.mouse.move(x, y - 21);
  await page.mouse.down();
  await page.mouse.move(x, y - 33, { steps: 5 });
  await page.mouse.up();
  await expect(replayTP).toHaveText(immutableTP);
  await expect(replaySL).toHaveText(immutableSL);
  const lockedBox = await plot(page);
  await page.getByTestId('tool-horizontal').click();
  await page.mouse.click(lockedBox.x + lockedBox.w * .4, lockedBox.y + lockedBox.h * .4);
  await expect(chart(page)).toHaveAttribute('data-drawing-count', '1');
  await expect.poll(async () => {
    await page.clock.runFor(200);
    return Number(await work.getAttribute('data-cutoff'));
  }).toBeGreaterThan(orderAt);
});

test('workbench reveals the fill only after its M1 and separates expiry from a filled time exit', async ({ page }) => {
  await page.goto('/?provider=fixture');
  const workbench = page.getByTestId('workbench');
  const ready = () => expect(workbench).toHaveAttribute('data-ready', 'true');
  await ready();
  // This scenario's 0.5 entry and 0.2 barriers are calibrated to the EURUSD fixture.
  await page.getByTestId('symbol-picker').click();
  await page.getByRole('dialog', { name: '銘柄選択' }).getByRole('button', { name: /^EURUSD/ }).click();
  await page.getByTestId('confirm-change').click();
  await ready();
  await expect(workbench).toHaveAttribute('data-question', /^EURUSD:/);
  await page.getByTestId('mode-position').click();
  await page.getByTestId('confirm-change').click();
  await ready();

  const plan = async (entry: number, range = 0.2, market = false) => {
    if (market) await page.getByTestId('use-decision-price').click();
    else await page.getByTestId('input-entry').fill(String(entry));
    await page.getByTestId('input-tp').fill(String(entry + range));
    await page.getByTestId('input-sl').fill(String(entry - range));
    await page.getByTestId('confirm-position').click();
    await expect(workbench).toHaveAttribute('data-phase', 'replay');
    await expect(workbench).toHaveAttribute('data-playback', 'normal');
    await expect(page.getByTestId('position-entry-status')).toHaveAttribute('data-state', 'waiting');
    await expect(page.getByTestId('revealed-fill-price')).toHaveCount(0);
  };

  const reference = Number((await page.getByTestId('decision-price').textContent())?.replaceAll(',', ''));
  // The synthetic M1 includes a small range below its opening price.
  await freezeReplayClock(page);
  await plan(reference - 0.000001);
  await expect.poll(async () => {
    await page.clock.runFor(200);
    return page.getByTestId('position-entry-status').getAttribute('data-state');
  }).toBe('filled');
  await expect(page.getByTestId('revealed-fill-price')).toBeVisible();
  await expect(page.getByTestId('close-position')).toHaveCount(0);
  await expect(page.getByTestId('result-fill-time')).toHaveCount(0);
  await finishReplay(page);
  await expect(page.getByTestId('grade')).toHaveText(/約定後の時間切れ|Time exit after fill/);
  await expect(page.getByTestId('result-planned-entry')).toBeVisible();
  await expect(page.getByTestId('result-fill-price')).toBeVisible();
  await expect(page.getByTestId('result-fill-time')).toHaveAttribute('datetime', /T.*Z$/);

  await page.getByTestId('next-question').click();
  await ready();
  const orderAt = Number(await workbench.getAttribute('data-cutoff'));
  await plan(0.5);
  await expect(page.getByTestId('close-position')).toHaveCount(0);
  await finishReplay(page);
  await expect(page.getByTestId('grade')).toHaveText(/未約定で失効|Expired without a fill/);
  await expect(page.getByTestId('result-fill-price')).toHaveCount(0);
  await expect(page.getByTestId('result-fill-time')).toHaveCount(0);
  await expect(page.getByTestId('result-end-time')).toHaveAttribute('datetime', /T.*Z$/);
  await expect(workbench).toHaveAttribute('data-cutoff', String(orderAt + 100 * 300));
  await expect(page.getByTestId('replay-step')).toHaveCount(0);

  await page.getByTestId('next-question').click();
  await ready();
  const newReference = Number((await page.getByTestId('decision-price').textContent())?.replaceAll(',', ''));
  const barrierAt = Number(await workbench.getAttribute('data-cutoff'));
  // The fixture moves enough to hit one narrow barrier within the replay horizon.
  await plan(newReference, 0.0001, true);
  await expect(page.getByTestId('close-position')).toHaveCount(0);
  await finishReplay(page);
  await expect(page.getByTestId('grade')).toHaveText(/TP到達|SL到達|Target hit|Stopped out/);
  const barrierEnd = Number(await workbench.getAttribute('data-cutoff'));
  expect(barrierEnd).toBeGreaterThan(barrierAt);
  expect(barrierEnd).toBeLessThan(barrierAt + 100 * 300);
  await expect(page.getByTestId('result-fill-price')).toBeVisible();
  await page.getByTestId('next-question').click();
  await expect(page.getByTestId('set-summary')).toBeVisible();
  await expect(page.getByTestId('next-set')).toBeVisible();
});

test('position fields fit a narrow screen and preserve signed decimal typing', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 730 });
  await page.goto('/?provider=fixture');
  await expect(page.getByTestId('workbench')).toHaveAttribute('data-ready', 'true');
  await page.getByTestId('mode-position').click();
  await page.getByTestId('confirm-change').click();
  const entry = page.getByTestId('input-entry');
  await entry.fill('-123456.');
  await expect(entry).toHaveValue('-123456.');
  await entry.press('1');
  await entry.press('2');
  await expect(entry).toHaveValue('-123456.12');
  await entry.press('Tab');
  await expect(entry).toHaveValue('-123456.12');
  await entry.fill('－１２３，４５６．７８');
  await entry.press('Tab');
  await expect(entry).toHaveValue('-123456.78');
  await page.locator('.position-editor .cost-details summary').click();
  await expect(page.getByTestId('input-risk')).toBeVisible();
  await expect(page.getByTestId('input-spread')).toBeVisible();
  expect(await page.locator('.control-panel').evaluate(panel =>
    panel.scrollWidth <= panel.clientWidth && document.documentElement.scrollWidth <= window.innerWidth,
  )).toBe(true);
});
