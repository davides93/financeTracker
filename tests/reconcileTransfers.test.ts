import test from 'node:test'
import assert from 'node:assert/strict'
import * as derivations from '../src/privateLedgerDerivations.ts'
import * as imports from '../src/historyImport.ts'
import * as operations from '../src/ledgerOperations.ts'
import type { Ledger, Movement } from '../src/ledgerVault.ts'

const accounts = () => [
  { id: 'a', name: 'Conto finto A', provider: 'finta', opening: 100_000 },
  { id: 'b', name: 'Conto finto B', provider: 'finta', opening: 100_000 },
]
const row = (id: string, account: string, date: string, cents: number, kind: Movement['kind'], label = 'riga finta'): Movement =>
  ({ id, account, date, label, cents, kind })
const ledgerWith = (...movements: Movement[]): Ledger => ({ accounts: accounts(), spaces: [], movements })
const total = (ledger: Ledger) =>
  ledger.accounts.reduce((sum, a) => sum + a.opening, 0) + ledger.movements.reduce((sum, m) => sum + m.cents, 0)

test('reconciliation compares the statement with the balance at its date', () => {
  const ledger = ledgerWith(row('1', 'a', '2026-12-01', -10_000, 'expense'), row('2', 'a', '2026-12-20', -20_000, 'expense'))
  const same = derivations.reconcileAccountBalance(ledger, { accountId: 'a', statementBalanceCents: 90_000, statementDate: '2026-12-10' })
  assert.equal(same.diffCents, 0)
  assert.equal(same.ledger.movements.length, 2)

  const real = derivations.reconcileAccountBalance(ledger, { accountId: 'a', statementBalanceCents: 89_000, statementDate: '2026-12-10' })
  assert.equal(real.diffCents, -1_000)
  assert.equal(operations.accountBalance(real.ledger, 'a'), 69_000)
})

async function importRows(rows: string[], existing: Movement[] = [], account = 'a') {
  return imports.prepareHistoryWithOptions(['Data,Descrizione,Importo,Type', ...rows, ''].join('\n'), account, existing)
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
  const paired = await importRows([
    '2026-12-03,Ricarica conto finto B,-300.00,TOPUP',
    '2026-12-04,Ricarica conto finto B bis,-300.00,TOPUP',
  ], [other])
  // One recorded counterpart proves one row only.
  assert.deepEqual(paired.movements.map(m => m.kind), ['transfer', 'expense'])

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

const toTransfer = (ledger: Ledger, id: string, account: string, targetAccount: string, amount = 50_000) =>
  operations.updateMovement(ledger, id, { account, date: '2026-12-01', label: 'Giroconto', amount, kind: 'transfer', targetAccount }, { paired: 'new', transferGroup: 'g' })

test('choosing the other account links the row that is already there', () => {
  const ledger = ledgerWith(row('out', 'a', '2026-12-01', -50_000, 'transfer'), row('in', 'b', '2026-12-02', 50_000, 'income', 'arrivo'))
  for (const [id, account, target] of [['out', 'a', 'b'], ['in', 'b', 'a']]) {
    const linked = toTransfer(ledger, id, account, target)
    assert.equal(linked.movements.length, 2)
    assert.equal(total(linked), total(ledger))
    assert.deepEqual(linked.movements.map(m => [m.account, m.cents, m.kind, m.transferGroup]), [
      ['a', -50_000, 'transfer', 'g'],
      ['b', 50_000, 'transfer', 'g'],
    ])
  }
})

test('an incoming row keeps its sign when the other account is chosen', () => {
  const ledger = ledgerWith(row('in', 'b', '2026-12-01', 50_000, 'transfer'))
  const result = toTransfer(ledger, 'in', 'b', 'a')
  assert.deepEqual(result.movements.map(m => [m.id, m.account, m.cents]), [['in', 'b', 50_000], ['new', 'a', -50_000]])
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
