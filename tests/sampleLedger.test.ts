import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSampleLedger } from '../src/sampleLedger.ts'
import { computeNetWorth } from '../src/netWorth.ts'
import { parsePortfolioReport } from '../src/portfolioReport.ts'

test('createSampleLedger returns a valid Ledger with non-zero net worth totals', () => {
  const ledger = createSampleLedger()

  assert.ok(ledger.accounts.length > 0)
  assert.ok(ledger.movements.length > 0)
  assert.ok(ledger.spaces.length > 0)
  assert.ok(ledger.portfolio !== undefined)

  const summary = computeNetWorth(ledger)
  assert.ok(summary.bankCashCents > 0)
  assert.ok(summary.investmentsCents > 0)
  assert.notEqual(summary.sharedNetCents, 0)
  assert.ok(summary.totalNetWorthCents > 0)
  assert.equal(summary.hasPortfolio, true)
  assert.equal(summary.bankAccountCount, ledger.accounts.length)
  assert.equal(summary.sharedSpaceCount, ledger.spaces.length)
})

test('createSampleLedger portfolio payload is accepted by parsePortfolioReport', () => {
  const ledger = createSampleLedger()
  assert.ok(ledger.portfolio !== undefined)

  const parsed = parsePortfolioReport(JSON.stringify(ledger.portfolio))
  assert.ok(Object.keys(parsed.config.accounts).length >= 2)
  assert.ok(Object.keys(parsed.results).length >= 1)
  assert.ok(parsed.directa_history !== undefined)
  assert.ok(parsed.directa_history.movements.length > 0)
})

test('createSampleLedger returns independent instances on each call', () => {
  const first = createSampleLedger()
  const second = createSampleLedger()

  assert.notEqual(first, second)
  assert.notEqual(first.accounts, second.accounts)
  assert.notEqual(first.movements, second.movements)
  assert.notEqual(first.spaces, second.spaces)
  assert.notEqual(first.portfolio, second.portfolio)

  first.accounts.push({ id: 'mutated', name: 'Mutated', provider: 'Altro', opening: 100 })
  first.accounts[0].name = 'Changed'
  first.movements[0].label = 'Changed'
  first.spaces[0].expenses.push({ id: 'mutated-exp', label: 'Mutated', cents: 500, payer: 'me' })
  if (first.portfolio) {
    first.portfolio.config.accounts.directa.initial_eur = 999_999
  }

  assert.notEqual(second.accounts.length, first.accounts.length)
  assert.notEqual(second.accounts[0].name, 'Changed')
  assert.notEqual(second.movements[0].label, 'Changed')
  assert.notEqual(second.spaces[0].expenses.length, first.spaces[0].expenses.length)
  assert.notEqual(second.portfolio?.config.accounts.directa.initial_eur, 999_999)
})

test('createSampleLedger does not write to browser storage', () => {
  const original = globalThis.localStorage
  let writes = 0
  const mockStorage = {
    get length() {
      return 0
    },
    clear() {
      writes++
    },
    getItem() {
      return null
    },
    key() {
      return null
    },
    removeItem() {
      writes++
    },
    setItem() {
      writes++
    },
  } as Storage

  Object.defineProperty(globalThis, 'localStorage', { value: mockStorage, configurable: true })
  try {
    const ledger = createSampleLedger()
    computeNetWorth(ledger)
    assert.equal(writes, 0)
  } finally {
    if (original === undefined) {
      delete (globalThis as { localStorage?: Storage }).localStorage
    } else {
      Object.defineProperty(globalThis, 'localStorage', { value: original, configurable: true })
    }
  }
})
