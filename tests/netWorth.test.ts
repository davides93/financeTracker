import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatIsoDateIt } from '../src/formatters.ts'
import {
  computeNetWorth,
  defaultClassificationForProvider,
  getAccountClassification,
  spaceNetBalanceCents,
} from '../src/netWorth.ts'
import { buildAccountMovementTotals } from '../src/privateLedgerDerivations.ts'
import {
  addSpaceParticipant,
  calculateEqualSplits,
  createSpace,
  recordSettlement,
  recordSharedExpense,
  voidSettlement,
} from '../src/sharedSpaces.ts'
import type { Ledger } from '../src/ledgerVault.ts'
import type { Report } from '../src/portfolioReport.ts'

function makeReport(accounts: Report['config']['accounts']): Report {
  return {
    config: { accounts },
    results: {
      invariato: {
        rates: Object.fromEntries(Object.keys(accounts).map((key) => [key, 0])),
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
  assert.equal(summary.totalAssetsCents, 0)
  assert.equal(summary.liabilitiesCents, 0)
  assert.equal(summary.totalNetWorthCents, 0)
  assert.equal(summary.bankAccountCount, 0)
  assert.equal(summary.assetAccountCount, 0)
  assert.equal(summary.liabilityAccountCount, 0)
  assert.equal(summary.sharedSpaceCount, 0)
  assert.equal(summary.hasPortfolio, false)
  assert.equal(summary.latestInvestmentAsOf, null)
  assert.deepEqual(summary.investmentAccounts, [])
  assert.deepEqual(summary.allocation, {
    bankPct: 0,
    investmentsPct: 0,
    sharedPct: 0,
    liabilitiesPct: 0,
  })
  assert.deepEqual(summary.trend.points, [])
  assert.equal(summary.trend.momChangeCents, null)
  assert.equal(summary.trend.momChangePct, null)
})

test('combines bank accounts, investments, and shared spaces in integer cents', () => {
  const ledger: Ledger = {
    accounts: [{ id: 'acc-1', name: 'Conto Principale', provider: 'ING', opening: 100_000 }],
    movements: [],
    spaces: [
      {
        id: 'space-1',
        name: 'Casa',
        member: 'Alex',
        expenses: [{ id: 'exp-1', label: 'Spesa', cents: 10_000, payer: 'me' }],
      },
    ],
    portfolio: makeReport({
      directa: { initial_eur: 5000, as_of: '2026-12-10', monthly_eur: 200 },
    }),
  }
  const summary = computeNetWorth(ledger)
  assert.equal(summary.bankCashCents, 100_000)
  assert.equal(summary.investmentsCents, 500_000)
  assert.equal(summary.sharedNetCents, 5_000)
  assert.equal(summary.totalAssetsCents, 605_000)
  assert.equal(summary.liabilitiesCents, 0)
  assert.equal(summary.totalNetWorthCents, 605_000)
  assert.equal(summary.hasPortfolio, true)
  assert.equal(summary.latestInvestmentAsOf, '2026-12-10')
  assert.equal(formatIsoDateIt(summary.latestInvestmentAsOf), '10/12/2026')
  assert.equal(summary.allocation.liabilitiesPct, 0)
  assert.ok(
    Math.abs(
      summary.allocation.bankPct +
        summary.allocation.investmentsPct +
        summary.allocation.sharedPct -
        100,
    ) < 1e-9,
  )
})

test('handles negative shared balances without zero-clamping and preserves odd-cent rounding parity', () => {
  const ledger: Ledger = {
    accounts: [{ id: 'acc-1', name: 'Conto', provider: 'Revolut', opening: 50_000 }],
    movements: [],
    spaces: [
      {
        id: 'space-1',
        name: 'Viaggio',
        member: 'Sam',
        expenses: [
          { id: 'exp-1', label: 'Cena', cents: 10_001, payer: 'other' },
          { id: 'exp-2', label: 'Caffe', cents: 301, payer: 'me' },
        ],
      },
    ],
  }
  assert.equal(spaceNetBalanceCents(ledger.spaces[0]), -5000 + 150)
  const summary = computeNetWorth(ledger)
  assert.equal(summary.sharedNetCents, -4850)
  assert.equal(summary.sharedAssetsCents, 0)
  assert.equal(summary.sharedLiabilitiesCents, 4850)
  assert.equal(summary.liabilitiesCents, 4850)
  assert.equal(summary.negativeSharedSpaceCount, 1)
  assert.equal(summary.investmentsCents, 0)
  assert.equal(summary.totalNetWorthCents, 50_000 - 4850)
  assert.ok(summary.allocation.liabilitiesPct > 0)
  assert.equal(summary.allocation.investmentsPct, 0)
  assert.equal(summary.allocation.sharedPct, 0)
  assert.ok(Math.abs(summary.allocation.bankPct + summary.allocation.liabilitiesPct - 100) < 1e-9)
})

test('separates asset accounts from liability accounts and subtracts liabilities from net worth', () => {
  const ledger: Ledger = {
    accounts: [
      {
        id: 'acc-1',
        name: 'Conto Principale',
        provider: 'ING',
        opening: 1_210_000,
        classification: 'asset',
        subtype: 'checking',
      },
      {
        id: 'acc-2',
        name: 'Revolut',
        provider: 'Revolut',
        opening: 250_000,
        classification: 'asset',
        subtype: 'checking',
      },
      {
        id: 'acc-3',
        name: 'Carta Oro',
        provider: 'American Express',
        opening: -192_000,
        classification: 'liability',
        subtype: 'credit_card',
      },
    ],
    movements: [],
    spaces: [
      {
        id: 'space-1',
        name: 'Casa',
        member: 'Alex',
        expenses: [{ id: 'exp-1', label: 'Affitto', cents: 90_000, payer: 'me' }],
      },
    ],
    portfolio: makeReport({
      directa: { initial_eur: 20_000, as_of: '2026-12-10' },
      revolut: { initial_eur: 9_800, as_of: '2026-12-10' },
    }),
  }
  const summary = computeNetWorth(ledger)
  assert.equal(summary.bankCashCents, 1_460_000)
  assert.equal(summary.investmentsCents, 2_980_000)
  assert.equal(summary.sharedAssetsCents, 45_000)
  assert.equal(summary.totalAssetsCents, 4_485_000)
  assert.equal(summary.liabilitiesCents, 192_000)
  assert.equal(summary.totalNetWorthCents, 4_293_000)
  assert.equal(summary.assetAccountCount, 2)
  assert.equal(summary.liabilityAccountCount, 1)
  assert.deepEqual(summary.assetAccountProviders, ['ING', 'Revolut'])
  assert.deepEqual(summary.liabilityAccountProviders, ['American Express'])
  assert.ok(summary.allocation.liabilitiesPct > 4 && summary.allocation.liabilitiesPct < 5)
  assert.ok(
    Math.abs(
      summary.allocation.bankPct +
        summary.allocation.investmentsPct +
        summary.allocation.sharedPct +
        summary.allocation.liabilitiesPct -
        100,
    ) < 1e-9,
  )
})

test('counts negative bank overdrafts under liabilities instead of clamping to zero', () => {
  const ledger: Ledger = {
    accounts: [
      {
        id: 'acc-1',
        name: 'ING',
        provider: 'ING',
        opening: 100_000,
        classification: 'asset',
        subtype: 'checking',
      },
      {
        id: 'acc-2',
        name: 'Conto Scoperto',
        provider: 'Altro',
        opening: 10_000,
        classification: 'asset',
        subtype: 'checking',
      },
    ],
    movements: [
      {
        id: 'm-1',
        account: 'acc-2',
        date: '2026-12-01',
        label: 'Addebito',
        kind: 'expense',
        cents: -35_000,
      },
    ],
    spaces: [],
  }
  const summary = computeNetWorth(ledger)
  assert.equal(summary.bankCashCents, 100_000)
  assert.equal(summary.liabilitiesCents, 25_000)
  assert.equal(summary.overdraftAccountCount, 1)
  assert.equal(summary.totalNetWorthCents, 75_000)
  assert.equal(summary.allocation.bankPct, 80)
  assert.equal(summary.allocation.liabilitiesPct, 20)
})

test('treats legacy unclassified accounts as assets and defaults American Express preset to liability credit card', () => {
  assert.equal(getAccountClassification({}), 'asset')
  assert.equal(getAccountClassification({ classification: undefined }), 'asset')
  assert.equal(getAccountClassification({ classification: 'liability' }), 'liability')
  assert.deepEqual(defaultClassificationForProvider('American Express'), {
    classification: 'liability',
    subtype: 'credit_card',
  })
  assert.deepEqual(defaultClassificationForProvider('ING'), {
    classification: 'asset',
    subtype: 'checking',
  })
  assert.deepEqual(defaultClassificationForProvider('Revolut'), {
    classification: 'asset',
    subtype: 'checking',
  })
})

test('derives monthly net worth trend backward in integer cents with gap months, transfers, and 6-month window', () => {
  const ledger: Ledger = {
    accounts: [
      {
        id: 'acc-1',
        name: 'ING',
        provider: 'ING',
        opening: 1_000_000,
        classification: 'asset',
        subtype: 'checking',
      },
      {
        id: 'acc-2',
        name: 'Carta Oro',
        provider: 'American Express',
        opening: 0,
        classification: 'liability',
        subtype: 'credit_card',
      },
    ],
    movements: [
      {
        id: 'm-0',
        account: 'acc-1',
        date: '2026-05-15',
        label: 'Stipendio Mag',
        kind: 'income',
        cents: 100_000,
      },
      {
        id: 'm-1',
        account: 'acc-1',
        date: '2026-07-10',
        label: 'Stipendio Lug',
        kind: 'income',
        cents: 200_000,
      },
      {
        id: 'm-2',
        account: 'acc-2',
        date: '2026-08-05',
        label: 'Spesa carta',
        kind: 'expense',
        cents: -50_000,
      },
      // Gap in 2026-09 (0 net change)
      {
        id: 'm-3',
        account: 'acc-1',
        date: '2026-10-01',
        label: 'Giroconto carta',
        kind: 'transfer',
        cents: -50_000,
      },
      {
        id: 'm-4',
        account: 'acc-2',
        date: '2026-10-01',
        label: 'Giroconto carta',
        kind: 'transfer',
        cents: 50_000,
      },
      {
        id: 'm-5',
        account: 'acc-1',
        date: '2026-11-20',
        label: 'Bonus',
        kind: 'income',
        cents: 150_000,
      },
      {
        id: 'm-6',
        account: 'acc-1',
        date: '2026-12-10',
        label: 'Stipendio Dic',
        kind: 'income',
        cents: 124_000,
      },
      // Orphan movement for unknown account must be ignored
      {
        id: 'm-orphan',
        account: 'missing',
        date: '2026-12-11',
        label: 'Orfano',
        kind: 'expense',
        cents: -999_999,
      },
    ],
    spaces: [
      {
        id: 'space-1',
        name: 'Casa',
        member: 'Alex',
        expenses: [{ id: 'exp-1', label: 'Bolletta', cents: 20_000, payer: 'me' }],
      },
    ],
    portfolio: makeReport({
      directa: { initial_eur: 5_000, as_of: '2026-12-10' },
    }),
  }

  // Opening 1_000_000 + investments 500_000 + shared 10_000 = 1_510_000 base before movements
  // Cumulative movements:
  // 2026-05: +100_000 -> 1_610_000
  // 2026-07: +200_000 -> 1_810_000
  // 2026-08: -50_000  -> 1_760_000
  // 2026-09: 0        -> 1_760_000
  // 2026-10: 0 (xfer) -> 1_760_000
  // 2026-11: +150_000 -> 1_910_000
  // 2026-12: +124_000 -> 2_034_000
  const summary = computeNetWorth(ledger, undefined, '2026-12-20')
  assert.equal(summary.totalNetWorthCents, 2_034_000)
  assert.equal(summary.trend.points.length, 6)
  assert.deepEqual(summary.trend.points, [
    { month: '2026-07', label: 'Lug', netWorthCents: 1_810_000 },
    { month: '2026-08', label: 'Ago', netWorthCents: 1_760_000 },
    { month: '2026-09', label: 'Set', netWorthCents: 1_760_000 },
    { month: '2026-10', label: 'Ott', netWorthCents: 1_760_000 },
    { month: '2026-11', label: 'Nov', netWorthCents: 1_910_000 },
    { month: '2026-12', label: 'Dic', netWorthCents: 2_034_000 },
  ])
  assert.equal(summary.trend.momChangeCents, 124_000)
  assert.ok(summary.trend.momChangePct !== null)
  assert.ok(Math.abs(summary.trend.momChangePct - (124_000 / 1_910_000) * 100) < 1e-9)
  assert.equal(summary.trend.hasConstantInvestments, true)
  assert.equal(summary.trend.hasConstantSharedSpaces, true)
})

test('returns empty trend when fewer than two months of dated movements exist and handles zero/negative prior month', () => {
  const singleMonthLedger: Ledger = {
    accounts: [{ id: 'acc-1', name: 'ING', provider: 'ING', opening: 100_000 }],
    movements: [
      {
        id: 'm-1',
        account: 'acc-1',
        date: '2026-12-01',
        label: 'Spesa',
        kind: 'expense',
        cents: -5_000,
      },
      {
        id: 'm-2',
        account: 'acc-1',
        date: '2026-12-15',
        label: 'Entrata',
        kind: 'income',
        cents: 20_000,
      },
    ],
    spaces: [],
  }
  const singleSummary = computeNetWorth(singleMonthLedger)
  assert.deepEqual(singleSummary.trend.points, [])
  assert.equal(singleSummary.trend.momChangeCents, null)
  assert.equal(singleSummary.trend.momChangePct, null)

  const zeroPriorLedger: Ledger = {
    accounts: [{ id: 'acc-1', name: 'ING', provider: 'ING', opening: 0 }],
    movements: [
      {
        id: 'm-1',
        account: 'acc-1',
        date: '2026-11-10',
        label: 'Spesa',
        kind: 'expense',
        cents: -10_000,
      },
      {
        id: 'm-2',
        account: 'acc-1',
        date: '2026-11-12',
        label: 'Rimborso',
        kind: 'income',
        cents: 10_000,
      },
      {
        id: 'm-3',
        account: 'acc-1',
        date: '2026-12-05',
        label: 'Entrata',
        kind: 'income',
        cents: 50_000,
      },
    ],
    spaces: [],
  }
  const zeroSummary = computeNetWorth(zeroPriorLedger, undefined, '2026-12-20')
  assert.equal(zeroSummary.trend.points.length, 2)
  assert.equal(zeroSummary.trend.momChangeCents, 50_000)
  assert.equal(zeroSummary.trend.momChangePct, null)

  const negativePriorLedger: Ledger = {
    accounts: [
      {
        id: 'acc-1',
        name: 'Amex',
        provider: 'American Express',
        opening: -100_000,
        classification: 'liability',
        subtype: 'credit_card',
      },
    ],
    movements: [
      {
        id: 'm-1',
        account: 'acc-1',
        date: '2026-11-10',
        label: 'Spesa',
        kind: 'expense',
        cents: -20_000,
      },
      {
        id: 'm-2',
        account: 'acc-1',
        date: '2026-12-10',
        label: 'Pagamento',
        kind: 'income',
        cents: 60_000,
      },
    ],
    spaces: [],
  }
  const negSummary = computeNetWorth(negativePriorLedger, undefined, '2026-12-20')
  // 2026-11: -120_000, 2026-12: -60_000 -> +60_000 (+50%)
  assert.equal(negSummary.trend.momChangeCents, 60_000)
  assert.equal(negSummary.trend.momChangePct, 50)
})

test('transfers between bank accounts leave total bank cash unchanged', () => {
  const ledger: Ledger = {
    accounts: [
      { id: 'acc-1', name: 'ING', provider: 'ING', opening: 100_000 },
      { id: 'acc-2', name: 'Revolut', provider: 'Revolut', opening: 20_000 },
    ],
    movements: [
      {
        id: 'm-1',
        account: 'acc-1',
        date: '2026-12-01',
        label: 'Giroconto',
        kind: 'transfer',
        cents: -25_000,
      },
      {
        id: 'm-2',
        account: 'acc-2',
        date: '2026-12-01',
        label: 'Giroconto',
        kind: 'transfer',
        cents: 25_000,
      },
      {
        id: 'm-3',
        account: 'acc-1',
        date: '2026-12-02',
        label: 'Spesa',
        kind: 'expense',
        cents: -4_550,
      },
      {
        id: 'm-4',
        account: 'acc-2',
        date: '2026-12-03',
        label: 'Rimborso',
        kind: 'income',
        cents: 1_550,
      },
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
      {
        id: 'm-1',
        account: 'acc-1',
        date: '2026-12-01',
        label: 'Giroconto',
        kind: 'transfer',
        cents: -25_000,
      },
      {
        id: 'm-2',
        account: 'acc-2',
        date: '2026-12-01',
        label: 'Giroconto',
        kind: 'transfer',
        cents: 25_000,
      },
      {
        id: 'm-3',
        account: 'acc-1',
        date: '2026-12-02',
        label: 'Spesa',
        kind: 'expense',
        cents: -4_550,
      },
      {
        id: 'm-4',
        account: 'acc-2',
        date: '2026-12-03',
        label: 'Rimborso',
        kind: 'income',
        cents: 1_550,
      },
      {
        id: 'm-5',
        account: 'orphan',
        date: '2026-12-04',
        label: 'Orfano',
        kind: 'expense',
        cents: -9_999,
      },
    ],
    spaces: [
      {
        id: 'space-1',
        name: 'Casa',
        member: 'Alex',
        expenses: [{ id: 'exp-1', label: 'Spesa', cents: 10_000, payer: 'me' }],
      },
    ],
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
      throw new Error(
        'computeNetWorth must not scan ledger.movements when accountMovementTotals is provided',
      )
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
      throw new Error(
        'computeNetWorth must not scan ledger.movements when an empty accountMovementTotals map is provided',
      )
    },
  }
  assert.deepEqual(
    computeNetWorth(guardedEmptyLedger, new Map()),
    computeNetWorth(noMovementLedger),
  )
})

test('converts non-EUR accounts into EUR using fxRatesToEur and excludes unpriced foreign accounts', () => {
  const ledger: Ledger = {
    accounts: [
      {
        id: 'acc-eur',
        name: 'Revolut EUR',
        provider: 'Revolut',
        opening: 200_000,
        currency: 'EUR',
      },
      { id: 'acc-usd', name: 'Revolut USD', provider: 'Revolut', opening: 50_000, currency: 'USD' },
      {
        id: 'acc-gbp',
        name: 'Revolut GBP',
        provider: 'Revolut',
        opening: 100_000,
        currency: 'GBP',
      },
    ],
    movements: [
      {
        id: 'm-usd',
        account: 'acc-usd',
        date: '2026-12-01',
        label: 'Client payout',
        cents: 135_000,
        kind: 'income',
      },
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

function equalShares(cents: number, ids: string[], payer: string) {
  const result = calculateEqualSplits(cents, ids, payer)
  assert.ok(result.ok)
  return result.splits
}

// Net-worth rules: account 1,000 EUR, one 100 EUR expense shared 50/50 => 950 EUR at every step.
function sharedScenario(payer: 'me' | 'other') {
  const space = createSpace('Casa', ['Alex'])
  const other = space.participants[1].id
  const ledger = recordSharedExpense(
    {
      accounts: [{ id: 'acc-1', name: 'Conto', provider: 'ING', opening: 100_000 }],
      movements: [],
      spaces: [space],
    },
    {
      spaceId: space.id,
      date: '2026-12-01',
      label: 'Spesa comune',
      cents: 10_000,
      payer: payer === 'me' ? 'me' : other,
      splitMode: 'equal',
      splits: equalShares(10_000, ['me', other], payer === 'me' ? 'me' : other),
      linkAccountId: payer === 'me' ? 'acc-1' : undefined,
    },
  )
  const settle = (linkAccountId?: string) =>
    recordSettlement(ledger, {
      spaceId: space.id,
      date: '2026-12-02',
      fromParticipantId: payer === 'me' ? other : 'me',
      toParticipantId: payer === 'me' ? 'me' : other,
      cents: 5_000,
      linkAccountId,
    })
  return { ledger, spaceId: space.id, settle }
}

function totals(ledger: Ledger) {
  const { bankCashCents, sharedNetCents, offAccountSettlementCents, totalNetWorthCents } =
    computeNetWorth(ledger)
  return [bankCashCents, sharedNetCents, offAccountSettlementCents, totalNetWorthCents]
}

test('a shared expense I paid from the account leaves a credit and net worth at 950', () => {
  assert.deepEqual(totals(sharedScenario('me').ledger), [90_000, 5_000, 0, 95_000])
})

test('a shared expense paid by someone else leaves the account untouched and net worth at 950', () => {
  assert.deepEqual(totals(sharedScenario('other').ledger), [100_000, -5_000, 0, 95_000])
})

for (const payer of ['me', 'other'] as const) {
  // Bank balance once my side of the settlement is on the account, and the cash it moves outside it.
  const settledBank = 95_000
  const offAccount = payer === 'me' ? 5_000 : -5_000
  const unsettledBank = payer === 'me' ? 90_000 : 100_000

  test(`settlement linked to the account keeps net worth at 950 (paid by ${payer})`, () => {
    const { spaceId, settle } = sharedScenario(payer)
    const settled = settle('acc-1')
    assert.deepEqual(totals(settled), [settledBank, 0, 0, 95_000])
    const settlementId = settled.spaces[0].settlements![0].id

    const kept = voidSettlement(settled, spaceId, settlementId, false)
    assert.deepEqual(totals(kept), [settledBank, offAccount, -offAccount, 95_000])
    const removed = voidSettlement(settled, spaceId, settlementId, true)
    assert.deepEqual(totals(removed), [unsettledBank, offAccount, 0, 95_000])
  })

  test(`settlement without a movement keeps net worth at 950 (paid by ${payer})`, () => {
    const { spaceId, settle } = sharedScenario(payer)
    const settled = settle()
    assert.deepEqual(totals(settled), [unsettledBank, 0, offAccount, 95_000])
    const settlementId = settled.spaces[0].settlements![0].id
    for (const removeLinkedMovement of [false, true]) {
      const voided = voidSettlement(settled, spaceId, settlementId, removeLinkedMovement)
      assert.deepEqual(totals(voided), [unsettledBank, offAccount, 0, 95_000])
    }
  })

  test(`deleting the linked settlement movement from the ledger keeps net worth at 950 (paid by ${payer})`, () => {
    const { settle } = sharedScenario(payer)
    const settled = settle('acc-1')
    const linkedId = settled.spaces[0].settlements![0].linkedMovementId
    const without = { ...settled, movements: settled.movements.filter((m) => m.id !== linkedId) }
    assert.deepEqual(totals(without), [unsettledBank, 0, offAccount, 95_000])
  })
}

test('a settlement between two other participants does not move my net worth', () => {
  const added = addSpaceParticipant(createSpace('Viaggio', ['Alex']), 'Sam')
  assert.ok(added.ok)
  const [, alex, sam] = added.space.participants
  const ledger: Ledger = { accounts: [], movements: [], spaces: [added.space] }
  const settled = recordSettlement(ledger, {
    spaceId: added.space.id,
    date: '2026-12-02',
    fromParticipantId: alex.id,
    toParticipantId: sam.id,
    cents: 1_000,
  })
  assert.deepEqual(totals(settled), [0, 0, 0, 0])
})

test('odd cents: shares add up to the total', () => {
  for (const ids of [
    ['me', 'a'],
    ['me', 'a', 'b'],
  ]) {
    for (const cents of [1, 2, 301, 10_001]) {
      for (const payer of ids) {
        assert.equal(
          equalShares(cents, ids, payer).reduce((sum, share) => sum + share.cents, 0),
          cents,
        )
      }
    }
  }
})

test('odd cents on saved two-person data differ from the previous formula by one cent per expense paid by the other', () => {
  const expenses = [
    { id: 'exp-1', label: 'Cena', cents: 10_001, payer: 'other' },
    { id: 'exp-2', label: 'Caffe', cents: 301, payer: 'me' },
    { id: 'exp-3', label: 'Pane', cents: 199, payer: 'other' },
  ]
  // Formula on main before multi-member spaces: the odd cent was mine when the other person paid.
  const previous = expenses.reduce(
    (sum, e) => sum + (e.payer === 'me' ? Math.floor(e.cents / 2) : -Math.ceil(e.cents / 2)),
    0,
  )
  const current = spaceNetBalanceCents({ id: 'space-1', name: 'Viaggio', member: 'Sam', expenses })
  assert.equal(previous, -4_951)
  assert.equal(current, -4_949)
  assert.equal(
    current - previous,
    expenses.filter((e) => e.payer === 'other' && e.cents % 2 === 1).length,
  )
})

test('month change follows the calendar month, not the last month with movements', () => {
  const movement = (id: string, date: string, cents: number) => ({
    id,
    account: 'acc-1',
    date,
    label: 'Movimento',
    kind: cents < 0 ? ('expense' as const) : ('income' as const),
    cents,
  })
  const ledger: Ledger = {
    accounts: [{ id: 'acc-1', name: 'ING', provider: 'ING', opening: 100_000 }],
    movements: [movement('m-1', '2026-02-10', 10_000), movement('m-2', '2026-03-10', 50_000)],
    spaces: [],
  }

  const quiet = computeNetWorth(ledger, undefined, '2026-06-15').trend
  assert.equal(quiet.momChangeCents, 0)
  assert.equal(quiet.momChangePct, 0)
  assert.equal(quiet.points[quiet.points.length - 1].month, '2026-06')
  assert.equal(quiet.points[quiet.points.length - 1].netWorthCents, 160_000)

  const withFuture = computeNetWorth(
    {
      ...ledger,
      movements: [
        ...ledger.movements,
        movement('m-3', '2026-06-05', -16_000),
        movement('m-4', '2026-09-01', 99_000),
      ],
    },
    undefined,
    '2026-06-15',
  ).trend
  assert.equal(withFuture.momChangeCents, -16_000)
  assert.equal(withFuture.momChangePct, -10)
  assert.equal(withFuture.points[withFuture.points.length - 1].month, '2026-09')
})
