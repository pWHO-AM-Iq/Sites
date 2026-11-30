import { expect, test } from '@playwright/test';

test('local results survive HTTP cache clearing and restore from JSON after site data deletion', async ({
  page,
  context,
}) => {
  const fixtureUrl = '/?provider=fixture';
  const workbench = page.getByTestId('workbench');
  const stats = page.getByRole('dialog', { name: '成績' });
  const answers = stats.getByText('回答数', { exact: true }).locator('..').locator('dd');

  async function openStats() {
    await expect(workbench).toHaveAttribute('data-phase', 'decision');
    await page.getByTestId('nav-stats').click();
    await expect(stats).toBeVisible();
  }

  function storedResults() {
    return page.evaluate(async () => {
      const databases = await indexedDB.databases();
      if (!databases.some(({ name }) => name === 'trade-training-profile-fixture')) return 0;
      return new Promise<number>((resolve, reject) => {
        const open = indexedDB.open('trade-training-profile-fixture');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const database = open.result;
          const transaction = database.transaction('profiles');
          const request = transaction.objectStore('profiles').get('local');
          transaction.oncomplete = () => {
            resolve(request.result?.results?.length ?? 0);
            database.close();
          };
          transaction.onabort = () => {
            database.close();
            reject(transaction.error);
          };
        };
      });
    });
  }

  await page.goto(fixtureUrl);
  await expect(workbench).toHaveAttribute('data-phase', 'decision');
  await page.getByTestId('answer-STAY').click();
  if ((await workbench.getAttribute('data-phase')) !== 'result') {
    await page.getByTestId('replay-end').click();
  }
  await expect(workbench).toHaveAttribute('data-phase', 'result');
  await expect.poll(storedResults).toBe(1);

  await page.getByTestId('nav-stats').click();
  await expect(answers).toHaveText('1');
  await expect(stats.getByText(/HTTPキャッシュだけを消去しても成績は残ります/)).toBeVisible();
  const download = page.waitForEvent('download');
  await stats.getByRole('button', { name: '成績をエクスポート' }).click();
  const backup = await (await download).path();
  expect(backup).not.toBeNull();

  const chrome = await context.newCDPSession(page);
  const origin = new URL(page.url()).origin;
  await chrome.send('Network.clearBrowserCache');
  await page.reload();
  await openStats();
  await expect(answers).toHaveText('1');

  await chrome.send('Storage.clearDataForOrigin', { origin, storageTypes: 'indexeddb' });
  await page.reload();
  await openStats();
  await expect(answers).toHaveText('0');

  await stats.locator('input[type="file"]').setInputFiles(backup!);
  await expect(answers).toHaveText('1');
  await expect(stats.getByRole('status')).toHaveText(/成績を読み込みました/);
  await expect.poll(storedResults).toBe(1);
  await page.reload();
  await openStats();
  await expect(answers).toHaveText('1');

  const archivedPosition = {
    id: 'v1-position',
    questionId: 'EURUSD:M1:600',
    symbol: 'EURUSD',
    frame: 'M1',
    mode: 'position',
    recordedAt: 1700000000000,
    result: {
      side: 'LONG', entry: 100, exit: 104, outcome: 'tp', reason: 'target',
      at: 600, end: 660, pnl: 200, r: 2, rr: 2, maxBars: 1,
    },
  };
  const legacy = JSON.stringify({ version: 1, source: 'fixture', records: [archivedPosition] });
  await stats.locator('input[type="file"]').setInputFiles({
    name: 'previous-version-results.json', mimeType: 'application/json', buffer: Buffer.from(legacy),
  });
  await stats.getByRole('button', { name: 'ポジション', exact: true }).click();
  await expect(stats.getByText('損益確定取引数', { exact: true }).locator('..').locator('dd')).toHaveText('1');
  await expect(stats.getByText('累積損益', { exact: true }).locator('..').locator('dd')).toHaveText('200');
});
