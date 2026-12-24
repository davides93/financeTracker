import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { initializeStorage } from '../src/vaultStorage.ts'
import { unlockVault } from '../src/ledgerVault.ts'
import type { Ledger } from '../src/ledgerVault.ts'
import { accountBalanceCents, computeNetWorth, spaceNetBalanceCents } from '../src/netWorth.ts'
import { buildPrivateLedgerCopilotContext } from '../src/privateLedgerDerivations.ts'
import { computeMonthlyCategoryBreakdown, deleteCategory } from '../src/categoriesBudgets.ts'
import {
  addRecurringSchedule,
  advanceScheduleCycle,
  applyWeekendShift,
  createPersonalSchedule,
  createSharedSchedule,
  deleteSchedule,
  deriveDueSchedules,
  getRecurringSchedules,
  postDueSchedule,
  skipDueSchedule,
  togglePauseSchedule,
  updateSchedule,
} from '../src/recurringSchedules.ts'
import {
  addSpaceParticipant,
  computeSpaceBalances,
  createSpace,
  recordSharedExpense,
} from '../src/sharedSpaces.ts'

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

await initializeStorage()

beforeEach(async () => {
  store.clear()
  await initializeStorage()
})

test('rolls monthly day 31 safely across shorter months and leap years without losing anchor day', () => {
  // Non-leap year 2026: Jan 31 -> Feb 28 -> Mar 31 -> Apr 30 -> May 31
  let schedule = createPersonalSchedule({
    id: 'sched-31',
    label: 'Affitto',
    cents: 95_000,
    kind: 'expense',
    account: 'acc-1',
    startDate: '2026-01-31',
    frequency: 'monthly',
    dayOfMonth: 31,
    weekendShift: 'none',
  })
  assert.equal(schedule.nextDueDate, '2026-01-31')

  const expected2026 = ['2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31']
  for (const expected of expected2026) {
    const next = advanceScheduleCycle(schedule)
    assert.equal(next.nextDueDate, expected)
    schedule = { ...schedule, ...next }
  }

  // Leap year 2028: Jan 31 -> Feb 29 -> Mar 31
  let leapSchedule = createPersonalSchedule({
    id: 'sched-leap',
    label: 'Abbonamento',
    cents: 2_990,
    kind: 'expense',
    account: 'acc-1',
    startDate: '2028-01-31',
    frequency: 'monthly',
    dayOfMonth: 31,
    weekendShift: 'none',
  })
  const febLeap = advanceScheduleCycle(leapSchedule)
  assert.equal(febLeap.nextDueDate, '2028-02-29')
  leapSchedule = { ...leapSchedule, ...febLeap }
  const marLeap = advanceScheduleCycle(leapSchedule)
  assert.equal(marLeap.nextDueDate, '2028-03-31')
})

test('supports weekly, bi-weekly, monthly-last, quarterly, and yearly (including Feb 29) cadences', () => {
  const weekly = createPersonalSchedule({
    id: 'w1',
    label: 'Spesa',
    cents: 8_000,
    kind: 'expense',
    account: 'acc-1',
    startDate: '2026-03-02',
    frequency: 'weekly',
    weekendShift: 'none',
  })
  assert.equal(advanceScheduleCycle(weekly).nextDueDate, '2026-03-09')

  const biweekly = createPersonalSchedule({
    id: 'bw1',
    label: 'Pulizie',
    cents: 5_000,
    kind: 'expense',
    account: 'acc-1',
    startDate: '2026-03-02',
    frequency: 'biweekly',
    weekendShift: 'none',
  })
  assert.equal(advanceScheduleCycle(biweekly).nextDueDate, '2026-03-16')

  let monthlyLast = createPersonalSchedule({
    id: 'ml1',
    label: 'Stipendio',
    cents: 245_000,
    kind: 'income',
    account: 'acc-1',
    startDate: '2026-01-15',
    frequency: 'monthly-last',
    weekendShift: 'none',
  })
  assert.equal(monthlyLast.nextDueDate, '2026-01-31')
  for (const expected of ['2026-02-28', '2026-03-31', '2026-04-30']) {
    const next = advanceScheduleCycle(monthlyLast)
    assert.equal(next.nextDueDate, expected)
    monthlyLast = { ...monthlyLast, ...next }
  }

  const quarterly = createPersonalSchedule({
    id: 'q1',
    label: 'Condominio',
    cents: 30_000,
    kind: 'expense',
    account: 'acc-1',
    startDate: '2026-01-31',
    frequency: 'quarterly',
    dayOfMonth: 31,
    weekendShift: 'none',
  })
  const q2 = advanceScheduleCycle(quarterly)
  assert.equal(q2.nextDueDate, '2026-04-30')
  const q3 = advanceScheduleCycle({ ...quarterly, ...q2 })
  assert.equal(q3.nextDueDate, '2026-07-31')

  // Yearly on Feb 29 (2028 leap -> 2029 Feb 28 -> ... -> 2032 Feb 29)
  let yearly = createPersonalSchedule({
    id: 'y1',
    label: 'Assicurazione',
    cents: 60_000,
    kind: 'expense',
    account: 'acc-1',
    startDate: '2028-02-29',
    frequency: 'yearly',
    dayOfMonth: 29,
    weekendShift: 'none',
  })
  assert.equal(yearly.nextDueDate, '2028-02-29')
  for (const expected of ['2029-02-28', '2030-02-28', '2031-02-28', '2032-02-29']) {
    const next = advanceScheduleCycle(yearly)
    assert.equal(next.nextDueDate, expected)
    yearly = { ...yearly, ...next }
  }
})

test('applies previous and next business day weekend shifts without drifting across month/year boundaries', () => {
  // 2026-01-31 is Saturday, 2026-02-01 is Sunday, 2026-02-02 is Monday
  assert.equal(applyWeekendShift('2026-01-31', 'none'), '2026-01-31')
  assert.equal(applyWeekendShift('2026-01-31', 'previous'), '2026-01-30')
  assert.equal(applyWeekendShift('2026-01-31', 'next'), '2026-02-02')
  assert.equal(applyWeekendShift('2026-02-01', 'previous'), '2026-01-30')
  assert.equal(applyWeekendShift('2026-02-01', 'next'), '2026-02-02')
  assert.equal(applyWeekendShift('2026-02-02', 'previous'), '2026-02-02')

  // 2028-01-01 is Saturday; shifting previous moves effective date to 2027-12-31,
  // yet the next monthly cycle must still be 2028-02-01 (not 2028-01-31).
  const crossYear = createPersonalSchedule({
    id: 'cy-1',
    label: 'Affitto',
    cents: 90_000,
    kind: 'expense',
    account: 'acc-1',
    startDate: '2028-01-01',
    frequency: 'monthly',
    dayOfMonth: 1,
    weekendShift: 'previous',
  })
  assert.equal(crossYear.baseDueDate, '2028-01-01')
  assert.equal(crossYear.nextDueDate, '2027-12-31')
  const feb = advanceScheduleCycle(crossYear)
  assert.equal(feb.baseDueDate, '2028-02-01')
  assert.equal(feb.nextDueDate, '2028-02-01')
})

test('posts personal schedules (expense, income, transfer), supports inline amount overrides, and guards against duplicate clicks', () => {
  let ledger: Ledger = {
    accounts: [
      { id: 'acc-1', name: 'Conto Principale', provider: 'ING', opening: 300_000 },
      { id: 'acc-2', name: 'Risparmio', provider: 'Revolut', opening: 50_000 },
    ],
    movements: [],
    spaces: [],
  }

  const rent = createPersonalSchedule({
    id: 'rent-1',
    label: 'Affitto casa',
    cents: 95_000,
    kind: 'expense',
    account: 'acc-1',
    startDate: '2026-12-17',
    frequency: 'monthly',
    dayOfMonth: 17,
    weekendShift: 'none',
  })
  const electricity = createPersonalSchedule({
    id: 'elec-1',
    label: 'Bolletta luce',
    cents: 8_450,
    kind: 'expense',
    account: 'acc-1',
    startDate: '2026-12-20',
    frequency: 'monthly',
    dayOfMonth: 20,
    weekendShift: 'none',
  })
  const savingsTransfer = createPersonalSchedule({
    id: 'tr-1',
    label: 'Accantonamento mensile',
    cents: 20_000,
    kind: 'transfer',
    account: 'acc-1',
    targetAccount: 'acc-2',
    startDate: '2026-12-22',
    frequency: 'monthly',
    dayOfMonth: 22,
    weekendShift: 'none',
  })

  ledger = addRecurringSchedule(ledger, rent)
  ledger = addRecurringSchedule(ledger, electricity)
  ledger = addRecurringSchedule(ledger, savingsTransfer)

  // Creating schedules never mutates balances before explicit Registra.
  assert.equal(accountBalanceCents(ledger, 'acc-1'), 300_000)
  assert.equal(computeNetWorth(ledger).totalNetWorthCents, 350_000)

  // Post rent with default amount
  const postedRent = postDueSchedule(ledger, 'rent-1')
  assert.equal(postedRent.posted, true)
  if (postedRent.posted) {
    ledger = postedRent.ledger
    assert.equal(postedRent.nextDueDate, '2027-01-17')
  }
  assert.equal(ledger.movements.length, 1)
  assert.equal(ledger.movements[0].cents, -95_000)
  assert.equal(ledger.movements[0].scheduleId, 'rent-1')
  assert.equal(ledger.movements[0].scheduleCycleDate, '2026-12-17')
  assert.equal(accountBalanceCents(ledger, 'acc-1'), 205_000)
  assert.equal(computeNetWorth(ledger).totalNetWorthCents, 255_000)

  // Duplicate-click guard: even if schedule were still pointing at 2026-12-17, it cannot post twice.
  const staleDuplicateLedger: Ledger = {
    ...ledger,
    recurringSchedules: getRecurringSchedules(ledger).map((s) =>
      s.id === 'rent-1'
        ? {
            ...s,
            nextDueDate: '2026-12-17',
            baseDueDate: '2026-12-17',
            lastPostedCycleDate: undefined,
          }
        : s,
    ),
  }
  const dupAttempt = postDueSchedule(staleDuplicateLedger, 'rent-1')
  assert.equal(dupAttempt.posted, false)
  if (!dupAttempt.posted) assert.equal(dupAttempt.reason, 'already-posted')
  assert.equal(dupAttempt.ledger.movements.length, 1)

  // Inline amount override for variable utility bill WITHOUT overwriting saved default
  const postedElec = postDueSchedule(ledger, 'elec-1', {
    amountCents: 9_120,
    updateDefaultAmount: false,
  })
  assert.equal(postedElec.posted, true)
  if (postedElec.posted) ledger = postedElec.ledger
  const elecMovement = ledger.movements.find((m) => m.scheduleId === 'elec-1')
  assert.equal(elecMovement?.cents, -9_120)
  assert.equal(getRecurringSchedules(ledger).find((s) => s.id === 'elec-1')?.cents, 8_450)

  // Post transfer: creates debit and credit pair, leaving total net worth unchanged
  const netBeforeTransfer = computeNetWorth(ledger).totalNetWorthCents
  const postedTransfer = postDueSchedule(ledger, 'tr-1', {
    amountCents: 25_000,
    updateDefaultAmount: true,
  })
  assert.equal(postedTransfer.posted, true)
  if (postedTransfer.posted) ledger = postedTransfer.ledger
  assert.equal(accountBalanceCents(ledger, 'acc-1'), 205_000 - 9_120 - 25_000)
  assert.equal(accountBalanceCents(ledger, 'acc-2'), 50_000 + 25_000)
  assert.equal(computeNetWorth(ledger).totalNetWorthCents, netBeforeTransfer)
  assert.equal(getRecurringSchedules(ledger).find((s) => s.id === 'tr-1')?.cents, 25_000)
})

test('skips, pauses, resumes, deletes schedules, and filters due windows (7, 14, 30 days)', () => {
  let ledger: Ledger = {
    accounts: [{ id: 'acc-1', name: 'Conto', provider: 'ING', opening: 100_000 }],
    movements: [],
    spaces: [],
  }
  ledger = addRecurringSchedule(
    ledger,
    createPersonalSchedule({
      id: 's-overdue',
      label: 'Bolletta gas',
      cents: 6_000,
      kind: 'expense',
      account: 'acc-1',
      startDate: '2026-12-10',
      frequency: 'monthly',
      dayOfMonth: 10,
      weekendShift: 'none',
    }),
  )
  ledger = addRecurringSchedule(
    ledger,
    createPersonalSchedule({
      id: 's-10d',
      label: 'Fibra',
      cents: 2_990,
      kind: 'expense',
      account: 'acc-1',
      startDate: '2026-12-27',
      frequency: 'monthly',
      dayOfMonth: 27,
      weekendShift: 'none',
    }),
  )
  ledger = addRecurringSchedule(
    ledger,
    createPersonalSchedule({
      id: 's-25d',
      label: 'Palestra',
      cents: 4_500,
      kind: 'expense',
      account: 'acc-1',
      startDate: '2027-01-11',
      frequency: 'monthly',
      dayOfMonth: 11,
      weekendShift: 'none',
    }),
  )

  const today = '2026-12-17'
  assert.deepEqual(
    deriveDueSchedules(ledger.recurringSchedules, today, 7).map((i) => i.schedule.id),
    ['s-overdue'],
  )
  assert.deepEqual(
    deriveDueSchedules(ledger.recurringSchedules, today, 14).map((i) => i.schedule.id),
    ['s-overdue', 's-10d'],
  )
  assert.deepEqual(
    deriveDueSchedules(ledger.recurringSchedules, today, 30).map((i) => i.schedule.id),
    ['s-overdue', 's-10d', 's-25d'],
  )
  assert.equal(deriveDueSchedules(ledger.recurringSchedules, today, 7)[0].status, 'overdue')

  // Skip overdue schedule: advances date without adding movement or mutating balance
  ledger = skipDueSchedule(ledger, 's-overdue')
  assert.equal(ledger.movements.length, 0)
  assert.equal(accountBalanceCents(ledger, 'acc-1'), 100_000)
  assert.equal(
    getRecurringSchedules(ledger).find((s) => s.id === 's-overdue')?.nextDueDate,
    '2027-01-10',
  )

  // Pause hides schedule from active due queue; resume brings it back
  ledger = togglePauseSchedule(ledger, 's-10d')
  assert.deepEqual(
    deriveDueSchedules(ledger.recurringSchedules, today, 14).map((i) => i.schedule.id),
    [],
  )
  ledger = togglePauseSchedule(ledger, 's-10d')
  assert.deepEqual(
    deriveDueSchedules(ledger.recurringSchedules, today, 14).map((i) => i.schedule.id),
    ['s-10d'],
  )

  // Delete removes schedule permanently
  ledger = deleteSchedule(ledger, 's-10d')
  assert.equal(
    getRecurringSchedules(ledger).some((s) => s.id === 's-10d'),
    false,
  )
})

test('posts recurring shared expenses in Condivisi and updates spaceNetBalanceCents accurately', () => {
  let ledger: Ledger = {
    accounts: [],
    movements: [],
    spaces: [{ id: 'sp-casa', name: 'Casa', member: 'Giulia', expenses: [] }],
  }

  const sharedRent = createSharedSchedule({
    id: 'sh-rent',
    spaceId: 'sp-casa',
    label: 'Affitto condiviso',
    cents: 120_000,
    payer: 'me',
    startDate: '2026-12-17',
    frequency: 'monthly',
    dayOfMonth: 17,
    weekendShift: 'none',
  })
  const sharedInternet = createSharedSchedule({
    id: 'sh-net',
    spaceId: 'sp-casa',
    label: 'Fibra casa',
    cents: 3_001,
    payer: 'other',
    startDate: '2026-12-18',
    frequency: 'monthly',
    dayOfMonth: 18,
    weekendShift: 'none',
  })

  ledger = addRecurringSchedule(ledger, sharedRent)
  ledger = addRecurringSchedule(ledger, sharedInternet)
  assert.equal(spaceNetBalanceCents(ledger.spaces[0]), 0)

  const post1 = postDueSchedule(ledger, 'sh-rent')
  assert.equal(post1.posted, true)
  if (post1.posted) ledger = post1.ledger
  assert.equal(spaceNetBalanceCents(ledger.spaces[0]), 60_000)

  const post2 = postDueSchedule(ledger, 'sh-net')
  assert.equal(post2.posted, true)
  if (post2.posted) ledger = post2.ledger
  // Other paid 30.01 EUR: the payer carries the odd cent (1501), I owe 1500 (main charged me 1501).
  assert.equal(spaceNetBalanceCents(ledger.spaces[0]), 60_000 - 1_500)
  assert.deepEqual(ledger.spaces[0].expenses[1].splits, [
    { participantId: 'me', cents: 1_500 },
    { participantId: 'other', cents: 1_501 },
  ])
  assert.equal(ledger.spaces[0].expenses.length, 2)
  assert.equal(ledger.spaces[0].expenses[0].scheduleId, 'sh-rent')
  assert.equal(ledger.spaces[0].expenses[0].scheduleCycleDate, '2026-12-17')

  // Copilot context includes upcoming schedules when due
  const due = deriveDueSchedules(ledger.recurringSchedules, '2027-01-15', 14, { scope: 'shared' })
  const copilotJson = JSON.parse(
    buildPrivateLedgerCopilotContext({
      page: 'Condivisi',
      ledger,
      from: '',
      through: '',
      periodCount: 0,
      periodExpenses: 0,
      sortedPeriod: [],
      accountName: () => 'Conto',
      balance: () => 0,
      money: (c) => `${(c / 100).toFixed(2)} €`,
      dueSchedules: due,
    }),
  ) as { scadenzeInArrivo?: Array<{ descrizione: string; scadenza: string }> }
  assert.equal(copilotJson.scadenzeInArrivo?.length, 2)
  assert.equal(copilotJson.scadenzeInArrivo?.[0].descrizione, 'Affitto condiviso')
})

test('unlocks existing encrypted vaults without recurringSchedules and preserves all prior data', async () => {
  const passphrase = 'passphrase-compatibilita-2026'
  const created = await unlockVault(passphrase)
  const legacyLedger: Ledger = {
    accounts: [{ id: 'a1', name: 'Conto Storico', provider: 'ING', opening: 150_000 }],
    movements: [
      {
        id: 'm1',
        account: 'a1',
        date: '2026-11-01',
        label: 'Stipendio',
        cents: 200_000,
        kind: 'income',
      },
    ],
    spaces: [
      {
        id: 's1',
        name: 'Casa',
        member: 'Alex',
        expenses: [{ id: 'e1', label: 'Spesa', cents: 4_000, payer: 'me' }],
      },
    ],
  }
  await created.save(legacyLedger, created.ledger)

  const reopened = await unlockVault(passphrase)
  assert.equal(reopened.ledger.recurringSchedules, undefined)
  assert.deepEqual(getRecurringSchedules(reopened.ledger), [])
  assert.deepEqual(deriveDueSchedules(reopened.ledger.recurringSchedules, '2026-12-17', 14), [])
  assert.equal(reopened.ledger.accounts[0].name, 'Conto Storico')
  assert.equal(reopened.ledger.movements.length, 1)
  assert.equal(reopened.ledger.spaces[0].expenses.length, 1)
})

test('stores categoryId on personal non-transfer schedules, posts into monthly budgets, and falls back to payee rules', () => {
  let ledger: Ledger = {
    accounts: [
      { id: 'acc-1', name: 'Conto Principale', provider: 'ING', opening: 300_000 },
      { id: 'acc-2', name: 'Risparmio', provider: 'Revolut', opening: 50_000 },
    ],
    categories: [
      { id: 'cat-casa', name: 'Casa', color: 'forest' },
      { id: 'cat-utenze', name: 'Utenze', color: 'amber' },
      { id: 'cat-lavoro', name: 'Lavoro', color: 'teal' },
    ],
    payeeRules: [
      { id: 'r-enel', keyword: 'enel', categoryId: 'cat-utenze' },
      { id: 'r-transfer', keyword: 'risparmio', categoryId: 'cat-casa' },
    ],
    budgets: [
      { categoryId: 'cat-casa', monthlyLimitCents: 90_000, rollover: false, startMonth: '2026-12' },
      {
        categoryId: 'cat-utenze',
        monthlyLimitCents: 15_000,
        rollover: false,
        startMonth: '2026-12',
      },
    ],
    movements: [],
    spaces: [],
  }

  const rent = createPersonalSchedule({
    id: 'rent-cat',
    label: 'Affitto mensile',
    cents: 72_000,
    kind: 'expense',
    account: 'acc-1',
    categoryId: 'cat-casa',
    startDate: '2026-12-20',
    frequency: 'monthly',
    dayOfMonth: 20,
    weekendShift: 'none',
  })
  const salary = createPersonalSchedule({
    id: 'sal-cat',
    label: 'Stipendio',
    cents: 240_000,
    kind: 'income',
    account: 'acc-1',
    categoryId: 'cat-lavoro',
    startDate: '2026-12-27',
    frequency: 'monthly',
    dayOfMonth: 27,
    weekendShift: 'none',
  })
  const uncategorizedBill = createPersonalSchedule({
    id: 'enel-uncat',
    label: 'Bolletta Enel Energia',
    cents: 7_950,
    kind: 'expense',
    account: 'acc-1',
    startDate: '2026-12-20',
    frequency: 'monthly',
    dayOfMonth: 20,
    weekendShift: 'none',
  })
  const transferWithCategoryAttempt = createPersonalSchedule({
    id: 'tr-nocat',
    label: 'Risparmio mensile',
    cents: 25_000,
    kind: 'transfer',
    account: 'acc-1',
    targetAccount: 'acc-2',
    categoryId: 'cat-casa',
    startDate: '2026-12-21',
    frequency: 'monthly',
    dayOfMonth: 21,
    weekendShift: 'none',
  })

  assert.equal(rent.categoryId, 'cat-casa')
  assert.equal(salary.categoryId, 'cat-lavoro')
  assert.equal(uncategorizedBill.categoryId, undefined)
  assert.equal(transferWithCategoryAttempt.categoryId, undefined)

  ledger = addRecurringSchedule(ledger, rent)
  ledger = addRecurringSchedule(ledger, salary)
  ledger = addRecurringSchedule(ledger, uncategorizedBill)
  ledger = addRecurringSchedule(ledger, transferWithCategoryAttempt)

  const p1 = postDueSchedule(ledger, 'rent-cat')
  assert.equal(p1.posted, true)
  if (p1.posted) ledger = p1.ledger

  const p2 = postDueSchedule(ledger, 'sal-cat')
  assert.equal(p2.posted, true)
  if (p2.posted) ledger = p2.ledger

  const p3 = postDueSchedule(ledger, 'enel-uncat')
  assert.equal(p3.posted, true)
  if (p3.posted) ledger = p3.ledger

  const p4 = postDueSchedule(ledger, 'tr-nocat')
  assert.equal(p4.posted, true)
  if (p4.posted) ledger = p4.ledger

  assert.equal(ledger.movements.find((m) => m.scheduleId === 'rent-cat')?.categoryId, 'cat-casa')
  assert.equal(ledger.movements.find((m) => m.scheduleId === 'sal-cat')?.categoryId, 'cat-lavoro')
  // Uncategorized personal schedule inherits matching payee rule
  assert.equal(
    ledger.movements.find((m) => m.scheduleId === 'enel-uncat')?.categoryId,
    'cat-utenze',
  )
  // Transfer legs never receive a categoryId even when a payee rule matches the label
  for (const leg of ledger.movements.filter((m) => m.scheduleId === 'tr-nocat')) {
    assert.equal(leg.categoryId, undefined)
  }

  // Monthly budget breakdown immediately reflects posted categorized expenses
  const breakdown = computeMonthlyCategoryBreakdown(ledger, '2026-12')
  assert.equal(breakdown.rows.find((r) => r.category.id === 'cat-casa')?.spentCents, 72_000)
  assert.equal(breakdown.rows.find((r) => r.category.id === 'cat-casa')?.remainingCents, 18_000)
  assert.equal(breakdown.rows.find((r) => r.category.id === 'cat-utenze')?.spentCents, 7_950)
  assert.equal(breakdown.uncategorizedSpentCents, 0)
})

test('updateSchedule edits personal and shared schedules in place, preserves lastPostedCycleDate/paused, and validates inputs', () => {
  let ledger: Ledger = {
    accounts: [
      { id: 'acc-1', name: 'Conto 1', provider: 'ING', opening: 100_000 },
      { id: 'acc-2', name: 'Conto 2', provider: 'Revolut', opening: 50_000 },
    ],
    categories: [
      { id: 'cat-casa', name: 'Casa', color: 'forest' },
      { id: 'cat-utenze', name: 'Utenze', color: 'amber' },
    ],
    movements: [],
    spaces: [{ id: 'sp-1', name: 'Casa', member: 'Giulia', expenses: [] }],
  }

  const personal = createPersonalSchedule({
    id: 'p-1',
    label: 'Affitto',
    cents: 70_000,
    kind: 'expense',
    account: 'acc-1',
    categoryId: 'cat-casa',
    startDate: '2026-12-20',
    frequency: 'monthly',
    dayOfMonth: 20,
    weekendShift: 'none',
  })
  const transfer = createPersonalSchedule({
    id: 't-1',
    label: 'Giroconto',
    cents: 15_000,
    kind: 'transfer',
    account: 'acc-1',
    targetAccount: 'acc-2',
    startDate: '2026-12-22',
    frequency: 'monthly',
    dayOfMonth: 22,
    weekendShift: 'none',
  })
  const shared = createSharedSchedule({
    id: 's-1',
    spaceId: 'sp-1',
    label: 'Fibra casa',
    cents: 3_000,
    payer: 'me',
    startDate: '2026-12-18',
    frequency: 'monthly',
    dayOfMonth: 18,
    weekendShift: 'none',
  })

  ledger = addRecurringSchedule(ledger, personal)
  ledger = addRecurringSchedule(ledger, transfer)
  ledger = addRecurringSchedule(ledger, shared)

  // Post personal once so lastPostedCycleDate is populated, then pause it
  const posted = postDueSchedule(ledger, 'p-1')
  assert.equal(posted.posted, true)
  if (posted.posted) ledger = posted.ledger
  ledger = togglePauseSchedule(ledger, 'p-1')

  // Validation failures
  assert.equal(
    updateSchedule(ledger, 'missing', {
      label: 'X',
      cents: 100,
      startDate: '2027-01-10',
      frequency: 'monthly',
      weekendShift: 'none',
    }).ok,
    false,
  )
  assert.equal(
    updateSchedule(ledger, 'p-1', {
      label: '   ',
      cents: 100,
      startDate: '2027-01-10',
      frequency: 'monthly',
      weekendShift: 'none',
    }).ok,
    false,
  )
  assert.equal(
    updateSchedule(ledger, 'p-1', {
      label: 'Ok',
      cents: 0,
      startDate: '2027-01-10',
      frequency: 'monthly',
      weekendShift: 'none',
    }).ok,
    false,
  )
  assert.equal(
    updateSchedule(ledger, 'p-1', {
      label: 'Ok',
      cents: 100,
      startDate: '2027-02-30',
      frequency: 'monthly',
      weekendShift: 'none',
    }).ok,
    false,
  )
  assert.equal(
    updateSchedule(ledger, 't-1', {
      label: 'Giro',
      cents: 10_000,
      startDate: '2027-01-10',
      frequency: 'monthly',
      weekendShift: 'none',
      account: 'acc-1',
      targetAccount: 'acc-1',
    }).ok,
    false,
  )

  // Valid update on personal schedule: change label, amount, category, account, frequency (weekly clears dayOfMonth), weekend shift
  // 2027-01-23 is Saturday -> previous shifts to 2027-01-22
  const updatedPersonal = updateSchedule(ledger, 'p-1', {
    label: '  Affitto aggiornato ',
    cents: 75_000,
    account: 'acc-2',
    categoryId: 'cat-utenze',
    startDate: '2027-01-23',
    frequency: 'weekly',
    weekendShift: 'previous',
  })
  assert.equal(updatedPersonal.ok, true)
  if (!updatedPersonal.ok) return
  ledger = updatedPersonal.ledger
  assert.equal(updatedPersonal.schedule.id, 'p-1')
  assert.equal(updatedPersonal.schedule.label, 'Affitto aggiornato')
  assert.equal(updatedPersonal.schedule.cents, 75_000)
  assert.equal(updatedPersonal.schedule.baseDueDate, '2027-01-23')
  assert.equal(updatedPersonal.schedule.nextDueDate, '2027-01-22')
  assert.equal(updatedPersonal.schedule.dayOfMonth, undefined)
  assert.equal(updatedPersonal.schedule.paused, true)
  assert.equal(updatedPersonal.schedule.lastPostedCycleDate, '2026-12-20')
  if (updatedPersonal.schedule.scope === 'personal') {
    assert.equal(updatedPersonal.schedule.account, 'acc-2')
    assert.equal(updatedPersonal.schedule.categoryId, 'cat-utenze')
  }

  // Valid update on transfer schedule never stores categoryId
  const updatedTransfer = updateSchedule(ledger, 't-1', {
    label: 'Giroconto inverso',
    cents: 20_000,
    account: 'acc-2',
    targetAccount: 'acc-1',
    categoryId: 'cat-casa',
    startDate: '2027-01-15',
    frequency: 'monthly',
    dayOfMonth: 15,
    weekendShift: 'none',
  })
  assert.equal(updatedTransfer.ok, true)
  if (!updatedTransfer.ok) return
  if (updatedTransfer.schedule.scope === 'personal') {
    assert.equal(updatedTransfer.schedule.account, 'acc-2')
    assert.equal(updatedTransfer.schedule.targetAccount, 'acc-1')
    assert.equal(updatedTransfer.schedule.categoryId, undefined)
  }

  // Valid update on shared schedule updates payer and due dates
  const updatedShared = updateSchedule(ledger, 's-1', {
    label: 'Fibra casa 1Gbps',
    cents: 3_490,
    payer: 'other',
    startDate: '2027-01-05',
    frequency: 'quarterly',
    dayOfMonth: 5,
    weekendShift: 'none',
  })
  assert.equal(updatedShared.ok, true)
  if (!updatedShared.ok) return
  assert.equal(updatedShared.schedule.scope, 'shared')
  if (updatedShared.schedule.scope === 'shared') {
    assert.equal(updatedShared.schedule.payer, 'other')
    assert.equal(updatedShared.schedule.cents, 3_490)
    assert.equal(updatedShared.schedule.nextDueDate, '2027-01-05')
    assert.equal(updatedShared.schedule.dayOfMonth, 5)
  }
})

test('unlocks encrypted vault with legacy schedules lacking categoryId and cleans up on category deletion', async () => {
  const passphrase = 'passphrase-legacy-sched-2026'
  const created = await unlockVault(passphrase)
  const legacyWithSchedule: Ledger = {
    accounts: [{ id: 'a1', name: 'Conto', provider: 'ING', opening: 100_000 }],
    categories: [{ id: 'cat-casa', name: 'Casa', color: 'forest' }],
    movements: [],
    spaces: [],
    recurringSchedules: [
      {
        id: 'legacy-s1',
        scope: 'personal',
        label: 'Condominio',
        cents: 12_000,
        kind: 'expense',
        account: 'a1',
        frequency: 'monthly',
        dayOfMonth: 10,
        weekendShift: 'none',
        baseDueDate: '2026-12-10',
        nextDueDate: '2026-12-10',
      },
      {
        id: 'cat-s2',
        scope: 'personal',
        label: 'Affitto',
        cents: 80_000,
        kind: 'expense',
        account: 'a1',
        categoryId: 'cat-casa',
        frequency: 'monthly',
        dayOfMonth: 15,
        weekendShift: 'none',
        baseDueDate: '2026-12-15',
        nextDueDate: '2026-12-15',
      },
    ],
  }
  await created.save(legacyWithSchedule, created.ledger)

  const reopened = await unlockVault(passphrase)
  assert.equal(reopened.ledger.recurringSchedules?.length, 2)
  const cleaned = deleteCategory(reopened.ledger, 'cat-casa')
  const affitto = cleaned.recurringSchedules?.find((s) => s.id === 'cat-s2')
  assert.equal(affitto?.scope === 'personal' ? affitto.categoryId : 'invalid', undefined)

  // Posting both schedules after category deletion succeeds cleanly without throwing
  const p1 = postDueSchedule(cleaned, 'legacy-s1')
  assert.equal(p1.posted, true)
  if (!p1.posted) return
  const p2 = postDueSchedule(p1.ledger, 'cat-s2')
  assert.equal(p2.posted, true)
  if (!p2.posted) return
  assert.equal(p2.ledger.movements.find((m) => m.scheduleId === 'cat-s2')?.categoryId, undefined)
})

test('propagates categoryId from personal schedules into posted movements and monthly category budgets, excluding transfers', () => {
  let ledger: Ledger = {
    accounts: [
      { id: 'acc-1', name: 'Conto Principale', provider: 'ING', opening: 300_000 },
      { id: 'acc-2', name: 'Risparmio', provider: 'Revolut', opening: 50_000 },
    ],
    categories: [
      { id: 'cat-casa', name: 'Casa', color: 'forest' },
      { id: 'cat-food', name: 'Alimentari', color: 'sage' },
    ],
    budgets: [
      {
        categoryId: 'cat-casa',
        monthlyLimitCents: 100_000,
        rollover: false,
        startMonth: '2026-12',
      },
    ],
    movements: [],
    spaces: [],
  }

  const rent = createPersonalSchedule({
    id: 'rent-cat',
    label: 'Affitto mensile',
    cents: 72_000,
    kind: 'expense',
    account: 'acc-1',
    categoryId: 'cat-casa',
    startDate: '2026-12-20',
    frequency: 'monthly',
    dayOfMonth: 20,
    weekendShift: 'none',
  })
  assert.equal(rent.categoryId, 'cat-casa')

  // Transfers must never store or emit a categoryId
  const transfer = createPersonalSchedule({
    id: 'tr-cat',
    label: 'Giroconto risparmio',
    cents: 15_000,
    kind: 'transfer',
    account: 'acc-1',
    targetAccount: 'acc-2',
    categoryId: 'cat-casa',
    startDate: '2026-12-21',
    frequency: 'monthly',
    dayOfMonth: 21,
    weekendShift: 'none',
  })
  assert.equal(transfer.categoryId, undefined)

  ledger = addRecurringSchedule(ledger, rent)
  ledger = addRecurringSchedule(ledger, transfer)

  const postedRent = postDueSchedule(ledger, 'rent-cat')
  assert.equal(postedRent.posted, true)
  if (postedRent.posted) ledger = postedRent.ledger

  const postedTransfer = postDueSchedule(ledger, 'tr-cat')
  assert.equal(postedTransfer.posted, true)
  if (postedTransfer.posted) ledger = postedTransfer.ledger

  const rentMovement = ledger.movements.find((m) => m.scheduleId === 'rent-cat')
  assert.equal(rentMovement?.categoryId, 'cat-casa')
  assert.ok(
    ledger.movements
      .filter((m) => m.scheduleId === 'tr-cat')
      .every((m) => m.categoryId === undefined),
  )

  const breakdown = computeMonthlyCategoryBreakdown(ledger, '2026-12')
  const casaRow = breakdown.rows.find((r) => r.category.id === 'cat-casa')!
  assert.equal(casaRow.spentCents, 72_000)
  assert.equal(casaRow.remainingCents, 28_000)
  assert.equal(breakdown.uncategorizedSpentCents, 0)
})

test('rejects posting orphaned schedules with missing-account, missing-target-account, and missing-space without altering bankCashCents', () => {
  const ledger: Ledger = {
    accounts: [{ id: 'acc-1', name: 'Conto Principale', provider: 'ING', opening: 200_000 }],
    movements: [],
    spaces: [],
    recurringSchedules: [
      {
        id: 'orphan-acc',
        scope: 'personal',
        kind: 'expense',
        label: 'Bolletta vecchio conto',
        cents: 5_000,
        account: 'acc-deleted',
        frequency: 'monthly',
        dayOfMonth: 15,
        weekendShift: 'none',
        baseDueDate: '2026-12-15',
        nextDueDate: '2026-12-15',
      },
      {
        id: 'orphan-target',
        scope: 'personal',
        kind: 'transfer',
        label: 'Trasferimento verso conto eliminato',
        cents: 10_000,
        account: 'acc-1',
        targetAccount: 'acc-deleted',
        frequency: 'monthly',
        dayOfMonth: 16,
        weekendShift: 'none',
        baseDueDate: '2026-12-16',
        nextDueDate: '2026-12-16',
      },
      {
        id: 'orphan-space',
        scope: 'shared',
        spaceId: 'sp-deleted',
        label: 'Fibra spazio eliminato',
        cents: 3_000,
        payer: 'me',
        frequency: 'monthly',
        dayOfMonth: 17,
        weekendShift: 'none',
        baseDueDate: '2026-12-17',
        nextDueDate: '2026-12-17',
      },
    ],
  }

  const cashBefore = computeNetWorth(ledger).bankCashCents
  assert.equal(cashBefore, 200_000)

  const resAcc = postDueSchedule(ledger, 'orphan-acc')
  assert.equal(resAcc.posted, false)
  if (!resAcc.posted) assert.equal(resAcc.reason, 'missing-account')
  assert.equal(resAcc.ledger.movements.length, 0)
  assert.equal(computeNetWorth(resAcc.ledger).bankCashCents, cashBefore)

  const resTarget = postDueSchedule(ledger, 'orphan-target')
  assert.equal(resTarget.posted, false)
  if (!resTarget.posted) assert.equal(resTarget.reason, 'missing-target-account')
  assert.equal(resTarget.ledger.movements.length, 0)
  assert.equal(computeNetWorth(resTarget.ledger).bankCashCents, cashBefore)

  const resSpace = postDueSchedule(ledger, 'orphan-space')
  assert.equal(resSpace.posted, false)
  if (!resSpace.posted) assert.equal(resSpace.reason, 'missing-space')
  assert.equal(computeNetWorth(resSpace.ledger).bankCashCents, cashBefore)
})

test('updateSchedule updates personal and shared schedule fields, recalculates due dates, and repairs orphaned personal schedules', () => {
  let ledger: Ledger = {
    accounts: [
      { id: 'acc-1', name: 'Conto Principale', provider: 'ING', opening: 200_000 },
      { id: 'acc-2', name: 'Carta', provider: 'Revolut', opening: 50_000 },
    ],
    categories: [
      { id: 'cat-casa', name: 'Casa', color: 'forest' },
      { id: 'cat-util', name: 'Bollette', color: 'amber' },
    ],
    movements: [],
    spaces: [{ id: 'sp-1', name: 'Casa', member: 'Giulia', expenses: [] }],
    recurringSchedules: [
      {
        id: 'orphan-bill',
        scope: 'personal',
        kind: 'expense',
        label: 'Bolletta luce',
        cents: 7_950,
        account: 'acc-missing',
        categoryId: 'cat-casa',
        frequency: 'monthly',
        dayOfMonth: 20,
        weekendShift: 'none',
        baseDueDate: '2026-12-20',
        nextDueDate: '2026-12-20',
      },
      {
        id: 'shared-bill',
        scope: 'shared',
        spaceId: 'sp-1',
        label: 'Fibra',
        cents: 3_000,
        payer: 'me',
        frequency: 'monthly',
        dayOfMonth: 10,
        weekendShift: 'none',
        baseDueDate: '2026-12-10',
        nextDueDate: '2026-12-10',
      },
    ],
  }

  // Repair orphaned personal schedule, update category, amount, and shift weekend (2026-12-20 is Sunday -> Friday 2026-12-18)
  const repaired = updateSchedule(ledger, 'orphan-bill', {
    label: 'Bolletta luce e gas',
    cents: 8_500,
    account: 'acc-2',
    categoryId: 'cat-util',
    frequency: 'monthly',
    dayOfMonth: 20,
    startDate: '2026-12-20',
    weekendShift: 'previous',
  })
  assert.equal(repaired.ok, true)
  if (!repaired.ok) return
  ledger = repaired.ledger
  assert.equal(repaired.schedule.scope, 'personal')
  if (repaired.schedule.scope === 'personal') {
    assert.equal(repaired.schedule.label, 'Bolletta luce e gas')
    assert.equal(repaired.schedule.cents, 8_500)
    assert.equal(repaired.schedule.account, 'acc-2')
    assert.equal(repaired.schedule.categoryId, 'cat-util')
    assert.equal(repaired.schedule.baseDueDate, '2026-12-20')
    assert.equal(repaired.schedule.nextDueDate, '2026-12-18')
  }

  // Repaired schedule can now be posted cleanly and carries updated categoryId
  const posted = postDueSchedule(ledger, 'orphan-bill')
  assert.equal(posted.posted, true)
  if (posted.posted) {
    assert.equal(posted.ledger.movements[0].account, 'acc-2')
    assert.equal(posted.ledger.movements[0].categoryId, 'cat-util')
  }

  // Clearing categoryId with null removes it; switching to weekly clears dayOfMonth
  const clearedCat = updateSchedule(ledger, 'orphan-bill', {
    categoryId: null,
    frequency: 'weekly',
    startDate: '2026-12-21',
    weekendShift: 'none',
  })
  assert.equal(clearedCat.ok, true)
  if (clearedCat.ok && clearedCat.schedule.scope === 'personal') {
    assert.equal(clearedCat.schedule.categoryId, undefined)
    assert.equal(clearedCat.schedule.dayOfMonth, undefined)
    assert.equal(clearedCat.schedule.nextDueDate, '2026-12-21')
  }

  // Shared schedule update changes payer and amount
  const updatedShared = updateSchedule(ledger, 'shared-bill', {
    label: 'Fibra casa',
    cents: 3_490,
    payer: 'other',
    startDate: '2026-12-15',
  })
  assert.equal(updatedShared.ok, true)
  if (updatedShared.ok && updatedShared.schedule.scope === 'shared') {
    assert.equal(updatedShared.schedule.payer, 'other')
    assert.equal(updatedShared.schedule.cents, 3_490)
    assert.equal(updatedShared.schedule.nextDueDate, '2026-12-15')
  }

  // Validation rejects invalid account or empty label
  assert.equal(updateSchedule(ledger, 'orphan-bill', { account: 'nonexistent' }).ok, false)
  assert.equal(updateSchedule(ledger, 'orphan-bill', { label: '   ' }).ok, false)
})

test('transfer schedules between accounts in different currencies are neither saved nor posted', () => {
  const schedule = createPersonalSchedule({
    id: 'fx-transfer',
    label: 'Giroconto estero',
    cents: 10_000,
    kind: 'transfer',
    account: 'acc-eur',
    targetAccount: 'acc-usd',
    startDate: '2027-01-10',
    frequency: 'monthly',
    weekendShift: 'none',
  })
  const ledger: Ledger = {
    accounts: [
      { id: 'acc-eur', name: 'Conto EUR', provider: 'Manuale', opening: 0 },
      { id: 'acc-usd', name: 'Conto USD', provider: 'Manuale', opening: 0, currency: 'USD' },
      { id: 'acc-eur-2', name: 'Risparmi EUR', provider: 'Manuale', opening: 0 },
    ],
    movements: [],
    spaces: [],
    recurringSchedules: [schedule],
  }

  const posted = postDueSchedule(ledger, 'fx-transfer')
  assert.equal(posted.posted, false)
  if (!posted.posted) assert.equal(posted.reason, 'currency-mismatch')
  assert.equal(posted.ledger.movements.length, 0)

  assert.equal(updateSchedule(ledger, 'fx-transfer', { label: 'Giroconto' }).ok, false)
  const repaired = updateSchedule(ledger, 'fx-transfer', { targetAccount: 'acc-eur-2' })
  assert.equal(repaired.ok, true)
  if (repaired.ok) assert.equal(postDueSchedule(repaired.ledger, 'fx-transfer').posted, true)
})

test('a recurring expense in a space with more than two members charges a real participant and balances to zero', () => {
  const schedule = (spaceId: string, payer: string) =>
    createSharedSchedule({
      id: `sh-${spaceId}-${payer}`,
      spaceId,
      label: 'Affitto',
      cents: 10_000,
      payer,
      startDate: '2026-12-17',
      frequency: 'monthly',
      weekendShift: 'none',
    })
  const balances = (ledger: Ledger) => computeSpaceBalances(ledger.spaces[0]).balances

  // A two-person space that later gained a member keeps 'other' as a real participant.
  const added = addSpaceParticipant(
    { id: 'sp-old', name: 'Casa', member: 'Giulia', expenses: [] },
    'Marco',
  )
  assert.ok(added.ok)
  let migrated: Ledger = { accounts: [], movements: [], spaces: [added.space] }
  migrated = addRecurringSchedule(migrated, schedule('sp-old', 'other'))
  const posted = postDueSchedule(migrated, 'sh-sp-old-other')
  assert.equal(posted.posted, true)
  assert.equal(posted.ledger.spaces[0].expenses[0].payer, 'other')
  assert.equal(
    balances(posted.ledger).reduce((sum, b) => sum + b.cents, 0),
    0,
  )
  assert.deepEqual(
    balances(posted.ledger).map((b) => b.cents),
    [-3_333, 6_666, -3_333],
  )

  // A space born with three members has no 'other': refuse instead of inventing a payer.
  const space = createSpace('Viaggio', ['Alex', 'Sam'])
  let native: Ledger = { accounts: [], movements: [], spaces: [space] }
  native = addRecurringSchedule(native, schedule(space.id, 'other'))
  const refused = postDueSchedule(native, `sh-${space.id}-other`)
  assert.equal(refused.posted, false)
  assert.equal(!refused.posted && refused.reason, 'invalid-payer')
  assert.equal(refused.ledger, native)

  // Choosing a real member works, and the saved schedule survives validation by id.
  const sam = space.participants[2].id
  native = addRecurringSchedule(native, schedule(space.id, sam))
  const bySam = postDueSchedule(native, `sh-${space.id}-${sam}`)
  assert.equal(bySam.posted, true)
  assert.equal(bySam.ledger.spaces[0].expenses[0].payer, sam)
  assert.equal(
    balances(bySam.ledger).reduce((sum, b) => sum + b.cents, 0),
    0,
  )
  assert.deepEqual(
    balances(bySam.ledger).map((b) => b.cents),
    [-3_333, -3_333, 6_666],
  )

  // Editing the posted expense keeps the link to its cycle, so it cannot be posted twice.
  const expense = bySam.ledger.spaces[0].expenses[0]
  const edited = recordSharedExpense(bySam.ledger, {
    spaceId: space.id,
    expenseId: expense.id,
    date: expense.date,
    label: 'Affitto corretto',
    cents: expense.cents,
    payer: sam,
    splitMode: 'equal',
    splits: expense.splits!,
  })
  assert.equal(edited.spaces[0].expenses[0].scheduleId, `sh-${space.id}-${sam}`)
  assert.equal(edited.spaces[0].expenses[0].scheduleCycleDate, '2026-12-17')
})
