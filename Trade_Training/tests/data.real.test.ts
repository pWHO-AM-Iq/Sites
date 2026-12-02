import { describe, expect, it } from 'vitest'
import { LocalProvider, StaticProvider } from '../src/data/providers'
import { aggregatePrefix, bucket } from '../src/data/providers/time'
import { FRAMES } from '../src/data/schema'
import { initPosition, orderQuotePrecision, validatePosition } from '../src/engines/position'

const enabled = process.env.TRADE_REAL_DATA === '1'
const api = process.env.TRADE_TEST_API ?? 'http://127.0.0.1:8765/api'
const local = new LocalProvider(api)
const objects = new StaticProvider(process.env.TRADE_TEST_STATIC ?? 'http://127.0.0.1:8766/index.json')
const start = Date.UTC(2024, 1, 5) / 1000
const end = start + 6 * 86400
const request = {symbol: 'EURUSD', base: 'M5' as const, history: 200, warmup: 200, horizon: 10, start, end}

describe.skipIf(!enabled)('real data and static objects (local services)', () => {
  it('reads operator access over HTTP and applies it to real position samples', async () => {
    const plain = await fetch(api + '/access')
    expect(plain.ok).toBe(true)
    const access = await plain.json()
    const otherPlan = access.subscription === 'free' ? 'paid' : 'free'
    const forged = await fetch(api + '/access?plan=' + otherPlan, {headers: {'X-Subscription': otherPlan}})
    expect(await forged.json()).toEqual(access)
    const req = {...request, purpose: 'position' as const, horizon: access.position.freeBars}
    expect((await local.random(req)).future).toHaveLength(access.position.freeBars)
    const notAllowed = access.subscription === 'free' ? req.horizon + 1 : access.position.paidMaxBars + 1
    await expect(local.eligible({...req, horizon: notAllowed}))
      .rejects.toMatchObject({code: 'position_horizon_not_allowed'})
    const spoofed = {...req, subscription: otherPlan}
    await expect(local.random(spoofed)).rejects.toMatchObject({code: 'operator_controls_forbidden'})
  }, 30000)

  it('reads the published master and all sixteen frames across all sixty-six real symbols', async () => {
    const symbols = await local.instruments()
    expect(symbols).toHaveLength(66)
    expect(new Set(symbols.map(s => s.symbol)).size).toBe(66)
    expect(symbols.every(s => FRAMES.every(f => (s.frames[f]?.rows ?? 0) > 0))).toBe(true)
  }, 30000)

  it('quotes initial orders near visible FX, metal, index and oil prices at observed precision', async () => {
    const master = await local.instruments()
    for (const symbol of ['EURUSD', 'USDJPY', 'GBPJPY', 'XAUUSD', 'JPXJPY', 'NSXUSD', 'SPXUSD', 'WTIUSD']) {
      const q = await local.random({ symbol, base: 'M5', history: 25, warmup: 0, horizon: 100, purpose: 'position' })
      const places = orderQuotePrecision(q, master.find(i => i.symbol === symbol)?.precision)
      const unit = 10 ** -places
      const visible = [...q.past.filter(b => b.end <= q.at && b.t !== q.anchor.t && !b.partial), q.anchor].slice(-20)
      const ranges = visible.map(b => b.h - b.l).sort((a, b) => a - b)
      const median = (ranges[Math.floor((ranges.length - 1) / 2)] + ranges[Math.floor(ranges.length / 2)]) / 2
      for (const side of ['LONG', 'SHORT'] as const) {
        const plan = initPosition(q, side, 'limit', places)
        expect(validatePosition(plan, q.anchor.c), symbol).toBeNull()
        expect(Math.abs(plan.entry - q.anchor.c), symbol).toBeLessThanOrEqual(median / 2 + unit * 1.001)
        for (const value of [plan.entry, plan.tp, plan.sl]) expect(Number(value.toFixed(places)), symbol).toBe(value)
      }
    }
  }, 30000)

  it.each(['USDJPY', 'XAUUSD', 'JPXJPY', 'EURUSD'])('reads real %s history, warm-up, future and intra-frame minutes', async symbol => {
    const q = await local.random({...request, symbol})
    expect(q.source).toBe('histdata')
    expect(q.at).toBeGreaterThanOrEqual(start)
    expect(q.at).toBeLessThan(end)
    expect(q.at).toBe(q.anchor.end)
    expect(q.past).toHaveLength(400)
    expect(q.future).toHaveLength(10)
    expect(q.past.every(bar => bar.end <= q.at)).toBe(true)
    expect(q.future.every(bar => bar.t >= q.at)).toBe(true)
    const future = await local.minutes(q, q.future.at(-1)!.end)
    expect(future.length).toBeGreaterThan(0)
    expect(future.every(bar => bar.t >= q.at && bar.end <= q.future.at(-1)!.end)).toBe(true)
    const q2 = await local.random({...request, symbol, exclude: [q.id]})
    expect(q2.id).not.toBe(q.id)
  }, 30000)

  it('rebuilds the same safe H1 prefix from M1 in the API and checksum-verified static snapshot', async () => {
    const at = Date.UTC(2024, 1, 7, 15, 35) / 1000
    const past = {...request, start: at, end: at + 1}
    const [apiQ, staticQ] = await Promise.all([local.random(past), objects.random(past)])
    expect(apiQ.at).toBe(at)
    expect(staticQ.at).toBe(at)
    expect(staticQ.version).not.toBe(apiQ.version)
    expect(staticQ.anchor).toMatchObject({t: apiQ.anchor.t, end: apiQ.anchor.end, c: apiQ.anchor.c})
    for (const [provider, q] of [[local, apiQ], [objects, staticQ]] as const) {
      expect(await provider.frames(q.symbol)).toEqual(FRAMES)
      expect((await provider.periods(q.symbol, q.base)).some(period => period.start <= at && period.end > at)).toBe(true)
      const quality = await provider.quality(q.symbol, q.base, q.version)
      expect(quality.excludedFlags).not.toContain('negative_price')
      const extended = await provider.future(q, q.base, at, q.future.length + 5)
      expect(extended.slice(0, q.future.length)).toEqual(q.future)
      expect(extended).toHaveLength(q.future.length + 5)
      expect(extended.every(bar => bar.t >= at && !bar.partial)).toBe(true)
      expect((await provider.past(q, 'H1', at, 20)).every(bar => bar.end <= at && !bar.partial)).toBe(true)
      const minute = await provider.view(q, 'M1', at, 60)
      const [open] = bucket(at, 'H1')
      const expected = aggregatePrefix(minute, open, at)!
      const view = await provider.asOf(q, 'H1', at, 20)
      expect(view.at(-1)).toMatchObject({
        t: expected.t, end: expected.end, o: expected.o, h: expected.h, l: expected.l, c: expected.c, partial: true,
      })
      expect(view.every(bar => bar.end <= at)).toBe(true)
      await expect(provider.view({...q, version: 'stale-snapshot'}, 'H1', at, 2))
        .rejects.toMatchObject({code: 'version_changed'})
    }
  }, 30000)

  it('explicitly rejects undersized and missing date windows instead of using another date', async () => {
    await expect(local.random({...request, start: 1, end: 60}))
      .rejects.toMatchObject({code: 'no_eligible_window'})
    await expect(objects.random({...request, start: 1, end: 60}))
      .rejects.toMatchObject({code: 'no_eligible_window'})
  }, 30000)

  it('preflights a valid anchor and a major missing interval inside the real catalog envelope', async () => {
    const at = Date.UTC(2024, 1, 7, 15, 35) / 1000
    const req = {...request, start: at, end: at + 1}
    const q = await local.random(req)
    await expect(local.eligible(req)).resolves.toBe(true)
    await expect(local.eligible({...req, exclude: [q.id]})).resolves.toBe(false)
    await expect(objects.eligible(req)).resolves.toBe(true)
    const quality = await local.quality(q.symbol, q.base, q.version)
    const gap = quality.majorGaps.find(([left, right]) => left > quality.first && right < quality.last)!
    expect(gap).toBeDefined()
    const middle = Math.floor((gap[0] + gap[1]) / 2)
    await expect(local.eligible({...request, start: middle, end: middle + 86400})).resolves.toBe(false)
  }, 30000)
})
