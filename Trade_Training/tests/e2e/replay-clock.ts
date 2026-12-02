import { expect, type BrowserContext, type Page } from '@playwright/test';

const installed = new WeakSet<BrowserContext>();
const pending = new WeakMap<BrowserContext, Promise<void>>();

export async function finishReplay(page: Page) {
  const work = page.getByTestId('workbench');
  const control = page.getByTestId('replay-end');
  const finished = work.and(page.locator('[data-phase="result"]'));
  const context = page.context();

  // Playwright's clock is shared across pages in a context. Serialize access in two-tab tests.
  const complete = (pending.get(context) ?? Promise.resolve()).then(async () => {
    await page.bringToFront();
    await expect(control.or(finished).first()).toBeVisible();
    if (await finished.isVisible()) return;
    if (!installed.has(context)) {
      await page.clock.install();
      installed.add(context);
    }
    try {
      await control.click({ timeout: 2_000 });
    } catch (error) {
      if (!(await finished.isVisible())) throw error;
    }
    // runFor services each timer and animation frame. fastForward would coalesce ticks.
    // At the default fast-forward cadence, a 100-bar replay takes about 30 seconds of page time.
    // Leave room for the extra observed fill step, final candle, and the held result frame.
    for (let step = 0; step < 20 && !(await finished.isVisible()); step++) {
      await page.clock.runFor(4_000);
    }
    await expect(work).toHaveAttribute('data-phase', 'result');
  });
  pending.set(context, complete.catch(() => {}));
  await complete;
}
