import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { DEFAULT_PAGE_SIZE, nextVisibleCount, paginateItems } from '../src/pagination.ts'
import type { Ledger, Movement } from '../src/ledgerVault.ts'
import type { Report } from '../src/portfolioReport.ts'
import type { RevolutSnapshot } from '../src/RevolutInvestments.ts'

const FIXTURE_SIZE = 10_000

function buildMovements(count: number): Movement[] {
  const rows: Movement[] = []
  for (let i = 0; i < count; i++) {
    const day = String((i % 28) + 1).padStart(2, '0')
    const month = String((Math.floor(i / 28) % 12) + 1).padStart(2, '0')
    const year = 2020 + (Math.floor(i / 336) % 6)
    const isExpense = i % 2 === 0
    rows.push({
      id: `mov-${i}`,
      account: 'acc-1',
      date: `${year}-${month}-${day}`,
      label: `Movimento storico #${i}`,
      cents: isExpense ? -1250 : 2500,
      kind: isExpense ? 'expense' : 'income',
    })
  }
  return rows
}

function buildReport(count: number): Report {
  const movements = Array.from({ length: count }, (_, i) => ({
    date: `2025-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')}`,
    description: `Acquisto ETF Directa #${i}`,
    amount: 100 + (i % 50),
  }))
  return {
    config: {
      accounts: {
        directa: { initial_eur: 25_000, as_of: '2026-01-15', monthly_eur: 300 },
        revolut: { initial_eur: 5_000, as_of: '2026-01-15', weekly_eur: 50 },
      },
    },
    results: {
      esempio: {
        rates: { directa: 0.05, revolut: 0.04 },
        path: [
          { date: '2026-01-15', total_eur: 30_000, capital_without_returns_eur: 30_000 },
          { date: '2031-01-15', total_eur: 65_000, capital_without_returns_eur: 55_000 },
        ],
        final: { date: '2031-01-15', total_eur: 65_000, capital_without_returns_eur: 55_000 },
      },
      avverso: {
        rates: { directa: 0.01, revolut: 0.01 },
        path: [
          { date: '2026-01-15', total_eur: 30_000, capital_without_returns_eur: 30_000 },
          { date: '2031-01-15', total_eur: 57_000, capital_without_returns_eur: 55_000 },
        ],
        final: { date: '2031-01-15', total_eur: 57_000, capital_without_returns_eur: 55_000 },
      },
    },
    audit: { snapshot_cash_difference_eur: null },
    directa_history: {
      valuations: 120,
      from: '2020-01-01',
      through: '2026-01-15',
      movements,
    },
  }
}

function buildRevolutSnapshot(count: number): RevolutSnapshot {
  const movements = Array.from({ length: count }, (_, i) => ({
    date: `2025-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')}T10:00:00Z`,
    type: 'BUY',
    ticker: 'VWCE',
    amount: '50.00',
    currency: 'EUR',
  }))
  return {
    first_transaction: '2020-01-01',
    last_transaction: '2026-01-15',
    transaction_count: count,
    realized_pnl_lots: 12,
    positions: [{ broker_ticker: 'VWCE', quantity: '100', currency: 'EUR', open: true }],
    cash: { EUR: '250.00' },
    warnings: [],
    movements,
  }
}

function countListItems(html: string): number {
  return (html.match(/<li[\s>]/g) ?? []).length
}

function countTableBodyRows(html: string): number {
  const tbodyMatch = html.match(
    /<table class="csv-table movements-table">[\s\S]*?<tbody>([\s\S]*?)<\/tbody>/,
  )
  if (!tbodyMatch) return 0
  return (tbodyMatch[1].match(/<tr[\s>]/g) ?? []).length
}

test('pagination helpers slice incrementally by 100 and clamp bounds', () => {
  assert.equal(DEFAULT_PAGE_SIZE, 100)
  const items = Array.from({ length: 250 }, (_, i) => i)

  const first = paginateItems(items, DEFAULT_PAGE_SIZE)
  assert.equal(first.items.length, 100)
  assert.equal(first.shown, 100)
  assert.equal(first.total, 250)
  assert.equal(first.hasMore, true)
  assert.equal(first.remaining, 150)

  const secondCount = nextVisibleCount(first.shown, items.length)
  assert.equal(secondCount, 200)
  const second = paginateItems(items, secondCount)
  assert.equal(second.shown, 200)
  assert.equal(second.hasMore, true)

  const thirdCount = nextVisibleCount(second.shown, items.length)
  assert.equal(thirdCount, 250)
  const third = paginateItems(items, thirdCount)
  assert.equal(third.shown, 250)
  assert.equal(third.hasMore, false)
  assert.equal(third.remaining, 0)

  const empty = paginateItems([], DEFAULT_PAGE_SIZE)
  assert.equal(empty.shown, 0)
  assert.equal(empty.hasMore, false)
})

describe('10,000-movement rendering bounds and benchmark', async () => {
  const vite = await createServer({
    root: process.cwd(),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  })

  after(async () => {
    await vite.close()
  })

  const { PrivateLedger } = await vite.ssrLoadModule('/src/PrivateLedger.tsx')
  const { Portfolio } = await vite.ssrLoadModule('/src/Portfolio.tsx')
  const { RevolutInvestments } = await vite.ssrLoadModule('/src/RevolutInvestments.tsx')

  const movements = buildMovements(FIXTURE_SIZE)
  const report = buildReport(FIXTURE_SIZE)
  const revolutSnapshot = buildRevolutSnapshot(FIXTURE_SIZE)

  const ledger: Ledger = {
    accounts: [{ id: 'acc-1', name: 'Conto Principale', provider: 'ING', opening: 100_000 }],
    movements,
    spaces: [],
    portfolio: report,
    revolutInvestments: revolutSnapshot,
  }
  const vault = { ledger, save: async () => {} }

  test('PrivateLedger bounds initial render to 100 rows while preserving full 10,000-row totals', () => {
    const expectedExpenses = movements
      .filter((m) => m.kind === 'expense')
      .reduce((sum, m) => sum - m.cents, 0)
    const formattedExpenses = new Intl.NumberFormat('it-IT', {
      style: 'currency',
      currency: 'EUR',
    }).format(expectedExpenses / 100)

    for (const page of ['Panoramica', 'Spese'] as const) {
      const html = renderToStaticMarkup(
        React.createElement(PrivateLedger, {
          page,
          vault,
          onUnlock: () => {},
          onLock: () => {},
        }),
      )
      const rowCount = countTableBodyRows(html)
      assert.equal(rowCount, 100, `${page} should mount 100 table <tr> rows initially`)
      assert.ok(
        rowCount * 8 <= 800,
        `${page} movement DOM nodes (${rowCount * 8}) must stay <= 800`,
      )
      assert.ok(
        html.includes('Mostrati 100 di 10000 movimenti'),
        `${page} should display consolidated pagination summary`,
      )
      assert.equal(
        (html.match(/Mostrati 100 di 10000 movimenti/g) ?? []).length,
        1,
        `${page} should display movement count once rather than repeating it`,
      )
      assert.ok(html.includes('Mostra altri'), `${page} should display Mostra altri button`)
      assert.ok(
        html.includes(`${FIXTURE_SIZE} movimenti`),
        `${page} should display full 10,000 movement count`,
      )
      assert.ok(
        html.includes(formattedExpenses),
        `${page} should display exact total periodExpenses`,
      )
      assert.ok(
        html.includes('<table class="csv-table movements-table">'),
        `${page} should render structured movements table`,
      )
      assert.ok(
        html.includes('Spesa') && html.includes('Entrata'),
        `${page} should render localized type badges`,
      )
    }
  })

  test('Portfolio and RevolutInvestments mount 0 movement <li> nodes while <details> are collapsed', () => {
    const portfolioHtml = renderToStaticMarkup(
      React.createElement(Portfolio, {
        showForecast: false,
        report,
        save: async () => {},
      }),
    )
    assert.equal(
      countListItems(portfolioHtml),
      0,
      'Portfolio should mount 0 <li> nodes when Directa <details> is collapsed',
    )
    assert.ok(portfolioHtml.includes(`Storico Directa · ${FIXTURE_SIZE} movimenti`))

    const revolutHtml = renderToStaticMarkup(
      React.createElement(RevolutInvestments, {
        snapshot: revolutSnapshot,
        save: async () => {},
      }),
    )
    assert.equal(
      countListItems(revolutHtml),
      0,
      'RevolutInvestments should mount 0 <li> nodes when <details> are collapsed',
    )
    assert.ok(revolutHtml.includes(`${FIXTURE_SIZE} movimenti`))
  })

  test('benchmark verifies >98% DOM node reduction and faster render vs unbounded 10,000-row baseline', () => {
    const money = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' })
    const renderUnboundedBaseline = () =>
      renderToStaticMarkup(
        React.createElement(
          'ul',
          null,
          movements.map((m) =>
            React.createElement(
              'li',
              { key: m.id },
              `${m.date} · ${m.label} · Conto Principale · ${money.format(m.cents / 100)}`,
            ),
          ),
        ),
      )

    // Warm up JIT before timing
    renderUnboundedBaseline()
    renderToStaticMarkup(
      React.createElement(PrivateLedger, {
        page: 'Panoramica',
        vault,
        onUnlock: () => {},
        onLock: () => {},
      }),
    )

    const baselineStart = performance.now()
    const baselineHtml = renderUnboundedBaseline()
    const baselineMs = performance.now() - baselineStart
    const baselineLis = countListItems(baselineHtml)

    const optimizedStart = performance.now()
    const ledgerHtml = renderToStaticMarkup(
      React.createElement(PrivateLedger, {
        page: 'Panoramica',
        vault,
        onUnlock: () => {},
        onLock: () => {},
      }),
    )
    const portfolioHtml = renderToStaticMarkup(
      React.createElement(Portfolio, { showForecast: false, report, save: async () => {} }),
    )
    const revolutHtml = renderToStaticMarkup(
      React.createElement(RevolutInvestments, { snapshot: revolutSnapshot, save: async () => {} }),
    )
    const optimizedMs = performance.now() - optimizedStart

    const optimizedRows =
      countTableBodyRows(ledgerHtml) + countListItems(portfolioHtml) + countListItems(revolutHtml)
    const reductionPct = ((baselineLis - optimizedRows) / baselineLis) * 100

    assert.equal(baselineLis, FIXTURE_SIZE)
    assert.equal(optimizedRows, 100)
    assert.ok(reductionPct >= 98, `Expected >= 98% row reduction, got ${reductionPct.toFixed(2)}%`)
    assert.ok(
      optimizedMs < baselineMs,
      `Expected bounded render (${optimizedMs.toFixed(2)}ms) to be faster than unbounded baseline (${baselineMs.toFixed(2)}ms)`,
    )
  })
})
