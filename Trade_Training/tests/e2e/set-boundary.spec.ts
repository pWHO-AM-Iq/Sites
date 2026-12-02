import { expect, test } from '@playwright/test';
import { createServer } from 'vite';
import { finishReplay } from './replay-clock';

test('five predictions reach the summary before the free demo, then cooldown skips a second placement', async ({ page }) => {
  const server = await createServer({
    cacheDir: '.local/qa/vite-set-boundary',
    define: { 'import.meta.env.VITE_TRADE_TRAINING_AD_DEMO': JSON.stringify('1') },
    server: { host: '127.0.0.1', port: 0, hmr: false, strictPort: true },
    logLevel: 'error',
  });
  try {
    await server.listen();
    const address = server.httpServer?.address();
    if (!address || typeof address === 'string') throw new Error('Missing local test server port.');
    const outside = new Set<string>();
    page.on('request', request => {
      const url = new URL(request.url());
      if (url.protocol.startsWith('http') && url.hostname !== '127.0.0.1') outside.add(url.hostname);
    });
    await page.goto('http://127.0.0.1:' + address.port + '/?provider=fixture');
    const work = page.getByTestId('workbench');
    const summary = page.getByTestId('set-summary');
    const ad = page.getByTestId('ad-demo-skip');
    const answer = async () => {
      await expect(work).toHaveAttribute('data-phase', 'decision');
      await page.getByTestId('answer-STAY').click();
      await expect(ad).toHaveCount(0);
      await finishReplay(page);
      await expect(page.getByTestId('grade')).toBeVisible();
      await expect(ad).toHaveCount(0);
      await page.getByTestId('next-question').click();
    };
    for (let i = 0; i < 5; i++) await answer();
    await expect(summary).toBeVisible();
    await expect(ad).toHaveCount(0);
    await page.getByTestId('settings').click();
    const settings = page.getByRole('dialog', { name: '設定' });
    await settings.getByLabel('方向予測の1セットの問題数').fill('1');
    await settings.getByRole('button', { name: '設定を適用' }).click();
    await expect(summary).toBeVisible();
    await page.getByTestId('next-set').click();
    await expect(ad).toBeVisible();
    await expect(work).toHaveAttribute('data-phase', 'set-summary');
    await ad.click();
    await answer();
    await expect(summary).toBeVisible();
    await page.getByTestId('next-set').click();
    await expect(work).toHaveAttribute('data-phase', 'decision');
    await expect(ad).toHaveCount(0);
    const metrics = await page.evaluate(async () => {
      const path = '/src/app/setMetrics.ts';
      return (await import(path)).readSetMetrics();
    });
    expect(metrics.direction).toMatchObject({ started: 3, completed: 2, next: 2, nextRate: 1 });
    expect([...outside]).toEqual([]);
  } finally {
    await page.close();
    await server.close();
  }
});
