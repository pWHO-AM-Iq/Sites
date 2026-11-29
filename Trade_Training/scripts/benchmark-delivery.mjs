import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync, gunzipSync } from 'node:zlib';
import { chromium } from '@playwright/test';
import ts from 'typescript';

const project = dirname(dirname(fileURLToPath(import.meta.url)));
const interactive = join(project, '.local', 'interactive-market');
const snapshot = existsSync(join(interactive, 'index.json'))
  ? interactive
  : join(project, '.local', 'static');
const resultPath = join(project, '.local', 'delivery-benchmark.json');
const symbol = 'EURUSD';
const frames = ['M1', 'H1'];
const strategies = ['question', 'pack4', '1000', '5000', '10000', 'period'];
const history = 200;
const warmup = 200;
const horizon = 10;
const serious = new Set(['incomplete', 'conflicting_timestamp', 'large_price_jump']);
const repeats = Number(process.env.DELIVERY_REPEATS ?? 5);
const sequence = [0, 1, 2, 0, 3, 4, 1, 5, 6, 7, 4, 7];

if (!Number.isInteger(repeats) || repeats < 1 || repeats > 20)
  throw new Error('DELIVERY_REPEATS must be 1–20.');

const source = JSON.parse(await readFile(join(snapshot, 'index.json'), 'utf8'));
if (source.source !== 'histdata') throw new Error('A real local static snapshot is required.');
const series = Object.fromEntries(
  await Promise.all(
    frames.map(async (frame) => {
      const chunks = source.chunks
        .filter((item) => item.symbol === symbol && item.timeframe === frame)
        .sort((a, b) => a.start - b.start);
      if (!chunks.length || chunks.reduce((sum, chunk) => sum + chunk.rows, 0) > 100_000) {
        throw new Error(
          'Provide a bounded .local/static snapshot with EURUSD M1 and H1 (≤100,000 rows per frame).',
        );
      }
      const periods = new Map();
      for (const chunk of chunks) {
        const bytes = await readFile(join(snapshot, chunk.path));
        const raw = gunzipSync(bytes);
        if (hash(bytes) !== chunk.sha256 || hash(raw) !== chunk.rawSha256)
          throw new Error('Local source checksum changed.');
        const rows = JSON.parse(raw);
        const period = chunk.period;
        if (!periods.has(period)) periods.set(period, []);
        periods.get(period).push(...rows);
      }
      return [frame, { periods: [...periods.values()], rows: [...periods.values()].flat() }];
    }),
  ),
);

function hash(data) {
  return createHash('sha256').update(data).digest('hex');
}

function partition(values, size) {
  const parts = [];
  for (let i = 0; i < values.length; i += size) parts.push(values.slice(i, i + size));
  return parts;
}

function random(seed) {
  let state = seed;
  return (count) => {
    const max = 2 ** 32 - (2 ** 32 % count);
    do {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    } while (state >= max);
    return state % count;
  };
}

function candidates() {
  const expected = history + warmup;
  const {
    M1: { rows },
    H1: { rows: hourly },
  } = series;
  const gaps = (source.gaps[symbol] ?? []).map(([start, end]) => [start * 1000, end * 1000]);
  const bad = [0];
  const jumps = [0];
  let right = 0;
  for (const [index, row] of rows.entries()) {
    bad.push(bad[index] + Number(row[13].some((flag) => serious.has(flag))));
    jumps.push(jumps[index] + Number(index > 0 && row[3] - rows[index - 1][4] > 4 * 86400 * 1000));
  }
  const eligible = [];
  for (let anchor = expected - 1; anchor + horizon < rows.length; anchor += 1) {
    const from = anchor - expected + 1;
    const to = anchor + horizon + 1;
    const cutoff = rows[anchor][4];
    while (right < hourly.length && hourly[right][4] <= cutoff) right += 1;
    if (
      right < history ||
      bad[to] !== bad[from] ||
      jumps[to] !== jumps[from + 1] ||
      gaps.some(([start, end]) => start < rows[to - 1][4] && end > rows[from][3])
    )
      continue;
    eligible.push({ cutoff, m1: [from, to], h1: [right - history, right] });
  }
  return eligible;
}

const eligible = candidates();
if (eligible.length < 8) throw new Error('Snapshot lacks eight comparable M1 windows with H1 history.');
const select = random(0x29a11);
const remaining = eligible.slice();
const questions = Array.from({ length: 8 }, () => remaining.splice(select(remaining.length), 1)[0]);
const responses = new Map([
  ['/', Buffer.from('<!doctype html><meta charset="utf-8"><title>Delivery benchmark</title>')],
]);
const dataTypes = { '/': 'text/html; charset=utf-8' };
for (const [route, filename] of [
  ['/codec.js', 'src/data/codecs/gzip.ts'],
  ['/quality', 'src/data/quality.ts'],
  ['/cache.js', 'src/data/cache/index.ts'],
]) {
  const input = await readFile(join(project, filename), 'utf8');
  const javascript = ts.transpileModule(input, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  responses.set(route, Buffer.from(javascript));
  dataTypes[route] = 'text/javascript; charset=utf-8';
}

function makePlan(strategy) {
  const plan = { objects: {}, sequence, windows: questions.map(({ cutoff }) => ({ cutoff })) };
  const objects = [];
  function publish(frame, payload) {
    const path = `/data/${strategy}/${frame}/${objects.length}.json.gz`;
    const raw = Buffer.from(JSON.stringify(payload));
    const gzip = gzipSync(raw, { level: 6 });
    plan.objects[path] = { bytes: gzip.byteLength, sha256: hash(gzip), rawSha256: hash(raw) };
    responses.set(path, gzip);
    objects.push(path);
    return path;
  }
  for (const frame of frames) {
    const key = frame.toLowerCase();
    const selected = questions.map((window) => window[key]);
    if (strategy === 'question' || strategy === 'pack4') {
      const groups = partition(selected, strategy === 'question' ? 1 : 4);
      groups.forEach((ranges, group) => {
        const bundles = ranges.map(([start, end]) => series[frame].rows.slice(start, end));
        const path = publish(frame, strategy === 'question' ? bundles[0] : bundles);
        ranges.forEach(([start, end], index) => {
          plan.windows[group * (strategy === 'question' ? 1 : 4) + index][key] = [
            { path, from: 0, to: end - start, ...(strategy === 'pack4' ? { bundle: index } : {}) },
          ];
        });
      });
    } else {
      const partitions =
        strategy === 'period' ? series[frame].periods : partition(series[frame].rows, Number(strategy));
      let offset = 0;
      const published = partitions.map((rows) => {
        const from = offset;
        offset += rows.length;
        return { path: publish(frame, rows), from, to: offset };
      });
      selected.forEach(([start, end], index) => {
        plan.windows[index][key] = published
          .filter((item) => item.from < end && item.to > start)
          .map((item) => ({
            path: item.path,
            from: Math.max(0, start - item.from),
            to: Math.min(item.to, end) - item.from,
          }));
      });
    }
  }
  const index = Buffer.from(JSON.stringify(plan));
  responses.set(`/data/${strategy}/index.json`, index);
  return {
    objects: objects.length,
    indexBytes: index.byteLength,
    publishedBytes: objects.reduce((sum, path) => sum + plan.objects[path].bytes, 0),
  };
}

function weights(strategy) {
  const partitions =
    strategy === 'period' ? series.M1.periods : partition(series.M1.rows, Number(strategy));
  const counts = [];
  let offset = 0;
  let anchor = 0;
  for (const part of partitions) {
    offset += part.length;
    let count = 0;
    while (anchor < eligible.length && eligible[anchor].m1[0] + history + warmup - 1 < offset) {
      count += 1;
      anchor += 1;
    }
    counts.push(count);
  }
  if (anchor !== eligible.length)
    throw new Error('Chunk candidate weights did not cover every eligible anchor.');
  const available = counts.filter((count) => count > 0);
  return {
    total: counts.length,
    eligibleChunks: available.length,
    minimum: Math.min(...available),
    maximum: Math.max(...available),
    equalFileMaxDeviationPercentagePoints:
      100 * Math.max(...available.map((count) => Math.abs(count / eligible.length - 1 / available.length))),
  };
}

const packages = Object.fromEntries(strategies.map((strategy) => [strategy, makePlan(strategy)]));
const server = createServer((request, response) => {
  const resource = responses.get(request.url);
  if (!resource) {
    response.writeHead(404).end();
    return;
  }
  const type =
    dataTypes[request.url] ?? (request.url.endsWith('.json') ? 'application/json' : 'application/gzip');
  response
    .writeHead(200, {
      'Content-Type': type,
      'Content-Length': resource.length,
      'Cache-Control': 'no-store',
    })
    .end(resource);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
let browser;

const byStrategy = Object.fromEntries(strategies.map((key) => [key, []]));
const median = (values) => {
  const sorted = values.slice().sort((a, b) => a - b);
  return (sorted[Math.floor(sorted.length / 2)] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2;
};

try {
  browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--enable-precise-memory-info'],
  });
  for (let round = 0; round < repeats; round += 1) {
    const rotated = strategies
      .slice(round % strategies.length)
      .concat(strategies.slice(0, round % strategies.length));
    for (const strategy of rotated) {
      const context = await browser.newContext();
      try {
        const page = await context.newPage();
        await page.goto(`http://127.0.0.1:${address.port}/`);
        const measured = await page.evaluate(
          async ({ strategy, history, warmup, horizon }) => {
            const { unpack, decodeWire } = await import('/codec.js');
            const { ObjectCache } = await import('/cache.js');
            let cache = new ObjectCache();
            const began = performance.now();
            const initialHeap = performance.memory?.usedJSHeapSize ?? null;
            let peakHeap = initialHeap;
            const sampleHeap = () => {
              if (peakHeap !== null) peakHeap = Math.max(peakHeap, performance.memory.usedJSHeapSize);
            };
            let compressedBytes = 0;
            let requests = 0;
            let frameBytes = 0;
            let frameRequests = 0;
            let objectReads = 0;
            let hits = 0;
            const decodeSamples = [];
            const transferSamples = [];
            const loadSamples = [];
            const indexBytes = await (await fetch(`/data/${strategy}/index.json`)).arrayBuffer();
            const plan = JSON.parse(new TextDecoder().decode(indexBytes));
            const indexMs = performance.now() - began;

            async function selectWindow(window, key) {
              const bars = [];
              let decodeMs = 0;
              for (const piece of window[key]) {
                const meta = plan.objects[piece.path];
                let payload = await cache.get(piece.path);
                objectReads += 1;
                if (payload) {
                  hits += 1;
                } else {
                  if (key === 'm1') requests += 1;
                  else frameRequests += 1;
                  const transferStarted = performance.now();
                  const response = await fetch(piece.path);
                  if (!response.ok) throw new Error('Benchmark object missing.');
                  payload = await response.arrayBuffer();
                  if (key === 'm1') {
                    compressedBytes += payload.byteLength;
                    transferSamples.push(performance.now() - transferStarted);
                  } else frameBytes += payload.byteLength;
                  await cache.set(piece.path, payload);
                }
                const decodeStarted = performance.now();
                const wire = await unpack(payload, meta.sha256, meta.rawSha256);
                const rows = decodeWire(piece.bundle === undefined ? wire : wire[piece.bundle]);
                decodeMs += performance.now() - decodeStarted;
                bars.push(...rows.slice(piece.from, piece.to));
                sampleHeap();
              }
              return { bars, decodeMs };
            }

            let firstObjectRequests = 0;
            let firstCompressedBytes = 0;
            for (const id of plan.sequence) {
              const before = performance.now();
              const window = plan.windows[id];
              const { bars, decodeMs } = await selectWindow(window, 'm1');
              if (
                bars.length !== history + warmup + horizon ||
                bars[history + warmup - 1].end * 1000 !== window.cutoff
              ) {
                throw new Error('Question window differs across delivery strategies.');
              }
              loadSamples.push(performance.now() - before);
              decodeSamples.push(decodeMs);
              if (loadSamples.length === 1) {
                firstObjectRequests = requests;
                firstCompressedBytes = compressedBytes;
              }
            }
            const firstReadyMs = indexMs + loadSamples[0];
            const cacheHitRate = hits / objectReads;
            const first = plan.windows[plan.sequence[0]];
            // New cache instance has no hot memory. IndexedDB remains within this browser context.
            cache = new ObjectCache();
            const hotBefore = hits;
            const reloadStart = performance.now();
            await selectWindow(first, 'm1');
            const persistentMs = performance.now() - reloadStart;
            const persistentHits = hits - hotBefore;
            const frameStart = performance.now();
            const higher = await selectWindow(first, 'h1');
            const frameSwitchMs = performance.now() - frameStart;
            if (
              higher.bars.length !== history ||
              higher.bars.some((bar) => bar.end * 1000 > first.cutoff)
            ) {
              throw new Error('H1 frame switch contains unclosed or missing history.');
            }
            sampleHeap();
            return {
              indexMs,
              firstReadyMs,
              firstObjectRequests,
              firstCompressedBytes,
              requests,
              compressedBytes,
              cacheHitRate,
              persistentMs,
              persistentHits,
              persistentObjects: first.m1.length,
              frameSwitchMs,
              frameSwitchDecodeMs: higher.decodeMs,
              frameBytes,
              frameRequests,
              peakHeapDelta: peakHeap === null ? null : peakHeap - initialHeap,
              loadSamples,
              decodeSamples,
              transferSamples,
            };
          },
          { strategy, history, warmup, horizon },
        );
        byStrategy[strategy].push(measured);
      } finally {
        await context.close();
      }
    }
  }
  const output = {
    chrome: browser.version(),
    symbol,
    strategyRepetitions: repeats,
    questionsPerSession: sequence.length,
    sourceRows: Object.fromEntries(frames.map((frame) => [frame, series[frame].rows.length])),
    eligibleAnchors: eligible.length,
    sampledAnchors: questions.length,
    distribution: {
      method: 'same uniform sample without replacement replayed for all transports',
      chunkWeights: Object.fromEntries(
        strategies.slice(2).map((strategy) => [strategy, weights(strategy)]),
      ),
    },
    strategies: Object.fromEntries(
      strategies.map((strategy) => {
        const sessions = byStrategy[strategy];
        const metric = (name) => median(sessions.map((session) => session[name]));
        return [
          strategy,
          {
            ...packages[strategy],
            indexMs: metric('indexMs'),
            firstReadyMs: metric('firstReadyMs'),
            firstObjectRequests: metric('firstObjectRequests'),
            firstCompressedBytes: metric('firstCompressedBytes'),
            sessionObjectRequests: metric('requests'),
            sessionCompressedBytes: metric('compressedBytes'),
            objectCacheHitRate: metric('cacheHitRate'),
            questionMs: median(sessions.flatMap((session) => session.loadSamples)),
            decodeMs: median(sessions.flatMap((session) => session.decodeSamples)),
            coldObjectFetchMs: median(sessions.flatMap((session) => session.transferSamples)),
            persistentMs: metric('persistentMs'),
            persistentHits: metric('persistentHits'),
            persistentObjects: metric('persistentObjects'),
            frameSwitchMs: metric('frameSwitchMs'),
            frameSwitchDecodeMs: metric('frameSwitchDecodeMs'),
            frameSwitchBytes: metric('frameBytes'),
            frameSwitchRequests: metric('frameRequests'),
            peakHeapDelta: sessions[0].peakHeapDelta === null ? null : metric('peakHeapDelta'),
          },
        ];
      }),
    ),
  };
  await writeFile(resultPath, JSON.stringify(output, null, 2) + '\n', 'utf8');
  process.stdout.write(JSON.stringify(output, null, 2) + '\n');
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
