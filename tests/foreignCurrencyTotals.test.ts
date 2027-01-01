import test from 'node:test'
import assert from 'node:assert/strict'
import {
  computeMonthlyCategoryBreakdown,
  computePeriodCategorySpending,
} from '../src/categoriesBudgets.ts'
import { formatCents, formatFxRate, parseFxRate } from '../src/formatters.ts'
import { prepareHistoryWithOptions } from '../src/historyImport.ts'
import type { Ledger, Movement } from '../src/ledgerVault.ts'
import { computeNetWorth } from '../src/netWorth.ts'
import {
  buildPrivateLedgerCopilotContext,
  derivePeriodMovements,
} from '../src/privateLedgerDerivations.ts'

const accounts = [
  { id: 'eur', name: 'Euro', provider: 'x', opening: 100000 },
  { id: 'jpy', name: 'Yen', provider: 'x', opening: 500000, currency: 'JPY' },
]
const categories = [{ id: 'c', name: 'Cibo', color: 'teal' as const }]
const movement = (id: string, account: string, date: string, cents: number): Movement => ({
  id,
  account,
  date,
  label: `spesa ${id}`,
  cents,
  kind: 'expense',
  categoryId: 'c',
})

function ledger(rates: Record<string, number> = { JPY: 0.005678 }, rollover = false): Ledger {
  return {
    accounts,
    spaces: [],
    categories,
    budgets: [{ categoryId: 'c', monthlyLimitCents: 20000, rollover }],
    fxRatesToEur: Object.fromEntries(
      Object.entries(rates).map(([code, rate]) => [
        code,
        { rate, updatedAt: '2026-12-01T00:00:00.000Z' },
      ]),
    ),
    movements: [
      movement('1', 'eur', '2026-12-01', -1000),
      movement('2', 'jpy', '2026-12-02', -150000),
    ],
  }
}

test('period, category and budget totals convert foreign expenses to EUR', () => {
  const l = ledger()
  assert.equal(derivePeriodMovements(l.movements, '', '', { eur: l }).periodExpenses, 1852)
  assert.equal(computePeriodCategorySpending(l.movements, l.categories, l)[0].spentCents, 1852)
  const month = computeMonthlyCategoryBreakdown(l, '2026-12')
  assert.equal(month.totalSpentCents, 1852)
  assert.equal(month.totalRemainingCents, 18148)
  assert.deepEqual(month.unpricedCurrencies, [])
})

test('expenses without an exchange rate are declared and left out of EUR totals', () => {
  const l = ledger({})
  const period = derivePeriodMovements(l.movements, '', '', { eur: l })
  assert.equal(period.periodExpenses, 1000)
  assert.deepEqual(period.unpricedCurrencies, ['JPY'])
  assert.equal(period.period.length, 2)
  assert.equal(computePeriodCategorySpending(l.movements, l.categories, l)[0].spentCents, 1000)
  const month = computeMonthlyCategoryBreakdown(l, '2026-12')
  assert.equal(month.totalSpentCents, 1000)
  assert.deepEqual(month.unpricedCurrencies, ['JPY'])
})

test('a missing rate in an earlier month is declared only when it feeds a rollover', () => {
  assert.deepEqual(
    computeMonthlyCategoryBreakdown(ledger({}, true), '2027-01').unpricedCurrencies,
    ['JPY'],
  )
  assert.deepEqual(
    computeMonthlyCategoryBreakdown(ledger({}, false), '2027-01').unpricedCurrencies,
    [],
  )
})

test('a single foreign account keeps its own currency in the period total', () => {
  const l = ledger()
  const period = derivePeriodMovements(l.movements, '', '', { accountId: 'jpy', eur: l })
  assert.equal(period.periodExpenses, 150000)
  assert.equal(period.periodExpensesCurrency, 'JPY')
  assert.deepEqual(period.unpricedCurrencies, [])
})

test('CSV amounts marked with another currency are rejected', async () => {
  const cases = [
    ['EUR', 'data,descrizione,importo\n2026-12-01,Spesa finta,-100.00 $\n'],
    ['EUR', 'data,descrizione,addebito,accredito\n2026-12-01,Spesa finta,£100.00,\n'],
    ['EUR', 'data,descrizione,importo,commissione\n2026-12-01,Spesa finta,-100.00,$1.00\n'],
    ['USD', 'data,descrizione,importo\n2026-12-01,Spesa finta,-€100.00\n'],
  ]
  for (const [expectedCurrency, csv] of cases) {
    const result = await prepareHistoryWithOptions(csv, 'a', [], { expectedCurrency })
    assert.equal(result.movements.length, 0, csv)
    assert.equal(result.nonEurCount, 1, csv)
  }
})

test('CSV amounts marked with the account currency are accepted', async () => {
  const cases = [
    ['EUR', '-€100.00'],
    ['USD', '-$100.00'],
    ['CAD', '-$100.00'],
    ['GBP', '-£100.00'],
    ['JPY', '-¥100'],
    ['CNY', '-¥100'],
  ]
  for (const [expectedCurrency, amount] of cases) {
    const csv = `data,descrizione,importo\n2026-12-01,Spesa finta,${amount}\n`
    const result = await prepareHistoryWithOptions(csv, 'a', [], { expectedCurrency })
    assert.equal(result.movements[0]?.cents, -10000, `${amount} ${expectedCurrency}`)
  }
})

test('the exchange rate field gives back exactly the stored rate', () => {
  for (const rate of [0.005678, 0.000001, 0.92, 1.234567, 1234.5]) {
    assert.equal(parseFxRate(formatFxRate(rate)), rate)
  }
})

test('Copilot context labels foreign amounts with their currency and declares missing rates', () => {
  const l = ledger({})
  const derived = derivePeriodMovements(l.movements, '', '', { eur: l })
  const context = JSON.parse(
    buildPrivateLedgerCopilotContext({
      page: 'Panoramica',
      ledger: l,
      from: '',
      through: '',
      periodCount: 2,
      periodExpenses: derived.periodExpenses,
      unpricedCurrencies: derived.unpricedCurrencies,
      sortedPeriod: derived.sortedPeriod,
      accountName: (id) => id,
      balance: (_id, opening) => opening,
      money: formatCents,
      netWorth: computeNetWorth(l),
      budgetMonth: '2026-12',
      dueSchedules: [
        {
          status: 'today',
          schedule: {
            id: 's',
            label: 'affitto finto',
            scope: 'personal',
            account: 'jpy',
            kind: 'expense',
            cents: 7000,
            frequency: 'monthly',
            nextDueDate: '2026-12-23',
          },
        },
      ] as never,
    }),
  )
  assert.equal(context.conti[1].saldo, formatCents(500000, 'JPY'))
  assert.equal(context.movimentiRecenti[0].importo, formatCents(-150000, 'JPY'))
  assert.equal(context.scadenzeInArrivo[0].importo, formatCents(-7000, 'JPY'))
  assert.equal(context.periodo.uscite, formatCents(1000))
  assert.deepEqual(context.periodo.speseEscluseSenzaCambio, ['JPY'])
  assert.deepEqual(context.budgetMensile.speseEscluseSenzaCambio, ['JPY'])
  assert.deepEqual(context.patrimonioNetto.contiEsclusiSenzaCambio, ['JPY'])
})

test('net worth converts foreign liabilities and monthly trend, and leaves unpriced accounts out of both', () => {
  const usdCard = {
    id: 'usd',
    name: 'Carta USD',
    provider: 'x',
    opening: 0,
    currency: 'USD',
    classification: 'liability' as const,
  }
  const base: Ledger = {
    accounts: [accounts[0], usdCard],
    spaces: [],
    movements: [
      movement('a', 'eur', '2026-11-10', -1000),
      movement('b', 'usd', '2026-12-10', -10000),
    ],
    fxRatesToEur: { USD: { rate: 0.9, updatedAt: '2026-12-01T00:00:00.000Z' } },
  }
  const priced = computeNetWorth(base, undefined, '2026-12-20')
  assert.equal(priced.liabilitiesCents, 9000)
  assert.equal(priced.totalNetWorthCents, 90000)
  assert.equal(priced.trend.momChangeCents, -9000)

  const unpriced = computeNetWorth({ ...base, fxRatesToEur: {} })
  assert.equal(unpriced.liabilitiesCents, 0)
  assert.equal(unpriced.totalNetWorthCents, 99000)
  assert.deepEqual(unpriced.unpricedCurrencies, ['USD'])
})
