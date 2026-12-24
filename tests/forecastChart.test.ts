import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildForecastChartGeometry,
  computeNiceYAxis,
  computeXAxisTicks,
} from '../src/forecastChart.ts'
import type { ForecastPoint } from '../src/forecastChart.ts'

test('computeNiceYAxis produces clean EUR intervals matching 0..60.000 for 48.250', () => {
  const axis = computeNiceYAxis(48_250)
  assert.equal(axis.step, 20_000)
  assert.equal(axis.max, 60_000)
  assert.deepEqual(axis.values, [0, 20_000, 40_000, 60_000])
  assert.equal(axis.labels.length, 4)
  assert.ok(axis.labels[0].includes('0') && axis.labels[0].includes('€'))
  assert.ok(axis.labels[3].includes('60.000') && axis.labels[3].includes('€'))
})

test('computeNiceYAxis handles zero, negative, and large million-EUR values safely', () => {
  const zeroAxis = computeNiceYAxis(0)
  assert.equal(zeroAxis.max, 1000)
  assert.equal(zeroAxis.values[0], 0)
  assert.equal(zeroAxis.values.at(-1), 1000)

  const largeAxis = computeNiceYAxis(1_350_000)
  assert.ok(largeAxis.max >= 1_350_000)
  assert.ok(largeAxis.values.length >= 3 && largeAxis.values.length <= 6)
  assert.ok(largeAxis.labels.every((label) => label.includes('€')))
})

test('computeXAxisTicks formats multi-year paths as YYYY and same-year paths as MM/YYYY', () => {
  const multiYear: ForecastPoint[] = Array.from({ length: 61 }, (_, i) => {
    const year = 2026 + Math.floor(i / 12)
    const month = String((i % 12) + 1).padStart(2, '0')
    return {
      date: `${year}-${month}-28`,
      total_eur: 10_000 + i * 500,
      capital_without_returns_eur: 10_000 + i * 400,
    }
  })

  const ticks = computeXAxisTicks(multiYear, 80, 776)
  assert.equal(ticks.length, 6)
  assert.deepEqual(
    ticks.map((t) => t.label),
    ['2026', '2027', '2028', '2029', '2030', '2031'],
  )
  assert.equal(ticks[0].x, 80)
  assert.equal(ticks.at(-1)?.x, 776)

  const sameYear: ForecastPoint[] = [
    { date: '2026-01-31', total_eur: 1000, capital_without_returns_eur: 1000 },
    { date: '2026-04-30', total_eur: 1200, capital_without_returns_eur: 1150 },
    { date: '2026-07-31', total_eur: 1400, capital_without_returns_eur: 1300 },
  ]
  const sameYearTicks = computeXAxisTicks(sameYear, 80, 776)
  assert.deepEqual(
    sameYearTicks.map((t) => t.label),
    ['01/2026', '04/2026', '07/2026'],
  )
})

test('buildForecastChartGeometry keeps all coordinates inside viewBox and handles single-point paths', () => {
  const singlePoint: ForecastPoint[] = [
    { date: '2026-12-31', total_eur: 12_500, capital_without_returns_eur: 12_000 },
  ]
  const single = buildForecastChartGeometry(singlePoint)
  assert.equal(single.xTicks.length, 1)
  assert.equal(single.xTicks[0].label, '2026')
  assert.ok(single.totalEnd !== null)
  assert.ok(single.capitalEnd !== null)
  assert.ok(single.totalEnd.x >= single.plotLeft && single.totalEnd.x <= single.plotRight)
  assert.ok(single.totalEnd.y >= single.plotTop && single.totalEnd.y <= single.plotBottom)

  const fiveYear: ForecastPoint[] = [
    { date: '2026-12-31', total_eur: 7_200, capital_without_returns_eur: 7_200 },
    { date: '2027-12-31', total_eur: 15_100, capital_without_returns_eur: 13_680 },
    { date: '2028-12-31', total_eur: 23_400, capital_without_returns_eur: 20_160 },
    { date: '2029-12-31', total_eur: 31_700, capital_without_returns_eur: 26_640 },
    { date: '2030-12-31', total_eur: 40_000, capital_without_returns_eur: 33_120 },
    { date: '2031-12-31', total_eur: 48_250, capital_without_returns_eur: 39_600 },
  ]
  const geometry = buildForecastChartGeometry(fiveYear)
  assert.equal(geometry.width, 800)
  assert.equal(geometry.height, 280)
  assert.equal(geometry.yTicks.length, 4)
  assert.equal(geometry.yTicks[0].value, 60_000)
  assert.equal(geometry.yTicks[3].value, 0)
  assert.equal(geometry.xTicks.length, 6)
  assert.ok(geometry.totalPoints.split(' ').length === 6)
  assert.ok(geometry.capitalPoints.split(' ').length === 6)
  assert.ok(geometry.totalEnd && geometry.capitalEnd)
  assert.ok(geometry.totalEnd.y < geometry.capitalEnd.y)
})
