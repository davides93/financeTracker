import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  computeHoldingMetrics,
  computeManualAccountSummary,
  newManualAccountId,
  syncManualPortfolioToReport,
  validateManualAccountInput,
  validateManualHoldingInput,
  type ManualPortfolioAccount,
} from '../src/manualPortfolio.ts'
import { parsePortfolioReport } from '../src/portfolioReport.ts'
import { computeCostBasisMetrics } from '../src/revolutPricing.ts'
import { unlockVault } from '../src/ledgerVault.ts'
import { initializeStorage } from '../src/vaultStorage.ts'

test('cost-basis math computes gains, losses, and cash 1:1 parity', () => {
  const gain = computeHoldingMetrics({
    quantity: 10,
    average_cost_eur: 100,
    current_price_eur: 125,
  })
  assert.equal(gain.market_value_eur, 1250)
  assert.equal(gain.cost_basis_eur, 1000)
  assert.equal(gain.unrealized_gain_eur, 250)
  assert.equal(gain.return_pct, 0.25)

  const loss = computeHoldingMetrics({ quantity: 4.5, average_cost_eur: 50, current_price_eur: 40 })
  assert.equal(loss.market_value_eur, 180)
  assert.equal(loss.cost_basis_eur, 225)
  assert.equal(loss.unrealized_gain_eur, -45)
  assert.equal(loss.return_pct, -0.2)

  const account: ManualPortfolioAccount = {
    id: 'fineco-etf',
    name: 'Fineco ETF',
    as_of: '2026-11-06',
    cash_eur: 500,
    pac_frequency: 'monthly',
    pac_amount_eur: 250,
    holdings: [
      {
        id: 'h1',
        symbol: 'VWCE',
        name: 'All-World',
        quantity: 10,
        average_cost_eur: 100,
        current_price_eur: 125,
      },
      {
        id: 'h2',
        symbol: 'AGGH',
        name: 'Bonds',
        quantity: 4.5,
        average_cost_eur: 50,
        current_price_eur: 40,
      },
    ],
  }
  const summary = computeManualAccountSummary(account)
  assert.equal(summary.holdings_value_eur, 1430)
  assert.equal(summary.holdings_cost_eur, 1225)
  assert.equal(summary.initial_eur, 1930)
  assert.equal(summary.cost_basis_eur, 1725)
  assert.equal(summary.unrealized_gain_eur, 205)
  assert.ok(summary.return_pct !== undefined && Math.abs(summary.return_pct - 205 / 1725) < 1e-12)
  assert.equal(summary.monthly_eur, 250)
  assert.equal(summary.weekly_eur, undefined)
})

test('zero-cost-basis edge cases compute unrealized gain without dividing by zero', () => {
  const zeroCost = computeCostBasisMetrics(320, 0)
  assert.equal(zeroCost.unrealized_gain_eur, 320)
  assert.equal(zeroCost.return_pct, undefined)

  const zeroBoth = computeCostBasisMetrics(0, 0)
  assert.equal(zeroBoth.unrealized_gain_eur, 0)
  assert.equal(zeroBoth.return_pct, undefined)

  const giftedHolding = computeHoldingMetrics({
    quantity: 5,
    average_cost_eur: 0,
    current_price_eur: 60,
  })
  assert.equal(giftedHolding.market_value_eur, 300)
  assert.equal(giftedHolding.cost_basis_eur, 0)
  assert.equal(giftedHolding.unrealized_gain_eur, 300)
  assert.equal(giftedHolding.return_pct, undefined)

  const zeroCostAccount: ManualPortfolioAccount = {
    id: 'bonus',
    name: 'Bonus',
    as_of: '2026-11-06',
    cash_eur: 0,
    pac_frequency: 'none',
    pac_amount_eur: 0,
    holdings: [
      {
        id: 'h1',
        symbol: 'GIFT',
        name: '',
        quantity: 5,
        average_cost_eur: 0,
        current_price_eur: 60,
      },
    ],
  }
  const summary = computeManualAccountSummary(zeroCostAccount)
  assert.equal(summary.cost_basis_eur, 0)
  assert.equal(summary.unrealized_gain_eur, 300)
  assert.equal(summary.return_pct, undefined)
})

test('validation rejects negative quantities, negative prices, non-finite numbers, and invalid ISO dates', () => {
  const badAccount = validateManualAccountInput({
    name: '   ',
    as_of: '2026-02-30',
    cash_eur: -10,
    pac_frequency: 'monthly',
    pac_amount_eur: Number.NaN,
  })
  assert.ok(badAccount.name)
  assert.ok(badAccount.as_of)
  assert.ok(badAccount.cash_eur)
  assert.ok(badAccount.pac_amount_eur)

  const infAccount = validateManualAccountInput({
    name: 'Conto',
    as_of: '2026-11-06',
    cash_eur: Number.POSITIVE_INFINITY,
    pac_frequency: 'weekly',
    pac_amount_eur: -5,
  })
  assert.ok(infAccount.cash_eur)
  assert.ok(infAccount.pac_amount_eur)

  const badHolding = validateManualHoldingInput({
    symbol: '',
    quantity: -2,
    average_cost_eur: -1,
    current_price_eur: Number.NaN,
  })
  assert.ok(badHolding.symbol)
  assert.ok(badHolding.quantity)
  assert.ok(badHolding.average_cost_eur)
  assert.ok(badHolding.current_price_eur)

  const zeroQty = validateManualHoldingInput({
    symbol: 'VWCE',
    quantity: 0,
    average_cost_eur: 0,
    current_price_eur: 0,
  })
  assert.ok(zeroQty.quantity)
  assert.equal(zeroQty.average_cost_eur, undefined)
  assert.equal(zeroQty.current_price_eur, undefined)
})

test('manual portfolio CRUD syncs totals, P&L, and five-year scenarios while preserving imported accounts', () => {
  const id = newManualAccountId()
  assert.match(id, /^[a-z][a-z0-9_-]{0,39}$/)

  const account: ManualPortfolioAccount = {
    id,
    name: 'Conto Directa ETF!',
    as_of: '2026-11-06',
    cash_eur: 200,
    pac_frequency: 'monthly',
    pac_amount_eur: 100,
    holdings: [
      {
        id: 'h1',
        symbol: 'VWCE',
        name: 'All-World',
        quantity: 10,
        average_cost_eur: 100,
        current_price_eur: 110,
      },
      {
        id: 'h2',
        symbol: 'EIMI',
        name: 'EM',
        quantity: 20,
        average_cost_eur: 30,
        current_price_eur: 35,
      },
    ],
  }

  // Create from empty vault
  const created = syncManualPortfolioToReport([account], [])
  assert.ok(created)
  assert.equal(created.config.accounts[id].initial_eur, 2000)
  assert.equal(created.config.accounts[id].cost_basis_eur, 1800)
  assert.equal(created.config.accounts[id].unrealized_gain_eur, 200)
  assert.equal(created.config.accounts[id].monthly_eur, 100)
  assert.equal(created.results.invariato.final.total_eur, 2000 + 60 * 100)
  assert.equal(created.results.invariato.final.date, '2031-11-06')
  assert.ok(created.results.esempio.final.total_eur > created.results.invariato.final.total_eur)

  // Edit holding updates value, cost basis, P&L, and scenario curves
  const editedAccount: ManualPortfolioAccount = {
    ...account,
    holdings: [{ ...account.holdings[0], current_price_eur: 120 }, account.holdings[1]],
  }
  const edited = syncManualPortfolioToReport([editedAccount], [id], created)
  assert.ok(edited)
  assert.equal(edited.config.accounts[id].initial_eur, 2100)
  assert.equal(edited.config.accounts[id].unrealized_gain_eur, 300)
  assert.equal(edited.results.invariato.final.total_eur, 2100 + 60 * 100)

  // A longer imported horizon stays as it was
  const point = { total_eur: 0, capital_without_returns_eur: 0 }
  const tenYears = syncManualPortfolioToReport([account], [id], {
    ...created,
    results: {
      invariato: {
        ...created.results.invariato,
        path: [
          { ...point, date: '2026-11-06' },
          { ...point, date: '2036-11-06' },
        ],
      },
    },
  })
  assert.equal(tenYears?.results.invariato.final.date, '2036-11-06')
  assert.equal(tenYears?.results.invariato.final.total_eur, 2000 + 120 * 100)

  // Delete last manual account returns undefined when no imported accounts exist
  const cleared = syncManualPortfolioToReport([], [id], edited)
  assert.equal(cleared, undefined)
})

test('parsePortfolioReport preserves legacy JSON compatibility and parses optional cost-basis fields', () => {
  const legacyJson = JSON.stringify({
    config: {
      currency: 'EUR',
      accounts: {
        directa: { initial_eur: 10000, as_of: '2026-11-06', monthly_eur: 200 },
      },
    },
    results: {
      invariato: {
        rates: { directa: 0 },
        path: [
          { date: '2026-11-06', total_eur: 10000, capital_without_returns_eur: 10000 },
          { date: '2031-11-06', total_eur: 22000, capital_without_returns_eur: 22000 },
        ],
        final: { date: '2031-11-06', total_eur: 22000, capital_without_returns_eur: 22000 },
      },
    },
    audit: { snapshot_cash_difference_eur: null },
  })
  const parsedLegacy = parsePortfolioReport(legacyJson)
  assert.equal(parsedLegacy.config.accounts.directa.initial_eur, 10000)
  assert.equal(parsedLegacy.config.accounts.directa.cost_basis_eur, undefined)
  assert.equal(parsedLegacy.config.accounts.directa.unrealized_gain_eur, undefined)
  assert.equal(parsedLegacy.config.accounts.directa.return_pct, undefined)

  const modernJson = JSON.stringify({
    config: {
      currency: 'EUR',
      accounts: {
        fineco: {
          label: 'Fineco ETF',
          initial_eur: 1200,
          as_of: '2026-11-06',
          cost_basis_eur: 1000,
          unrealized_gain_eur: 200,
          return_pct: 0.2,
        },
      },
    },
    results: {
      invariato: {
        rates: { fineco: 0 },
        path: [{ date: '2026-11-06', total_eur: 1200, capital_without_returns_eur: 1200 }],
        final: { date: '2026-11-06', total_eur: 1200, capital_without_returns_eur: 1200 },
      },
    },
    audit: { snapshot_cash_difference_eur: null },
  })
  const parsedModern = parsePortfolioReport(modernJson)
  assert.equal(parsedModern.config.accounts.fineco.label, 'Fineco ETF')
  assert.equal(parsedModern.config.accounts.fineco.cost_basis_eur, 1000)
  assert.equal(parsedModern.config.accounts.fineco.unrealized_gain_eur, 200)
  assert.equal(parsedModern.config.accounts.fineco.return_pct, 0.2)

  // Reject negative cost_basis_eur
  assert.throws(() =>
    parsePortfolioReport(modernJson.replace('"cost_basis_eur":1000', '"cost_basis_eur":-10')),
  )
})

test('encrypted vault persists manualPortfolio and recalculated portfolio atomically', async () => {
  const store = new Map<string, string>()
  const prevStorage = globalThis.localStorage
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value)
      },
      removeItem: (key: string) => {
        store.delete(key)
      },
    },
  })
  try {
    await initializeStorage()
    const passphrase = 'synthetic-test-passphrase-123'
    const session = await unlockVault(passphrase)
    const manualAccounts: ManualPortfolioAccount[] = [
      {
        id: 'broker-demo',
        name: 'Broker Demo',
        as_of: '2026-11-06',
        cash_eur: 100,
        pac_frequency: 'monthly',
        pac_amount_eur: 50,
        holdings: [
          {
            id: 'h1',
            symbol: 'DEMO',
            name: 'Demo ETF',
            quantity: 2,
            average_cost_eur: 50,
            current_price_eur: 75,
          },
        ],
      },
    ]
    const portfolio = syncManualPortfolioToReport(manualAccounts, [])
    await session.save(
      { ...session.ledger, manualPortfolio: manualAccounts, portfolio },
      session.ledger,
    )

    const reopened = await unlockVault(passphrase)
    assert.equal(reopened.ledger.manualPortfolio?.length, 1)
    assert.equal(reopened.ledger.manualPortfolio?.[0].holdings[0].symbol, 'DEMO')
    assert.equal(reopened.ledger.portfolio?.config.accounts['broker-demo'].initial_eur, 250)
    assert.equal(reopened.ledger.portfolio?.config.accounts['broker-demo'].cost_basis_eur, 200)
    assert.equal(reopened.ledger.portfolio?.config.accounts['broker-demo'].unrealized_gain_eur, 50)
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevStorage })
  }
})
