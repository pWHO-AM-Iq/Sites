import { chromium } from '@playwright/test';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const startURL = process.env.TRADE_BENCH_URL ?? 'http://127.0.0.1:4173/?provider=local';
const output = path.resolve('.local', 'qa');
await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  channel: process.env.PW_CHANNEL ?? 'chrome',
  args: ['--enable-precise-memory-info'],
});
const result = {
  environment: {
    browser: browser.version(),
    url: startURL,
    viewport: '1440x900',
    utc: new Date().toISOString(),
  },
};
const median = (values) => {
  const s = [...values].sort((a, b) => a - b);
  const n = s.length;
  return n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2;
};
const round = (x) => Math.round(x * 10) / 10;
async function settled(page) {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}
async function ready(page) {
  await page.waitForSelector('[data-testid="workbench"][data-ready="true"][data-phase="decision"]', {
    timeout: 90000,
  });
  await settled(page);
}
async function act(page, id, after, attr, expected) {
  return page.evaluate(
    async ({ id, after, attr, expected }) => {
      const start = performance.now(),
        el = document.querySelector('[data-testid="' + id + '"]');
      if (!el) throw new Error('Missing ' + id);
      el.click();
      while (true) {
        await new Promise((r) => requestAnimationFrame(r));
        const target = document.querySelector(after);
        if (target && (!attr || target.getAttribute(attr) === expected)) break;
        if (performance.now() - start > 90000) throw new Error('Timed out measuring ' + id);
      }
      await new Promise((r) => requestAnimationFrame(r));
      return performance.now() - start;
    },
    { id, after, attr, expected },
  );
}
async function monitorFrames(page, work) {
  await page.evaluate(() => {
    const run = Symbol('interaction');
    window.__activeFrames = run;
    window.__frames = [];
    window.__steps = new Set();
    window.__playbackModes = new Set();
    window.__handles = new Set();
    window.__ranges = new Set();
    const frame = (t) => {
      if (window.__activeFrames !== run) return;
      window.__frames.push(t);
      const workspace = document.querySelector('[data-testid="workbench"]');
      window.__steps.add(workspace?.dataset.cutoff);
      if (workspace?.dataset.playback) window.__playbackModes.add(workspace.dataset.playback);
      window.__handles.add(document.querySelector('[data-testid="chart-canvas"]')?.dataset.handleTpY);
      window.__ranges.add(document.querySelector('[data-testid="chart-canvas"]')?.dataset.logicalFrom);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  await work();
  return page.evaluate(() => {
    window.__activeFrames = false;
    const t = window.__frames,
      spans = t
        .slice(1)
        .map((n, i) => n - t[i])
        .sort((a, b) => a - b);
    return {
      samples: t.length,
      fps: t.length > 1 ? Math.round((10000 * (t.length - 1)) / (t.at(-1) - t[0])) / 10 : null,
      p95_frame_ms: spans.length
        ? Math.round(10 * spans[Math.floor((spans.length - 1) * 0.95)]) / 10
        : null,
      replay_steps: Math.max(0, window.__steps.size - 1),
      playback_modes: [...window.__playbackModes],
      drag_positions: Math.max(0, window.__handles.size - 1),
      logical_range_changes: Math.max(0, window.__ranges.size - 1),
    };
  });
}
try {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    locale: 'ja-JP',
  });
  await ctx.addInitScript(() => {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        if (entry.name === 'first-contentful-paint') window.__firstContentPaint = entry.startTime;
    });
    observer.observe({ type: 'paint', buffered: true });
  });
  const page = await ctx.newPage(),
    errors = [],
    external = new Set();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.protocol.startsWith('http') && !['127.0.0.1', 'localhost'].includes(u.hostname))
      external.add(u.hostname);
  });
  const cdp = await ctx.newCDPSession(page);
  const browserCDP = await browser.newBrowserCDPSession();
  const processSamples = [];
  async function sampleProcesses() {
    const { processInfo } = await browserCDP.send('SystemInfo.getProcessInfo');
    const python =
      process.env.MARKET_PYTHON ??
      path.resolve(
        '../market-data/.venv',
        process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
      );
    const probe =
      'import psutil, sys, json\nvalues=[]\nfor key in sys.argv[1:]:\n try: values.append(psutil.Process(int(key)).memory_info().rss)\n except psutil.Error: pass\nprint(json.dumps([len(values),sum(values)]))';
    const { stdout } = await promisify(execFile)(
      python,
      ['-c', probe, ...processInfo.map((p) => String(p.id))],
      { windowsHide: true },
    );
    processSamples.push(JSON.parse(stdout));
  }
  await cdp.send('Network.enable');
  await cdp.send('Performance.enable');
  const heap = [];
  const heapTimer = setInterval(() => {
    void cdp
      .send('Runtime.getHeapUsage')
      .then((v) => heap.push(v.usedSize))
      .catch(() => {});
  }, 200);
  heapTimer.unref();
  try {
    await page.goto(startURL);
    await ready(page);
    result.first = await page.evaluate(() => ({
      page_dom_ms: performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd,
      first_paint_ms: performance.getEntriesByName('first-contentful-paint')[0]?.startTime,
      chart_ms: performance.now(),
    }));
    await page.screenshot({ path: path.join(output, 'desktop.png'), fullPage: true });
    result.first.chart_capture_ms = await page.evaluate(() => performance.now());
    await page
      .waitForFunction(
        () =>
          Number.isFinite(window.__firstContentPaint) ||
          performance.getEntriesByName('first-contentful-paint').length > 0,
        {},
        { timeout: 3000 },
      )
      .catch(() => {});
    result.first.first_paint_ms = await page.evaluate(
      () =>
        window.__firstContentPaint ??
        performance.getEntriesByName('first-contentful-paint')[0]?.startTime ??
        null,
    );
    await sampleProcesses();
    const switches = [],
      answers = [],
      next = [];
    for (let i = 0; i < 3; i++) {
      switches.push(
        round(
          await act(page, 'display-H1', '[data-testid="workbench"][data-frame="H1"]', 'data-ready', 'true'),
        ),
      );
      switches.push(
        round(
          await act(page, 'display-M5', '[data-testid="workbench"][data-frame="M5"]', 'data-ready', 'true'),
        ),
      );
    }
    result.frame_switch_ms = {
      H1_first: switches[0],
      H1_repeat: [switches[2], switches[4]],
      M5_return: [switches[1], switches[3], switches[5]],
    };
    const plot = await page.getByTestId('chart-canvas').boundingBox();
    const centre = { x: plot.x + plot.width * 0.5, y: plot.y + plot.height * 0.35 };
    await page.mouse.move(centre.x, centre.y);
    result.zoom = await monitorFrames(page, async () => {
      for (let i = 0; i < 24; i++) {
        await page.mouse.wheel(0, i < 12 ? -24 : 24);
        await page.waitForTimeout(18);
      }
    });
    await page.mouse.down();
    result.pan = await monitorFrames(page, async () => {
      for (let i = 1; i <= 40; i++) {
        await page.mouse.move(centre.x + i * 2, centre.y);
        await page.waitForTimeout(14);
      }
    });
    await page.mouse.up();
    await page.getByRole('button', { name: '最新位置に戻す' }).click();
    await page.getByTestId('indicators').click();
    const add = page.getByRole('button', { name: /^(追加|追加する|Add)$/i });
    await add.first().waitFor();
    result.add_indicator_ms = await add.first().evaluate(async (el) => {
      const t = performance.now(),
        before = Number(document.querySelector('[data-testid="training-chart"]').dataset.indicatorCount);
      el.click();
      while (
        Number(document.querySelector('[data-testid="training-chart"]').dataset.indicatorCount) === before
      ) {
        await new Promise((r) => requestAnimationFrame(r));
        if (performance.now() - t > 8000) throw Error('indicator did not render');
      }
      await new Promise((r) => requestAnimationFrame(r));
      return performance.now() - t;
    });
    await page.keyboard.press('Escape');
    for (let i = 0; i < 10; i++) {
      await page.waitForTimeout(200);
      const t = await act(page, 'answer-LONG', '[data-testid="workbench"]', 'data-phase', 'replay');
      answers.push(round(t));
      if (i === 0) {
        result.replay = await monitorFrames(page, async () => {
          await page.waitForTimeout(1350);
        });
      }
      const finish = async () => {
        const control = page.getByTestId('replay-end');
        const grade = page.getByTestId('grade');
        const work = page.getByTestId('workbench');
        if (await control.isVisible() && await work.getAttribute('data-playback') === 'normal') {
          try {
            await control.click({ timeout: 2000 });
          } catch (error) {
            if (!(await grade.isVisible())) throw error;
          }
        }
        await grade.waitFor({ timeout: 90000 });
        await settled(page);
      };
      if (i === 1) {
        // Measure one full prediction, starting before its first candle advances.
        const start = performance.now();
        result.fast_forward = await monitorFrames(page, finish);
        result.fast_forward.elapsed_ms = round(performance.now() - start);
        if (!result.fast_forward.playback_modes.includes('fast') || result.fast_forward.replay_steps < 2)
          throw new Error('Fast-forward did not render intermediate cutoffs in the benchmark.');
      } else {
        await finish();
      }
      if (i < 9) {
        const before = await page.getByTestId('workbench').getAttribute('data-question');
        const setBoundary = i === 4;
        if (setBoundary) {
          await page.getByTestId('next-question').click();
          await page.getByTestId('set-summary').waitFor();
        }
        const timing = await act(
          page,
          setBoundary ? 'next-set' : 'next-question',
          '[data-testid="workbench"][data-phase="decision"]',
          'data-ready',
          'true',
        );
        if ((await page.getByTestId('workbench').getAttribute('data-question')) === before)
          throw Error('question repeated');
        if (setBoundary) result.next_set_ms = round(timing);
        else next.push(round(timing));
      }
    }
    result.next_question_ms = { samples: next, median: round(median(next)) };
    result.answer_to_replay_ms = round(median(answers));
    result.session = await page.evaluate(() => {
      const all = performance.getEntriesByType('resource'),
        api = all.filter((r) => new URL(r.name).pathname.startsWith('/api/'));
      return {
        questions: 10,
        sets: 2,
        api_requests: api.length,
        api_encoded_bytes: api.reduce((n, r) => n + r.encodedBodySize, 0),
        all_resource_requests: all.length,
        all_resource_transfer_bytes: all.reduce((n, r) => n + r.transferSize, 0),
      };
    });
    await sampleProcesses();
    await page.getByTestId('mode-position').click();
    await ready(page);
    await page.getByRole('button', { name: '最新位置に戻す' }).click();
    await page.waitForFunction(
      () => Number(document.querySelector('[data-testid="chart-canvas"]').dataset.handleX) > 0,
    );
    await settled(page);
    const { x, y, travel } = await page.getByTestId('chart-canvas').evaluate((el) => {
      const data = el.dataset;
      const box = el.getBoundingClientRect();
      const top = Number(data.handleTpY), height = Number(data.plotHeight);
      const value = document.querySelector('[data-testid="decision-price"]').textContent;
      const unit = 10 ** -(value.split('.')[1]?.length ?? 0);
      const unitPixels = unit * height / (Number(data.priceMax) - Number(data.priceMin));
      // Move multiple price increments even on older, coarsely quoted samples.
      const amplitude = Math.min(height / 4, Math.max(18, 4 * unitPixels));
      return { x: box.x + Number(data.handleX) - 12, y: box.y + top, travel: top > amplitude ? -amplitude : amplitude };
    });
    const initial = await page.getByTestId('input-tp').inputValue();
    await page.mouse.move(x, y);
    await page.mouse.down();
    result.drag = await monitorFrames(page, async () => {
      for (let i = 1; i <= 60; i++) {
        await page.mouse.move(x, y + travel * (0.75 + 0.25 * Math.sin(i / 10)));
        await page.waitForTimeout(13);
      }
    });
    await page.mouse.up();
    result.drag.changed = initial !== (await page.getByTestId('input-tp').inputValue());
    await page.screenshot({ path: path.join(output, 'position.png'), fullPage: true });
    await sampleProcesses();
    result.browser_process_rss_samples = processSamples;
    result.max_sampled_js_heap_bytes = Math.max(...heap);
    result.external_requests = [...external];
    result.page_errors = errors;
  } finally {
    clearInterval(heapTimer);
    await ctx.close();
  }
  const mobile = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
    locale: 'ja-JP',
  });
  const mp = await mobile.newPage();
  await mp.goto(startURL);
  await ready(mp);
  result.mobile_no_overflow = await mp.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  );
  await mp.screenshot({ path: path.join(output, 'mobile.png'), fullPage: true });
  await mobile.close();
  const js = (await readdir('dist/assets')).filter((x) => x.endsWith('.js'));
  const sizes = await Promise.all(
    js.map(async (file) => {
      const bytes = await readFile('dist/assets/' + file);
      return { file, bytes: bytes.length, gzip: gzipSync(bytes).length };
    }),
  );
  result.build = {
    files: sizes,
    js_bytes: sizes.reduce((a, b) => a + b.bytes, 0),
    js_gzip_bytes: sizes.reduce((a, b) => a + b.gzip, 0),
  };
  if (
    result.external_requests.length ||
    result.page_errors.length ||
    !result.mobile_no_overflow ||
    !result.drag.changed
  )
    throw Error(
      'Browser checks failed: ' +
        JSON.stringify({
          external: result.external_requests,
          errors: result.page_errors,
          drag: result.drag.changed,
          mobile: result.mobile_no_overflow,
        }),
    );
  console.log(JSON.stringify(result, null, 2));
} finally {
  await writeFile(path.join(output, 'workspace-benchmark.json'), JSON.stringify(result, null, 2));
  await browser.close();
}
