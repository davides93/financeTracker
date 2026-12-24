import { test } from 'node:test'
import assert from 'node:assert/strict'
import { initializeStorage } from '../src/vaultStorage.ts'
import { unlockVault } from '../src/ledgerVault.ts'
import type { Ledger, Movement } from '../src/ledgerVault.ts'
import {
  LOCAL_PARTICIPANT_ID,
  calculateEqualSplits,
  computeSpaceBalances,
  createSpace,
  deleteSharedExpense,
  recordSettlement,
  recordSharedExpense,
  voidSettlement,
} from '../src/sharedSpaces.ts'
import {
  addMovement,
  bulkUpdateMovements,
  deleteAccount,
  deleteSpace,
  linkMovementsAsTransfer,
  updateMovement,
} from '../src/ledgerOperations.ts'
import { computeNetWorth } from '../src/netWorth.ts'
import {
  computeMonthlyCategoryBreakdown,
  computePeriodCategorySpending,
} from '../src/categoriesBudgets.ts'

const store = new Map<string, string>()

Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => {
      store.set(key, String(value))
    },
    removeItem: (key: string) => {
      store.delete(key)
    },
    clear: () => {
      store.clear()
    },
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() {
      return store.size
    },
  },
  configurable: true,
})

const categories = [{ id: 'food', name: 'Cibo', color: 'sage' as const }]

// Synthetic data only: two accounts with 1,000 EUR each and one space with two other people.
function baseLedger() {
  const space = createSpace('Casa', ['Alex', 'Sam'])
  const [, alex, sam] = space.participants.map((p) => p.id)
  const ledger: Ledger = {
    accounts: [
      { id: 'acc-1', name: 'Conto A', provider: 'ING', opening: 100_000 },
      { id: 'acc-2', name: 'Conto B', provider: 'ING', opening: 100_000 },
    ],
    movements: [],
    spaces: [space],
    categories,
    budgets: [{ categoryId: 'food', monthlyLimitCents: 10_000, rollover: false }],
  }
  return { ledger, spaceId: space.id, alex, sam }
}

function withExpense(cents: number, payer: 'me' | 'alex' = 'me') {
  const base = baseLedger()
  const payerId = payer === 'me' ? LOCAL_PARTICIPANT_ID : base.alex
  const splits = calculateEqualSplits(cents, [LOCAL_PARTICIPANT_ID, base.alex, base.sam], payerId)
  assert.ok(splits.ok)
  const recorded = recordSharedExpense(base.ledger, {
    spaceId: base.spaceId,
    date: '2026-12-01',
    label: 'Spesa comune',
    cents,
    payer: payerId,
    splitMode: 'equal',
    splits: splits.splits,
    linkAccountId: 'acc-1',
  })
  const ledger = {
    ...recorded,
    movements: recorded.movements.map((m) => ({ ...m, categoryId: 'food' })),
  }
  return {
    ...base,
    ledger,
    expense: ledger.spaces[0].expenses[0],
    movement: ledger.movements[0],
    splits: splits.splits,
  }
}

function withSettlement(direction: 'received' | 'paid' = 'received') {
  const base = withExpense(9_000, direction === 'received' ? 'me' : 'alex')
  const ledger = recordSettlement(base.ledger, {
    spaceId: base.spaceId,
    date: '2026-12-02',
    fromParticipantId: direction === 'received' ? base.alex : LOCAL_PARTICIPANT_ID,
    toParticipantId: direction === 'received' ? LOCAL_PARTICIPANT_ID : base.alex,
    cents: 3_000,
    linkAccountId: 'acc-1',
  })
  return {
    ...base,
    ledger,
    settlement: ledger.spaces[0].settlements![0],
    settled: ledger.movements[1],
  }
}

const spending = (ledger: Ledger) =>
  computePeriodCategorySpending(ledger.movements, ledger.categories).reduce(
    (sum, row) => sum + row.spentCents,
    0,
  )
const foodBudget = (ledger: Ledger) => {
  const row = computeMonthlyCategoryBreakdown(ledger, '2026-12').rows[0]
  return [row.spentCents, row.remainingCents]
}
const netWorth = (ledger: Ledger) => computeNetWorth(ledger).totalNetWorthCents
const edit = (m: Movement, patch: Partial<Parameters<typeof updateMovement>[2]> = {}) => ({
  account: m.account,
  date: m.date,
  label: m.label,
  amount: Math.abs(m.cents),
  kind: m.kind,
  ...patch,
})

// A. Keeping the movement turns it back into an ordinary one.

test('A: deleting an expense and keeping the movement counts the full 60.00 in spending and budget', () => {
  const { ledger, spaceId, expense } = withExpense(6_000)
  assert.equal(spending(ledger), 2_000)
  assert.deepEqual(foodBudget(ledger), [2_000, 8_000])

  const kept = deleteSharedExpense(ledger, spaceId, expense.id, false)
  assert.equal(kept.movements[0].cents, -6_000)
  assert.equal('personalExpenseCents' in kept.movements[0], false)
  assert.equal(spending(kept), 6_000)
  assert.deepEqual(foodBudget(kept), [6_000, 4_000])
  assert.equal(netWorth(kept), 194_000)
})

test('A: a kept 0.00 movement (someone else paid 120.00) is removed, spending 0.00 and net worth 2,000.00', () => {
  const { ledger, spaceId, expense, movement } = withExpense(12_000, 'alex')
  assert.equal(movement.cents, 0)
  assert.equal(spending(ledger), 4_000)
  assert.equal(netWorth(ledger), 196_000)

  const kept = deleteSharedExpense(ledger, spaceId, expense.id, false)
  assert.deepEqual(kept.movements, [])
  assert.equal(spending(kept), 0)
  assert.deepEqual(foodBudget(kept), [0, 10_000])
  assert.equal(netWorth(kept), 200_000)
})

test('A: voiding a paid settlement and keeping the movement counts its 30.00 as an ordinary expense', () => {
  const { ledger, spaceId, settlement } = withSettlement('paid')
  assert.equal(spending(ledger), 3_000)
  const before = netWorth(ledger)

  const kept = voidSettlement(ledger, spaceId, settlement.id, false)
  assert.equal(kept.movements.length, 2)
  assert.equal('personalExpenseCents' in kept.movements[1], false)
  assert.equal(spending(kept), 6_000)
  assert.equal(netWorth(kept), before)
})

test('A: voiding a received settlement and keeping the movement leaves an ordinary 30.00 income', () => {
  const { ledger, spaceId, settlement } = withSettlement('received')
  const kept = voidSettlement(ledger, spaceId, settlement.id, false)
  assert.equal(kept.movements[1].cents, 3_000)
  assert.equal('personalExpenseCents' in kept.movements[1], false)
  assert.equal(spending(kept), 3_000)
})

test('A: deleting a space releases its movements (60.00 counts in full, 0.00 one is removed)', () => {
  const paidByMe = withExpense(6_000)
  const released = deleteSpace(paidByMe.ledger, paidByMe.spaceId)
  assert.equal(released.movements.length, 1)
  assert.equal('personalExpenseCents' in released.movements[0], false)
  assert.equal(spending(released), 6_000)

  const paidByOther = withExpense(12_000, 'alex')
  const removed = deleteSpace(paidByOther.ledger, paidByOther.spaceId)
  assert.deepEqual(removed.movements, [])
  assert.equal(spending(removed), 0)

  const received = withSettlement('received')
  const both = deleteSpace(received.ledger, received.spaceId)
  assert.equal(both.movements.length, 2)
  assert.equal(
    both.movements.some((m) => 'personalExpenseCents' in m),
    false,
  )
  assert.equal(spending(both), 9_000)
})

// B. Amount, account and kind of a linked movement can only change from the shared space.

const blocked = /spazio condiviso «Casa»/

test('B: amount, account and kind of a linked expense movement are rejected', () => {
  const { ledger, movement } = withExpense(9_000)
  assert.throws(
    () => updateMovement(ledger, movement.id, edit(movement, { amount: 12_000 })),
    blocked,
  )
  assert.throws(
    () => updateMovement(ledger, movement.id, edit(movement, { account: 'acc-2' })),
    blocked,
  )
  assert.throws(
    () => updateMovement(ledger, movement.id, edit(movement, { kind: 'income' })),
    blocked,
  )
  assert.throws(
    () =>
      updateMovement(
        ledger,
        movement.id,
        edit(movement, { kind: 'transfer', targetAccount: 'acc-2' }),
      ),
    blocked,
  )
})

test('B: a linked 30.00 settlement movement cannot become 25.00 or 80.00', () => {
  const { ledger, settled } = withSettlement('received')
  for (const amount of [2_500, 8_000]) {
    assert.throws(() => updateMovement(ledger, settled.id, edit(settled, { amount })), blocked)
  }
})

test('B: bulk account change and transfer linking are rejected for linked movements, date change is allowed', () => {
  const { ledger, movement } = withExpense(9_000)
  assert.throws(() => bulkUpdateMovements(ledger, [movement.id], { account: 'acc-2' }), blocked)
  const dated = bulkUpdateMovements(ledger, [movement.id], { account: 'acc-1', date: '2026-12-09' })
  assert.equal(dated.movements[0].date, '2026-12-09')
  assert.equal(dated.movements[0].account, 'acc-1')

  const withIncome = addMovement(ledger, {
    account: 'acc-2',
    date: '2026-12-01',
    label: 'Entrata',
    amount: 9_000,
    kind: 'income',
  })
  const income = withIncome.movements.at(-1)!
  assert.throws(() => linkMovementsAsTransfer(withIncome, movement.id, income.id), blocked)
})

test('B: in already saved data, editing the other leg of a transfer does not rewrite the linked leg', () => {
  const { ledger, movement } = withExpense(9_000)
  const legacy: Ledger = {
    ...ledger,
    movements: [
      { ...movement, kind: 'transfer', transferGroup: 'group' },
      {
        id: 'other-leg',
        account: 'acc-2',
        date: '2026-12-01',
        label: 'Giro',
        cents: 7_000,
        kind: 'transfer',
        transferGroup: 'group',
      },
    ],
  }
  // The form opened from the incoming leg sends the pair's accounts and that leg's amount.
  const otherLeg = legacy.movements[1]
  const form = (patch: { amount?: number; label?: string } = {}) =>
    edit(otherLeg, { account: 'acc-1', targetAccount: 'acc-2', ...patch })
  const renamed = updateMovement(legacy, otherLeg.id, form({ label: 'Giro tra conti' }))
  assert.deepEqual(
    renamed.movements.map((m) => [m.cents, m.label]),
    [
      [-9_000, 'Giro tra conti'],
      [7_000, 'Giro tra conti'],
    ],
  )
  assert.throws(() => updateMovement(legacy, otherLeg.id, form({ amount: 8_000 })), blocked)
})

test('B: reassigning a deleted account moves the movement and keeps the shared entry pointing at it', () => {
  const { ledger, settled } = withSettlement('received')
  const moved = deleteAccount(ledger, 'acc-1', { mode: 'reassign', targetAccountId: 'acc-2' })
  assert.deepEqual(
    moved.movements.map((m) => m.account),
    ['acc-2', 'acc-2'],
  )
  assert.equal(moved.spaces[0].expenses[0].linkedAccountId, 'acc-2')
  assert.equal(moved.spaces[0].settlements![0].linkedAccountId, 'acc-2')
  assert.equal(moved.movements[1].id, settled.id)
})

test('B: an ordinary movement and a voided settlement movement stay fully editable', () => {
  const { ledger, spaceId, settlement, settled } = withSettlement('received')
  const kept = voidSettlement(ledger, spaceId, settlement.id, false)
  const released = kept.movements[1]
  const edited = updateMovement(
    kept,
    settled.id,
    edit(released, { amount: 2_500, account: 'acc-2' }),
  )
  assert.equal(edited.movements[1].cents, 2_500)
  assert.equal(edited.movements[1].account, 'acc-2')
})

// C. Description, date and category of a linked movement stay editable, also at 0.00.

test('C: a linked 0.00 movement accepts a new description and date and keeps its 40.00 share', () => {
  const { ledger, movement } = withExpense(12_000, 'alex')
  const edited = updateMovement(
    ledger,
    movement.id,
    edit(movement, { label: 'Cena di dicembre', date: '2026-12-03' }),
  )
  assert.equal(edited.movements[0].label, 'Cena di dicembre')
  assert.equal(edited.movements[0].date, '2026-12-03')
  assert.equal(edited.movements[0].cents, 0)
  assert.equal(edited.movements[0].personalExpenseCents, 4_000)
  assert.equal(edited.movements[0].categoryId, 'food')
  assert.equal(spending(edited), 4_000)
  assert.equal(netWorth(edited), 196_000)
  assert.throws(
    () => updateMovement(ledger, movement.id, edit(movement, { amount: 4_000 })),
    blocked,
  )
})

test('C: a saved 0.00 movement without a link can be renamed, and saving it drops the leftover share', () => {
  const saved: Ledger = {
    ...baseLedger().ledger,
    movements: [
      {
        id: 'old',
        account: 'acc-1',
        date: '2026-12-01',
        label: 'Vecchia',
        cents: 0,
        kind: 'expense',
        personalExpenseCents: 4_000,
      },
    ],
  }
  const edited = updateMovement(saved, 'old', edit(saved.movements[0], { label: 'Rinominata' }))
  assert.equal(edited.movements[0].label, 'Rinominata')
  assert.ok(edited.movements[0].cents === 0)
  assert.equal(spending(edited), 0)
})

// D. Shared expenses and settlements only accept real dates written as YYYY-MM-DD.

const badDates = ['61201-02-20', '2026-02-30', '2026-13-01', '01/12/2026', '2026-1-5', '']

test('D: a shared expense rejects dates that are malformed or do not exist', () => {
  const { ledger, spaceId, splits } = withExpense(9_000)
  for (const date of badDates) {
    assert.throws(
      () =>
        recordSharedExpense(ledger, {
          spaceId,
          date,
          label: 'Data errata',
          cents: 9_000,
          payer: 'me',
          splitMode: 'equal',
          splits,
        }),
      /data valida/,
      date,
    )
  }
})

test('D: a settlement rejects dates that are malformed or do not exist', () => {
  const { ledger, spaceId, alex } = withExpense(9_000)
  for (const date of badDates) {
    assert.throws(
      () =>
        recordSettlement(ledger, {
          spaceId,
          date,
          fromParticipantId: alex,
          toParticipantId: 'me',
          cents: 3_000,
        }),
      /data valida/,
      date,
    )
  }
})

test('D: a linked expense cannot be saved without a date', () => {
  const { ledger, spaceId, expense, splits } = withExpense(9_000)
  assert.throws(
    () =>
      recordSharedExpense(ledger, {
        spaceId,
        expenseId: expense.id,
        label: 'Senza data',
        cents: 9_000,
        payer: 'me',
        splitMode: 'equal',
        splits,
      }),
    /data/,
  )
})

// Already saved data keeps opening as it is.

test('a saved vault with a bad date, a leftover share and a mismatched settlement still opens unchanged', async () => {
  const { ledger, settlement } = withSettlement('received')
  const saved: Ledger = {
    ...ledger,
    movements: ledger.movements.map((m) => ({
      ...m,
      cents: m.id === settlement.linkedMovementId ? 2_500 : m.cents,
    })),
    spaces: ledger.spaces.map((s) => ({
      ...s,
      expenses: s.expenses.map((e) => ({ ...e, date: '61201-02-20' })),
    })),
  }
  saved.movements.push({
    id: 'leftover',
    account: 'acc-1',
    date: '61201-02-20',
    label: 'Residuo',
    cents: -6_000,
    kind: 'expense',
    personalExpenseCents: 2_000,
  })
  const passphrase = 'passphrase-sintetica-collegamenti'
  await initializeStorage()
  const session = await unlockVault(passphrase)
  await session.save(saved)
  const opened = await unlockVault(passphrase)
  assert.deepEqual(opened.ledger, JSON.parse(JSON.stringify(saved)))
  assert.equal(computeSpaceBalances(opened.ledger.spaces[0]).myNetCents, 3_000)
  assert.equal(typeof netWorth(opened.ledger), 'number')
})
