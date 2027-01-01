import test from 'node:test'
import assert from 'node:assert/strict'
import * as derivations from '../src/privateLedgerDerivations.ts'
import * as imports from '../src/historyImport.ts'
import * as operations from '../src/ledgerOperations.ts'
import { accountBalanceCents } from '../src/netWorth.ts'
import type { Ledger, Movement } from '../src/ledgerVault.ts'

const accounts = () => [
  { id: 'a', name: 'Conto finto A', provider: 'finta', opening: 100_000 },
  { id: 'b', name: 'Conto finto B', provider: 'finta', opening: 100_000 },
]
const row = (
  id: string,
  account: string,
  date: string,
  cents: number,
  kind: Movement['kind'],
  label = 'riga finta',
): Movement => ({ id, account, date, label, cents, kind })
const ledgerWith = (...movements: Movement[]): Ledger => ({
  accounts: accounts(),
  spaces: [],
  movements,
})
const total = (ledger: Ledger) =>
  ledger.accounts.reduce((sum, a) => sum + a.opening, 0) +
  ledger.movements.reduce((sum, m) => sum + m.cents, 0)

test('reconciliation compares the statement with the balance at its date', () => {
  const ledger = ledgerWith(
    row('1', 'a', '2026-12-01', -10_000, 'expense'),
    row('2', 'a', '2026-12-20', -20_000, 'expense'),
  )
  const same = derivations.reconcileAccountBalance(ledger, {
    accountId: 'a',
    statementBalanceCents: 90_000,
    statementDate: '2026-12-10',
  })
  assert.equal(same.diffCents, 0)
  assert.equal(same.ledger.movements.length, 2)

  const real = derivations.reconcileAccountBalance(ledger, {
    accountId: 'a',
    statementBalanceCents: 89_000,
    statementDate: '2026-12-10',
  })
  assert.equal(real.diffCents, -1_000)
  assert.equal(accountBalanceCents(real.ledger, 'a'), 69_000)
})

async function importRows(rows: string[], existing: Movement[] = [], account = 'a') {
  return imports.prepareHistoryWithOptions(
    ['Data,Descrizione,Importo,Type', ...rows, ''].join('\n'),
    account,
    existing,
  )
}

test('payments to others stay expenses when only a word suggests a transfer', async () => {
  const result = await importRows([
    '2026-12-02,Affitto a Proprietario Finto,-800.00,TRANSFER',
    '2026-12-03,Ricarica cellulare,-15.00,CARD_PAYMENT',
    '2026-12-04,Top-up abbonamento palestra,-30.00,CARD_PAYMENT',
    '2026-12-05,Spesa alimentari,-50.00,CARD_PAYMENT',
    '2026-12-06,Bonifico interno a Persona Finta,-20.00,CARD_PAYMENT',
  ])
  assert.equal(derivations.derivePeriodMovements(result.movements, '', '').periodExpenses, 91_500)
  assert.equal(result.transferCount, 0)
  // Proposed, not applied.
  assert.equal(result.suggestedTransferIds.length, 4)
})

test('a transfer is recognized from explicit wording or from the other side already recorded', async () => {
  const explicit = await importRows(['2026-12-02,Giroconto verso conto finto B,-500.00,BONIFICO'])
  assert.equal(explicit.movements[0].kind, 'transfer')
  assert.deepEqual(explicit.suggestedTransferIds, [])

  const other = row('other', 'b', '2026-12-02', 30_000, 'transfer')
  const paired = await importRows(
    [
      '2026-12-03,Ricarica conto finto B,-300.00,TOPUP',
      '2026-12-04,Ricarica conto finto B bis,-300.00,TOPUP',
    ],
    [other],
  )
  // One recorded counterpart proves one row only.
  assert.deepEqual(
    paired.movements.map((m) => m.kind),
    ['transfer', 'expense'],
  )

  for (const wrong of [
    row('same-account', 'a', '2026-12-02', 30_000, 'transfer'),
    row('far', 'b', '2026-11-02', 30_000, 'transfer'),
    row('amount', 'b', '2026-12-02', 30_001, 'transfer'),
    row('salary', 'b', '2026-12-02', 30_000, 'income'),
  ]) {
    const result = await importRows(['2026-12-03,Ricarica conto finto B,-300.00,TOPUP'], [wrong])
    assert.equal(result.movements[0].kind, 'expense', wrong.id)
  }
})

test('the preview only offers types that match the sign of the bank amount', () => {
  assert.deepEqual(imports.previewKindOptions(5_000), ['transfer', 'income'])
  assert.deepEqual(imports.previewKindOptions(-5_000), ['transfer', 'expense'])
})

const toTransfer = (
  ledger: Ledger,
  id: string,
  account: string,
  targetAccount: string,
  otherLeg?: string,
) =>
  operations.updateMovement(
    ledger,
    id,
    {
      account,
      date: '2026-12-01',
      label: 'Giroconto',
      amount: 50_000,
      kind: 'transfer',
      targetAccount,
      otherLeg,
    },
    { paired: 'new', transferGroup: 'g' },
  )

test('choosing the other account links the row that is already there', () => {
  const ledger = ledgerWith(
    row('out', 'a', '2026-12-01', -50_000, 'transfer'),
    row('in', 'b', '2026-12-02', 50_000, 'income', 'arrivo'),
  )
  for (const [id, account, target, otherLeg] of [
    ['out', 'a', 'b', 'in'],
    ['in', 'b', 'a', undefined],
  ] as const) {
    const linked = toTransfer(ledger, id, account, target, otherLeg)
    assert.equal(linked.movements.length, 2)
    assert.equal(total(linked), total(ledger))
    assert.deepEqual(
      linked.movements.map((m) => [m.account, m.cents, m.kind, m.transferGroup]),
      [
        ['a', -50_000, 'transfer', 'g'],
        ['b', 50_000, 'transfer', 'g'],
      ],
    )
  }
})

test('an incoming row keeps its sign when the other account is chosen', () => {
  const ledger = ledgerWith(row('in', 'b', '2026-12-01', 50_000, 'transfer'))
  const result = toTransfer(ledger, 'in', 'b', 'a')
  assert.deepEqual(
    result.movements.map((m) => [m.id, m.account, m.cents]),
    [
      ['in', 'b', 50_000],
      ['new', 'a', -50_000],
    ],
  )
})

test('unrelated rows are not linked, and opening or saving old rows changes nothing', () => {
  const ledger = ledgerWith(
    row('out', 'a', '2026-12-01', -50_000, 'transfer'),
    row('far', 'b', '2026-11-01', 50_000, 'income'),
    row('adj', 'b', '2026-12-01', 50_000, 'adjustment'),
  )
  const result = toTransfer(ledger, 'out', 'a', 'b')
  assert.equal(result.movements.length, 4)
  assert.deepEqual(result.movements.slice(1, 3), ledger.movements.slice(1, 3))
})

test('an earlier statement does not count the same missing expense twice', () => {
  const start = ledgerWith()
  const later = derivations.reconcileAccountBalance(start, {
    accountId: 'a',
    statementBalanceCents: 95_000,
    statementDate: '2026-12-20',
  })
  const earlier = derivations.reconcileAccountBalance(later.ledger, {
    accountId: 'a',
    statementBalanceCents: 95_000,
    statementDate: '2026-12-10',
  })
  assert.equal(earlier.diffCents, -5_000)
  assert.equal(earlier.later?.date, '2026-12-20')
  assert.equal(accountBalanceCents(earlier.ledger, 'a'), 95_000)
  assert.deepEqual(
    earlier.ledger.movements.map((m) => [m.date, m.cents]),
    [['2026-12-10', -5_000]],
  )
  assert.equal(earlier.ledger.accounts[0].lastReconciledAt, '2026-12-20')
  assert.equal(earlier.ledger.accounts[0].lastReconciledBalanceCents, 95_000)

  // Only a part of the later difference was already missing.
  const part = derivations.reconcileAccountBalance(later.ledger, {
    accountId: 'a',
    statementBalanceCents: 98_000,
    statementDate: '2026-12-10',
  })
  assert.deepEqual(
    part.ledger.movements.map((m) => [m.date, m.cents]),
    [
      ['2026-12-20', -3_000],
      ['2026-12-10', -2_000],
    ],
  )
})

test('every verified balance holds after an earlier check, also without a later adjustment', () => {
  const start = ledgerWith(row('1', 'a', '2026-12-15', -10_000, 'expense'))
  const later = derivations.reconcileAccountBalance(start, {
    accountId: 'a',
    statementBalanceCents: 90_000,
    statementDate: '2026-12-20',
  })
  assert.equal(later.diffCents, 0)
  const earlier = derivations.reconcileAccountBalance(later.ledger, {
    accountId: 'a',
    statementBalanceCents: 97_000,
    statementDate: '2026-12-10',
  })
  assert.equal(derivations.accountBalanceAt(earlier.ledger, 'a', '2026-12-10'), 97_000)
  assert.equal(derivations.accountBalanceAt(earlier.ledger, 'a', '2026-12-20'), 90_000)
})

test('a later check that no longer matches does not hold back an earlier one', () => {
  const later = derivations.reconcileAccountBalance(ledgerWith(), {
    accountId: 'a',
    statementBalanceCents: 95_000,
    statementDate: '2026-12-20',
  })
  const removed = operations.deleteMovement(later.ledger, later.adjustmentMovement!.id)
  const earlier = derivations.reconcileAccountBalance(removed, {
    accountId: 'a',
    statementBalanceCents: 99_000,
    statementDate: '2026-12-10',
  })
  assert.equal(earlier.later, null)
  assert.equal(accountBalanceCents(earlier.ledger, 'a'), 99_000)
  assert.equal(earlier.ledger.accounts[0].lastReconciledAt, '2026-12-10')
})

test('an expense added after a later check does not make an earlier check count the difference twice', () => {
  const later = derivations.reconcileAccountBalance(ledgerWith(), {
    accountId: 'a',
    statementBalanceCents: 95_000,
    statementDate: '2026-12-20',
  })
  for (const date of ['2026-12-20', '2026-12-15']) {
    const added = operations.addMovement(later.ledger, {
      account: 'a',
      date,
      label: 'Spesa finta',
      amount: 1_000,
      kind: 'expense',
    })
    const earlier = derivations.reconcileAccountBalance(added, {
      accountId: 'a',
      statementBalanceCents: 95_000,
      statementDate: '2026-12-10',
    })
    assert.equal(derivations.accountBalanceAt(earlier.ledger, 'a', '2026-12-10'), 95_000)
    assert.equal(accountBalanceCents(earlier.ledger, 'a'), 94_000)
    assert.equal(earlier.ledger.accounts[0].lastReconciledAt, '2026-12-20')
    assert.deepEqual(earlier.later, { date: '2026-12-20', balanceCents: 95_000, effect: 'stale' })
    const confirmed = derivations.reconcileAccountBalance(added, {
      accountId: 'a',
      statementBalanceCents: 100_000,
      statementDate: '2026-12-10',
    })
    assert.equal(confirmed.diffCents, 0)
    assert.equal(confirmed.ledger.accounts[0].lastReconciledAt, '2026-12-20')
  }
})

test('undoing a mistake made after a later check gives back the later verified balance', () => {
  for (const [opening, paid] of [
    [95_000, 100_000],
    [100_000, 100_000],
  ]) {
    const start = ledgerWith(row('rent', 'a', '2026-12-05', -10_000, 'expense', 'Affitto finto'))
    const later = derivations.reconcileAccountBalance(start, {
      accountId: 'a',
      statementBalanceCents: opening - 10_000,
      statementDate: '2026-12-20',
    }).ledger
    const extra = operations.addMovement(later, {
      account: 'a',
      date: '2026-12-05',
      label: 'Riga doppia',
      amount: 10_000,
      kind: 'expense',
    })
    for (const wrong of [extra, operations.deleteMovement(later, 'rent')]) {
      const earlier = derivations.reconcileAccountBalance(wrong, {
        accountId: 'a',
        statementBalanceCents: paid - 10_000,
        statementDate: '2026-12-10',
      })
      assert.equal(earlier.later?.effect, 'restored')
      assert.equal(derivations.accountBalanceAt(earlier.ledger, 'a', '2026-12-10'), paid - 10_000)
      assert.equal(
        derivations.accountBalanceAt(earlier.ledger, 'a', '2026-12-20'),
        opening - 10_000,
      )
      assert.equal(earlier.ledger.accounts[0].lastReconciledAt, '2026-12-20')
    }
  }
})

test('a real income with the same amount is linked only when the user says so', () => {
  const ledger = ledgerWith(
    row('out', 'a', '2026-12-01', -50_000, 'expense'),
    row('invoice', 'b', '2026-12-02', 50_000, 'income', 'Fattura finta'),
  )
  assert.throws(() => toTransfer(ledger, 'out', 'a', 'b'), /Fattura finta/)
  const separate = toTransfer(ledger, 'out', 'a', 'b', operations.NEW_TRANSFER_LEG)
  assert.equal(accountBalanceCents(separate, 'b'), 200_000)
  assert.equal(separate.movements.find((m) => m.id === 'invoice')?.kind, 'income')
  assert.equal(accountBalanceCents(toTransfer(ledger, 'out', 'a', 'b', 'invoice'), 'b'), 150_000)
  assert.throws(() => toTransfer(ledger, 'out', 'a', 'b', 'missing'), /non corrisponde/)
})

test('editing a linked pair keeps the date and text that belong to the other bank', () => {
  const ledger = ledgerWith(
    row('out', 'a', '2026-12-01', -50_000, 'transfer', 'uscita'),
    row('in', 'b', '2026-12-02', 50_000, 'transfer', 'arrivo'),
  )
  const linked = toTransfer(ledger, 'out', 'a', 'b')
  const edited = operations.updateMovement(linked, 'out', {
    account: 'a',
    date: '2026-12-03',
    label: 'uscita corretta',
    amount: 60_000,
    kind: 'transfer',
    targetAccount: 'b',
  })
  assert.deepEqual(
    edited.movements.map((m) => [m.date, m.label, m.cents]),
    [
      ['2026-12-03', 'uscita corretta', -60_000],
      ['2026-12-02', 'arrivo', 60_000],
    ],
  )
})

test('a verified balance is flagged when the ledger changes before its date', () => {
  const checked = derivations.reconcileAccountBalance(
    ledgerWith(row('1', 'a', '2026-12-01', -10_000, 'expense')),
    { accountId: 'a', statementBalanceCents: 90_000, statementDate: '2026-12-10' },
  ).ledger
  const outdated = (ledger: Ledger) =>
    derivations.isVerifiedBalanceOutdated(ledger, ledger.accounts[0])
  assert.equal(outdated(checked), false)
  assert.equal(outdated(ledgerWith()), false)

  const add = (date: string) => ({
    ...checked,
    movements: [...checked.movements, row('2', 'a', date, -500, 'expense')],
  })
  assert.equal(outdated(add('2026-12-11')), false)
  assert.equal(outdated(add('2026-12-09')), true)
})
