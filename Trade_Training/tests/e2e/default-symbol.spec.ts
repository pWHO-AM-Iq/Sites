import { expect, test } from '@playwright/test';

const indexUrl = process.env.TRADE_TEST_STATIC ?? 'http://127.0.0.1:8766/index.json';

for (const scenario of [
  { name: 'fixture', path: '/?provider=fixture', requiresData: false },
  { name: 'live', path: '/?provider=local', requiresData: true },
  { name: 'static', path: '/?provider=static&data=' + encodeURIComponent(indexUrl), requiresData: true },
]) {
  test('fresh ' + scenario.name + ' profile opens XAUUSD', async ({ page }) => {
    test.skip(scenario.requiresData && process.env.TRADE_REAL_DATA !== '1', 'Requires the private local data services');
    await page.goto(scenario.path);
    await expect(page.getByTestId('workbench')).toHaveAttribute('data-question', /^XAUUSD:/);
    await expect(page.getByTestId('symbol-picker')).toContainText('XAUUSD');
    await expect(page.getByTestId('workbench')).toHaveAttribute('data-base', 'M5');
  });
}

test('a legacy EURUSD-only snapshot opens and preserves the gold preference for the full catalog', async ({ page }) => {
  test.skip(process.env.TRADE_REAL_DATA !== '1', 'Requires the private local static snapshot.');
  await page.route(indexUrl, async route => {
    const full = await route.fetch();
    const index = await full.json();
    const isEuro = (item: { symbol: string }) => item.symbol === 'EURUSD';
    await route.fulfill({ response: full, json: {
      ...index, instruments: index.instruments.filter(isEuro), chunks: index.chunks.filter(isEuro),
    } });
  });
  const url = '/?provider=static&data=' + encodeURIComponent(indexUrl);
  await page.goto(url);
  await expect(page.getByTestId('workbench')).toHaveAttribute('data-question', /^EURUSD:/);
  await page.unroute(indexUrl);
  await page.reload();
  await expect(page.getByTestId('workbench')).toHaveAttribute('data-question', /^XAUUSD:/);
});
