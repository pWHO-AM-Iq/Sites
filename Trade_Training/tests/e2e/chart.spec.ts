import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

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

test('drags TP, SL and position width on the canvas with mouse and touch', async ({ page, browser }) => {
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
  expect((await position(page)).width).toBeLessThan(original.width);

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
});
