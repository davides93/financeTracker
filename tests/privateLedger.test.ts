import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import type { Category, Ledger, Movement } from '../src/ledgerVault.ts'
import { buildCategoryMap } from '../src/categoriesBudgets.ts'
import { findTransferPair } from '../src/ledgerOperations.ts'
import { computeNetWorth } from '../src/netWorth.ts'
import {
  buildAccountMovementStats,
  EMPTY_MOVEMENT_FILTERS,
  applyBulkAccountChange,
  applyBulkDelete,
  applyBulkKindChange,
  buildAccountMovementTotals,
  buildAccountNames,
  buildPrivateLedgerCopilotContext,
  countUncategorizedMovements,
  buildTransferPairMap,
  derivePeriodMovements,
  deriveVisibleSelection,
  reconcileAccountBalance,
  hasActiveMovementFilters,
  pruneSelectedMovementIds,
} from '../src/privateLedgerDerivations.ts'

function makeSyntheticLedger(movementCount: number, accountCount = 5): Ledger {
  const accounts = Array.from({ length: accountCount }, (_, i) => ({
    id: `acc-${i}`,
    name: `Conto ${i + 1}`,
    provider: i % 2 === 0 ? 'ING' : 'Revolut',
    opening: 100_000 + i * 25_000,
  }))
  const movements: Movement[] = Array.from({ length: movementCount }, (_, i) => {
    const year = 2021 + (i % 5)
    const month = String((i % 12) + 1).padStart(2, '0')
    const day = String((i % 28) + 1).padStart(2, '0')
    const kind: Movement['kind'] = i % 7 === 0 ? 'transfer' : i % 5 === 0 ? 'income' : 'expense'
    const cents =
      kind === 'income'
        ? 250_000
        : kind === 'transfer'
          ? i % 2 === 0
            ? -15_000
            : 15_000
          : -((i % 100) * 100 + 55)
    return {
      id: `mov-${i}`,
      account: accounts[i % accountCount].id,
      date: `${year}-${month}-${day}`,
      label: `Movimento ${i}`,
      cents,
      kind,
    }
  })
  return {
    accounts,
    movements,
    spaces: [
      {
        id: 'space-1',
        name: 'Casa',
        member: 'Alex',
        expenses: [{ id: 'exp-1', label: 'Bolletta', cents: 8450, payer: 'me' }],
      },
    ],
  }
}

test('derives identical account names, balances, period expenses, sort order, and EUR formatting', () => {
  const ledger: Ledger = {
    accounts: [
      { id: 'a1', name: 'ING Principale', provider: 'ING', opening: 120_050 },
      { id: 'a2', name: 'Revolut', provider: 'Revolut', opening: 0 },
      { id: 'a3', name: 'Conto Vuoto', provider: 'Altro', opening: -5_000 },
      { id: 'a1', name: 'Duplicato Ignorato', provider: 'Altro', opening: 999 },
    ],
    movements: [
      {
        id: 'm1',
        account: 'a1',
        date: '2026-03-10',
        label: 'Affitto',
        cents: -80_000,
        kind: 'expense',
      },
      {
        id: 'm2',
        account: 'a1',
        date: '2026-03-10',
        label: 'Spesa',
        cents: -4_525,
        kind: 'expense',
      },
      {
        id: 'm3',
        account: 'a2',
        date: '2026-03-15',
        label: 'Stipendio',
        cents: 210_000,
        kind: 'income',
      },
      { id: 'm4', account: 'a1', date: '2026-03-10', label: 'Caffe', cents: -180, kind: 'expense' },
      {
        id: 'm5',
        account: 'missing',
        date: '2026-02-01',
        label: 'Vecchio',
        cents: -1_200,
        kind: 'expense',
      },
      {
        id: 'm6',
        account: 'a2',
        date: '2026-03-12',
        label: 'Giroconto',
        cents: -10_000,
        kind: 'transfer',
      },
    ],
    spaces: [
      {
        id: 's1',
        name: 'Vacanza',
        member: 'Sam',
        expenses: [{ id: 'e1', label: 'Treno', cents: 4200, payer: 'other' }],
      },
    ],
  }

  const baselineMoney = (c: number) =>
    new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format(c / 100)
  const hoistedFormat = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' })
  const hoistedMoney = (c: number) => hoistedFormat.format(c / 100)

  for (const sample of [0, -1, 1, 123456, -98765432, 4200]) {
    assert.equal(hoistedMoney(sample), baselineMoney(sample))
  }

  const accountNames = buildAccountNames(ledger.accounts)
  const accountName = (id: string) => accountNames.get(id) ?? 'Conto'
  const baselineAccountName = (id: string) =>
    ledger.accounts.find((a) => a.id === id)?.name ?? 'Conto'

  for (const id of ['a1', 'a2', 'a3', 'missing']) {
    assert.equal(accountName(id), baselineAccountName(id))
  }
  assert.equal(accountName('a1'), 'ING Principale')
  assert.equal(accountName('missing'), 'Conto')

  const movementTotals = buildAccountMovementTotals(ledger.movements)
  const balance = (id: string, opening: number) => opening + (movementTotals.get(id) ?? 0)
  const baselineBalance = (id: string, opening: number) =>
    opening + ledger.movements.filter((m) => m.account === id).reduce((sum, m) => sum + m.cents, 0)

  for (const account of ledger.accounts) {
    assert.equal(balance(account.id, account.opening), baselineBalance(account.id, account.opening))
  }

  for (const [from, through] of [
    ['', ''],
    ['2026-03-01', ''],
    ['', '2026-03-12'],
    ['2026-03-10', '2026-03-12'],
  ] as const) {
    const baselinePeriod = ledger.movements.filter(
      (m) => (!from || m.date >= from) && (!through || m.date <= through),
    )
    const baselineExpenses = baselinePeriod
      .filter((m) => m.kind === 'expense')
      .reduce((sum, m) => sum - m.cents, 0)
    const baselineSorted = [...baselinePeriod].sort((a, b) => b.date.localeCompare(a.date))

    const derived = derivePeriodMovements(ledger.movements, from, through)
    assert.equal(derived.period.length, baselinePeriod.length)
    assert.equal(derived.periodExpenses, baselineExpenses)
    assert.deepEqual(
      derived.sortedPeriod.map((m) => m.id),
      baselineSorted.map((m) => m.id),
    )

    // Equal-date movements must retain their original relative order (m1, m2, m4).
    const march10 = derived.sortedPeriod.filter((m) => m.date === '2026-03-10').map((m) => m.id)
    if (march10.length > 0) assert.deepEqual(march10, ['m1', 'm2', 'm4'])

    for (const page of ['Panoramica', 'Conti', 'Spese', 'Condivisi'] as const) {
      const baselineCopilot = JSON.stringify(
        page === 'Condivisi'
          ? { spazi: ledger.spaces }
          : {
              conti: ledger.accounts.map((a) => ({
                nome: a.name,
                saldo: baselineMoney(baselineBalance(a.id, a.opening)),
              })),
              ...(page !== 'Conti' && {
                periodo: {
                  dal: from || null,
                  al: through || null,
                  numeroMovimenti: baselinePeriod.length,
                  uscite: baselineMoney(baselineExpenses),
                },
                movimentiRecenti: [...baselinePeriod]
                  .sort((a, b) => b.date.localeCompare(a.date))
                  .slice(0, 12)
                  .map((m) => ({
                    data: m.date,
                    descrizione: m.label,
                    conto: baselineAccountName(m.account),
                    importo: baselineMoney(m.cents),
                    tipo: m.kind,
                  })),
              }),
            },
      )

      const derivedCopilot = buildPrivateLedgerCopilotContext({
        page,
        ledger,
        from,
        through,
        periodCount: derived.period.length,
        periodExpenses: derived.periodExpenses,
        sortedPeriod: derived.sortedPeriod,
        accountName,
        balance,
        money: hoistedMoney,
      })

      if (page === 'Condivisi') {
        const parsed = JSON.parse(derivedCopilot) as {
          spazi: Array<{ nome: string; partecipanti: string[]; mioSaldoNetto: string }>
        }
        assert.equal(parsed.spazi.length, 1)
        assert.equal(parsed.spazi[0].nome, 'Vacanza')
        assert.deepEqual(parsed.spazi[0].partecipanti, ['Io', 'Sam'])
        assert.equal(parsed.spazi[0].mioSaldoNetto, hoistedMoney(-2100))
        assert.ok(!derivedCopilot.includes('"id"'))
      } else {
        assert.equal(derivedCopilot, baselineCopilot)
      }
    }
  }
})

test('hoisted formatter and memoized derivations dramatically outperform baseline at 5,000 movements', () => {
  const ledger = makeSyntheticLedger(5_000, 5)
  const from: string = ''
  const through: string = ''
  const hoistedFormat = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' })
  const hoistedMoney = (c: number) => hoistedFormat.format(c / 100)

  // Warm up JIT for fair comparison.
  for (let i = 0; i < 2; i++) {
    const names = buildAccountNames(ledger.accounts)
    const totals = buildAccountMovementTotals(ledger.movements)
    const { sortedPeriod } = derivePeriodMovements(ledger.movements, from, through)
    sortedPeriod.map(
      (m) =>
        `${m.date} · ${m.label} · ${names.get(m.account) ?? 'Conto'} · ${hoistedMoney(m.cents)}`,
    )
    assert.ok(totals.size > 0)
  }

  const tBaseStart = performance.now()
  const baselineMoney = (c: number) =>
    new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format(c / 100)
  const baselineAccountName = (id: string) =>
    ledger.accounts.find((a) => a.id === id)?.name ?? 'Conto'
  const baselineBalance = (id: string, opening: number) =>
    opening + ledger.movements.filter((m) => m.account === id).reduce((sum, m) => sum + m.cents, 0)
  const baselinePeriod = ledger.movements.filter(
    (m) => (!from || m.date >= from) && (!through || m.date <= through),
  )
  const baselineExpenses = baselinePeriod
    .filter((m) => m.kind === 'expense')
    .reduce((sum, m) => sum - m.cents, 0)
  const baselineCards = ledger.accounts.map((a) => baselineMoney(baselineBalance(a.id, a.opening)))
  const baselineRows = [...baselinePeriod]
    .sort((a, b) => b.date.localeCompare(a.date))
    .map(
      (m) =>
        `${m.date} · ${m.label} · ${baselineAccountName(m.account)} · ${baselineMoney(m.cents)}`,
    )
  const baselineCopilot = JSON.stringify({
    conti: ledger.accounts.map((a) => ({
      nome: a.name,
      saldo: baselineMoney(baselineBalance(a.id, a.opening)),
    })),
    periodo: {
      dal: from || null,
      al: through || null,
      numeroMovimenti: baselinePeriod.length,
      uscite: baselineMoney(baselineExpenses),
    },
    movimentiRecenti: [...baselinePeriod]
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 12)
      .map((m) => ({
        data: m.date,
        descrizione: m.label,
        conto: baselineAccountName(m.account),
        importo: baselineMoney(m.cents),
        tipo: m.kind,
      })),
  })
  const baselineMs = performance.now() - tBaseStart

  const tOptStart = performance.now()
  const names = buildAccountNames(ledger.accounts)
  const totals = buildAccountMovementTotals(ledger.movements)
  const { periodExpenses, sortedPeriod } = derivePeriodMovements(ledger.movements, from, through)
  const optCards = ledger.accounts.map((a) => hoistedMoney(a.opening + (totals.get(a.id) ?? 0)))
  const optHeader = hoistedMoney(periodExpenses)
  const optRows = sortedPeriod.map(
    (m) => `${m.date} · ${m.label} · ${names.get(m.account) ?? 'Conto'} · ${hoistedMoney(m.cents)}`,
  )
  const optMs = performance.now() - tOptStart

  assert.deepEqual(optCards, baselineCards)
  assert.equal(optHeader, baselineMoney(baselineExpenses))
  assert.deepEqual(optRows, baselineRows)
  assert.ok(baselineCopilot.length > 0)
  assert.ok(
    optMs < baselineMs * 0.2,
    `Expected optimized render body (${optMs.toFixed(2)} ms) to be at least 80% faster than baseline (${baselineMs.toFixed(2)} ms)`,
  )
})

test('reconcileAccountBalance records zero-diff checkpoints and non-zero adjustments without inflating periodExpenses', () => {
  const baseLedger: Ledger = {
    accounts: [{ id: 'ing', name: 'Conto ING', provider: 'ING', opening: 500_000 }],
    movements: [
      {
        id: 'm1',
        account: 'ing',
        date: '2026-12-10',
        label: 'Esselunga',
        cents: -25_000,
        kind: 'expense',
      },
      {
        id: 'm2',
        account: 'ing',
        date: '2026-12-14',
        label: 'Ricarica Revolut',
        cents: -50_000,
        kind: 'transfer',
      },
    ],
    spaces: [],
  }
  // Computed balance: 500_000 - 25_000 - 50_000 = 425_000 (4.250,00 €)
  // Period expenses exclude the transfer: 25_000 (250,00 €)
  assert.equal(derivePeriodMovements(baseLedger.movements, '', '').periodExpenses, 25_000)

  // 1. Zero-diff checkpoint: no adjustment movement inserted, metadata updated
  const zeroDiff = reconcileAccountBalance(baseLedger, {
    accountId: 'ing',
    statementBalanceCents: 425_000,
    statementDate: '2026-12-15',
  })
  assert.equal(zeroDiff.diffCents, 0)
  assert.equal(zeroDiff.adjustmentMovement, null)
  assert.equal(zeroDiff.ledger.movements.length, 2)
  assert.equal(zeroDiff.ledger.accounts[0].lastReconciledAt, '2026-12-15')
  assert.equal(zeroDiff.ledger.accounts[0].lastReconciledBalanceCents, 425_000)

  // 2. Negative difference (-15,00 €): inserts Rettifica di riconciliazione (kind: 'adjustment')
  const negativeDiff = reconcileAccountBalance(baseLedger, {
    accountId: 'ing',
    statementBalanceCents: 423_500,
    statementDate: '2026-12-16',
    adjustmentId: 'adj-neg',
  })
  assert.equal(negativeDiff.diffCents, -1_500)
  assert.deepEqual(negativeDiff.adjustmentMovement, {
    id: 'adj-neg',
    account: 'ing',
    date: '2026-12-16',
    label: 'Rettifica di riconciliazione',
    cents: -1_500,
    kind: 'adjustment',
  })
  assert.equal(negativeDiff.ledger.accounts[0].lastReconciledAt, '2026-12-16')
  assert.equal(negativeDiff.ledger.accounts[0].lastReconciledBalanceCents, 423_500)
  const newTotals = buildAccountMovementTotals(negativeDiff.ledger.movements)
  assert.equal(negativeDiff.ledger.accounts[0].opening + (newTotals.get('ing') ?? 0), 423_500)
  // Adjustment must NOT inflate periodExpenses
  assert.equal(derivePeriodMovements(negativeDiff.ledger.movements, '', '').periodExpenses, 25_000)

  // 3. Positive difference (+20,00 €): inserts positive Rettifica di riconciliazione
  const positiveDiff = reconcileAccountBalance(negativeDiff.ledger, {
    accountId: 'ing',
    statementBalanceCents: 425_500,
    statementDate: '2026-12-17',
    adjustmentId: 'adj-pos',
  })
  assert.equal(positiveDiff.diffCents, 2_000)
  assert.equal(positiveDiff.adjustmentMovement?.cents, 2_000)
  assert.equal(positiveDiff.adjustmentMovement?.kind, 'adjustment')
  const posTotals = buildAccountMovementTotals(positiveDiff.ledger.movements)
  assert.equal(positiveDiff.ledger.accounts[0].opening + (posTotals.get('ing') ?? 0), 425_500)
  assert.equal(derivePeriodMovements(positiveDiff.ledger.movements, '', '').periodExpenses, 25_000)
})

test('multi-facet filtering combines search, account, kind, and date bounds with AND and computes income/expenses/net cashflow', () => {
  const movements: Movement[] = [
    {
      id: 'm1',
      account: 'a1',
      date: '2026-03-05',
      label: 'Supermercato Esselunga',
      cents: -6550,
      kind: 'expense',
    },
    {
      id: 'm2',
      account: 'a2',
      date: '2026-03-08',
      label: 'SUPERMERCATO Coop',
      cents: -4200,
      kind: 'expense',
    },
    {
      id: 'm3',
      account: 'a1',
      date: '2026-03-10',
      label: 'Stipendio Marzo',
      cents: 240_000,
      kind: 'income',
    },
    {
      id: 'm4',
      account: 'a1',
      date: '2026-03-12',
      label: 'Giroconto Risparmio',
      cents: -50_000,
      kind: 'transfer',
    },
    {
      id: 'm5',
      account: 'a2',
      date: '2026-03-12',
      label: 'Giroconto Risparmio',
      cents: 50_000,
      kind: 'transfer',
    },
    {
      id: 'm6',
      account: 'a1',
      date: '2026-04-01',
      label: 'Supermercato Aprile',
      cents: -3000,
      kind: 'expense',
    },
  ]

  assert.equal(hasActiveMovementFilters(EMPTY_MOVEMENT_FILTERS), false)

  // Unfiltered totals exclude transfers from income and expenses.
  const all = derivePeriodMovements(movements, EMPTY_MOVEMENT_FILTERS)
  assert.equal(all.period.length, 6)
  assert.equal(all.periodIncome, 240_000)
  assert.equal(all.periodExpenses, 13_750)
  assert.equal(all.periodNet, 226_250)

  // Case-insensitive search across all accounts.
  const searchOnly = derivePeriodMovements(movements, {
    ...EMPTY_MOVEMENT_FILTERS,
    query: '  supermercato ',
  })
  assert.equal(hasActiveMovementFilters({ ...EMPTY_MOVEMENT_FILTERS, query: 'supermercato' }), true)
  assert.deepEqual(
    searchOnly.sortedPeriod.map((m) => m.id),
    ['m6', 'm2', 'm1'],
  )
  assert.equal(searchOnly.periodIncome, 0)
  assert.equal(searchOnly.periodExpenses, 13_750)
  assert.equal(searchOnly.periodNet, -13_750)

  // Combine search + account + kind + date range (logical AND).
  const combinedFilters = {
    query: 'SUPERMERCATO',
    account: 'a1',
    kind: 'expense' as const,
    from: '2026-03-01',
    through: '2026-03-31',
  }
  const combined = derivePeriodMovements(movements, combinedFilters)
  assert.deepEqual(
    combined.sortedPeriod.map((m) => m.id),
    ['m1'],
  )
  assert.equal(combined.periodIncome, 0)
  assert.equal(combined.periodExpenses, 6550)
  assert.equal(combined.periodNet, -6550)

  // Transfer filter matches transfers only and keeps income/expense totals at zero.
  const transfers = derivePeriodMovements(movements, {
    ...EMPTY_MOVEMENT_FILTERS,
    kind: 'transfer',
  })
  assert.deepEqual(
    transfers.sortedPeriod.map((m) => m.id),
    ['m4', 'm5'],
  )
  assert.equal(transfers.periodIncome, 0)
  assert.equal(transfers.periodExpenses, 0)
  assert.equal(transfers.periodNet, 0)
})

test('buildPrivateLedgerCopilotContext includes income, net cashflow, and active filters when provided', () => {
  const ledger: Ledger = {
    accounts: [
      { id: 'a1', name: 'Carta ING', provider: 'ING', opening: 100_000 },
      { id: 'a2', name: 'Revolut', provider: 'Revolut', opening: 50_000 },
    ],
    movements: [
      {
        id: 'm1',
        account: 'a1',
        date: '2026-03-10',
        label: 'Supermercato',
        cents: -5000,
        kind: 'expense',
      },
      {
        id: 'm2',
        account: 'a1',
        date: '2026-03-15',
        label: 'Rimborso supermercato',
        cents: 1500,
        kind: 'income',
      },
    ],
    spaces: [],
  }
  const filters = {
    query: 'supermercato',
    account: 'a1',
    kind: '' as const,
    from: '2026-03-01',
    through: '2026-03-31',
  }
  const derived = derivePeriodMovements(ledger.movements, filters)
  const money = (c: number) => `${(c / 100).toFixed(2)} €`
  const accountNames = buildAccountNames(ledger.accounts)
  const totals = buildAccountMovementTotals(ledger.movements)
  const parsed = JSON.parse(
    buildPrivateLedgerCopilotContext({
      page: 'Spese',
      ledger,
      from: filters.from,
      through: filters.through,
      filters,
      periodCount: derived.period.length,
      periodIncome: derived.periodIncome,
      periodExpenses: derived.periodExpenses,
      periodNet: derived.periodNet,
      sortedPeriod: derived.sortedPeriod,
      accountName: (id) => accountNames.get(id) ?? 'Conto',
      balance: (id, opening) => opening + (totals.get(id) ?? 0),
      money,
    }),
  )
  assert.deepEqual(parsed.periodo, {
    dal: '2026-03-01',
    al: '2026-03-31',
    ricerca: 'supermercato',
    conto: 'Carta ING',
    numeroMovimenti: 2,
    entrate: '15.00 €',
    uscite: '50.00 €',
    flussoNetto: '-35.00 €',
  })
})

test('bulk operations reassign accounts, normalize signs on kind change, delete rows, and prune selections', () => {
  const ledger: Ledger = {
    accounts: [
      { id: 'a1', name: 'ING', provider: 'ING', opening: 100_000 },
      { id: 'a2', name: 'Revolut', provider: 'Revolut', opening: 20_000 },
    ],
    movements: [
      {
        id: 'm1',
        account: 'a1',
        date: '2026-03-01',
        label: 'Spesa 1',
        cents: -2500,
        kind: 'expense',
      },
      {
        id: 'm2',
        account: 'a1',
        date: '2026-03-02',
        label: 'Entrata 1',
        cents: 8000,
        kind: 'income',
      },
      {
        id: 'm3',
        account: 'a2',
        date: '2026-03-03',
        label: 'Giroconto',
        cents: -3000,
        kind: 'transfer',
      },
    ],
    spaces: [],
  }

  // Prune selection removes IDs hidden by filters.
  const pruned = pruneSelectedMovementIds(new Set(['m1', 'm2', 'm3']), [
    ledger.movements[0],
    ledger.movements[2],
  ])
  assert.deepEqual([...pruned], ['m1', 'm3'])

  // Bulk account change updates only selected rows and shifts account balances.
  const moved = applyBulkAccountChange(ledger, new Set(['m1', 'm2']), 'a2')
  assert.equal(moved.movements.find((m) => m.id === 'm1')?.account, 'a2')
  assert.equal(moved.movements.find((m) => m.id === 'm2')?.account, 'a2')
  assert.equal(moved.movements.find((m) => m.id === 'm3')?.account, 'a2')
  const movedTotals = buildAccountMovementTotals(moved.movements)
  assert.equal(movedTotals.get('a1') ?? 0, 0)
  assert.equal(movedTotals.get('a2') ?? 0, 2500)

  // Invalid target account leaves ledger unchanged.
  assert.equal(applyBulkAccountChange(ledger, new Set(['m1']), 'non-existent'), ledger)

  // Bulk kind change to income normalizes signs to positive.
  const asIncome = applyBulkKindChange(ledger, new Set(['m1', 'm3']), 'income')
  assert.deepEqual(
    asIncome.movements.find((m) => m.id === 'm1'),
    {
      ...ledger.movements[0],
      kind: 'income',
      cents: 2500,
    },
  )
  assert.deepEqual(
    asIncome.movements.find((m) => m.id === 'm3'),
    {
      ...ledger.movements[2],
      kind: 'income',
      cents: 3000,
    },
  )
  assert.deepEqual(
    asIncome.movements.find((m) => m.id === 'm2'),
    ledger.movements[1],
  )

  // Bulk kind change to expense normalizes signs to negative.
  const asExpense = applyBulkKindChange(ledger, new Set(['m2']), 'expense')
  assert.deepEqual(
    asExpense.movements.find((m) => m.id === 'm2'),
    {
      ...ledger.movements[1],
      kind: 'expense',
      cents: -8000,
    },
  )

  // Bulk delete removes only selected rows.
  const deleted = applyBulkDelete(ledger, new Set(['m1', 'm3']))
  assert.deepEqual(
    deleted.movements.map((m) => m.id),
    ['m2'],
  )
})

test('computeNetWorth with precomputed accountMovementTotals outperforms fallback scan at 5,000 movements', () => {
  const ledger = makeSyntheticLedger(5_000, 5)
  const precomputedTotals = buildAccountMovementTotals(ledger.movements)

  // Warm up JIT for fair comparison.
  for (let i = 0; i < 20; i++) {
    assert.deepEqual(computeNetWorth(ledger, precomputedTotals), computeNetWorth(ledger))
  }

  const iterations = 100
  let fallbackMs = 0
  let precomputedMs = 0
  let fallbackSummary = computeNetWorth(ledger)
  let precomputedSummary = computeNetWorth(ledger, precomputedTotals)

  for (let i = 0; i < iterations; i++) {
    const tFallback = performance.now()
    fallbackSummary = computeNetWorth(ledger)
    fallbackMs += performance.now() - tFallback

    const tPrecomputed = performance.now()
    precomputedSummary = computeNetWorth(ledger, precomputedTotals)
    precomputedMs += performance.now() - tPrecomputed
  }

  assert.deepEqual(precomputedSummary, fallbackSummary)
  assert.ok(
    precomputedMs < fallbackMs * 0.5,
    `Expected computeNetWorth with precomputed totals (${precomputedMs.toFixed(2)} ms over ${iterations} runs) to be at least 50% faster than fallback scan (${fallbackMs.toFixed(2)} ms)`,
  )
})

test('derivePeriodMovements filters by query (label, date, resolved account name), accountId, and kind', () => {
  const accounts = [
    { id: 'a1', name: 'Conto ING', provider: 'ING', opening: 100_000 },
    { id: 'a2', name: 'Revolut', provider: 'Revolut', opening: 50_000 },
  ]
  const accountNames = buildAccountNames(accounts)
  const movements: Movement[] = [
    {
      id: 'm1',
      account: 'a1',
      date: '2026-01-19',
      label: 'Abbonamento Trasporti',
      cents: -3_900,
      kind: 'expense',
    },
    {
      id: 'm2',
      account: 'a2',
      date: '2026-01-17',
      label: 'Cena Trattoria Roma',
      cents: -5_000,
      kind: 'expense',
    },
    {
      id: 'm3',
      account: 'a1',
      date: '2026-01-16',
      label: 'Stipendio Gennaio',
      cents: 245_000,
      kind: 'income',
    },
    {
      id: 'm4',
      account: 'a2',
      date: '2026-01-15',
      label: 'Giroconto risparmio',
      cents: 10_000,
      kind: 'transfer',
    },
    {
      id: 'm5',
      account: 'unknown',
      date: '2026-01-10',
      label: 'Altro movimento',
      cents: -1_500,
      kind: 'expense',
    },
  ]

  // Query by label (case-insensitive, trimmed)
  const byLabel = derivePeriodMovements(movements, '', '', { query: '  trattoria ', accountNames })
  assert.deepEqual(
    byLabel.sortedPeriod.map((m) => m.id),
    ['m2'],
  )
  assert.equal(byLabel.periodExpenses, 5_000)

  // Query by date substring
  const byDate = derivePeriodMovements(movements, '', '', { query: '2026-01-16', accountNames })
  assert.deepEqual(
    byDate.sortedPeriod.map((m) => m.id),
    ['m3'],
  )
  assert.equal(byDate.periodExpenses, 0)

  // Query by resolved account name (case-insensitive)
  const byAccountName = derivePeriodMovements(movements, '', '', { query: 'revolut', accountNames })
  assert.deepEqual(
    byAccountName.sortedPeriod.map((m) => m.id),
    ['m2', 'm4'],
  )
  assert.equal(byAccountName.periodExpenses, 5_000)

  // Query matching fallback account name 'Conto' for unknown account id
  const byFallbackAccount = derivePeriodMovements(movements, '', '', {
    query: 'conto',
    accountNames,
  })
  assert.deepEqual(
    byFallbackAccount.sortedPeriod.map((m) => m.id),
    ['m1', 'm3', 'm4', 'm5'],
  )

  // Filter by accountId
  const byAccountId = derivePeriodMovements(movements, '', '', { accountId: 'a1', accountNames })
  assert.deepEqual(
    byAccountId.sortedPeriod.map((m) => m.id),
    ['m1', 'm3'],
  )
  assert.equal(byAccountId.periodExpenses, 3_900)

  // Filter by kind
  const byKind = derivePeriodMovements(movements, '', '', { kind: 'transfer', accountNames })
  assert.deepEqual(
    byKind.sortedPeriod.map((m) => m.id),
    ['m4'],
  )
  assert.equal(byKind.periodExpenses, 0)

  // Combined filters: date range + accountId + kind + query
  const combined = derivePeriodMovements(movements, '2026-01-16', '2026-01-19', {
    query: 'ing',
    accountId: 'a1',
    kind: 'expense',
    accountNames,
  })
  assert.deepEqual(
    combined.sortedPeriod.map((m) => m.id),
    ['m1'],
  )
  assert.equal(combined.periodExpenses, 3_900)

  // Zero-match filter state
  const empty = derivePeriodMovements(movements, '2026-01-01', '2026-01-31', {
    query: 'nessuna-corrispondenza',
    accountNames,
  })
  assert.deepEqual(empty.sortedPeriod, [])
  assert.equal(empty.period.length, 0)
  assert.equal(empty.periodExpenses, 0)
})

test('buildAccountMovementStats matches buildAccountMovementTotals and per-account filter counts', () => {
  const accounts = [
    { id: 'a1', name: 'ING Principale', provider: 'ING', opening: 100_000 },
    { id: 'a2', name: 'Revolut', provider: 'Revolut', opening: 0 },
    { id: 'a3', name: 'Conto Vuoto', provider: 'Altro', opening: 5_000 },
  ]
  const movements: Movement[] = [
    {
      id: 'm1',
      account: 'a1',
      date: '2026-03-10',
      label: 'Affitto',
      cents: -80_000,
      kind: 'expense',
    },
    { id: 'm2', account: 'a1', date: '2026-03-11', label: 'Spesa', cents: -4_525, kind: 'expense' },
    {
      id: 'm3',
      account: 'a2',
      date: '2026-03-12',
      label: 'Stipendio',
      cents: 210_000,
      kind: 'income',
    },
    {
      id: 'm4',
      account: 'a2',
      date: '2026-03-13',
      label: 'Giroconto',
      cents: -10_000,
      kind: 'transfer',
    },
    {
      id: 'm5',
      account: 'orphaned-account',
      date: '2026-02-01',
      label: 'Vecchio',
      cents: -1_200,
      kind: 'expense',
    },
  ]

  const stats = buildAccountMovementStats(movements)
  const expectedTotals = buildAccountMovementTotals(movements)
  assert.deepEqual(stats.totals, expectedTotals)

  for (const id of [...accounts.map((a) => a.id), 'orphaned-account', 'non-existent']) {
    const baselineCount = movements.filter((m) => m.account === id).length
    assert.equal(stats.counts.get(id) ?? 0, baselineCount)
  }
  assert.equal(stats.counts.get('a3'), undefined)
  assert.equal(stats.counts.get('a3') ?? 0, 0)
  assert.equal(stats.counts.get('orphaned-account'), 1)
  assert.equal(stats.totals.get('orphaned-account'), -1_200)

  const emptyStats = buildAccountMovementStats([])
  assert.equal(emptyStats.totals.size, 0)
  assert.equal(emptyStats.counts.size, 0)
})

test('countUncategorizedMovements excludes transfers and counts missing, empty, or orphaned categoryId values', () => {
  const categories: Category[] = [
    { id: 'cat-food', name: 'Alimentari', color: 'forest' },
    { id: 'cat-home', name: 'Casa', color: 'slate' },
  ]
  const categoryMap = buildCategoryMap(categories)
  const movements: Movement[] = [
    {
      id: 'm1',
      account: 'a1',
      date: '2026-03-01',
      label: 'Supermercato',
      cents: -4_200,
      kind: 'expense',
      categoryId: 'cat-food',
    },
    { id: 'm2', account: 'a1', date: '2026-03-02', label: 'Bar', cents: -350, kind: 'expense' },
    {
      id: 'm3',
      account: 'a1',
      date: '2026-03-03',
      label: 'Vuota',
      cents: -900,
      kind: 'expense',
      categoryId: '',
    },
    {
      id: 'm4',
      account: 'a1',
      date: '2026-03-04',
      label: 'Categoria eliminata',
      cents: -1_500,
      kind: 'expense',
      categoryId: 'cat-deleted',
    },
    {
      id: 'm5',
      account: 'a1',
      date: '2026-03-05',
      label: 'Rimborso senza categoria',
      cents: 2_500,
      kind: 'income',
    },
    {
      id: 'm6',
      account: 'a1',
      date: '2026-03-06',
      label: 'Rimborso categorizzato',
      cents: 3_000,
      kind: 'income',
      categoryId: 'cat-home',
    },
    {
      id: 'm7',
      account: 'a1',
      date: '2026-03-07',
      label: 'Giroconto senza categoria',
      cents: -10_000,
      kind: 'transfer',
    },
    {
      id: 'm8',
      account: 'a2',
      date: '2026-03-07',
      label: 'Giroconto orfano',
      cents: 10_000,
      kind: 'transfer',
      categoryId: 'cat-deleted',
    },
  ]

  const baselineCount = movements.filter(
    (m) => m.kind !== 'transfer' && (!m.categoryId || !categoryMap.has(m.categoryId)),
  ).length

  assert.equal(countUncategorizedMovements(movements, categoryMap), 4)
  assert.equal(countUncategorizedMovements(movements, categoryMap), baselineCount)
  assert.equal(countUncategorizedMovements(movements, new Map()), 6)
  assert.equal(countUncategorizedMovements([], categoryMap), 0)
})

test('buildAccountMovementStats lookup outperforms per-account movements.filter loops at 5,000 movements', () => {
  const ledger = makeSyntheticLedger(5_000, 6)
  const precomputedStats = buildAccountMovementStats(ledger.movements)

  // Warm up JIT for fair comparison.
  for (let i = 0; i < 20; i++) {
    const baselineCounts = ledger.accounts.map(
      (a) => ledger.movements.filter((m) => m.account === a.id).length,
    )
    const precomputedCounts = ledger.accounts.map((a) => precomputedStats.counts.get(a.id) ?? 0)
    assert.deepEqual(precomputedCounts, baselineCounts)
  }

  const iterations = 100
  let baselineMs = 0
  let precomputedMs = 0
  let baselineCounts: number[] = []
  let precomputedCounts: number[] = []

  for (let i = 0; i < iterations; i++) {
    const tBase = performance.now()
    baselineCounts = ledger.accounts.map(
      (a) => ledger.movements.filter((m) => m.account === a.id).length,
    )
    baselineMs += performance.now() - tBase

    const tOpt = performance.now()
    precomputedCounts = ledger.accounts.map((a) => precomputedStats.counts.get(a.id) ?? 0)
    precomputedMs += performance.now() - tOpt
  }

  assert.deepEqual(precomputedCounts, baselineCounts)
  assert.ok(
    precomputedMs < baselineMs * 0.2,
    `Expected precomputed accountMovementCounts lookup (${precomputedMs.toFixed(3)} ms over ${iterations} runs) to be at least 80% faster than per-account movements.filter (${baselineMs.toFixed(3)} ms)`,
  )
})

function extractCssRuleKeys(css: string): Array<{ mediaContext: string; selector: string }> {
  const results: Array<{ mediaContext: string; selector: string }> = []
  const atRuleStack: string[] = []
  const normalize = (value: string) =>
    value
      .replace(/\s+/g, ' ')
      .replace(/\s*,\s*/g, ', ')
      .trim()

  let i = 0
  let buffer = ''
  let quote: '"' | "'" | null = null

  const skipDeclarationBlock = () => {
    let depth = 1
    let innerQuote: '"' | "'" | null = null
    while (i < css.length && depth > 0) {
      const ch = css[i]
      if (innerQuote) {
        if (ch === '\\') {
          i += 2
          continue
        }
        if (ch === innerQuote) innerQuote = null
        i += 1
        continue
      }
      if (ch === '/' && css[i + 1] === '*') {
        const end = css.indexOf('*/', i + 2)
        i = end === -1 ? css.length : end + 2
        continue
      }
      if (ch === '"' || ch === "'") {
        innerQuote = ch
      } else if (ch === '{') {
        depth += 1
      } else if (ch === '}') {
        depth -= 1
      }
      i += 1
    }
  }

  while (i < css.length) {
    const ch = css[i]
    if (quote) {
      buffer += ch
      if (ch === '\\' && i + 1 < css.length) {
        buffer += css[i + 1]
        i += 2
        continue
      }
      if (ch === quote) quote = null
      i += 1
      continue
    }
    if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2)
      i = end === -1 ? css.length : end + 2
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      buffer += ch
      i += 1
      continue
    }
    if (ch === ';') {
      buffer = ''
      i += 1
      continue
    }
    if (ch === '{') {
      const prelude = normalize(buffer)
      buffer = ''
      i += 1
      if (prelude.startsWith('@')) {
        if (/^@(?:media|supports|layer|container)\b/i.test(prelude)) {
          atRuleStack.push(prelude)
        } else {
          skipDeclarationBlock()
        }
      } else if (prelude) {
        results.push({
          mediaContext: atRuleStack.join(' > '),
          selector: prelude,
        })
        skipDeclarationBlock()
      } else {
        skipDeclarationBlock()
      }
      continue
    }
    if (ch === '}') {
      buffer = ''
      if (atRuleStack.length > 0) atRuleStack.pop()
      i += 1
      continue
    }
    buffer += ch
    i += 1
  }

  return results
}

test('PrivateLedger.css contains no duplicate (mediaContext, selector) rules', () => {
  const css = readFileSync(new URL('../src/PrivateLedger.css', import.meta.url), 'utf8')
  const rules = extractCssRuleKeys(css)
  assert.ok(rules.length > 0, 'Expected PrivateLedger.css to contain parsed CSS rules')

  const seen = new Set<string>()
  const duplicates: string[] = []
  for (const { mediaContext, selector } of rules) {
    const key = `${mediaContext}::${selector}`
    if (seen.has(key)) {
      duplicates.push(mediaContext ? `${mediaContext} -> ${selector}` : selector)
    } else {
      seen.add(key)
    }
  }

  assert.deepEqual(
    duplicates,
    [],
    `Found duplicate CSS selectors in src/PrivateLedger.css:\n${duplicates.join('\n')}`,
  )
})

test('buildTransferPairMap matches findTransferPair for linked, non-transfer, orphaned, and multi-leg groups', () => {
  const movements: Movement[] = [
    {
      id: 't1-out',
      account: 'a1',
      date: '2026-03-01',
      label: 'Giroconto 1',
      cents: -10_000,
      kind: 'transfer',
      transferGroup: 'tg-1',
    },
    { id: 'e1', account: 'a1', date: '2026-03-02', label: 'Spesa', cents: -2_500, kind: 'expense' },
    {
      id: 't1-in',
      account: 'a2',
      date: '2026-03-01',
      label: 'Giroconto 1',
      cents: 10_000,
      kind: 'transfer',
      transferGroup: 'tg-1',
    },
    {
      id: 'orphan',
      account: 'a1',
      date: '2026-03-03',
      label: 'Orfano',
      cents: -5_000,
      kind: 'transfer',
      transferGroup: 'tg-orphan',
    },
    {
      id: 'multi-1',
      account: 'a1',
      date: '2026-03-04',
      label: 'Multi 1',
      cents: -3_000,
      kind: 'transfer',
      transferGroup: 'tg-multi',
    },
    {
      id: 'multi-2',
      account: 'a2',
      date: '2026-03-04',
      label: 'Multi 2',
      cents: 3_000,
      kind: 'transfer',
      transferGroup: 'tg-multi',
    },
    {
      id: 'multi-3',
      account: 'a3',
      date: '2026-03-04',
      label: 'Multi 3',
      cents: 3_000,
      kind: 'transfer',
      transferGroup: 'tg-multi',
    },
    {
      id: 'legacy-transfer',
      account: 'a2',
      date: '2026-03-05',
      label: 'Legacy',
      cents: -1_000,
      kind: 'transfer',
    },
  ]

  const transferPairs = buildTransferPairMap(movements)
  for (const movement of movements) {
    assert.equal(
      transferPairs.get(movement.id),
      findTransferPair(movements, movement),
      `Mismatch for movement ${movement.id}`,
    )
  }

  assert.equal(transferPairs.get('t1-out')?.id, 't1-in')
  assert.equal(transferPairs.get('t1-in')?.id, 't1-out')
  assert.equal(transferPairs.get('e1'), undefined)
  assert.equal(transferPairs.get('orphan'), undefined)
  assert.equal(transferPairs.get('legacy-transfer'), undefined)
  assert.equal(transferPairs.get('multi-1')?.id, 'multi-2')
  assert.equal(transferPairs.get('multi-2')?.id, 'multi-1')
  assert.equal(transferPairs.get('multi-3')?.id, 'multi-1')
  assert.equal(buildTransferPairMap([]).size, 0)
})

test('deriveVisibleSelection preserves order, prunes out-of-period IDs without mutation, and matches includes', () => {
  const selectedMovementIds = ['m4', 'm2', 'm-hidden-1', 'm1', 'm-hidden-2']
  const originalSnapshot = [...selectedMovementIds]
  const periodIds = new Set(['m1', 'm2', 'm3', 'm4'])

  const { visibleSelectedIds, visibleSelectedSet } = deriveVisibleSelection(
    selectedMovementIds,
    periodIds,
  )

  assert.deepEqual(visibleSelectedIds, ['m4', 'm2', 'm1'])
  assert.deepEqual(selectedMovementIds, originalSnapshot)
  for (const id of ['m1', 'm2', 'm3', 'm4', 'm-hidden-1', 'm-hidden-2', 'other']) {
    assert.equal(visibleSelectedSet.has(id), visibleSelectedIds.includes(id))
  }

  const emptySelected = deriveVisibleSelection([], periodIds)
  assert.deepEqual(emptySelected.visibleSelectedIds, [])
  assert.equal(emptySelected.visibleSelectedSet.size, 0)

  const emptyPeriod = deriveVisibleSelection(selectedMovementIds, new Set())
  assert.deepEqual(emptyPeriod.visibleSelectedIds, [])
  assert.equal(emptyPeriod.visibleSelectedSet.size, 0)
  assert.deepEqual(selectedMovementIds, originalSnapshot)
})

test('indexed visible selection and transfer pair lookups outperform linear scans at 5,000 movements', () => {
  const movementCount = 5_000
  const movements: Movement[] = []
  let groupIndex = 0
  for (let i = 0; i < movementCount; i++) {
    const dayOffset = Math.floor(i / 5)
    const year = 2020 + Math.floor(dayOffset / 336)
    const month = String((Math.floor(dayOffset / 28) % 12) + 1).padStart(2, '0')
    const day = String((dayOffset % 28) + 1).padStart(2, '0')
    const date = `${year}-${month}-${day}`

    // Place paired transfers throughout the ledger, including recent rows near the end.
    if (i % 4 === 0 && i + 1 < movementCount) {
      const transferGroup = `tg-${groupIndex++}`
      movements.push({
        id: `mov-${i}`,
        account: 'acc-0',
        date,
        label: `Giroconto ${groupIndex}`,
        cents: -15_000,
        kind: 'transfer',
        transferGroup,
      })
      movements.push({
        id: `mov-${i + 1}`,
        account: 'acc-1',
        date,
        label: `Giroconto ${groupIndex}`,
        cents: 15_000,
        kind: 'transfer',
        transferGroup,
      })
      i++
      continue
    }

    movements.push({
      id: `mov-${i}`,
      account: `acc-${i % 5}`,
      date,
      label: `Movimento ${i}`,
      cents: -((i % 100) * 100 + 50),
      kind: 'expense',
    })
  }

  const { period, sortedPeriod } = derivePeriodMovements(movements, '', '')
  const selectedMovementIds = sortedPeriod.map((m) => m.id)
  const pageItems = sortedPeriod.slice(0, 100)

  // Warm up JIT for fair comparison.
  for (let i = 0; i < 2; i++) {
    const pairs = buildTransferPairMap(movements)
    const ids = new Set(period.map((m) => m.id))
    const { visibleSelectedSet } = deriveVisibleSelection(selectedMovementIds, ids)
    pageItems.map((m) => ({ pairId: pairs.get(m.id)?.id, selected: visibleSelectedSet.has(m.id) }))
  }

  const tBaseStart = performance.now()
  const baselineVisibleSelected = selectedMovementIds.filter((id) =>
    period.some((m) => m.id === id),
  )
  const baselinePage = pageItems.map((m) => ({
    pairId: findTransferPair(movements, m)?.id,
    selected: baselineVisibleSelected.includes(m.id),
  }))
  const baselineMs = performance.now() - tBaseStart

  const tOptStart = performance.now()
  const transferPairs = buildTransferPairMap(movements)
  const periodIds = new Set(period.map((m) => m.id))
  const { visibleSelectedIds, visibleSelectedSet } = deriveVisibleSelection(
    selectedMovementIds,
    periodIds,
  )
  const optPage = pageItems.map((m) => ({
    pairId: transferPairs.get(m.id)?.id,
    selected: visibleSelectedSet.has(m.id),
  }))
  const optMs = performance.now() - tOptStart

  assert.deepEqual(visibleSelectedIds, baselineVisibleSelected)
  assert.deepEqual(optPage, baselinePage)
  assert.ok(
    optMs < baselineMs * 0.2,
    `Expected indexed selection and transfer lookups (${optMs.toFixed(2)} ms) to be at least 80% faster than linear scans (${baselineMs.toFixed(2)} ms)`,
  )
})

test('derivePeriodMovements searches notes, filters by #tag chips, and exposes note/tag in copilot context', () => {
  const accounts = [
    { id: 'a1', name: 'Conto ING', provider: 'ING', opening: 100_000 },
    { id: 'a2', name: 'Revolut', provider: 'Revolut', opening: 50_000 },
  ]
  const accountNames = buildAccountNames(accounts)
  const movements: Movement[] = [
    {
      id: 'm1',
      account: 'a1',
      date: '2026-12-01',
      label: 'Treno Roma',
      cents: -4_850,
      kind: 'expense',
      notes: 'Biglietti trasferta #viaggio-roma #rimborso',
    },
    {
      id: 'm2',
      account: 'a2',
      date: '2026-12-02',
      label: 'Hotel Centro',
      cents: -12_000,
      kind: 'expense',
      notes: 'Prenotazione hotel #viaggio-roma',
    },
    {
      id: 'm3',
      account: 'a1',
      date: '2026-12-03',
      label: 'Abbonamento',
      cents: -3_900,
      kind: 'expense',
      notes: 'Rinnovo mensile #lavoro',
    },
    { id: 'm4', account: 'a2', date: '2026-12-04', label: 'Spesa', cents: -2_500, kind: 'expense' },
  ]

  // Search by word inside notes across all accounts
  const byNoteText = derivePeriodMovements(movements, '', '', {
    query: 'prenotazione',
    accountNames,
  })
  assert.deepEqual(
    byNoteText.sortedPeriod.map((m) => m.id),
    ['m2'],
  )
  assert.equal(byNoteText.periodExpenses, 12_000)

  // Filter by single #tag chip
  const bySingleTag = derivePeriodMovements(movements, '', '', {
    tags: ['#viaggio-roma'],
    accountNames,
  })
  assert.deepEqual(
    bySingleTag.sortedPeriod.map((m) => m.id),
    ['m2', 'm1'],
  )
  assert.equal(bySingleTag.periodExpenses, 16_850)

  // Filter by multiple #tag chips (AND semantics)
  const byMultiTag = derivePeriodMovements(movements, '', '', {
    tags: ['#viaggio-roma', '#rimborso'],
    accountNames,
  })
  assert.deepEqual(
    byMultiTag.sortedPeriod.map((m) => m.id),
    ['m1'],
  )
  assert.equal(byMultiTag.periodExpenses, 4_850)

  // Copilot context includes note and extracted tag array when present, omits when absent
  const ledger: Ledger = { accounts, movements, spaces: [] }
  const contextJson = buildPrivateLedgerCopilotContext({
    page: 'Spese',
    ledger,
    from: '',
    through: '',
    periodCount: movements.length,
    periodExpenses: 23_250,
    sortedPeriod: [...movements].sort((a, b) => b.date.localeCompare(a.date)),
    accountName: (id) => accountNames.get(id) ?? 'Conto',
    balance: (_id, opening) => opening,
    money: (c) => `${(c / 100).toFixed(2)} €`,
  })
  const parsed = JSON.parse(contextJson) as {
    movimentiRecenti: Array<{ descrizione: string; note?: string; tag?: string[] }>
  }
  const treno = parsed.movimentiRecenti.find((item) => item.descrizione === 'Treno Roma')
  const spesa = parsed.movimentiRecenti.find((item) => item.descrizione === 'Spesa')
  assert.equal(treno?.note, 'Biglietti trasferta #viaggio-roma #rimborso')
  assert.deepEqual(treno?.tag, ['#viaggio-roma', '#rimborso'])
  assert.equal(spesa?.note, undefined)
  assert.equal(spesa?.tag, undefined)
})

test('the copilot context says why category spending is missing for a foreign account without a rate', () => {
  const ledger: Ledger = {
    accounts: [{ id: 'usd', name: 'Conto USD', provider: 'Demo', opening: 0, currency: 'USD' }],
    movements: [
      {
        id: 'm1',
        account: 'usd',
        date: '2026-12-02',
        label: 'Libri',
        cents: -2_000,
        kind: 'expense',
        categoryId: 'c1',
      },
    ],
    spaces: [],
    categories: [{ id: 'c1', name: 'Cultura' }],
  }
  const filters = {
    query: '',
    account: 'usd',
    kind: '' as const,
    from: '2026-12-01',
    through: '2026-12-31',
  }
  const context = (current: Ledger) => {
    const derived = derivePeriodMovements(current.movements, filters)
    return buildPrivateLedgerCopilotContext({
      page: 'Spese',
      ledger: current,
      from: filters.from,
      through: filters.through,
      filters,
      periodCount: derived.period.length,
      periodIncome: derived.periodIncome,
      periodExpenses: derived.periodExpenses,
      periodNet: derived.periodNet,
      periodExpensesCurrency: 'USD',
      sortedPeriod: derived.sortedPeriod,
      accountName: () => 'Conto USD',
      balance: (_id, opening) => opening,
      money: (cents) => `${cents} €`,
    })
  }
  assert.match(context(ledger), /manca il tasso di cambio USD\/EUR/)
  assert.doesNotMatch(
    context({ ...ledger, fxRatesToEur: { USD: { rate: 0.9, updatedAt: '2026-12-01' } } }),
    /manca il tasso di cambio/,
  )
})
