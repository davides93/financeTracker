import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Ledger } from '../src/ledgerVault.ts'
import { accountBalanceCents, spaceNetBalanceCents } from '../src/netWorth.ts'
import { derivePeriodMovements } from '../src/privateLedgerDerivations.ts'
import {
  MAX_HISTORY,
  accountCurrencyChange,
  addAccount,
  addMovement,
  addSharedExpense,
  addSpace,
  bulkDeleteMovements,
  bulkUpdateMovements,
  canLinkAsTransfer,
  deleteAccount,
  deleteMovement,
  deleteSharedExpense,
  deleteSpace,
  emptyHistory,
  findTransferPair,
  formatCentsInput,
  linkMovementsAsTransfer,
  parseCents,
  popRedo,
  popUndo,
  pushHistory,
  saveGoal,
  setFxRatesToEur,
  unlinkTransfer,
  updateAccount,
  updateHistorySnapshots,
  updateMovement,
  updateSharedExpense,
  updateSpace,
} from '../src/ledgerOperations.ts'

const empty: Ledger = { accounts: [], movements: [], spaces: [] }

test('account CRUD and protected deletion (empty, reassign, cascade)', () => {
  let ledger = addAccount(
    empty,
    { name: 'Conto Principale', provider: 'ING', opening: 100_00 },
    'acc-1',
  )
  ledger = addAccount(ledger, { name: 'Carta', provider: 'Revolut', opening: 50_00 }, 'acc-2')
  assert.equal(accountBalanceCents(ledger, 'acc-1'), 100_00)

  ledger = updateAccount(ledger, 'acc-1', {
    name: 'Conto Corrente',
    provider: 'ING',
    opening: 250_00,
  })
  assert.equal(ledger.accounts[0].name, 'Conto Corrente')
  assert.equal(accountBalanceCents(ledger, 'acc-1'), 250_00)

  // Add a movement and a linked transfer touching acc-1
  ledger = addMovement(
    ledger,
    { account: 'acc-1', date: '2026-11-01', label: 'Spesa', amount: 25_00, kind: 'expense' },
    { primary: 'm-1' },
  )
  ledger = addMovement(
    ledger,
    {
      account: 'acc-1',
      date: '2026-11-02',
      label: 'Ricarica',
      amount: 40_00,
      kind: 'transfer',
      targetAccount: 'acc-2',
    },
    { primary: 't-out', paired: 't-in', transferGroup: 'grp-1' },
  )
  assert.equal(accountBalanceCents(ledger, 'acc-1'), 185_00)
  assert.equal(accountBalanceCents(ledger, 'acc-2'), 90_00)

  // Protected delete fails when movements reference the account
  assert.throws(() => deleteAccount(ledger, 'acc-1', { mode: 'empty' }))

  // Reassign moves movements to acc-2 and unlinks self-transfer legs that now share acc-2
  const reassigned = deleteAccount(ledger, 'acc-1', { mode: 'reassign', targetAccountId: 'acc-2' })
  assert.equal(reassigned.accounts.length, 1)
  assert.equal(reassigned.movements.length, 3)
  assert.ok(reassigned.movements.every((m) => m.account === 'acc-2'))
  assert.ok(reassigned.movements.every((m) => m.transferGroup === undefined))
  // Same total as before the move: 185 + 90, opening balance of acc-1 included
  assert.equal(accountBalanceCents(reassigned, 'acc-2'), 275_00)

  // Cascade removes acc-1 movements and unlinks surviving paired leg on acc-2
  const cascaded = deleteAccount(ledger, 'acc-1', { mode: 'cascade' })
  assert.equal(cascaded.accounts.length, 1)
  assert.equal(cascaded.movements.length, 1)
  assert.equal(cascaded.movements[0].id, 't-in')
  assert.equal(cascaded.movements[0].transferGroup, undefined)
  assert.equal(cascaded.movements[0].kind, 'income')
  assert.equal(accountBalanceCents(cascaded, 'acc-2'), 90_00)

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
    {
      account: 'a1',
      date: '2026-11-10',
      label: 'Giroconto',
      amount: 120_00,
      kind: 'transfer',
      targetAccount: 'a2',
    },
    { primary: 'm1', paired: 'm2', transferGroup: 'tg-1' },
  )
  assert.equal(ledger.movements.length, 2)
  assert.equal(ledger.movements[0].transferGroup, 'tg-1')
  assert.equal(ledger.movements[1].transferGroup, 'tg-1')
  assert.equal(accountBalanceCents(ledger, 'a1'), 380_00)
  assert.equal(accountBalanceCents(ledger, 'a2'), 220_00)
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
  assert.equal(accountBalanceCents(edited, 'a1'), 550_00)
  assert.equal(accountBalanceCents(edited, 'a2'), 50_00)

  // Deleting either leg removes both legs atomically
  const deleted = deleteMovement(edited, 'm1')
  assert.equal(deleted.movements.length, 0)
  assert.equal(accountBalanceCents(deleted, 'a1'), 500_00)
  assert.equal(accountBalanceCents(deleted, 'a2'), 100_00)

  // Linking two existing opposite-signed movements on different accounts
  let manual = addMovement(
    deleted,
    { account: 'a1', date: '2026-11-12', label: 'Uscita banca', amount: 75_00, kind: 'expense' },
    { primary: 'e1' },
  )
  manual = addMovement(
    manual,
    { account: 'a2', date: '2026-11-12', label: 'Entrata carta', amount: 75_00, kind: 'income' },
    { primary: 'e2' },
  )
  assert.equal(canLinkAsTransfer(manual.movements, ['e1', 'e2']), true)
  const linked = linkMovementsAsTransfer(manual, 'e1', 'e2', 'tg-linked')
  assert.equal(linked.movements[0].kind, 'transfer')
  assert.equal(linked.movements[1].kind, 'transfer')
  assert.equal(linked.movements[0].transferGroup, 'tg-linked')
  assert.equal(linked.movements[1].transferGroup, 'tg-linked')

  // Rejects invalid links (already linked, same account, same sign)
  assert.throws(() => linkMovementsAsTransfer(linked, 'e1', 'e2'))
  const sameAcc = addMovement(
    manual,
    { account: 'a1', date: '2026-11-12', label: 'Rimborso', amount: 75_00, kind: 'income' },
    { primary: 'e3' },
  )
  assert.equal(canLinkAsTransfer(sameAcc.movements, ['e1', 'e3']), false)
  assert.throws(() => linkMovementsAsTransfer(sameAcc, 'e1', 'e3'))

  // Unlinking restores expense/income and removes transferGroup
  const unlinked = unlinkTransfer(linked, 'tg-linked')
  assert.equal(unlinked.movements[0].transferGroup, undefined)
  assert.equal(unlinked.movements[1].transferGroup, undefined)
  assert.equal(unlinked.movements[0].kind, 'expense')
  assert.equal(unlinked.movements[1].kind, 'income')
})

test('bulk actions on movements and linked transfers', () => {
  let ledger = addAccount(empty, { name: 'Conto A', provider: 'ING', opening: 0 }, 'a1')
  ledger = addAccount(ledger, { name: 'Conto B', provider: 'Revolut', opening: 0 }, 'a2')

  ledger = {
    ...ledger,
    movements: [
      ...ledger.movements,
      {
        id: 'csv-1',
        account: 'a1',
        date: '2026-11-01',
        label: 'Supermercato',
        cents: -30_00,
        kind: 'expense',
      },
      {
        id: 'csv-2',
        account: 'a1',
        date: '2026-11-03',
        label: 'Stipendio',
        cents: 1500_00,
        kind: 'income',
      },
    ],
  }
  ledger = addMovement(
    ledger,
    {
      account: 'a1',
      date: '2026-11-04',
      label: 'Trasferimento',
      amount: 100_00,
      kind: 'transfer',
      targetAccount: 'a2',
    },
    { primary: 't1', paired: 't2', transferGroup: 'tg-bulk' },
  )

  // Bulk update date syncs paired transfer leg too
  const dateUpdated = bulkUpdateMovements(ledger, ['csv-1', 't1'], { date: '2026-11-05' })
  assert.equal(dateUpdated.movements.find((m) => m.id === 'csv-1')?.date, '2026-11-05')
  assert.equal(dateUpdated.movements.find((m) => m.id === 't1')?.date, '2026-11-05')
  assert.equal(dateUpdated.movements.find((m) => m.id === 't2')?.date, '2026-11-05')

  // Bulk account move rejects moving one transfer leg onto its pair's account
  assert.throws(() => bulkUpdateMovements(ledger, ['t1'], { account: 'a2' }))

  // Bulk account move succeeds for regular movements
  const moved = bulkUpdateMovements(ledger, ['csv-1'], { account: 'a2' })
  assert.equal(moved.movements.find((m) => m.id === 'csv-1')?.account, 'a2')

  // Bulk delete removes paired transfer leg atomically
  const bulkDeleted = bulkDeleteMovements(ledger, ['csv-1', 't1'])
  assert.deepEqual(
    bulkDeleted.movements.map((m) => m.id),
    ['csv-2'],
  )
})

test('shared spaces and shared expenses CRUD with immediate net balance recalculation', () => {
  let ledger = addSpace(empty, { name: 'Casa', member: 'Alex' }, 'sp-1')
  ledger = addSharedExpense(
    ledger,
    'sp-1',
    { label: 'Bolletta', cents: 100_00, payer: 'me' },
    'ex-1',
  )
  ledger = addSharedExpense(
    ledger,
    'sp-1',
    { label: 'Spesa', cents: 40_00, payer: 'other' },
    'ex-2',
  )
  // Alex owes 50 - 20 = 30
  assert.equal(spaceNetBalanceCents(ledger.spaces[0]), 30_00)

  ledger = updateSpace(ledger, 'sp-1', { name: 'Appartamento', member: 'Sam' })
  assert.equal(ledger.spaces[0].name, 'Appartamento')
  assert.equal(ledger.spaces[0].member, 'Sam')

  ledger = updateSharedExpense(ledger, 'sp-1', 'ex-2', {
    label: 'Spesa grande',
    cents: 120_00,
    payer: 'other',
  })
  // Alex/Sam owes 50 - 60 = -10 (I owe 10)
  assert.equal(spaceNetBalanceCents(ledger.spaces[0]), -10_00)

  ledger = deleteSharedExpense(ledger, 'sp-1', 'ex-2')
  assert.equal(spaceNetBalanceCents(ledger.spaces[0]), 50_00)

  ledger = deleteSpace(ledger, 'sp-1')
  assert.equal(ledger.spaces.length, 0)
})

test('undo/redo history stack caps at 30 snapshots and clears on new edit or lock', () => {
  let history = emptyHistory()
  let current: Ledger = empty

  for (let i = 1; i <= MAX_HISTORY + 5; i++) {
    const next = addAccount(
      current,
      { name: `Conto ${i}`, provider: 'Altro', opening: i * 100 },
      `a-${i}`,
    )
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
      {
        id: 'old-m1',
        account: 'old-a',
        date: '2026-01-10',
        label: 'Legacy transfer',
        cents: -500,
        kind: 'transfer',
      },
    ],
    spaces: [],
  }
  assert.equal(findTransferPair(legacy.movements, legacy.movements[0]), undefined)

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

test('updateMovement rejects converting non-transfer movements to transfer without a valid destination', () => {
  let ledger = addAccount(empty, { name: 'ING', provider: 'ING', opening: 500_00 }, 'a1')
  ledger = addAccount(ledger, { name: 'Revolut', provider: 'Revolut', opening: 100_00 }, 'a2')
  ledger = addMovement(
    ledger,
    {
      account: 'a1',
      date: '2026-12-15',
      label: 'Spesa supermercato',
      amount: 125_00,
      kind: 'expense',
    },
    { primary: 'exp-1' },
  )
  ledger = addMovement(
    ledger,
    { account: 'a1', date: '2026-12-16', label: 'Rimborso', amount: 50_00, kind: 'income' },
    { primary: 'inc-1' },
  )

  const baselineExpenses = derivePeriodMovements(ledger.movements, '', '').periodExpenses
  assert.equal(baselineExpenses, 125_00)

  // Expense -> transfer with empty, whitespace, same-account, or unknown destination
  for (const badTarget of [undefined, '', '   ', 'a1', 'missing-account']) {
    assert.throws(
      () =>
        updateMovement(ledger, 'exp-1', {
          account: 'a1',
          date: '2026-12-15',
          label: 'Spesa supermercato',
          amount: 125_00,
          kind: 'transfer',
          targetAccount: badTarget,
        }),
      { message: 'Scegli un conto di destinazione diverso.' },
    )
  }

  // Income -> transfer without destination is also rejected
  assert.throws(
    () =>
      updateMovement(ledger, 'inc-1', {
        account: 'a1',
        date: '2026-12-16',
        label: 'Rimborso',
        amount: 50_00,
        kind: 'transfer',
      }),
    { message: 'Scegli un conto di destinazione diverso.' },
  )

  // Period expenses remain untouched
  assert.equal(derivePeriodMovements(ledger.movements, '', '').periodExpenses, 125_00)

  // Providing a valid different destination creates a linked transfer pair
  const converted = updateMovement(
    ledger,
    'exp-1',
    {
      account: 'a1',
      date: '2026-12-15',
      label: 'Giroconto',
      amount: 125_00,
      kind: 'transfer',
      targetAccount: 'a2',
    },
    { paired: 'exp-1-in', transferGroup: 'tg-conv' },
  )
  assert.equal(converted.movements.length, 3)
  const outLeg = converted.movements.find((m) => m.id === 'exp-1')
  const inLeg = converted.movements.find((m) => m.id === 'exp-1-in')
  assert.equal(outLeg?.kind, 'transfer')
  assert.equal(outLeg?.transferGroup, 'tg-conv')
  assert.equal(outLeg?.cents, -125_00)
  assert.equal(inLeg?.kind, 'transfer')
  assert.equal(inLeg?.transferGroup, 'tg-conv')
  assert.equal(inLeg?.account, 'a2')
  assert.equal(inLeg?.cents, 125_00)
})

test('updateMovement preserves legacy unlinked transfer edits for both signs and validates non-empty targets', () => {
  const legacy: Ledger = {
    accounts: [
      { id: 'a1', name: 'Conto A', provider: 'ING', opening: 1000_00 },
      { id: 'a2', name: 'Conto B', provider: 'Revolut', opening: 200_00 },
    ],
    movements: [
      {
        id: 'leg-out',
        account: 'a1',
        date: '2026-01-10',
        label: 'Legacy out',
        cents: -50_00,
        kind: 'transfer',
      },
      {
        id: 'leg-in',
        account: 'a1',
        date: '2026-01-11',
        label: 'Legacy in',
        cents: 80_00,
        kind: 'transfer',
      },
    ],
    spaces: [],
  }

  const editedOut = updateMovement(legacy, 'leg-out', {
    account: 'a1',
    date: '2026-01-12',
    label: 'Legacy out updated',
    amount: 65_00,
    kind: 'transfer',
    targetAccount: '',
  })
  assert.equal(editedOut.movements.find((m) => m.id === 'leg-out')?.cents, -65_00)
  assert.equal(editedOut.movements.find((m) => m.id === 'leg-out')?.transferGroup, undefined)

  const editedIn = updateMovement(legacy, 'leg-in', {
    account: 'a1',
    date: '2026-01-13',
    label: 'Legacy in updated',
    amount: 95_00,
    kind: 'transfer',
  })
  assert.equal(editedIn.movements.find((m) => m.id === 'leg-in')?.cents, 95_00)
  assert.equal(editedIn.movements.find((m) => m.id === 'leg-in')?.transferGroup, undefined)

  // Invalid non-empty target is still rejected
  assert.throws(
    () =>
      updateMovement(legacy, 'leg-out', {
        account: 'a1',
        date: '2026-01-12',
        label: 'Legacy out',
        amount: 65_00,
        kind: 'transfer',
        targetAccount: 'a1',
      }),
    { message: 'Scegli un conto di destinazione diverso.' },
  )
})

test('updateMovement converts a linked transfer directly to expense or income atomically', () => {
  let ledger = addAccount(empty, { name: 'ING', provider: 'ING', opening: 500_00 }, 'a1')
  ledger = addAccount(ledger, { name: 'Revolut', provider: 'Revolut', opening: 100_00 }, 'a2')
  ledger = addMovement(
    ledger,
    {
      account: 'a1',
      date: '2026-12-10',
      label: 'Giroconto',
      amount: 120_00,
      kind: 'transfer',
      targetAccount: 'a2',
    },
    { primary: 't-out', paired: 't-in', transferGroup: 'tg-1' },
  )

  // Convert outgoing leg directly to expense
  let history = emptyHistory()
  const asExpense = updateMovement(ledger, 't-out', {
    account: 'a1',
    date: '2026-12-11',
    label: 'Spesa riclassificata',
    amount: 90_00,
    kind: 'expense',
  })
  history = pushHistory(history, ledger, 'Trasferimento scollegato e movimento aggiornato.')

  const editedOut = asExpense.movements.find((m) => m.id === 't-out')
  const counterpartIn = asExpense.movements.find((m) => m.id === 't-in')
  assert.equal(editedOut?.kind, 'expense')
  assert.equal(editedOut?.cents, -90_00)
  assert.equal(editedOut?.label, 'Spesa riclassificata')
  assert.equal(editedOut?.date, '2026-12-11')
  assert.equal(editedOut?.transferGroup, undefined)

  assert.equal(counterpartIn?.kind, 'income')
  assert.equal(counterpartIn?.cents, 120_00)
  assert.equal(counterpartIn?.account, 'a2')
  assert.equal(counterpartIn?.label, 'Giroconto')
  assert.equal(counterpartIn?.transferGroup, undefined)
  assert.equal(derivePeriodMovements(asExpense.movements, '', '').periodExpenses, 90_00)

  // Single-step undo restores linked transfer pair atomically
  const undone = popUndo(history, asExpense)
  assert.ok(undone)
  assert.equal(undone.target.ledger.movements.find((m) => m.id === 't-out')?.transferGroup, 'tg-1')
  assert.equal(undone.target.ledger.movements.find((m) => m.id === 't-in')?.transferGroup, 'tg-1')
  assert.equal(derivePeriodMovements(undone.target.ledger.movements, '', '').periodExpenses, 0)

  // Convert incoming leg directly to income
  const asIncome = updateMovement(ledger, 't-in', {
    account: 'a2',
    date: '2026-12-12',
    label: 'Bonifico ricevuto',
    amount: 150_00,
    kind: 'income',
  })
  const editedIn = asIncome.movements.find((m) => m.id === 't-in')
  const counterpartOut = asIncome.movements.find((m) => m.id === 't-out')
  assert.equal(editedIn?.kind, 'income')
  assert.equal(editedIn?.cents, 150_00)
  assert.equal(editedIn?.account, 'a2')
  assert.equal(editedIn?.transferGroup, undefined)

  assert.equal(counterpartOut?.kind, 'expense')
  assert.equal(counterpartOut?.cents, -120_00)
  assert.equal(counterpartOut?.account, 'a1')
  assert.equal(counterpartOut?.transferGroup, undefined)
})

test('addMovement and updateMovement trim notes, enforce 500-char limit, omit empty notes, and support undo/redo', () => {
  let ledger = addAccount(empty, { name: 'ING', provider: 'ING', opening: 1000_00 }, 'a1')
  ledger = addAccount(ledger, { name: 'Revolut', provider: 'Revolut', opening: 0 }, 'a2')

  // Empty/whitespace notes are omitted from stored object
  const withoutNotes = addMovement(
    ledger,
    {
      account: 'a1',
      date: '2026-12-01',
      label: 'Caffè',
      amount: 2_50,
      kind: 'expense',
      notes: '   ',
    },
    { primary: 'm-empty' },
  )
  assert.equal('notes' in withoutNotes.movements[0], false)

  // Trimmed notes are stored and undo/redo restores snapshots cleanly
  let history = emptyHistory()
  const withNotes = addMovement(
    withoutNotes,
    {
      account: 'a1',
      date: '2026-12-02',
      label: 'Treno',
      amount: 48_50,
      kind: 'expense',
      notes: '  Biglietto treno #viaggio-roma #rimborso  ',
    },
    { primary: 'm-notes' },
  )
  history = pushHistory(history, withoutNotes, 'Movimento registrato.')
  assert.equal(withNotes.movements[1].notes, 'Biglietto treno #viaggio-roma #rimborso')

  // Over 500-char notes are rejected
  assert.throws(
    () =>
      addMovement(withNotes, {
        account: 'a1',
        date: '2026-12-02',
        label: 'Troppo lungo',
        amount: 10_00,
        kind: 'expense',
        notes: 'x'.repeat(501),
      }),
    /500/,
  )

  // Updating notes edits the stored note; passing empty string removes the property
  const editedNotes = updateMovement(withNotes, 'm-notes', {
    account: 'a1',
    date: '2026-12-02',
    label: 'Treno AV',
    amount: 48_50,
    kind: 'expense',
    notes: '  Aggiornata #lavoro  ',
  })
  assert.equal(editedNotes.movements[1].notes, 'Aggiornata #lavoro')

  const clearedNotes = updateMovement(editedNotes, 'm-notes', {
    account: 'a1',
    date: '2026-12-02',
    label: 'Treno AV',
    amount: 48_50,
    kind: 'expense',
    notes: '   ',
  })
  assert.equal('notes' in clearedNotes.movements[1], false)

  // Undo/redo restores movement with notes
  const undone = popUndo(history, withNotes)
  assert.ok(undone)
  assert.equal(undone.target.ledger.movements.length, 1)
  const redone = popRedo(undone.history, undone.target.ledger)
  assert.ok(redone)
  assert.equal(redone.target.ledger.movements[1].notes, 'Biglietto treno #viaggio-roma #rimborso')

  // Linked transfer syncs notes across both legs
  const withTransfer = addMovement(
    ledger,
    {
      account: 'a1',
      date: '2026-12-03',
      label: 'Giroconto',
      amount: 100_00,
      kind: 'transfer',
      targetAccount: 'a2',
      notes: 'Fondo #viaggio-roma',
    },
    { primary: 't1', paired: 't2', transferGroup: 'tg-notes' },
  )
  assert.equal(withTransfer.movements[0].notes, 'Fondo #viaggio-roma')
  assert.equal(withTransfer.movements[1].notes, 'Fondo #viaggio-roma')
})

test('per-account currencies, manual FX rates, and cross-currency transfer guards', () => {
  let ledger = addAccount(
    empty,
    { name: 'Revolut EUR', provider: 'Revolut', opening: 100_000, currency: 'EUR' },
    'a-eur',
  )
  ledger = addAccount(
    ledger,
    { name: 'Revolut USD', provider: 'Revolut', opening: 50_000, currency: 'usd' },
    'a-usd',
  )
  ledger = addAccount(
    ledger,
    { name: 'Wise USD', provider: 'Altro', opening: 25_000, currency: 'USD' },
    'a-usd-2',
  )

  assert.equal(ledger.accounts.find((a) => a.id === 'a-eur')?.currency, 'EUR')
  assert.equal(ledger.accounts.find((a) => a.id === 'a-usd')?.currency, 'USD')

  // Updating FX rates stores positive rates and rejects non-positive rates
  ledger = setFxRatesToEur(ledger, { USD: 0.92 }, '2026-12-21T10:00:00.000Z')
  assert.deepEqual(ledger.fxRatesToEur?.USD, { rate: 0.92, updatedAt: '2026-12-21T10:00:00.000Z' })
  assert.throws(() => setFxRatesToEur(ledger, { USD: 0 }))
  assert.throws(() => setFxRatesToEur(ledger, { GBP: -1.1 }))

  // Same-currency USD transfer succeeds
  ledger = addMovement(
    ledger,
    {
      account: 'a-usd',
      date: '2026-12-01',
      label: 'Transfer USD',
      amount: 10_000,
      kind: 'transfer',
      targetAccount: 'a-usd-2',
    },
    { primary: 't-usd-1', paired: 't-usd-2', transferGroup: 'tg-usd' },
  )
  assert.equal(accountBalanceCents(ledger, 'a-usd'), 40_000)
  assert.equal(accountBalanceCents(ledger, 'a-usd-2'), 35_000)

  // Cross-currency transfer via addMovement is rejected
  assert.throws(
    () =>
      addMovement(ledger, {
        account: 'a-eur',
        date: '2026-12-02',
        label: 'Bad FX transfer',
        amount: 5_000,
        kind: 'transfer',
        targetAccount: 'a-usd',
      }),
    /valute diverse/i,
  )

  // Editing an existing linked transfer to cross currencies is rejected
  assert.throws(
    () =>
      updateMovement(ledger, 't-usd-1', {
        account: 'a-eur',
        targetAccount: 'a-usd-2',
        date: '2026-12-01',
        label: 'Bad edit',
        amount: 10_000,
        kind: 'transfer',
      }),
    /valute diverse/i,
  )

  // Changing currency of an account with linked transfers is rejected
  assert.throws(
    () =>
      updateAccount(ledger, 'a-usd', {
        name: 'Revolut GBP',
        provider: 'Revolut',
        opening: 50_000,
        currency: 'GBP',
      }),
    /trasferimenti collegati/i,
  )

  // Linking two movements on accounts with different currencies is rejected
  let unlinked = addMovement(
    ledger,
    { account: 'a-eur', date: '2026-12-03', label: 'Out EUR', amount: 10_000, kind: 'expense' },
    { primary: 'm-eur' },
  )
  unlinked = addMovement(
    unlinked,
    { account: 'a-usd', date: '2026-12-03', label: 'In USD', amount: 10_000, kind: 'income' },
    { primary: 'm-usd' },
  )
  assert.throws(() => linkMovementsAsTransfer(unlinked, 'm-eur', 'm-usd'), /valute diverse/i)

  // Bulk-moving one leg of a linked transfer onto an account with a different currency is rejected
  assert.throws(
    () => bulkUpdateMovements(ledger, ['t-usd-1'], { account: 'a-eur' }),
    /valute diverse/i,
  )
})

test('deleteAccount handles linked recurring schedules in empty, reassign, and cascade modes', () => {
  let ledger = addAccount(empty, { name: 'Conto A', provider: 'ING', opening: 100_00 }, 'acc-a')
  ledger = addAccount(ledger, { name: 'Conto B', provider: 'Revolut', opening: 50_00 }, 'acc-b')
  ledger = addAccount(ledger, { name: 'Conto C', provider: 'Altro', opening: 20_00 }, 'acc-c')
  ledger = {
    ...ledger,
    recurringSchedules: [
      {
        id: 'sched-exp',
        scope: 'personal',
        kind: 'expense',
        label: 'Affitto',
        cents: 80_000,
        account: 'acc-a',
        frequency: 'monthly',
        dayOfMonth: 1,
        weekendShift: 'none',
        baseDueDate: '2026-12-01',
        nextDueDate: '2026-12-01',
      },
      {
        id: 'sched-tr-self',
        scope: 'personal',
        kind: 'transfer',
        label: 'Giroconto A->B',
        cents: 10_000,
        account: 'acc-a',
        targetAccount: 'acc-b',
        frequency: 'monthly',
        dayOfMonth: 5,
        weekendShift: 'none',
        baseDueDate: '2026-12-05',
        nextDueDate: '2026-12-05',
      },
      {
        id: 'sched-tr-keep',
        scope: 'personal',
        kind: 'transfer',
        label: 'Giroconto C->A',
        cents: 5_000,
        account: 'acc-c',
        targetAccount: 'acc-a',
        frequency: 'monthly',
        dayOfMonth: 10,
        weekendShift: 'none',
        baseDueDate: '2026-12-10',
        nextDueDate: '2026-12-10',
      },
      {
        id: 'sched-other',
        scope: 'personal',
        kind: 'expense',
        label: 'Abbonamento C',
        cents: 1_500,
        account: 'acc-c',
        frequency: 'monthly',
        dayOfMonth: 12,
        weekendShift: 'none',
        baseDueDate: '2026-12-12',
        nextDueDate: '2026-12-12',
      },
    ],
  }

  // Empty mode blocks deletion when recurring schedules reference the account (even with 0 movements)
  assert.throws(() => deleteAccount(ledger, 'acc-a', { mode: 'empty' }))

  // Reassign mode repoints schedules to acc-b and removes self-transfers (A->B becomes B->B)
  const reassigned = deleteAccount(ledger, 'acc-a', { mode: 'reassign', targetAccountId: 'acc-b' })
  assert.deepEqual(
    reassigned.recurringSchedules?.map((s) => s.id),
    ['sched-exp', 'sched-tr-keep', 'sched-other'],
  )
  const repointedExp = reassigned.recurringSchedules?.find((s) => s.id === 'sched-exp')
  assert.equal(repointedExp?.scope === 'personal' ? repointedExp.account : null, 'acc-b')
  const repointedTr = reassigned.recurringSchedules?.find((s) => s.id === 'sched-tr-keep')
  assert.equal(repointedTr?.scope === 'personal' ? repointedTr.account : null, 'acc-c')
  assert.equal(repointedTr?.scope === 'personal' ? repointedTr.targetAccount : null, 'acc-b')

  // Cascade mode removes all personal schedules referencing acc-a (source or target)
  const cascaded = deleteAccount(ledger, 'acc-a', { mode: 'cascade' })
  assert.deepEqual(
    cascaded.recurringSchedules?.map((s) => s.id),
    ['sched-other'],
  )
})

test('deleteSpace removes shared recurring schedules targeting the deleted space', () => {
  let ledger = addSpace(empty, { name: 'Casa', member: 'Alex' }, 'sp-1')
  ledger = addSpace(ledger, { name: 'Vacanze', member: 'Sam' }, 'sp-2')
  ledger = {
    ...ledger,
    recurringSchedules: [
      {
        id: 'sh-1',
        scope: 'shared',
        spaceId: 'sp-1',
        label: 'Affitto casa',
        cents: 100_000,
        payer: 'me',
        frequency: 'monthly',
        dayOfMonth: 1,
        weekendShift: 'none',
        baseDueDate: '2026-12-01',
        nextDueDate: '2026-12-01',
      },
      {
        id: 'sh-2',
        scope: 'shared',
        spaceId: 'sp-2',
        label: 'Fondo vacanze',
        cents: 20_000,
        payer: 'other',
        frequency: 'monthly',
        dayOfMonth: 15,
        weekendShift: 'none',
        baseDueDate: '2026-12-15',
        nextDueDate: '2026-12-15',
      },
    ],
  }

  const afterDelete = deleteSpace(ledger, 'sp-1')
  assert.equal(afterDelete.spaces.length, 1)
  assert.deepEqual(
    afterDelete.recurringSchedules?.map((s) => s.id),
    ['sh-2'],
  )
})

test('undoing an earlier edit keeps savings goals, and undo/redo keep forecast preferences', () => {
  const goal = { id: 'g-1', title: 'Fondo', targetCents: 1_000_00, targetDate: '2028-01-01' }
  const settings = {
    capitalBase: 'cash' as const,
    annualReturnPct: 3,
    horizonYears: 10,
    inflationPct: 2,
  }

  const withAccount = addAccount(empty, { name: 'Conto', provider: 'ING', opening: 100 }, 'a-1')
  let history = pushHistory(emptyHistory(), empty, 'Conto aggiunto')

  // A goal is its own undo step: the first undo removes the goal only, not the account.
  const withGoal: Ledger = { ...withAccount, goals: [goal] }
  history = pushHistory(history, withAccount, 'Obiettivo aggiunto.')

  // Preferences add no step and reach every snapshot.
  const setPreferences = (ledger: Ledger): Ledger => ({ ...ledger, forecastSettings: settings })
  const current = setPreferences(withGoal)
  history = updateHistorySnapshots(history, setPreferences)
  assert.equal(history.past.length, 2)

  const first = popUndo(history, current)!
  assert.equal(first.target.label, 'Obiettivo aggiunto.')
  assert.equal(first.target.ledger.accounts.length, 1)
  assert.equal(first.target.ledger.goals, undefined)
  assert.deepEqual(first.target.ledger.forecastSettings, settings)

  const second = popUndo(first.history, first.target.ledger)!
  assert.equal(second.target.ledger.accounts.length, 0)
  assert.deepEqual(second.target.ledger.forecastSettings, settings)

  const changed = updateHistorySnapshots(second.history, (ledger) => ({
    ...ledger,
    forecastSettings: { ...settings, horizonYears: 20 },
  }))
  const redo = popRedo(changed, second.target.ledger)!
  assert.equal(redo.target.ledger.accounts.length, 1)
  assert.equal(redo.target.ledger.forecastSettings?.horizonYears, 20)
})

test('saving a goal that an undo removed puts it back, with its undo step', () => {
  const goal = { id: 'g-1', title: 'Fondo', targetCents: 1_000_00, targetDate: '2028-01-01' }
  const empty: Ledger = { accounts: [], movements: [], spaces: [] }
  const added = saveGoal(empty, goal)
  assert.deepEqual(added.goals, [goal])

  // The form stays open on g-1 while the undo removes it.
  const undone = popUndo(pushHistory(emptyHistory(), empty, 'Obiettivo aggiunto.'), added)!.target
    .ledger
  assert.equal(undone.goals, undefined)
  const edited = { ...goal, title: 'Fondo nuovo' }
  assert.deepEqual(saveGoal(undone, edited).goals, [edited])

  const other = { ...goal, id: 'g-2' }
  assert.deepEqual(saveGoal({ ...empty, goals: [goal, other] }, edited).goals, [edited, other])
})

test('deleteAccount with reassign keeps the total: the opening balance moves too', () => {
  const ledger: Ledger = {
    accounts: [
      { id: 'old', name: 'Vecchio', provider: 'ING', opening: 100_000 },
      { id: 'new', name: 'Nuovo', provider: 'ING', opening: 5_000 },
      { id: 'usd', name: 'Dollari', provider: 'Revolut', opening: 0, currency: 'USD' },
    ],
    movements: [
      {
        id: 'm-1',
        account: 'old',
        date: '2026-12-01',
        label: 'Spesa',
        kind: 'expense',
        cents: -2_000,
      },
    ],
    spaces: [],
  }
  const moved = deleteAccount(ledger, 'old', { mode: 'reassign', targetAccountId: 'new' })
  assert.equal(moved.accounts.find((a) => a.id === 'new')?.opening, 105_000)
  assert.equal(accountBalanceCents(moved, 'new'), 103_000)
  assert.equal(moved.accounts.find((a) => a.id === 'usd')?.opening, 0)

  assert.throws(
    () => deleteAccount(ledger, 'old', { mode: 'reassign', targetAccountId: 'usd' }),
    /stessa valuta/,
  )
})

test('accountCurrencyChange tells what keeps its figures and stays silent on an empty account', () => {
  const account = { name: 'Conto', provider: 'ING', opening: 0 }
  const unused = addAccount(empty, account, 'acc')
  assert.equal(accountCurrencyChange(unused, 'acc', 'USD'), undefined)
  assert.throws(() => accountCurrencyChange(unused, 'missing', 'USD'), /Conto non trovato/)

  const opened = addAccount(empty, { ...account, opening: 10_000 }, 'acc')
  const used = addMovement(opened, {
    account: 'acc',
    date: '2026-12-01',
    label: 'Spesa',
    amount: 500,
    kind: 'expense',
  })
  assert.equal(accountCurrencyChange(used, 'acc', 'EUR'), undefined)
  assert.deepEqual(accountCurrencyChange(used, 'acc', 'USD'), {
    from: 'EUR',
    to: 'USD',
    openingCents: 10_000,
    movementCount: 1,
    scheduleCount: 0,
  })
})
