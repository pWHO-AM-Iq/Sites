import { expect, test, type Page } from '@playwright/test'
import type { Bar, Frame, SampleRequest } from '../../src/data/schema'
import { FixtureProvider } from '../../src/data/providers/fixture'
import { finishReplay, freezeReplayClock } from './replay-clock'

const workbench = (page: Page) => page.getByTestId('workbench')
const chart = (page: Page) => page.getByTestId('training-chart')

async function decision(page: Page) {
  await expect(workbench(page)).toHaveAttribute('data-phase', 'decision', { timeout: 20_000 })
  await expect(page.getByTestId('chart-ohlc')).toBeVisible()
}

async function changeFrame(page: Page, frame: Frame) {
  const button = page.getByTestId('display-' + frame)
  if (await button.isVisible()) await button.click()
  else await page.getByTestId('display-more').selectOption(frame)
  await expect(workbench(page)).toHaveAttribute('data-frame', frame)
  await expect(page.getByTestId('chart-ohlc')).toBeVisible()
}

async function approveQuestionChange(page: Page) {
  const confirmation = page.getByTestId('confirm-change')
  if (await confirmation.isVisible()) await confirmation.click()
}

async function canvasMetric(page: Page, name: string) {
  const canvas = page.getByTestId('chart-canvas')
  await expect(canvas).toHaveAttribute('data-' + name, /^-?\d+\.\d+$/)
  return Number(await canvas.getAttribute('data-' + name))
}

test('direction replay preserves the question and hides dates across chart frames', async ({ page }) => {
  await page.goto('/?provider=fixture')
  await decision(page)
  const initial = (await workbench(page).getAttribute('data-question'))!
  const cutoff = (await workbench(page).getAttribute('data-cutoff'))!
  await expect(workbench(page)).toHaveAttribute('data-base', 'M5')
  for (const frame of ['M1', 'H4', 'D1', 'M5'] as const) {
    await changeFrame(page, frame)
    await expect(workbench(page)).toHaveAttribute('data-question', initial)
    await expect(workbench(page)).toHaveAttribute('data-cutoff', cutoff)
    await expect(workbench(page)).toHaveAttribute('data-base', 'M5')
    await expect(chart(page)).toHaveAttribute('data-dates-hidden', 'true')
    await expect(page.getByTestId('chart-date')).toHaveCount(0)
  }
  await page.getByTestId('answer-LONG').click()
  await finishReplay(page)
  await expect(page.getByTestId('chart-date')).toBeVisible()
  await expect(workbench(page)).toHaveAttribute('data-question', initial)
  await expect(workbench(page)).not.toHaveAttribute('data-cutoff', cutoff)
  const short = page.getByTestId('answer-SHORT')
  await expect.poll(async () => (await short.count()) > 0 && await short.isEnabled()).toBe(false)
  await page.getByTestId('next-question').click()
  await decision(page)
  await expect(workbench(page)).not.toHaveAttribute('data-question', initial)
  await expect(page.getByTestId('chart-date')).toHaveCount(0)
  const next = (await workbench(page).getAttribute('data-question'))!
  await page.getByTestId('base-frame').selectOption('M15')
  await page.getByTestId('cancel-change').click()
  await expect(workbench(page)).toHaveAttribute('data-question', next)
  await page.getByTestId('base-frame').selectOption('M15')
  await approveQuestionChange(page)
  await decision(page)
  await expect(workbench(page)).toHaveAttribute('data-base', 'M15')
  await expect(workbench(page)).not.toHaveAttribute('data-question', next)
})

test('position keeps the order and exits fixed until automatic settlement', async ({ page }) => {
  await page.goto('/?provider=fixture')
  await decision(page)
  await page.getByTestId('mode-position').click()
  await approveQuestionChange(page)
  await decision(page)
  await expect(chart(page)).toHaveAttribute('data-position', 'editable')
  const tp = page.getByTestId('input-tp'), sl = page.getByTestId('input-sl')
  const initial = await tp.inputValue()
  const canvas = await page.getByTestId('chart-canvas').boundingBox()
  const handleX = await canvasMetric(page, 'handle-x')
  const handleTpY = await canvasMetric(page, 'handle-tp-y')
  expect(canvas).not.toBeNull()
  await page.mouse.move(canvas!.x + handleX, canvas!.y + handleTpY)
  await page.mouse.down()
  await page.mouse.move(canvas!.x + handleX, canvas!.y + Math.max(18, handleTpY - 15), { steps: 5 })
  await page.mouse.up()
  await expect(tp).not.toHaveValue(initial)
  const original = await tp.inputValue()
  await tp.fill(await sl.inputValue())
  await expect(page.getByTestId('confirm-position')).toBeDisabled()
  await tp.fill(original)
  await expect(page.getByTestId('confirm-position')).toBeEnabled()
  await freezeReplayClock(page)
  await page.getByTestId('confirm-position').click()
  await expect(workbench(page)).toHaveAttribute('data-phase', 'replay')
  await expect(workbench(page)).toHaveAttribute('data-playback', 'normal')
  await expect(page.getByTestId('input-entry')).toHaveCount(0)
  await expect(page.getByTestId('input-replay-tp')).toHaveCount(0)
  await expect(page.getByTestId('input-replay-sl')).toHaveCount(0)
  await expect(page.getByTestId('replay-tp')).toBeVisible()
  await expect(page.getByTestId('replay-sl')).toBeVisible()
  await expect(page.getByTestId('position-horizon')).toContainText('100')
  await expect(chart(page)).toHaveAttribute('data-position', 'locked')
  await page.getByTestId('settings').click()
  const settings = page.getByRole('dialog', { name: '設定' })
  await expect(settings.getByLabel('予測本数')).toHaveCount(0)
  await expect(settings.getByLabel('同じ1分足内でTPとSLに到達した場合')).toBeDisabled()
  await settings.getByRole('button', { name: '閉じる', exact: true }).click()
  await finishReplay(page)
  await expect(chart(page)).toHaveAttribute('data-position', 'locked')
  await page.getByTestId('nav-stats').click()
  const stats = page.getByRole('dialog', { name: '成績' })
  await stats.getByRole('button', { name: 'ポジション', exact: true }).click()
  await expect(stats.getByText('注文数', { exact: true }).locator('..').locator('dd')).toHaveText('1')
})

test('chart responds to wheel zoom, horizontal drag, and chart drawing', async ({ page }) => {
  await page.goto('/?provider=fixture')
  await decision(page)
  const canvas = page.getByTestId('chart-canvas')
  const bounds = (await canvas.boundingBox())!
  const width = await canvasMetric(page, 'plot-width')
  const height = await canvasMetric(page, 'plot-height')
  const center = { x: bounds.x + width * 0.5, y: bounds.y + height * 0.55 }
  const initial = await canvasMetric(page, 'logical-from')
  await page.mouse.move(center.x, center.y)
  await page.mouse.wheel(0, -360)
  await expect.poll(() => canvasMetric(page, 'logical-from')).not.toBe(initial)
  const zoomed = await canvasMetric(page, 'logical-from')
  await page.mouse.move(center.x, center.y)
  await page.mouse.down()
  await page.mouse.move(center.x + 125, center.y, { steps: 9 })
  await page.mouse.up()
  await expect.poll(() => canvasMetric(page, 'logical-from')).not.toBe(zoomed)
  await page.getByTestId('tool-horizontal').click()
  await page.mouse.click(center.x, center.y)
  await expect(chart(page)).toHaveAttribute('data-drawing-count', '1')
  await changeFrame(page, 'M1')
  await expect(chart(page)).toHaveAttribute('data-drawing-count', '1')
  await canvas.press('Delete')
  await expect(chart(page)).toHaveAttribute('data-drawing-count', '0')
})

test('settings, symbols, indicators and results survive a page reload', async ({ page }) => {
  await page.goto('/?provider=fixture')
  await decision(page)
  await page.getByTestId('settings').click()
  const settings = page.getByRole('dialog', { name: '設定' })
  await settings.getByLabel('言語').selectOption('en')
  await settings.getByLabel('テーマ').selectOption('light')
  await settings.getByLabel('再生速度').selectOption('4')
  await settings.getByRole('button', { name: '設定を適用' }).click()
  await approveQuestionChange(page)
  await expect(chart(page)).toHaveClass(/training-chart--light/)
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  const previous = await workbench(page).getAttribute('data-question')
  await page.getByTestId('symbol-picker').click()
  const symbols = page.getByRole('dialog', { name: 'Instruments' })
  await symbols.getByLabel('Asset class').selectOption('fx')
  await symbols.getByLabel('Search symbol or name').fill('usdjpy')
  await symbols.getByRole('button', { name: 'Add favorite: USDJPY' }).click()
  await symbols.getByRole('button', { name: 'Favorites' }).click()
  await symbols.getByRole('button', { name: /^USDJPY/ }).click()
  await approveQuestionChange(page)
  await decision(page)
  await expect(workbench(page)).toHaveAttribute('data-question', /^USDJPY:/)
  await expect(workbench(page)).not.toHaveAttribute('data-question', previous!)

  const indicators = page.getByRole('dialog', { name: 'Indicators' })
  await page.getByTestId('indicators').click()
  const countBefore = Number(await chart(page).getAttribute('data-indicator-count'))
  await indicators.getByRole('combobox', { name: 'Indicators', exact: true }).selectOption('SMA')
  await indicators.getByRole('button', { name: 'Add', exact: true }).click()
  const editor = indicators.getByRole('group', { name: 'SMA 20' })
  await editor.getByLabel('Period', { exact: true }).fill('30')
  await editor.getByRole('button', { name: 'Save indicator' }).click()
  await indicators.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(chart(page)).toHaveAttribute('data-indicator-count', String(countBefore + 1))

  await page.getByTestId('answer-STAY').click()
  await finishReplay(page)
  await page.getByTestId('nav-stats').click()
  const stats = page.getByRole('dialog', { name: 'Statistics' })
  const total = stats.getByText('Answers', { exact: true }).locator('..').locator('dd')
  await expect(total).toHaveText('1')
  await expect(stats.getByText('Stayed out', { exact: true }).locator('..').locator('dd')).toHaveText('1')
  const download = page.waitForEvent('download')
  await stats.getByRole('button', { name: 'Export results' }).click()
  const file = await download
  const path = (await file.path())!
  await page.reload()
  await decision(page)
  await expect(chart(page)).toHaveClass(/training-chart--light/)
  await expect(workbench(page)).toHaveAttribute('data-question', /^USDJPY:/)
  await expect(chart(page)).toHaveAttribute('data-indicator-count', String(countBefore + 1))
  await page.getByTestId('nav-stats').click()
  await expect(total).toHaveText('1')
  await stats.getByRole('button', { name: 'Delete results', exact: true }).click()
  await expect(total).toHaveText('1')
  await stats.getByRole('button', { name: 'Delete both modes’ results' }).click()
  await expect(total).toHaveText('0')
  const upload = stats.locator('input[type="file"]')
  await upload.setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{"version":42}') })
  await expect(stats.getByRole('alert')).toHaveText(/could not be imported/)
  await upload.setInputFiles(path)
  await expect(total).toHaveText('1')

  await stats.getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByTestId('indicators').click()
  await indicators.getByRole('group', { name: 'SMA 30' }).getByRole('button', { name: 'Remove', exact: true }).click()
  await indicators.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(chart(page)).toHaveAttribute('data-indicator-count', String(countBefore))
  await page.getByTestId('symbol-picker').click()
  await symbols.getByRole('button', { name: 'Favorites' }).click()
  await expect(symbols.getByRole('button', { name: 'Remove favorite: USDJPY' })).toBeVisible()
  await symbols.getByRole('button', { name: 'Recently used' }).click()
  await expect(symbols.getByRole('button', { name: /^USDJPY/ })).toBeVisible()
})

test('phone layout keeps the chart and decision controls usable by touch', async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  await page.goto('/?provider=fixture')
  await decision(page)
  expect(await page.locator('html').evaluate((root) => root.scrollWidth)).toBeLessThanOrEqual(390)
  expect((await chart(page).boundingBox())!.height).toBeGreaterThan(240)
  await page.getByTestId('answer-STAY').tap()
  await finishReplay(page)
  await page.getByRole('button', { name: '成績を見る' }).tap()
  await expect(page.getByRole('dialog', { name: '成績' })).toBeVisible()
  await page.close()
})

test('browser tabs share result changes without crossing data sources', async ({ page, context }) => {
  const second = await context.newPage()
  await Promise.all([page.goto('/?provider=fixture'), second.goto('/?provider=fixture')])
  await Promise.all([decision(page), decision(second)])
  await Promise.all([page.getByTestId('answer-STAY').click(), second.getByTestId('answer-LONG').click()])
  await Promise.all([finishReplay(page), finishReplay(second)])
  await Promise.all([page.getByTestId('nav-stats').click(), second.getByTestId('nav-stats').click()])
  const dialogs = [page, second].map((tab) => tab.getByRole('dialog', { name: '成績' }))
  const totals = dialogs.map((dialog) => dialog.getByText('回答数', { exact: true }).locator('..').locator('dd'))
  await Promise.all(totals.map((total) => expect(total).toHaveText('2')))
  const download = page.waitForEvent('download')
  await dialogs[0].getByRole('button', { name: '成績をエクスポート' }).click()
  const path = (await (await download).path())!
  await dialogs[0].getByRole('button', { name: '成績を削除', exact: true }).click()
  await dialogs[1].getByRole('button', { name: '閉じる', exact: true }).click()
  await Promise.all([
    dialogs[0].getByRole('button', { name: '両方の成績を削除' }).click(),
    second.getByRole('button', { name: 'テーマを切り替え' }).click(),
  ])
  await second.getByTestId('nav-stats').click()
  await Promise.all(totals.map((total) => expect(total).toHaveText('0')))

  await page.route('**/api/instruments', (route) => route.fulfill({ json: { version: 'test-empty', instruments: [] } }))
  await page.route('**/api/random', (route) => route.fulfill({ status: 422, json: { code: 'no_eligible_window' } }))
  await page.goto('/?provider=local')
  await page.getByTestId('nav-stats').click()
  await expect(dialogs[0].getByText('実相場データの成績', { exact: true })).toBeVisible()
  await expect(totals[0]).toHaveText('0')
  await dialogs[0].locator('input[type="file"]').setInputFiles(path)
  await expect(dialogs[0].getByRole('alert')).toHaveText(/現在のデータソース/)
  await expect(totals[0]).toHaveText('0')
})

test('future-only price spikes do not change pre-answer candles, indicators, scale, or statistics', async ({ browser, baseURL }) => {
  const provider = new FixtureProvider()
  const start = Date.UTC(2020, 0, 2, 14) / 1000
  const input: SampleRequest = { symbol: 'XAUUSD', base: 'M5', history: 200, warmup: 100, horizon: 10, start, end: start + 301 }
  const question = await provider.random(input)
  const instruments = await provider.instruments()
  const displaced = (bar: Bar) => ({ ...bar, o: bar.o * 100000, h: bar.h * 100000, l: bar.l * 100000, c: bar.c * 100000 })

  async function capture(altered: boolean) {
    const context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 })
    const page = await context.newPage()
    try {
      await page.route('**/api/**', async (route) => {
        const url = new URL(route.request().url())
        switch (url.pathname) {
          case '/api/instruments':
            await route.fulfill({ json: { version: question.version, instruments } })
            return
          case '/api/random':
            expect(route.request().postDataJSON()).toMatchObject({ symbol: input.symbol, base: input.base })
            await route.fulfill({ json: altered ? { ...question, future: question.future.map(displaced) } : question })
            return
          case '/api/view': {
            const frame = url.searchParams.get('frame') as Frame
            const at = Number(url.searchParams.get('at'))
            const history = Number(url.searchParams.get('history'))
            const bars = await provider.view(question, frame, at, history)
            await route.fulfill({ json: bars })
            return
          }
          default:
            await route.abort()
        }
      })
      await page.goto('/?provider=local')
      await decision(page)
      await expect(workbench(page)).toHaveAttribute('data-question', question.id)
      const captures = []
      for (const frame of ['M5', 'H4', 'M1'] as const) {
        await changeFrame(page, frame)
        await expect(workbench(page)).toHaveAttribute('data-cutoff', String(question.at))
        const ohlc = await page.getByTestId('chart-ohlc').innerText()
        const legend = await page.getByTestId('chart-indicators').innerText()
        const priceRange = [await canvasMetric(page, 'price-min'), await canvasMetric(page, 'price-max')]
        const pixels = await chart(page).screenshot({ animations: 'disabled' })
        captures.push({ ohlc, legend, priceRange, pixels })
      }
      await page.getByTestId('nav-stats').click()
      const statsDialog = page.getByRole('dialog', { name: '成績' })
      const stats = await statsDialog.locator('.tt-metrics').innerText()
      await statsDialog.getByRole('button', { name: '閉じる', exact: true }).click()
      await changeFrame(page, 'M5')
      await page.getByTestId('answer-LONG').click()
      await finishReplay(page)
      const revealedClose = await page.getByTestId('ohlc-c').innerText()
      return { captures, stats, revealedClose }
    } finally {
      await context.close()
    }
  }
  const baseline = await capture(false)
  const futureSpike = await capture(true)
  expect(futureSpike.stats).toBe(baseline.stats)
  expect(futureSpike.revealedClose).not.toBe(baseline.revealedClose)
  for (const [index, snapshot] of baseline.captures.entries()) {
    expect(futureSpike.captures[index].ohlc).toBe(snapshot.ohlc)
    expect(futureSpike.captures[index].legend).toBe(snapshot.legend)
    expect(futureSpike.captures[index].priceRange).toEqual(snapshot.priceRange)
    expect(futureSpike.captures[index].pixels.equals(snapshot.pixels)).toBe(true)
  }
})
