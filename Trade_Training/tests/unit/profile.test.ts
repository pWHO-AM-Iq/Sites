import { describe, expect, it, vi } from 'vitest'
import type { Instrument } from '../../src/data/schema'
import { importRecords, exportRecords, type DirectionRecord } from '../../src/engines/statistics'
import { symbolUnavailability } from '../../src/components/dialogs/SymbolDialog'
import { createProfileStore, DEFAULT_SETTINGS, exportProfileResults, importProfileResults, validSettings } from '../../src/stores/profile'

const sample: DirectionRecord = {
  id: 'answer-1', questionId: 'question-1', symbol: 'EURUSD', frame: 'M5', mode: 'direction',
  recordedAt: 1700000000000, answerMs: 1630,
  result: { choice: 'STAY', horizon: 2, outcome: 'stay', actual: 'up', entry: 1, exit: 2,
    delta: 1, changePct: 100, at: 1700000000, end: 1700000600 },
}
const instrument: Instrument = {
  symbol: 'EURUSD', name: 'Euro / US Dollar', assetClass: 'fx', precision: null, pip: null,
  frames: { M5: { start: 1672531200, end: 1704067200, rows: 30000 }, H4: { start: 1672531200, end: 1704067200, rows: 900 } },
}

function sharedStorage() {
  let snapshot: unknown
  let committed = Promise.resolve()
  const update = vi.fn((transform: (previous: unknown) => unknown) => {
    const next = committed.then(() => {
      snapshot = structuredClone(transform(snapshot))
      return snapshot
    })
    committed = next.then(() => undefined, () => undefined)
    return next
  })
  return { read: async () => snapshot, update }
}

describe('profile', () => {
  it.each([undefined, null, ''])('defaults an unset symbol (%s) to XAUUSD without discarding the profile', async (symbol) => {
    const saved = { version: 1, settings: { language: 'en', symbol }, results: [sample], recent: ['EURUSD'] }
    const store = createProfileStore({ read: async () => saved, update: async (change) => change(saved) })
    await store.getState().hydrate()
    expect(store.getState()).toMatchObject({
      settings: { symbol: 'XAUUSD', language: 'en' },
      results: [sample], recent: ['EURUSD'],
    })
  })

  it.each(['EURUSD', 'USDJPY'])('preserves the saved %s selection and the latest history', async (symbol) => {
    const saved = { version: 1, settings: { symbol }, results: [sample], recent: [symbol] }
    const store = createProfileStore({ read: async () => saved, update: async (change) => change(saved) })
    await store.getState().hydrate()
    expect(store.getState()).toMatchObject({ settings: { symbol }, results: [sample], recent: [symbol] })
  })

  it('restores the profile after serialized reads and writes', async () => {
    const storage = sharedStorage()
    const initial = createProfileStore(storage).getState()
    initial.updateSettings({ theme: 'light', language: 'en' })
    initial.toggleFavorite('XAUUSD')
    initial.rememberSymbol('XAUUSD')
    initial.recordResult(sample)
    initial.setIndicators([])
    await initial.hydrate()
    await vi.waitFor(() => expect(storage.update).toHaveBeenCalledTimes(5))

    const restarted = createProfileStore(storage)
    await restarted.getState().hydrate()
    expect(restarted.getState()).toMatchObject({
      hydrated: true, persistenceError: false, settings: { theme: 'light', language: 'en' },
      results: [sample], favorites: ['XAUUSD'], recent: ['XAUUSD'], indicators: [],
    })

    const { importResults, recordResult, clearResults } = restarted.getState()
    importResults(importRecords(exportRecords([{ ...sample, answerMs: 999 }])))
    recordResult(sample)
    expect(restarted.getState().results).toEqual([sample])
    clearResults()
    await vi.waitFor(() => expect(storage.update).toHaveBeenCalledTimes(7))
    const afterDelete = createProfileStore(storage)
    await afterDelete.getState().hydrate()
    expect(afterDelete.getState().results).toEqual([])
    expect(afterDelete.getState().favorites).toEqual(['XAUUSD'])
  })

  it('surfaces a write failure and retries pending changes in order', async () => {
    const storage = sharedStorage()
    storage.update.mockRejectedValueOnce(new Error('quota'))
    const profile = createProfileStore(storage)
    await profile.getState().hydrate()
    profile.getState().rememberSymbol('JPXJPY')
    await vi.waitFor(() => expect(profile.getState().persistenceError).toBe(true))
    profile.getState().toggleFavorite('EURUSD')
    await vi.waitFor(() => expect(profile.getState().persistenceError).toBe(false))
    await vi.waitFor(async () => expect(await storage.read()).toMatchObject({ recent: ['JPXJPY'], favorites: ['EURUSD'] }))
  })

  it('merges records and independent settings from stale tabs and serializes deliberate clear and import', async () => {
    const storage = sharedStorage()
    const first = createProfileStore(storage).getState()
    const second = createProfileStore(storage).getState()
    const newRecord = { ...sample, id: 'answer-2', recordedAt: sample.recordedAt + 1 }
    await Promise.all([first.hydrate(), second.hydrate()])
    first.recordResult(sample)
    second.recordResult(newRecord)
    first.updateSettings({ theme: 'light' })
    second.updateSettings({ language: 'en' })
    await vi.waitFor(async () => expect(await storage.read()).toMatchObject({
      results: [sample, newRecord], settings: { theme: 'light', language: 'en' },
    }))

    second.clearResults()
    first.updateSettings({ hideTime: false })
    await vi.waitFor(async () => expect(await storage.read()).toMatchObject({
      results: [], settings: { theme: 'light', language: 'en', hideTime: false },
    }))
    first.importResults([newRecord])
    second.importResults([sample, { ...newRecord, answerMs: 999 }])
    await vi.waitFor(async () => expect(await storage.read()).toMatchObject({ results: [sample, newRecord] }))
  })

  it('ignores a failed background recording retried after another tab clears results', async () => {
    const storage = sharedStorage()
    const first = createProfileStore(storage)
    const second = createProfileStore(storage)
    await Promise.all([first.getState().hydrate(), second.getState().hydrate()])
    storage.update.mockRejectedValueOnce(new Error('storage'))
    first.getState().recordResult(sample)
    await vi.waitFor(() => expect(first.getState().persistenceError).toBe(true))
    second.getState().clearResults()
    await vi.waitFor(async () => expect(await storage.read()).toMatchObject({ resultsEpoch: 1 }))
    first.getState().updateSettings({ theme: 'light' })
    await vi.waitFor(async () => expect(await storage.read()).toMatchObject({ results: [], settings: { theme: 'light' } }))
  })

  it('rejects malformed result files and out-of-range profile settings', () => {
    expect(() => importRecords('{"version":1,"records":[{"id":"invalid"}]}')).toThrow()
    expect(() => importRecords('{"version":2,"records":[]}')).toThrow()
    expect(validSettings({ ...DEFAULT_SETTINGS, sampleStart: '2024-02-30' })).toBe(false)
    expect(validSettings({ ...DEFAULT_SETTINGS, sampleStart: '2024-02-29', sampleEnd: '2024-02-28' })).toBe(false)
    expect(validSettings({ ...DEFAULT_SETTINGS, sampleStart: '2024-02-29', sampleEnd: '2024-02-29' })).toBe(true)
    expect(validSettings({ ...DEFAULT_SETTINGS, history: 5001 })).toBe(false)
  })

  it('keeps profile recordings and exports separated by market data source', async () => {
    const synthetic = exportProfileResults([sample], 'fixture')
    const historical = exportProfileResults([sample], 'histdata')
    expect(importProfileResults(synthetic, 'fixture')).toEqual([sample])
    expect(importProfileResults(historical, 'histdata')).toEqual([sample])
    expect(() => importProfileResults(synthetic, 'histdata')).toThrow('history-source')
    expect(() => importProfileResults(historical, 'fixture')).toThrow('history-source')
    expect(() => importProfileResults(exportRecords([sample]), 'histdata')).toThrow('history-source')
    const storage = sharedStorage()
    const profile = createProfileStore(storage)
    await profile.getState().hydrate()
    profile.getState().recordResult(sample, 'fixture')
    expect(profile.getState().results).toEqual([])
    expect(storage.update).not.toHaveBeenCalled()
  })

  it('uses catalog coverage to distinguish unavailable frames, dates and candle counts', () => {
    expect(symbolUnavailability(instrument, DEFAULT_SETTINGS)).toBeNull()
    expect(symbolUnavailability(instrument, { ...DEFAULT_SETTINGS, baseFrame: 'MN1' })).toBe('noFrame')
    expect(symbolUnavailability(instrument, { ...DEFAULT_SETTINGS, displayFrame: 'MN1' })).toBe('noDisplay')
    expect(symbolUnavailability(instrument, { ...DEFAULT_SETTINGS, baseFrame: 'H4', history: 900 })).toBe('tooFew')
    expect(symbolUnavailability(instrument, { ...DEFAULT_SETTINGS, sampleStart: '2023-06-20', sampleEnd: '2023-06-20' })).toBeNull()
    expect(symbolUnavailability(instrument, { ...DEFAULT_SETTINGS, sampleStart: '2024-01-01' })).toBe('noOverlap')
  })
})
