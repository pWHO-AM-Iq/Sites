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
  const historicalPending = {
    ...archivedPosition, id: 'v1-pending',
    result: {
      side: 'LONG', orderKind: 'limit', entry: 98, referencePrice: 100, tp: 102, sl: 96,
      entryStatus: 'filled', fillPrice: 98, fillAt: 660, actualRisk: 100,
      exit: 103, outcome: 'tp', reason: 'target', at: 600, end: 720, pnl: 250, r: 2.5,
      rr: 2, maxBars: 2,
    },
  };
  const latestManual = {
    ...archivedPosition, id: 'v1-managed',
    result: {
      side: 'LONG', orderKind: 'market', entry: 100, referencePrice: 100, tp: 106, sl: 96,
      entryStatus: 'filled', fillPrice: 101, fillAt: 660, actualRisk: 125,
      initialTp: 106, initialSl: 96, finalTp: 111, finalSl: 102, amendments: [{ at: 660, tp: 111, sl: 102 }],
      exit: 103, outcome: 'manual', reason: 'manual', at: 600, end: 660, pnl: 50, r: 0.4,
      rr: 1.5, maxBars: 2,
    },
  };
  const records = [archivedPosition, historicalPending, latestManual];
  const backupContents = JSON.stringify({ version: 1, source: 'fixture', records });
  await stats.locator('input[type="file"]').setInputFiles({
    name: 'position-backup.json', mimeType: 'application/json', buffer: Buffer.from(backupContents),
  });
  await stats.getByRole('button', { name: 'ポジション', exact: true }).click();
  await expect(stats.getByText('損益確定取引数', { exact: true }).locator('..').locator('dd')).toHaveText('3');
  await expect(stats.getByText('累積損益', { exact: true }).locator('..').locator('dd')).toHaveText('500');
  await expect(stats.getByText('手動決済', { exact: true }).locator('..').locator('dd')).toHaveText('1');
  await expect.poll(storedResults).toBe(4);
});
