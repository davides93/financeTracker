import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Ledger } from '../src/ledgerVault.ts'
import {
  MAX_HISTORY,
  accountBalance,
  addAccount,
  addMovement,
  addSharedExpense,
  addSpace,
  bulkDeleteMovements,
  bulkUpdateMovements,
  canLinkAsTransfer,
  deleteAccount,
  deleteImportBatch,
  deleteMovement,
  deleteSharedExpense,
  deleteSpace,
  emptyHistory,
  findTransferPair,
  formatCentsInput,
  linkMovementsAsTransfer,
  listImportBatches,
  parseCents,
  popRedo,
  popUndo,
  pushHistory,
  setFxRatesToEur,
  sharedSpaceNet,
  tagImportBatch,
  unlinkTransfer,
  updateAccount,
  updateMovement,
  updateSharedExpense,
  updateSpace,
} from '../src/ledgerOperations.ts'

const empty: Ledger = { accounts: [], movements: [], spaces: [] }

test('account CRUD and protected deletion (empty, reassign, cascade)', () => {
  let ledger = addAccount(empty, { name: 'Conto Principale', provider: 'ING', opening: 100_00 }, 'acc-1')
  ledger = addAccount(ledger, { name: 'Carta', provider: 'Revolut', opening: 50_00 }, 'acc-2')
  assert.equal(accountBalance(ledger, 'acc-1'), 100_00)

  ledger = updateAccount(ledger, 'acc-1', { name: 'Conto Corrente', provider: 'ING', opening: 250_00 })
  assert.equal(ledger.accounts[0].name, 'Conto Corrente')
  assert.equal(accountBalance(ledger, 'acc-1'), 250_00)

  // Add a movement and a linked transfer touching acc-1
  ledger = addMovement(ledger, { account: 'acc-1', date: '2026-11-01', label: 'Spesa', amount: 25_00, kind: 'expense' }, { primary: 'm-1' })
  ledger = addMovement(
    ledger,
    { account: 'acc-1', date: '2026-11-02', label: 'Ricarica', amount: 40_00, kind: 'transfer', targetAccount: 'acc-2' },
    { primary: 't-out', paired: 't-in', transferGroup: 'grp-1' },
  )
  assert.equal(accountBalance(ledger, 'acc-1'), 185_00)
  assert.equal(accountBalance(ledger, 'acc-2'), 90_00)

  // Protected delete fails when movements reference the account
  assert.throws(() => deleteAccount(ledger, 'acc-1', { mode: 'empty' }))

  // Reassign moves movements to acc-2 and unlinks self-transfer legs that now share acc-2
  const reassigned = deleteAccount(ledger, 'acc-1', { mode: 'reassign', targetAccountId: 'acc-2' })
  assert.equal(reassigned.accounts.length, 1)
  assert.equal(reassigned.movements.length, 3)
  assert.ok(reassigned.movements.every(m => m.account === 'acc-2'))
  assert.ok(reassigned.movements.every(m => m.transferGroup === undefined))
  // Opening of acc-2 (50) - 25 - 40 + 40 = 25
  assert.equal(accountBalance(reassigned, 'acc-2'), 25_00)

  // Cascade removes acc-1 movements and unlinks surviving paired leg on acc-2
  const cascaded = deleteAccount(ledger, 'acc-1', { mode: 'cascade' })
  assert.equal(cascaded.accounts.length, 1)
  assert.equal(cascaded.movements.length, 1)
  assert.equal(cascaded.movements[0].id, 't-in')
  assert.equal(cascaded.movements[0].transferGroup, undefined)
  assert.equal(cascaded.movements[0].kind, 'income')
  assert.equal(accountBalance(cascaded, 'acc-2'), 90_00)

  // Empty account deletes directly
  const emptyAcc = addAccount(empty, { name: 'Vuoto', provider: 'Altro', opening: 0 }, 'acc-empty')
  const afterEmptyDelete = deleteAccount(emptyAcc, 'acc-empty', { mode: 'empty' })
  assert.equal(afterEmptyDelete.accounts.length, 0)
})

test('linked transfers: create, atomic edit, atomic delete, link existing, unlink', () => {
  let ledger = addAccount(empty, { name: 'ING', provider: 'ING', opening: 500_00 }, 'a1')
  ledger = addAccount(ledger, { name: 'Revolut', provider: 'Revolut', opening: 100_00 }, 'a2')

  // Create linked transfer
  ledger = addMovement(
    ledger,
    { account: 'a1', date: '2026-11-10', label: 'Giroconto', amount: 120_00, kind: 'transfer', targetAccount: 'a2' },
    { primary: 'm1', paired: 'm2', transferGroup: 'tg-1' },
  )
  assert.equal(ledger.movements.length, 2)
  assert.equal(ledger.movements[0].transferGroup, 'tg-1')
  assert.equal(ledger.movements[1].transferGroup, 'tg-1')
  assert.equal(accountBalance(ledger, 'a1'), 380_00)
  assert.equal(accountBalance(ledger, 'a2'), 220_00)
  assert.equal(findTransferPair(ledger.movements, ledger.movements[0])?.id, 'm2')

  // Edit via the destination leg updates both legs atomically (including swapping direction)
  const edited = updateMovement(ledger, 'm2', {
    account: 'a2',
    targetAccount: 'a1',
    date: '2026-11-11',
    label: 'Giroconto inverso',
    amount: 50_00,
    kind: 'transfer',
  })
  assert.equal(edited.movements.length, 2)
  assert.equal(edited.movements[0].date, '2026-11-11')
  assert.equal(edited.movements[1].date, '2026-11-11')
  assert.equal(edited.movements[0].label, 'Giroconto inverso')
  assert.equal(edited.movements[1].label, 'Giroconto inverso')
  assert.equal(accountBalance(edited, 'a1'), 550_00)
  assert.equal(accountBalance(edited, 'a2'), 50_00)

  // Deleting either leg removes both legs atomically
  const deleted = deleteMovement(edited, 'm1')
  assert.equal(deleted.movements.length, 0)
  assert.equal(accountBalance(deleted, 'a1'), 500_00)
  assert.equal(accountBalance(deleted, 'a2'), 100_00)

  // Linking two existing opposite-signed movements on different accounts
  let manual = addMovement(deleted, { account: 'a1', date: '2026-11-12', label: 'Uscita banca', amount: 75_00, kind: 'expense' }, { primary: 'e1' })
  manual = addMovement(manual, { account: 'a2', date: '2026-11-12', label: 'Entrata carta', amount: 75_00, kind: 'income' }, { primary: 'e2' })
  assert.equal(canLinkAsTransfer(manual.movements, ['e1', 'e2']), true)
  const linked = linkMovementsAsTransfer(manual, 'e1', 'e2', 'tg-linked')
  assert.equal(linked.movements[0].kind, 'transfer')
  assert.equal(linked.movements[1].kind, 'transfer')
  assert.equal(linked.movements[0].transferGroup, 'tg-linked')
  assert.equal(linked.movements[1].transferGroup, 'tg-linked')

  // Rejects invalid links (already linked, same account, same sign)
  assert.throws(() => linkMovementsAsTransfer(linked, 'e1', 'e2'))
  const sameAcc = addMovement(manual, { account: 'a1', date: '2026-11-12', label: 'Rimborso', amount: 75_00, kind: 'income' }, { primary: 'e3' })
  assert.equal(canLinkAsTransfer(sameAcc.movements, ['e1', 'e3']), false)
  assert.throws(() => linkMovementsAsTransfer(sameAcc, 'e1', 'e3'))

  // Unlinking restores expense/income and removes transferGroup
  const unlinked = unlinkTransfer(linked, 'tg-linked')
  assert.equal(unlinked.movements[0].transferGroup, undefined)
  assert.equal(unlinked.movements[1].transferGroup, undefined)
  assert.equal(unlinked.movements[0].kind, 'expense')
  assert.equal(unlinked.movements[1].kind, 'income')
})

test('bulk actions and CSV import batch tagging and revert', () => {
  let ledger = addAccount(empty, { name: 'Conto A', provider: 'ING', opening: 0 }, 'a1')
  ledger = addAccount(ledger, { name: 'Conto B', provider: 'Revolut', opening: 0 }, 'a2')

  const imported = tagImportBatch([
    { id: 'csv-1', account: 'a1', date: '2026-11-01', label: 'Supermercato', cents: -30_00, kind: 'expense' },
    { id: 'csv-2', account: 'a1', date: '2026-11-03', label: 'Stipendio', cents: 1500_00, kind: 'income' },
  ], 'batch-1')
  ledger = { ...ledger, movements: [...ledger.movements, ...imported] }
  ledger = addMovement(
    ledger,
    { account: 'a1', date: '2026-11-04', label: 'Trasferimento', amount: 100_00, kind: 'transfer', targetAccount: 'a2' },
    { primary: 't1', paired: 't2', transferGroup: 'tg-bulk' },
  )

  const batches = listImportBatches(ledger.movements)
  assert.equal(batches.length, 1)
  assert.equal(batches[0].batchId, 'batch-1')
  assert.equal(batches[0].count, 2)
  assert.equal(batches[0].totalCents, 1470_00)

  // Bulk update date syncs paired transfer leg too
  const dateUpdated = bulkUpdateMovements(ledger, ['csv-1', 't1'], { date: '2026-11-05' })
  assert.equal(dateUpdated.movements.find(m => m.id === 'csv-1')?.date, '2026-11-05')
  assert.equal(dateUpdated.movements.find(m => m.id === 't1')?.date, '2026-11-05')
  assert.equal(dateUpdated.movements.find(m => m.id === 't2')?.date, '2026-11-05')

  // Bulk account move rejects moving one transfer leg onto its pair's account
  assert.throws(() => bulkUpdateMovements(ledger, ['t1'], { account: 'a2' }))

  // Bulk account move succeeds for regular movements
  const moved = bulkUpdateMovements(ledger, ['csv-1'], { account: 'a2' })
  assert.equal(moved.movements.find(m => m.id === 'csv-1')?.account, 'a2')

  // Bulk delete removes paired transfer leg atomically
  const bulkDeleted = bulkDeleteMovements(ledger, ['csv-1', 't1'])
  assert.deepEqual(bulkDeleted.movements.map(m => m.id), ['csv-2'])

  // Revert entire CSV import batch in one step
  const revertedBatch = deleteImportBatch(ledger, 'batch-1')
  assert.deepEqual(revertedBatch.movements.map(m => m.id), ['t1', 't2'])
  assert.equal(listImportBatches(revertedBatch.movements).length, 0)
})

test('shared spaces and shared expenses CRUD with immediate net balance recalculation', () => {
  let ledger = addSpace(empty, { name: 'Casa', member: 'Alex' }, 'sp-1')
  ledger = addSharedExpense(ledger, 'sp-1', { label: 'Bolletta', cents: 100_00, payer: 'me' }, 'ex-1')
  ledger = addSharedExpense(ledger, 'sp-1', { label: 'Spesa', cents: 40_00, payer: 'other' }, 'ex-2')
  // Alex owes 50 - 20 = 30
  assert.equal(sharedSpaceNet(ledger.spaces[0]), 30_00)

  ledger = updateSpace(ledger, 'sp-1', { name: 'Appartamento', member: 'Sam' })
  assert.equal(ledger.spaces[0].name, 'Appartamento')
  assert.equal(ledger.spaces[0].member, 'Sam')

  ledger = updateSharedExpense(ledger, 'sp-1', 'ex-2', { label: 'Spesa grande', cents: 120_00, payer: 'other' })
  // Alex/Sam owes 50 - 60 = -10 (I owe 10)
  assert.equal(sharedSpaceNet(ledger.spaces[0]), -10_00)

  ledger = deleteSharedExpense(ledger, 'sp-1', 'ex-2')
  assert.equal(sharedSpaceNet(ledger.spaces[0]), 50_00)

  ledger = deleteSpace(ledger, 'sp-1')
  assert.equal(ledger.spaces.length, 0)
})

test('undo/redo history stack caps at 30 snapshots and clears on new edit or lock', () => {
  let history = emptyHistory()
  let current: Ledger = empty

  for (let i = 1; i <= MAX_HISTORY + 5; i++) {
    const next = addAccount(current, { name: `Conto ${i}`, provider: 'Altro', opening: i * 100 }, `a-${i}`)
    history = pushHistory(history, current, `Add ${i}`)
    current = next
  }

  assert.equal(history.past.length, MAX_HISTORY)
  assert.equal(history.future.length, 0)
  assert.equal(current.accounts.length, MAX_HISTORY + 5)

  // Undo one step
  const undoStep = popUndo(history, current)
  assert.ok(undoStep)
  history = undoStep.history
  current = undoStep.target.ledger
  assert.equal(current.accounts.length, MAX_HISTORY + 4)
  assert.equal(history.past.length, MAX_HISTORY - 1)
  assert.equal(history.future.length, 1)

  // Redo restores it
  const redoStep = popRedo(history, current)
  assert.ok(redoStep)
  history = redoStep.history
  current = redoStep.target.ledger
  assert.equal(current.accounts.length, MAX_HISTORY + 5)
  assert.equal(history.future.length, 0)

  // Undo then make a new edit clears future stack
  const undoAgain = popUndo(history, current)!
  history = pushHistory(undoAgain.history, undoAgain.target.ledger, 'New branch')
  assert.equal(history.future.length, 0)

  // Lock clears all snapshots
  const cleared = emptyHistory()
  assert.equal(cleared.past.length, 0)
  assert.equal(cleared.future.length, 0)
})

test('backward compatibility with legacy vaults lacking optional metadata fields', () => {
  const legacy: Ledger = {
    accounts: [{ id: 'old-a', name: 'Vecchio Conto', provider: 'ING', opening: 1000 }],
    movements: [
      { id: 'old-m1', account: 'old-a', date: '2026-01-10', label: 'Legacy transfer', cents: -500, kind: 'transfer' },
    ],
    spaces: [],
  }
  assert.equal(findTransferPair(legacy.movements, legacy.movements[0]), undefined)
  assert.equal(listImportBatches(legacy.movements).length, 0)

  // Editing a legacy unlinked transfer preserves its sign without crashing
  const updated = updateMovement(legacy, 'old-m1', {
    account: 'old-a',
    date: '2026-01-11',
    label: 'Legacy transfer edited',
    amount: 750,
    kind: 'transfer',
  })
  assert.equal(updated.movements[0].cents, -750)
  assert.equal(parseCents('12,34'), 1234)
  assert.equal(formatCentsInput(1234), '12.34')
  assert.equal(formatCentsInput(1200), '12')
})

test('per-account currencies, manual FX rates, and cross-currency transfer guards', () => {
  let ledger = addAccount(empty, { name: 'Revolut EUR', provider: 'Revolut', opening: 100_000, currency: 'EUR' }, 'a-eur')
  ledger = addAccount(ledger, { name: 'Revolut USD', provider: 'Revolut', opening: 50_000, currency: 'usd' }, 'a-usd')
  ledger = addAccount(ledger, { name: 'Wise USD', provider: 'Altro', opening: 25_000, currency: 'USD' }, 'a-usd-2')

  assert.equal(ledger.accounts.find(a => a.id === 'a-eur')?.currency, 'EUR')
  assert.equal(ledger.accounts.find(a => a.id === 'a-usd')?.currency, 'USD')

  // Updating FX rates stores positive rates and rejects non-positive rates
  ledger = setFxRatesToEur(ledger, { USD: 0.92 }, '2026-12-21T10:00:00.000Z')
  assert.deepEqual(ledger.fxRatesToEur?.USD, { rate: 0.92, updatedAt: '2026-12-21T10:00:00.000Z' })
  assert.throws(() => setFxRatesToEur(ledger, { USD: 0 }))
  assert.throws(() => setFxRatesToEur(ledger, { GBP: -1.1 }))

  // Same-currency USD transfer succeeds
  ledger = addMovement(
    ledger,
    { account: 'a-usd', date: '2026-12-01', label: 'Transfer USD', amount: 10_000, kind: 'transfer', targetAccount: 'a-usd-2' },
    { primary: 't-usd-1', paired: 't-usd-2', transferGroup: 'tg-usd' },
  )
  assert.equal(accountBalance(ledger, 'a-usd'), 40_000)
  assert.equal(accountBalance(ledger, 'a-usd-2'), 35_000)

  // Cross-currency transfer via addMovement is rejected
  assert.throws(
    () => addMovement(ledger, { account: 'a-eur', date: '2026-12-02', label: 'Bad FX transfer', amount: 5_000, kind: 'transfer', targetAccount: 'a-usd' }),
    /valute diverse/i,
  )

  // Editing an existing linked transfer to cross currencies is rejected
  assert.throws(
    () => updateMovement(ledger, 't-usd-1', { account: 'a-eur', targetAccount: 'a-usd-2', date: '2026-12-01', label: 'Bad edit', amount: 10_000, kind: 'transfer' }),
    /valute diverse/i,
  )

  // Changing currency of an account with linked transfers is rejected
  assert.throws(
    () => updateAccount(ledger, 'a-usd', { name: 'Revolut GBP', provider: 'Revolut', opening: 50_000, currency: 'GBP' }),
    /trasferimenti collegati/i,
  )

  // Linking two movements on accounts with different currencies is rejected
  let unlinked = addMovement(ledger, { account: 'a-eur', date: '2026-12-03', label: 'Out EUR', amount: 10_000, kind: 'expense' }, { primary: 'm-eur' })
  unlinked = addMovement(unlinked, { account: 'a-usd', date: '2026-12-03', label: 'In USD', amount: 10_000, kind: 'income' }, { primary: 'm-usd' })
  assert.throws(() => linkMovementsAsTransfer(unlinked, 'm-eur', 'm-usd'), /valute diverse/i)

  // Bulk-moving one leg of a linked transfer onto an account with a different currency is rejected
  assert.throws(() => bulkUpdateMovements(ledger, ['t-usd-1'], { account: 'a-eur' }), /valute diverse/i)
})
