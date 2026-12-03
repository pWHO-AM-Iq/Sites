import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { finishReplay, freezeReplayClock } from './replay-clock';

test('operator-paid user can extend the same real order within the cap before replay', async ({ page, request }) => {
  test.skip(process.env.TRADE_REAL_DATA !== '1', 'Requires the private local market catalog.');
  test.setTimeout(90_000);
  const python = process.env.MARKET_PYTHON ?? path.resolve(
    '../market-data/.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
  );
  // A separate loopback process leaves the operator's normal free server and profile untouched.
  // Closing the pipe also terminates the Python worker behind a Windows venv launcher.
  const worker = spawn(python, ['-u', '-c', [
    'import os, sys, threading',
    'from scripts.local_api import main',
    'def stop_on_eof():',
    '    sys.stdin.buffer.read()',
    '    os._exit(0)',
    'threading.Thread(target=stop_on_eof, daemon=True).start()',
    'main()',
  ].join('\n'), '--port', '0'], {
    env: { ...process.env, TRADE_TRAINING_PLAN: 'paid' }, windowsHide: true,
  });
  const lines = createInterface({ input: worker.stdout });
  const exited = once(worker, 'close');
  worker.stderr.resume();
  const at = Date.parse('2024-01-10T08:00:00Z') / 1000;
  try {
    const banner = await Promise.race([
      once(lines, 'line', { signal: AbortSignal.timeout(30_000) }).then(([line]) => String(line)),
      exited.then(() => { throw new Error('The isolated paid data API did not start.'); }),
    ]);
    const origin = banner.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    if (!origin) throw new Error('Missing loopback address in API startup message.');
    await page.route('**/api/**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const payload = req.method() === 'POST' ? req.postDataJSON() : undefined;
      // Pin only the initial position exercise, then pass the app's own extension request through.
      const pin = url.pathname === '/api/random' && payload?.purpose === 'position' &&
        payload.start === undefined && !payload.exclude?.length;
      const response = await request.fetch(origin + url.pathname + url.search, {
        method: req.method(), data: pin ? { ...payload, start: at, end: at + 1 } : payload,
      });
      await route.fulfill({ response });
    });
    await page.goto('/?provider=local');
    const work = page.getByTestId('workbench');
    await expect(work).toHaveAttribute('data-phase', 'decision');
    // The pinned historical date and deliberately unreachable 0.5 limit use EURUSD.
    await page.getByTestId('symbol-picker').click();
    await page.getByRole('dialog', { name: '銘柄選択' }).getByRole('button', { name: /^EURUSD/ }).click();
    await page.getByTestId('confirm-change').click();
    await expect(work).toHaveAttribute('data-question', /^EURUSD:/);
    await page.getByTestId('mode-position').click();
    await page.getByTestId('confirm-change').click();
    await expect(work).toHaveAttribute('data-cutoff', String(at));
    const id = await work.getAttribute('data-question');
    const horizon = page.getByTestId('input-max-bars');
    const confirm = page.getByTestId('confirm-position');
    await expect(horizon).toHaveValue('100');
    await expect(horizon).toHaveAttribute('max', '500');
    await horizon.fill('501');
    await expect(confirm).toBeDisabled();
    await horizon.fill('500');
    await expect(confirm).toBeEnabled();
    await horizon.fill('101');
    await page.getByTestId('input-entry').fill('0.5');
    await page.getByTestId('input-tp').fill('0.7');
    await page.getByTestId('input-sl').fill('0.3');
    await freezeReplayClock(page);
    await confirm.click();
    await expect(work).toHaveAttribute('data-phase', 'replay');
    await expect(work).toHaveAttribute('data-playback', 'normal');
    await expect(work).toHaveAttribute('data-question', id!);
    await expect(work).toHaveAttribute('data-cutoff', String(at));
    await expect(horizon).toHaveCount(0);
    await expect(page.getByTestId('position-bars-progress')).toHaveText('0 / 101');
    await expect(page.getByTestId('replay-toggle')).toHaveCount(0);
    await expect(page.getByTestId('replay-step')).toHaveCount(0);
    await expect.poll(async () => {
      await page.clock.runFor(250);
      return page.getByTestId('position-bars-progress').textContent();
    }).toBe('1 / 101');
    await finishReplay(page);
    await expect(page.getByTestId('grade')).toHaveText(/未約定で失効/);
    await expect(work).toHaveAttribute('data-cutoff', String(at + 101 * 300));
    await expect(page.getByTestId('replay-step')).toHaveCount(0);
  } finally {
    try {
      await page.unrouteAll({ behavior: 'wait' });
    } finally {
      lines.close();
      worker.stdin.end();
      await exited;
    }
  }
});
