import { afterEach, describe, expect, it, vi } from 'vitest'
import { ObjectCache, RequestPool } from '../src/data/cache'
import { decodeWire, sha256, unpack } from '../src/data/codecs/gzip'
import { FixtureProvider, StaticProvider, minutePages } from '../src/data/providers'
import { aggregatePrefix, bucket } from '../src/data/providers/time'
import { FRAMES, type Bar, type SampleRequest } from '../src/data/schema'

afterEach(() => vi.unstubAllGlobals())

const request: SampleRequest = {symbol: 'EURUSD', base: 'M5', history: 50, warmup: 30, horizon: 10}

describe('data providers', () => {
  it('samples deterministic fixture candles with warm-up, date limits and no repeat', async () => {
    const provider = new FixtureProvider()
    const instruments = await provider.instruments()
    expect(instruments).toHaveLength(4)
    expect(Object.keys(instruments[0].frames)).toEqual(FRAMES)
    const start = Date.UTC(2024, 1, 6) / 1000
    const q = await provider.random({...request, symbol: '*', start, end: start + 86400})
    expect(q.at).toBeGreaterThanOrEqual(start)
    expect(q.at).toBeLessThan(start + 86400)
    expect(q.source).toBe('fixture')
    expect(q.past).toHaveLength(80)
    expect(q.future).toHaveLength(10)
    const q2 = await provider.random({...request, symbol: q.symbol, start, end: start + 86400, exclude: [q.id]})
    expect(q2.id).not.toEqual(q.id)
  })

  it('only exposes settled M1 and reconstructs historical upper views from the exact prefix', async () => {
    const p = new FixtureProvider()
    const start = Date.UTC(2024, 1, 8, 5, 45) / 1000
    const q = await p.random({...request, start, end: start + 1})
    await expect(p.eligible({...request, start, end: start + 1})).resolves.toBe(true)
    await expect(p.eligible({...request, start, end: start + 1, exclude: [q.id]})).resolves.toBe(false)
    expect(q.anchor.end).toEqual(start)
    const [bucketStart] = bucket(start, 'H1')
    const view = await p.view(q, 'H1', q.at, 20)
    const partial = view.at(-1)!
    const minute = await p.view(q, 'M1', q.at, 300)
    const expected = aggregatePrefix(minute, bucketStart, q.at)
    expect(partial.partial).toBe(true)
    expect(partial).toEqual(expected)
    for (const frame of FRAMES) {
      expect((await p.view(q, frame, q.at, 5)).every(bar => bar.end <= q.at)).toBe(true)
    }
    const nextMinute: Bar = {...minute.at(-1)!, t: q.at, end: q.at + 60, h: 10000, l: .001}
    expect(aggregatePrefix([...minute, nextMinute], bucketStart, q.at)).toEqual(expected)
  })

  it('uses minute paging lazily and stops immediately when its consumer stops', async () => {
    const p = new FixtureProvider()
    const q = await p.random(request)
    const spy = vi.spyOn(p, 'minutes')
    for await (const page of minutePages(p, q, q.at + 1000000 * 60)) {
      expect(page.bars).toHaveLength(10000)
      expect(page.start).toBe(q.at)
      expect(page.bars.at(-1)?.end).toBe(page.end)
      break
    }
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('extends a fixed question with future settled bars and exposes its availability', async () => {
    const p = new FixtureProvider()
    const start = Date.UTC(2024, 1, 8, 5, 45) / 1000
    const q = await p.random({...request, start, end: start + 1})
    const future = await p.future(q, q.base, q.at, q.future.length + 4)
    expect(future.slice(0, q.future.length)).toEqual(q.future)
    expect(future).toHaveLength(q.future.length + 4)
    expect(future.every(row => row.t >= q.at && !row.partial)).toBe(true)
    expect(await p.frames(q.symbol)).toEqual(FRAMES)
    expect((await p.periods(q.symbol, q.base))[0].rows).toBeGreaterThan(future.length)
    expect((await p.past(q, 'H1', q.at, 3)).every(row => !row.partial)).toBe(true)
    expect((await p.asOf(q, 'H1', q.at, 3)).at(-1)?.partial).toBe(true)
  })

  it('uses browser gzip format and verifies compressed and plain ABI bytes', async () => {
    const wire = [['EURUSD','EURUSD','M1',1_000,61_000,1.01,1.03,.99,1.02,null,'fixture','v1',1,[]]]
    const plain = new TextEncoder().encode(JSON.stringify(wire)).buffer
    const encoded = await new Response(new Blob([plain]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()
    const zippedHash = await sha256(encoded), rawHash = await sha256(plain)
    expect(decodeWire(await unpack(encoded, zippedHash, rawHash))[0]).toMatchObject({t: 1, end: 61, c: 1.02})
    expect(await unpack(plain, zippedHash, rawHash)).toEqual(wire)
    await expect(unpack(encoded, rawHash, rawHash)).rejects.toThrow(/checksum/i)
    await expect(unpack(plain, zippedHash, zippedHash)).rejects.toThrow(/checksum/i)
  })

  it('never reuses a cached chunk across different snapshot versions', async () => {
    const a = [['EURUSD','EURUSD','M1',1_000,61_000,1,3,.5,2,null,'fixture','v1',1,[]]]
    const b = [['EURUSD','EURUSD','M1',1_000,61_000,11,13,10,12,null,'fixture','v2',1,[]]]
    const cache = new ObjectCache(100_000)
    for (const [index, wire] of [a, b].entries()) {
      const plain = new TextEncoder().encode(JSON.stringify(wire)).buffer
      const gzip = await new Response(new Blob([plain]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()
      const version = 'v' + (index + 1)
      const manifest = {
        schema: 1, format: 'json-gzip', source: 'fixture', version, gaps: {},
        instruments: [],
        chunks: [{symbol: 'EURUSD', timeframe: 'M1', rows: 1, start: 1000, end: 61000,
          path: 'objects/000001.json.gz', bytes: gzip.byteLength, sha256: await sha256(gzip), rawSha256: await sha256(plain)}],
      }
      const mockedFetch = vi.fn(async (url: URL) =>
        url.pathname.endsWith('index.json') ? Response.json(manifest) : new Response(gzip))
      vi.stubGlobal('fetch', mockedFetch)
      const provider = new StaticProvider('http://localhost/index.json', cache)
      const q = {id: 'q', symbol: 'EURUSD', base: 'M1', at: 0, anchor: {} as Bar,
        past: [], future: [], version, source: 'fixture'} as const
      expect((await provider.view({...q, past: [], future: []}, 'M1', 61, 1))[0].c).toBe(wire[0][8])
      await provider.view({...q, past: [], future: []}, 'M1', 61, 1)
      expect(mockedFetch).toHaveBeenCalledTimes(2)
    }
  })

  it('accepts a negative-price window and rejects the same selection across a known gap', async () => {
    const wire = Array.from({length: 5}, (_, i) => [
      'WTIUSD', 'WTIUSD', 'M1', i * 60000, (i + 1) * 60000, -37, -36, -38, -37,
      null, 'fixture', 'negative', 1, ['negative_price'],
    ])
    const raw = new TextEncoder().encode(JSON.stringify(wire)).buffer
    const rawSha256 = await sha256(raw)
    const chunk = {symbol: 'WTIUSD', timeframe: 'M1', rows: 5, start: 0, end: 300000,
      path: 'objects/000001.json.gz', bytes: raw.byteLength, sha256: rawSha256, rawSha256}
    let gaps: Record<string, [number, number][]> = {}
    vi.stubGlobal('fetch', async (url: URL) => url.pathname.endsWith('index.json')
      ? Response.json({schema: 1, format: 'json-gzip', source: 'fixture', version: 'negative',
        gaps, instruments: [], chunks: [chunk]})
      : new Response(raw))
    const req = {symbol: 'WTIUSD', base: 'M1' as const, history: 1, warmup: 0, horizon: 1, start: 120, end: 121}
    const provider = new StaticProvider('http://localhost/index.json')
    await expect(provider.eligible(req)).resolves.toBe(true)
    expect((await provider.random(req)).anchor.c).toBe(-37)
    gaps = {WTIUSD: [[120, 180]]}
    const missing = new StaticProvider('http://localhost/index.json')
    await expect(missing.eligible(req)).resolves.toBe(false)
    await expect(missing.random(req)).rejects.toMatchObject({code: 'no_eligible_window'})
  })
})

describe('cache and fetch cancellation', () => {
  it('honors memory budget with LRU fallback without IndexedDB', async () => {
    const cache = new ObjectCache(5)
    await cache.set('first', new ArrayBuffer(2))
    await cache.set('second', new ArrayBuffer(2))
    expect(await cache.get('first')).toBeDefined()
    await cache.set('third', new ArrayBuffer(2))
    expect(await cache.get('second')).toBeUndefined()
    expect(await cache.get('third')).toBeDefined()
    expect(await cache.get('first')).toBeDefined()
  })

  it('shares a fetch, cancels readers independently, and aborts an unneeded flight', async () => {
    const pool = new RequestPool<number>()
    let start: (() => void) | undefined
    const fetch = vi.fn(async (signal: AbortSignal) => new Promise<number>((resolve, reject) => {
      start = () => resolve(123)
      signal.addEventListener('abort', () => reject(signal.reason), {once: true})
    }))
    const first = new AbortController(), second = new AbortController()
    const a = pool.request('v1:chunk', fetch, first.signal)
    const b = pool.request('v1:chunk', fetch, second.signal)
    first.abort()
    await expect(a).rejects.toMatchObject({name: 'AbortError'})
    start?.()
    await expect(b).resolves.toBe(123)
    expect(fetch).toHaveBeenCalledTimes(1)
    const third = new AbortController()
    const c = pool.request('v1:chunk', fetch, third.signal)
    await Promise.resolve()
    third.abort()
    await expect(c).rejects.toMatchObject({name: 'AbortError'})
    expect(fetch.mock.lastCall?.[0].aborted).toBe(true)
  })
})
