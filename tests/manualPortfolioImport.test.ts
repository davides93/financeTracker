import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as manualPortfolio from '../src/manualPortfolio.ts'
import type { ManualPortfolioAccount } from '../src/manualPortfolio.ts'
import { parsePortfolioReport } from '../src/portfolioReport.ts'
import type { Report } from '../src/portfolioReport.ts'
import type { Valuation } from '../src/revolutPricing.ts'

const { syncManualPortfolioToReport } = manualPortfolio

function manual(id: string, name: string, cash = 10000): ManualPortfolioAccount {
  return {
    id,
    name,
    as_of: '2026-12-01',
    cash_eur: cash,
    pac_frequency: 'monthly',
    pac_amount_eur: 100,
    holdings: [],
  }
}

function imported(values: Record<string, number>): Report {
  const keys = Object.keys(values)
  const total = Object.values(values).reduce((a, b) => a + b, 0)
  const point = { date: '2026-12-02', total_eur: total, capital_without_returns_eur: total }
  return parsePortfolioReport(
    JSON.stringify({
      config: {
        currency: 'EUR',
        accounts: Object.fromEntries(
          keys.map((key) => [key, { initial_eur: values[key], as_of: '2026-12-02' }]),
        ),
      },
      results: {
        esempio: {
          rates: Object.fromEntries(keys.map((key) => [key, 0.03])),
          path: [point],
          final: point,
        },
      },
      audit: { snapshot_cash_difference_eur: null },
    }),
  )
}

const total = (report: Report) =>
  Object.values(report.config.accounts).reduce((sum, a) => sum + a.initial_eur, 0)
const values = (report: Report) =>
  Object.values(report.config.accounts)
    .map((a) => `${a.label ?? ''}:${a.initial_eur}`)
    .sort()

test('importing a report keeps the manual accounts in the total', () => {
  const accounts = [manual('mio-broker', 'Mio broker')]
  const current = syncManualPortfolioToReport(accounts, [], undefined)
  const next = manualPortfolio.mergeImportedReport(imported({ directa: 5000 }), current, accounts)
  assert.equal(total(next.report), 15000)
  assert.deepEqual(next.manualAccounts, accounts)
  assert.equal(next.report.results.esempio.rates.directa, 0.03)
  assert.equal(next.report.results.esempio.final.date, '2031-12-02')
})

test('a manual account named like an imported one never takes its place', () => {
  const accounts = [manual('directa', 'Directa')]
  const current = syncManualPortfolioToReport(accounts, [], undefined)
  const next = manualPortfolio.mergeImportedReport(imported({ directa: 5000 }), current, accounts)
  assert.deepEqual(values(next.report), [':5000', 'Directa:10000'])
  assert.notEqual(next.manualAccounts[0].id, 'directa')

  const edited = [{ ...next.manualAccounts[0], cash_eur: 7000 }]
  const after = manualPortfolio.updateManualAccounts(next.manualAccounts, edited, next.report)
  assert.deepEqual(values(after.report!), [':5000', 'Directa:7000'])
  const removed = manualPortfolio.updateManualAccounts(after.manualAccounts, [], after.report)
  assert.deepEqual(values(removed.report!), [':5000'])
})

test('an archive whose manual key already holds an imported value is repaired by the next edit', () => {
  const accounts = [manual('directa', 'Directa')]
  const stored = imported({ directa: 5000 })
  assert.equal(manualPortfolio.ownsReportEntry(stored, accounts[0]), false)

  const after = manualPortfolio.updateManualAccounts(
    accounts,
    [{ ...accounts[0], cash_eur: 7000 }],
    stored,
  )
  assert.deepEqual(values(after.report!), [':5000', 'Directa:7000'])
  const removed = manualPortfolio.updateManualAccounts(accounts, [], stored)
  assert.deepEqual(values(removed.report!), [':5000'])
})

test('manual identities do not come from the name', () => {
  const first = manualPortfolio.newManualAccountId()
  assert.match(first, /^manual-[0-9a-f]{32}$/)
  assert.notEqual(first, manualPortfolio.newManualAccountId())
  const report = syncManualPortfolioToReport([manual(first, 'Directa')], [], undefined)!
  assert.ok(
    parsePortfolioReport(
      JSON.stringify({ ...report, config: { ...report.config, currency: 'EUR' } }),
    ),
  )
})

test('a report only replaces the accounts it contains', () => {
  const current: Report = {
    ...imported({ directa: 4000, revolut: 2000 }),
    directa_history: { valuations: 1, from: '2026-11-01', through: '2026-11-01', movements: [] },
    audit: { snapshot_cash_difference_eur: 3 },
  }
  const revolutOnly = manualPortfolio.mergeImportedReport(imported({ revolut: 2500 }), current, [])
  assert.equal(total(revolutOnly.report), 6500)
  assert.deepEqual(revolutOnly.report.directa_history, current.directa_history)
  assert.equal(revolutOnly.report.audit.snapshot_cash_difference_eur, 3)

  const full = imported({ directa: 5000, revolut: 2500 })
  assert.deepEqual(manualPortfolio.mergeImportedReport(full, current, []).report, full)
  assert.deepEqual(manualPortfolio.mergeImportedReport(full, undefined, []).report, full)
})

test('a Revolut valuation does not overwrite a manual account called Revolut', () => {
  const accounts = [manual('revolut', 'Revolut')]
  const current = syncManualPortfolioToReport(accounts, [], undefined)
  const value: Valuation = {
    as_of: '2026-12-03',
    total_eur: 3000,
    rows: [],
    cash_eur: 3000,
    cash_breakdown: [],
    missing: [],
    missing_positions: [],
    missing_fx: [],
    fx_rates: {},
    blockers: [],
    stale_quotes: false,
    snapshot_warnings: false,
  }
  const next = manualPortfolio.applyRevolutValuation(current, accounts, value)
  assert.deepEqual(values(next.report), [':3000', 'Revolut:10000'])
  assert.equal(next.report.config.accounts.revolut.initial_eur, 3000)
  assert.equal(next.report.config.accounts.revolut.monthly_eur, undefined)
  assert.notEqual(next.manualAccounts[0].id, 'revolut')
  assert.equal(next.previousReport, undefined)
})

test('an imported account missing from later reports can be removed', () => {
  const accounts = [manual('mio-broker', 'Mio broker')]
  const first = manualPortfolio.mergeImportedReport(
    imported({ directa: 4000, revolut: 2000 }),
    undefined,
    accounts,
  )
  const later = manualPortfolio.mergeImportedReport(
    imported({ revolut: 2500 }),
    first.report,
    first.manualAccounts,
  )
  assert.equal(total(later.report), 16500)

  const stored: Report = {
    ...later.report,
    directa_history: { valuations: 1, from: '2026-11-01', through: '2026-11-01', movements: [] },
    audit: { snapshot_cash_difference_eur: 3 },
  }
  const withoutDirecta = manualPortfolio.removeImportedAccount(
    'directa',
    stored,
    later.manualAccounts,
  )
  assert.deepEqual(values(withoutDirecta.report!), [':2500', 'Mio broker:10000'])
  assert.deepEqual(withoutDirecta.manualAccounts, accounts)
  assert.equal(withoutDirecta.report!.directa_history, undefined)
  assert.equal(withoutDirecta.report!.audit.snapshot_cash_difference_eur, null)
  assert.equal(Object.hasOwn(withoutDirecta.report!.results.esempio.rates, 'directa'), false)

  const withoutRevolut = manualPortfolio.removeImportedAccount(
    'revolut',
    stored,
    later.manualAccounts,
  )
  assert.deepEqual(withoutRevolut.report!.directa_history, stored.directa_history)
  assert.equal(withoutRevolut.report!.audit.snapshot_cash_difference_eur, 3)
  assert.equal(
    manualPortfolio.removeImportedAccount('directa', imported({ directa: 5000 }), []).report,
    undefined,
  )
})

test('removing an imported account keeps a manual one saved under the same key', () => {
  const accounts = [manual('directa', 'Directa')]
  const next = manualPortfolio.removeImportedAccount(
    'directa',
    imported({ directa: 5000 }),
    accounts,
  )
  assert.deepEqual(values(next.report!), ['Directa:10000'])
  assert.notEqual(next.manualAccounts[0].id, 'directa')
})
