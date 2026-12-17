import { test } from 'node:test'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import type { Ledger, Movement } from '../src/ledgerVault.ts'
import {
  buildAccountMovementTotals,
  buildAccountNames,
  buildPrivateLedgerCopilotContext,
  derivePeriodMovements,
  reconcileAccountBalance,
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
    const cents = kind === 'income' ? 250_000 : kind === 'transfer' ? (i % 2 === 0 ? -15_000 : 15_000) : -((i % 100) * 100 + 55)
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
      { id: 'm1', account: 'a1', date: '2026-03-10', label: 'Affitto', cents: -80_000, kind: 'expense' },
      { id: 'm2', account: 'a1', date: '2026-03-10', label: 'Spesa', cents: -4_525, kind: 'expense' },
      { id: 'm3', account: 'a2', date: '2026-03-15', label: 'Stipendio', cents: 210_000, kind: 'income' },
      { id: 'm4', account: 'a1', date: '2026-03-10', label: 'Caffe', cents: -180, kind: 'expense' },
      { id: 'm5', account: 'missing', date: '2026-02-01', label: 'Vecchio', cents: -1_200, kind: 'expense' },
      { id: 'm6', account: 'a2', date: '2026-03-12', label: 'Giroconto', cents: -10_000, kind: 'transfer' },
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

  const baselineMoney = (c: number) => new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format(c / 100)
  const hoistedFormat = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' })
  const hoistedMoney = (c: number) => hoistedFormat.format(c / 100)

  for (const sample of [0, -1, 1, 123456, -98765432, 4200]) {
    assert.equal(hoistedMoney(sample), baselineMoney(sample))
  }

  const accountNames = buildAccountNames(ledger.accounts)
  const accountName = (id: string) => accountNames.get(id) ?? 'Conto'
  const baselineAccountName = (id: string) => ledger.accounts.find(a => a.id === id)?.name ?? 'Conto'

  for (const id of ['a1', 'a2', 'a3', 'missing']) {
    assert.equal(accountName(id), baselineAccountName(id))
  }
  assert.equal(accountName('a1'), 'ING Principale')
  assert.equal(accountName('missing'), 'Conto')

  const movementTotals = buildAccountMovementTotals(ledger.movements)
  const balance = (id: string, opening: number) => opening + (movementTotals.get(id) ?? 0)
  const baselineBalance = (id: string, opening: number) =>
    opening + ledger.movements.filter(m => m.account === id).reduce((sum, m) => sum + m.cents, 0)

  for (const account of ledger.accounts) {
    assert.equal(balance(account.id, account.opening), baselineBalance(account.id, account.opening))
  }

  for (const [from, through] of [
    ['', ''],
    ['2026-03-01', ''],
    ['', '2026-03-12'],
    ['2026-03-10', '2026-03-12'],
  ] as const) {
    const baselinePeriod = ledger.movements.filter(m => (!from || m.date >= from) && (!through || m.date <= through))
    const baselineExpenses = baselinePeriod.filter(m => m.kind === 'expense').reduce((sum, m) => sum - m.cents, 0)
    const baselineSorted = [...baselinePeriod].sort((a, b) => b.date.localeCompare(a.date))

    const derived = derivePeriodMovements(ledger.movements, from, through)
    assert.equal(derived.period.length, baselinePeriod.length)
    assert.equal(derived.periodExpenses, baselineExpenses)
    assert.deepEqual(
      derived.sortedPeriod.map(m => m.id),
      baselineSorted.map(m => m.id),
    )

    // Equal-date movements must retain their original relative order (m1, m2, m4).
    const march10 = derived.sortedPeriod.filter(m => m.date === '2026-03-10').map(m => m.id)
    if (march10.length > 0) assert.deepEqual(march10, ['m1', 'm2', 'm4'])

    for (const page of ['Panoramica', 'Conti', 'Spese', 'Condivisi'] as const) {
      const baselineCopilot = JSON.stringify(page === 'Condivisi'
        ? { spazi: ledger.spaces }
        : {
          conti: ledger.accounts.map(a => ({ nome: a.name, saldo: baselineMoney(baselineBalance(a.id, a.opening)) })),
          ...(page !== 'Conti' && {
            periodo: { dal: from || null, al: through || null, numeroMovimenti: baselinePeriod.length, uscite: baselineMoney(baselineExpenses) },
            movimentiRecenti: [...baselinePeriod].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 12).map(m => ({
              data: m.date,
              descrizione: m.label,
              conto: baselineAccountName(m.account),
              importo: baselineMoney(m.cents),
              tipo: m.kind,
            })),
          }),
        })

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

      assert.equal(derivedCopilot, baselineCopilot)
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
    sortedPeriod.map(m => `${m.date} · ${m.label} · ${names.get(m.account) ?? 'Conto'} · ${hoistedMoney(m.cents)}`)
    assert.ok(totals.size > 0)
  }

  const tBaseStart = performance.now()
  const baselineMoney = (c: number) => new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format(c / 100)
  const baselineAccountName = (id: string) => ledger.accounts.find(a => a.id === id)?.name ?? 'Conto'
  const baselineBalance = (id: string, opening: number) =>
    opening + ledger.movements.filter(m => m.account === id).reduce((sum, m) => sum + m.cents, 0)
  const baselinePeriod = ledger.movements.filter(m => (!from || m.date >= from) && (!through || m.date <= through))
  const baselineExpenses = baselinePeriod.filter(m => m.kind === 'expense').reduce((sum, m) => sum - m.cents, 0)
  const baselineCards = ledger.accounts.map(a => baselineMoney(baselineBalance(a.id, a.opening)))
  const baselineRows = [...baselinePeriod]
    .sort((a, b) => b.date.localeCompare(a.date))
    .map(m => `${m.date} · ${m.label} · ${baselineAccountName(m.account)} · ${baselineMoney(m.cents)}`)
  const baselineCopilot = JSON.stringify({
    conti: ledger.accounts.map(a => ({ nome: a.name, saldo: baselineMoney(baselineBalance(a.id, a.opening)) })),
    periodo: { dal: from || null, al: through || null, numeroMovimenti: baselinePeriod.length, uscite: baselineMoney(baselineExpenses) },
    movimentiRecenti: [...baselinePeriod].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 12).map(m => ({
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
  const optCards = ledger.accounts.map(a => hoistedMoney(a.opening + (totals.get(a.id) ?? 0)))
  const optHeader = hoistedMoney(periodExpenses)
  const optRows = sortedPeriod.map(m => `${m.date} · ${m.label} · ${names.get(m.account) ?? 'Conto'} · ${hoistedMoney(m.cents)}`)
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
    accounts: [
      { id: 'ing', name: 'Conto ING', provider: 'ING', opening: 500_000 },
    ],
    movements: [
      { id: 'm1', account: 'ing', date: '2026-12-10', label: 'Esselunga', cents: -25_000, kind: 'expense' },
      { id: 'm2', account: 'ing', date: '2026-12-14', label: 'Ricarica Revolut', cents: -50_000, kind: 'transfer' },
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
