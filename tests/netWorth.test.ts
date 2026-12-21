import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatIsoDateIt } from '../src/formatters.ts'
import { computeNetWorth, spaceNetBalanceCents } from '../src/netWorth.ts'
import { buildAccountMovementTotals } from '../src/privateLedgerDerivations.ts'
import type { Ledger } from '../src/ledgerVault.ts'
import type { Report } from '../src/portfolioReport.ts'

function makeReport(accounts: Report['config']['accounts']): Report {
  return {
    config: { accounts },
    results: {
      invariato: {
        rates: Object.fromEntries(Object.keys(accounts).map(key => [key, 0])),
        path: [{ date: '2026-12-10', total_eur: 0, capital_without_returns_eur: 0 }],
        final: { date: '2026-12-10', total_eur: 0, capital_without_returns_eur: 0 },
      },
    },
    audit: { snapshot_cash_difference_eur: null },
  }
}

test('empty ledger returns zero totals and empty cues', () => {
  const ledger: Ledger = { accounts: [], movements: [], spaces: [] }
  const summary = computeNetWorth(ledger)
  assert.equal(summary.bankCashCents, 0)
  assert.equal(summary.investmentsCents, 0)
  assert.equal(summary.sharedNetCents, 0)
  assert.equal(summary.totalNetWorthCents, 0)
  assert.equal(summary.bankAccountCount, 0)
  assert.equal(summary.sharedSpaceCount, 0)
  assert.equal(summary.hasPortfolio, false)
  assert.equal(summary.latestInvestmentAsOf, null)
  assert.deepEqual(summary.investmentAccounts, [])
  assert.deepEqual(summary.allocation, { bankPct: 0, investmentsPct: 0, sharedPct: 0 })
})

test('combines bank accounts, investments, and shared spaces in integer cents', () => {
  const ledger: Ledger = {
    accounts: [{ id: 'acc-1', name: 'Conto Principale', provider: 'ING', opening: 100_000 }],
    movements: [],
    spaces: [{
      id: 'space-1',
      name: 'Casa',
      member: 'Alex',
      expenses: [{ id: 'exp-1', label: 'Spesa', cents: 10_000, payer: 'me' }],
    }],
    portfolio: makeReport({
      directa: { initial_eur: 5000, as_of: '2026-12-10', monthly_eur: 200 },
    }),
  }
  const summary = computeNetWorth(ledger)
  assert.equal(summary.bankCashCents, 100_000)
  assert.equal(summary.investmentsCents, 500_000)
  assert.equal(summary.sharedNetCents, 5_000)
  assert.equal(summary.totalNetWorthCents, 605_000)
  assert.equal(summary.hasPortfolio, true)
  assert.equal(summary.latestInvestmentAsOf, '2026-12-10')
  assert.equal(formatIsoDateIt(summary.latestInvestmentAsOf), '10/12/2026')
  assert.ok(Math.abs(summary.allocation.bankPct + summary.allocation.investmentsPct + summary.allocation.sharedPct - 100) < 1e-9)
})

test('handles negative shared balances and odd-cent rounding parity', () => {
  const ledger: Ledger = {
    accounts: [{ id: 'acc-1', name: 'Conto', provider: 'Revolut', opening: 50_000 }],
    movements: [],
    spaces: [{
      id: 'space-1',
      name: 'Viaggio',
      member: 'Sam',
      expenses: [
        { id: 'exp-1', label: 'Cena', cents: 10_001, payer: 'other' },
        { id: 'exp-2', label: 'Caffe', cents: 301, payer: 'me' },
      ],
    }],
  }
  assert.equal(spaceNetBalanceCents(ledger.spaces[0]), -5001 + 150)
  const summary = computeNetWorth(ledger)
  assert.equal(summary.sharedNetCents, -4851)
  assert.equal(summary.investmentsCents, 0)
  assert.equal(summary.totalNetWorthCents, 50_000 - 4851)
  assert.equal(summary.allocation.bankPct, 100)
  assert.equal(summary.allocation.investmentsPct, 0)
  assert.equal(summary.allocation.sharedPct, 0)
})

test('transfers between bank accounts leave total bank cash unchanged', () => {
  const ledger: Ledger = {
    accounts: [
      { id: 'acc-1', name: 'ING', provider: 'ING', opening: 100_000 },
      { id: 'acc-2', name: 'Revolut', provider: 'Revolut', opening: 20_000 },
    ],
    movements: [
      { id: 'm-1', account: 'acc-1', date: '2026-12-01', label: 'Giroconto', kind: 'transfer', cents: -25_000 },
      { id: 'm-2', account: 'acc-2', date: '2026-12-01', label: 'Giroconto', kind: 'transfer', cents: 25_000 },
      { id: 'm-3', account: 'acc-1', date: '2026-12-02', label: 'Spesa', kind: 'expense', cents: -4_550 },
      { id: 'm-4', account: 'acc-2', date: '2026-12-03', label: 'Rimborso', kind: 'income', cents: 1_550 },
    ],
    spaces: [],
  }
  const summary = computeNetWorth(ledger)
  assert.equal(summary.bankCashCents, 117_000)
  assert.equal(summary.totalNetWorthCents, 117_000)
  assert.equal(summary.bankAccountCount, 2)
  assert.equal(summary.hasPortfolio, false)
})

test('avoids floating-point drift across fractional investment reports and tracks latest date', () => {
  const ledger: Ledger = {
    accounts: [],
    movements: [],
    spaces: [],
    portfolio: makeReport({
      directa: { initial_eur: 1000.1, as_of: '2026-12-08' },
      revolut: { initial_eur: 2000.2, as_of: '2026-12-10' },
    }),
  }
  const summary = computeNetWorth(ledger)
  assert.equal(summary.investmentsCents, 300_030)
  assert.equal(summary.totalNetWorthCents, 300_030)
  assert.equal(summary.latestInvestmentAsOf, '2026-12-10')
  assert.deepEqual(summary.investmentAccounts, [
    { key: 'directa', label: 'Directa', cents: 100_010, asOf: '2026-12-08' },
    { key: 'revolut', label: 'Revolut', cents: 200_020, asOf: '2026-12-10' },
  ])
})

test('reuses precomputed accountMovementTotals with exact parity and skips scanning ledger.movements', () => {
  const ledger: Ledger = {
    accounts: [
      { id: 'acc-1', name: 'ING', provider: 'ING', opening: 100_000 },
      { id: 'acc-2', name: 'Revolut', provider: 'Revolut', opening: 20_000 },
      { id: 'acc-3', name: 'Vuoto', provider: 'Altro', opening: -5_000 },
    ],
    movements: [
      { id: 'm-1', account: 'acc-1', date: '2026-12-01', label: 'Giroconto', kind: 'transfer', cents: -25_000 },
      { id: 'm-2', account: 'acc-2', date: '2026-12-01', label: 'Giroconto', kind: 'transfer', cents: 25_000 },
      { id: 'm-3', account: 'acc-1', date: '2026-12-02', label: 'Spesa', kind: 'expense', cents: -4_550 },
      { id: 'm-4', account: 'acc-2', date: '2026-12-03', label: 'Rimborso', kind: 'income', cents: 1_550 },
      { id: 'm-5', account: 'orphan', date: '2026-12-04', label: 'Orfano', kind: 'expense', cents: -9_999 },
    ],
    spaces: [{
      id: 'space-1',
      name: 'Casa',
      member: 'Alex',
      expenses: [{ id: 'exp-1', label: 'Spesa', cents: 10_000, payer: 'me' }],
    }],
    portfolio: makeReport({
      directa: { initial_eur: 5000, as_of: '2026-12-10', monthly_eur: 200 },
    }),
  }

  const expected = computeNetWorth(ledger)
  const precomputedTotals = buildAccountMovementTotals(ledger.movements)
  const guardedLedger: Ledger = {
    accounts: ledger.accounts,
    spaces: ledger.spaces,
    portfolio: ledger.portfolio,
    get movements(): Ledger['movements'] {
      throw new Error('computeNetWorth must not scan ledger.movements when accountMovementTotals is provided')
    },
  }

  const actual = computeNetWorth(guardedLedger, precomputedTotals)
  assert.deepEqual(actual, expected)

  // Empty map on a ledger with no movements matches omitting the parameter and skips scanning.
  const noMovementLedger: Ledger = {
    accounts: [{ id: 'acc-1', name: 'ING', provider: 'ING', opening: 42_000 }],
    movements: [],
    spaces: [],
  }
  const guardedEmptyLedger: Ledger = {
    accounts: noMovementLedger.accounts,
    spaces: noMovementLedger.spaces,
    get movements(): Ledger['movements'] {
      throw new Error('computeNetWorth must not scan ledger.movements when an empty accountMovementTotals map is provided')
    },
  }
  assert.deepEqual(computeNetWorth(guardedEmptyLedger, new Map()), computeNetWorth(noMovementLedger))
})

test('converts non-EUR accounts into EUR using fxRatesToEur and excludes unpriced foreign accounts', () => {
  const ledger: Ledger = {
    accounts: [
      { id: 'acc-eur', name: 'Revolut EUR', provider: 'Revolut', opening: 200_000, currency: 'EUR' },
      { id: 'acc-usd', name: 'Revolut USD', provider: 'Revolut', opening: 50_000, currency: 'USD' },
      { id: 'acc-gbp', name: 'Revolut GBP', provider: 'Revolut', opening: 100_000, currency: 'GBP' },
    ],
    movements: [
      { id: 'm-usd', account: 'acc-usd', date: '2026-12-01', label: 'Client payout', cents: 135_000, kind: 'income' },
    ],
    spaces: [],
    fxRatesToEur: {
      USD: { rate: 0.92, updatedAt: '2026-12-10T10:00:00.000Z' },
    },
  }

  const summary = computeNetWorth(ledger)
  // EUR: 200_000, USD: (50_000 + 135_000) * 0.92 = 170_200, GBP: unpriced -> excluded
  assert.equal(summary.bankCashCents, 200_000 + 170_200)
  assert.equal(summary.totalNetWorthCents, 370_200)
  assert.equal(summary.convertedAccountCount, 1)
  assert.deepEqual(summary.unpricedCurrencies, ['GBP'])
  assert.deepEqual(summary.unpricedAccounts, [
    { accountId: 'acc-gbp', accountName: 'Revolut GBP', currency: 'GBP', balanceCents: 100_000 },
  ])
})
