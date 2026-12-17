import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  addManualMovement,
  commitImportBatch,
  deleteAccount,
  deleteMovement,
  deleteSharedExpense,
  deleteSpace,
  formatAmountInput,
  latestImportBatchId,
  localToday,
  parseCents,
  settleSpace,
  spaceNetCents,
  undoLastImportBatch,
  updateAccount,
  updateMovement,
  updateSharedExpense,
  updateSpace,
} from '../src/ledgerActions.ts'
import type { Ledger } from '../src/ledgerVault.ts'

function baseLedger(): Ledger {
  return {
    accounts: [
      { id: 'acc-1', name: 'Conto ING', provider: 'ING', opening: 10000 },
      { id: 'acc-2', name: 'Revolut', provider: 'Revolut', opening: 5000 },
    ],
    movements: [
      { id: 'm-1', account: 'acc-1', date: '2026-12-01', label: 'Spesa', cents: -2500, kind: 'expense' },
    ],
    spaces: [
      {
        id: 'sp-1',
        name: 'Casa',
        member: 'Alex',
        expenses: [
          { id: 'e-1', label: 'Spesa settimanale', cents: 6500, payer: 'me' },
          { id: 'e-2', label: 'Cena pizza', cents: 2450, payer: 'other' },
        ],
      },
    ],
  }
}

test('localToday formats local YYYY-MM-DD', () => {
  const sample = new Date(2026, 2, 5, 14, 30, 0)
  assert.equal(localToday(sample), '2026-03-05')
})

test('parseCents and formatAmountInput round-trip Italian decimal input', () => {
  assert.equal(parseCents('36,50'), 3650)
  assert.equal(parseCents('-12.05'), -1205)
  assert.equal(formatAmountInput(3650), '36,50')
  assert.throws(() => parseCents('12.345'))
})

test('updateAccount and deleteAccount preserve integrity and clear orphaned transferGroupId', () => {
  let seq = 0
  const makeId = () => `id-${++seq}`
  let ledger = baseLedger()
  ledger = updateAccount(ledger, 'acc-1', { name: 'ING Principale', provider: 'ING', opening: 12000 })
  assert.equal(ledger.accounts[0].name, 'ING Principale')
  assert.equal(ledger.accounts[0].opening, 12000)

  ledger = addManualMovement(ledger, {
    account: 'acc-1',
    target: 'acc-2',
    date: '2026-12-02',
    label: 'Giroconto',
    kind: 'transfer',
    amount: 3000,
  }, makeId)

  const afterDelete = deleteAccount(ledger, 'acc-1')
  assert.equal(afterDelete.accounts.length, 1)
  assert.equal(afterDelete.accounts[0].id, 'acc-2')
  assert.equal(afterDelete.movements.length, 1)
  assert.equal(afterDelete.movements[0].account, 'acc-2')
  assert.equal(afterDelete.movements[0].transferGroupId, undefined)
})

test('manual transfers pair legs for edit and delete', () => {
  let seq = 0
  const makeId = () => `t-${++seq}`
  let ledger = addManualMovement(baseLedger(), {
    account: 'acc-1',
    target: 'acc-2',
    date: '2026-12-10',
    label: 'Risparmio',
    kind: 'transfer',
    amount: 4000,
  }, makeId)

  const legs = ledger.movements.filter(m => m.kind === 'transfer')
  assert.equal(legs.length, 2)
  assert.ok(legs[0].transferGroupId)
  assert.equal(legs[0].transferGroupId, legs[1].transferGroupId)
  assert.equal(legs[0].cents, -4000)
  assert.equal(legs[1].cents, 4000)

  // Edit via credit leg updates both legs
  ledger = updateMovement(ledger, legs[1].id, {
    account: 'acc-2',
    target: 'acc-1',
    date: '2026-12-11',
    label: 'Risparmio aggiornato',
    kind: 'transfer',
    amount: 5500,
  }, makeId)
  const updatedLegs = ledger.movements.filter(m => m.kind === 'transfer')
  assert.equal(updatedLegs.length, 2)
  assert.equal(updatedLegs[0].account, 'acc-2')
  assert.equal(updatedLegs[0].cents, -5500)
  assert.equal(updatedLegs[1].account, 'acc-1')
  assert.equal(updatedLegs[1].cents, 5500)
  assert.equal(updatedLegs[0].label, 'Risparmio aggiornato')

  // Deleting one leg removes both legs
  ledger = deleteMovement(ledger, updatedLegs[0].id)
  assert.equal(ledger.movements.filter(m => m.kind === 'transfer').length, 0)
  assert.equal(ledger.movements.length, 1)
})

test('undoLastImportBatch removes only the most recent CSV batch', () => {
  let ledger = baseLedger()
  ledger = commitImportBatch(ledger, [
    { id: 'csv-1', account: 'acc-1', date: '2026-11-01', label: 'Vecchio import', cents: -1000, kind: 'expense' },
  ], 'batch-1')
  ledger = commitImportBatch(ledger, [
    { id: 'csv-2', account: 'acc-2', date: '2026-12-01', label: 'Nuovo import 1', cents: -500, kind: 'expense' },
    { id: 'csv-3', account: 'acc-2', date: '2026-12-02', label: 'Nuovo import 2', cents: 1500, kind: 'income' },
  ], 'batch-2')

  assert.equal(latestImportBatchId(ledger), 'batch-2')
  const { ledger: rolledBack, removedCount } = undoLastImportBatch(ledger)
  assert.equal(removedCount, 2)
  assert.equal(latestImportBatchId(rolledBack), 'batch-1')
  assert.deepEqual(rolledBack.movements.map(m => m.id), ['m-1', 'csv-1'])
})

test('spaceNetCents rounds odd cents symmetrically and settleSpace resets balance to zero', () => {
  // Odd-cent symmetry: 1,01 EUR paid by me vs other
  const meOdd = spaceNetCents([{ id: '1', label: 'Caffe', cents: 101, payer: 'me' }])
  const otherOdd = spaceNetCents([{ id: '2', label: 'Caffe', cents: 101, payer: 'other' }])
  assert.equal(meOdd, 51)
  assert.equal(otherOdd, -51)
  assert.equal(Math.abs(meOdd), Math.abs(otherOdd))

  // Single cent symmetry
  assert.equal(spaceNetCents([{ id: '3', label: 'Cent', cents: 1, payer: 'me' }]), 1)
  assert.equal(spaceNetCents([{ id: '4', label: 'Cent', cents: 1, payer: 'other' }]), -1)

  // Settle odd-cent space resets net balance to 0
  let ledger: Ledger = {
    accounts: [],
    movements: [],
    spaces: [{ id: 's1', name: 'Casa', member: 'Alex', expenses: [{ id: 'e1', label: 'Pane', cents: 101, payer: 'me' }] }],
  }
  ledger = settleSpace(ledger, 's1', '2026-12-15T12:00:00.000Z', () => 'settle-1')
  assert.equal(spaceNetCents(ledger.spaces[0].expenses), 0)
  assert.equal(ledger.spaces[0].expenses.length, 2)
  assert.equal(ledger.spaces[0].expenses[1].kind, 'settlement')
  assert.equal(ledger.spaces[0].expenses[1].cents, 51)

  // Deleting settlement item reopens the settled expenses
  ledger = deleteSharedExpense(ledger, 's1', 'settle-1')
  assert.equal(spaceNetCents(ledger.spaces[0].expenses), 51)
})

test('shared space and shared expense edit/delete work cleanly', () => {
  let ledger = baseLedger()
  ledger = updateSpace(ledger, 'sp-1', { name: 'Appartamento', member: 'Sara' })
  assert.equal(ledger.spaces[0].name, 'Appartamento')
  assert.equal(ledger.spaces[0].member, 'Sara')

  ledger = updateSharedExpense(ledger, 'sp-1', 'e-2', { label: 'Pizza', cents: 3000, payer: 'other' })
  assert.equal(ledger.spaces[0].expenses[1].label, 'Pizza')
  assert.equal(ledger.spaces[0].expenses[1].cents, 3000)

  ledger = deleteSharedExpense(ledger, 'sp-1', 'e-1')
  assert.equal(ledger.spaces[0].expenses.length, 1)

  ledger = deleteSpace(ledger, 'sp-1')
  assert.equal(ledger.spaces.length, 0)
})
