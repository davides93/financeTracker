import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { initializeStorage } from '../src/vaultStorage.ts'
import { unlockVault } from '../src/ledgerVault.ts'
import type { Ledger, PayeeRule } from '../src/ledgerVault.ts'
import {
  applyPayeeRulesToLedger,
  applyPayeeRulesToMovements,
  assignMovementCategory,
  computeMonthlyCategoryBreakdown,
  createCategory,
  createPayeeRule,
  deleteCategory,
  deletePayeeRule,
  matchPayeeRule,
  matchPreparedPayeeRule,
  movePayeeRule,
  preparePayeeRules,
  removeCategoryBudget,
  renameCategory,
  UNCATEGORIZED_FILTER,
  upsertCategoryBudget,
} from '../src/categoriesBudgets.ts'
import { applyImportBatch, prepareHistoryWithOptions } from '../src/historyImport.ts'
import {
  buildPrivateLedgerCopilotContext,
  derivePeriodMovements,
} from '../src/privateLedgerDerivations.ts'
import { formatCents } from '../src/formatters.ts'

const store = new Map<string, string>()

Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null
    },
    setItem(key: string, value: string) {
      store.set(key, String(value))
    },
    removeItem(key: string) {
      store.delete(key)
    },
    clear() {
      store.clear()
    },
  },
  configurable: true,
})

await initializeStorage()

beforeEach(() => {
  store.clear()
})

function baseLedger(): Ledger {
  return {
    accounts: [
      { id: 'acc-1', name: 'ING', provider: 'ING', opening: 100_000 },
      { id: 'acc-2', name: 'Revolut', provider: 'Revolut', opening: 50_000 },
    ],
    movements: [
      {
        id: 'm1',
        account: 'acc-1',
        date: '2026-01-05',
        label: 'Esselunga Milano',
        cents: -8_500,
        kind: 'expense',
      },
      {
        id: 'm2',
        account: 'acc-1',
        date: '2026-01-12',
        label: 'Pizzeria Da Mario',
        cents: -3_200,
        kind: 'expense',
      },
      {
        id: 'm3',
        account: 'acc-1',
        date: '2026-01-15',
        label: 'Stipendio Azienda',
        cents: 250_000,
        kind: 'income',
      },
      {
        id: 'm4',
        account: 'acc-1',
        date: '2026-01-20',
        label: 'Giroconto Revolut',
        cents: -20_000,
        kind: 'transfer',
      },
      {
        id: 'm5',
        account: 'acc-2',
        date: '2026-01-20',
        label: 'Giroconto Revolut',
        cents: 20_000,
        kind: 'transfer',
      },
    ],
    spaces: [],
  }
}

test('category CRUD: create, rename, duplicate rejection, and cascading delete leaving movements intact', () => {
  let ledger = baseLedger()

  const created1 = createCategory(ledger, 'Spesa alimentare', 'forest', 'cat-food')
  assert.equal(created1.ok, true)
  if (!created1.ok) return
  ledger = created1.ledger

  const duplicate = createCategory(ledger, '  spesa ALIMENTARE ', 'amber')
  assert.equal(duplicate.ok, false)

  const created2 = createCategory(ledger, 'Ristoranti', 'terracotta', 'cat-dining')
  assert.equal(created2.ok, true)
  if (!created2.ok) return
  ledger = created2.ledger

  const renamed = renameCategory(ledger, 'cat-food', 'Alimentari', 'sage')
  assert.equal(renamed.ok, true)
  if (!renamed.ok) return
  ledger = renamed.ledger
  assert.equal(ledger.categories?.find((c) => c.id === 'cat-food')?.name, 'Alimentari')
  assert.equal(ledger.categories?.find((c) => c.id === 'cat-food')?.color, 'sage')

  // Assign category to movement, add rule and budget for cat-food
  ledger = assignMovementCategory(ledger, 'm1', 'cat-food')
  // Transfers must ignore category assignment
  ledger = assignMovementCategory(ledger, 'm4', 'cat-food')
  assert.equal(ledger.movements.find((m) => m.id === 'm1')?.categoryId, 'cat-food')
  assert.equal(ledger.movements.find((m) => m.id === 'm4')?.categoryId, undefined)

  const ruleRes = createPayeeRule(ledger, 'esselunga', 'cat-food', 'rule-1')
  assert.equal(ruleRes.ok, true)
  if (!ruleRes.ok) return
  ledger = ruleRes.ledger

  const budgetRes = upsertCategoryBudget(ledger, 'cat-food', 40_000, true, '2026-01')
  assert.equal(budgetRes.ok, true)
  if (!budgetRes.ok) return
  ledger = budgetRes.ledger

  // Add recurring schedules (personal linked to cat-food, personal linked to cat-dining, and shared)
  ledger = {
    ...ledger,
    recurringSchedules: [
      {
        id: 'sched-food',
        scope: 'personal',
        label: 'Spesa settimanale',
        cents: 8_000,
        kind: 'expense',
        account: 'acc-1',
        categoryId: 'cat-food',
        frequency: 'weekly',
        weekendShift: 'none',
        nextDueDate: '2026-01-19',
      },
      {
        id: 'sched-dining',
        scope: 'personal',
        label: 'Cena mensile',
        cents: 6_000,
        kind: 'expense',
        account: 'acc-1',
        categoryId: 'cat-dining',
        frequency: 'monthly',
        dayOfMonth: 15,
        weekendShift: 'none',
        nextDueDate: '2026-01-15',
      },
    ],
  }

  // Delete category -> movement & schedule stay intact as uncategorized, rule & budget cleaned up
  ledger = deleteCategory(ledger, 'cat-food')
  assert.equal(ledger.categories?.length, 1)
  assert.equal(ledger.categories?.[0].id, 'cat-dining')
  assert.equal(ledger.movements.length, 5)
  assert.equal(ledger.movements.find((m) => m.id === 'm1')?.categoryId, undefined)
  assert.equal(ledger.payeeRules?.length, 0)
  assert.equal(ledger.budgets?.length, 0)
  const schedFood = ledger.recurringSchedules?.find((s) => s.id === 'sched-food')
  const schedDining = ledger.recurringSchedules?.find((s) => s.id === 'sched-dining')
  assert.equal(schedFood?.scope === 'personal' ? schedFood.categoryId : 'invalid', undefined)
  assert.equal(schedDining?.scope === 'personal' ? schedDining.categoryId : 'invalid', 'cat-dining')
})

test('ordered keyword payee rules match case-insensitively, reorder cleanly, and apply on demand to uncategorized movements', () => {
  let ledger = baseLedger()
  const c1 = createCategory(ledger, 'Supermercato', 'forest', 'cat-market')
  assert.equal(c1.ok, true)
  if (!c1.ok) return
  ledger = c1.ledger

  const c2 = createCategory(ledger, 'Spesa Esselunga', 'amber', 'cat-esselunga')
  assert.equal(c2.ok, true)
  if (!c2.ok) return
  ledger = c2.ledger

  const r1 = createPayeeRule(ledger, 'milano', 'cat-market', 'r1')
  assert.equal(r1.ok, true)
  if (!r1.ok) return
  ledger = r1.ledger

  const r2 = createPayeeRule(ledger, 'ESSELUNGA', 'cat-esselunga', 'r2')
  assert.equal(r2.ok, true)
  if (!r2.ok) return
  ledger = r2.ledger

  // First rule ('milano') wins before reordering
  assert.equal(matchPayeeRule('Esselunga Milano', ledger.payeeRules), 'cat-market')

  // Move 'ESSELUNGA' up -> now it wins
  ledger = movePayeeRule(ledger, 'r2', 'up')
  assert.equal(matchPayeeRule('Esselunga Milano', ledger.payeeRules), 'cat-esselunga')

  // Pre-categorize m2 so on-demand application leaves it untouched
  ledger = assignMovementCategory(ledger, 'm2', 'cat-market')
  const r3 = createPayeeRule(ledger, 'pizzeria', 'cat-esselunga', 'r3')
  assert.equal(r3.ok, true)
  if (!r3.ok) return
  ledger = r3.ledger

  // Add a rule that matches transfer description to verify transfers are skipped
  const r4 = createPayeeRule(ledger, 'giroconto', 'cat-market', 'r4')
  assert.equal(r4.ok, true)
  if (!r4.ok) return
  ledger = r4.ledger

  const applied = applyPayeeRulesToLedger(ledger)
  assert.equal(applied.matchedCount, 1) // Only m1 matched; m2 already categorized, m4/m5 are transfers
  assert.equal(applied.ledger.movements.find((m) => m.id === 'm1')?.categoryId, 'cat-esselunga')
  assert.equal(applied.ledger.movements.find((m) => m.id === 'm2')?.categoryId, 'cat-market')
  assert.equal(applied.ledger.movements.find((m) => m.id === 'm4')?.categoryId, undefined)

  // Delete rule
  const afterDelete = deletePayeeRule(applied.ledger, 'r2')
  assert.equal(
    afterDelete.payeeRules?.some((r) => r.id === 'r2'),
    false,
  )
})

test('preparePayeeRules and matchPreparedPayeeRule match matchPayeeRule parity and early-return semantics', () => {
  const validCategoryIds = new Set(['cat-market', 'cat-esselunga', 'cat-dining'])
  const rules: PayeeRule[] = [
    { id: 'r-blank', keyword: '   \t  ', categoryId: 'cat-market' },
    { id: 'r-deleted', keyword: 'esselunga', categoryId: 'cat-deleted' },
    { id: 'r-first', keyword: '  MILANO  ', categoryId: 'cat-market' },
    { id: 'r-second', keyword: '  EsSeLuNgA ', categoryId: 'cat-esselunga' },
    { id: 'r-dining', keyword: 'pizzeria', categoryId: 'cat-dining' },
  ]

  const preparedWithValid = preparePayeeRules(rules, validCategoryIds)
  assert.deepEqual(preparedWithValid, [
    { keyword: 'milano', categoryId: 'cat-market' },
    { keyword: 'esselunga', categoryId: 'cat-esselunga' },
    { keyword: 'pizzeria', categoryId: 'cat-dining' },
  ])

  const preparedWithoutValid = preparePayeeRules(rules)
  assert.deepEqual(preparedWithoutValid, [
    { keyword: 'esselunga', categoryId: 'cat-deleted' },
    { keyword: 'milano', categoryId: 'cat-market' },
    { keyword: 'esselunga', categoryId: 'cat-esselunga' },
    { keyword: 'pizzeria', categoryId: 'cat-dining' },
  ])

  const sampleLabels = [
    'Esselunga Milano',
    'ESSELUNGA SUPERSTORE',
    'Pizzeria Da Mario',
    'Unmatched Merchant',
    '',
  ]
  for (const label of sampleLabels) {
    assert.equal(
      matchPreparedPayeeRule(label, preparedWithValid),
      matchPayeeRule(label, rules, validCategoryIds),
    )
    assert.equal(matchPreparedPayeeRule(label, preparedWithoutValid), matchPayeeRule(label, rules))
  }

  // Empty prepared rules return undefined
  assert.equal(matchPreparedPayeeRule('Esselunga Milano', []), undefined)

  // Empty-rule and all-invalid-rule early returns preserve shallow copy and original ledger reference
  const ledger: Ledger = {
    ...baseLedger(),
    categories: [{ id: 'cat-market', name: 'Supermercato', color: 'forest' }],
    payeeRules: [
      { id: 'r-space', keyword: '   ', categoryId: 'cat-market' },
      { id: 'r-stale', keyword: 'esselunga', categoryId: 'cat-missing' },
    ],
  }
  const emptyMovementsRes = applyPayeeRulesToMovements(ledger.movements, [], ledger.categories)
  assert.equal(emptyMovementsRes.matchedCount, 0)
  assert.notEqual(emptyMovementsRes.movements, ledger.movements)
  assert.deepEqual(emptyMovementsRes.movements, ledger.movements)

  const invalidMovementsRes = applyPayeeRulesToMovements(
    ledger.movements,
    ledger.payeeRules,
    ledger.categories,
  )
  assert.equal(invalidMovementsRes.matchedCount, 0)
  assert.notEqual(invalidMovementsRes.movements, ledger.movements)
  assert.deepEqual(invalidMovementsRes.movements, ledger.movements)

  const ledgerRes = applyPayeeRulesToLedger(ledger)
  assert.equal(ledgerRes.matchedCount, 0)
  assert.equal(ledgerRes.ledger, ledger)
})

test('applyPayeeRulesToMovements and prepareHistoryWithOptions read each rule keyword at most once per batch', async () => {
  const categories = [
    { id: 'cat-food', name: 'Spesa alimentare', color: 'forest' as const },
    { id: 'cat-dining', name: 'Ristoranti', color: 'terracotta' as const },
  ]
  const rawKeywords = ['  ESSELUNGA  ', '  Pizzeria ', '   ', 'Stipendio']
  const rawCategories = ['cat-food', 'cat-dining', 'cat-food', 'cat-deleted']

  const makeTrackedRules = () => {
    const readCounts = rawKeywords.map(() => 0)
    const rules: PayeeRule[] = rawKeywords.map((kw, index) => ({
      id: `r-${index}`,
      categoryId: rawCategories[index],
      get keyword() {
        readCounts[index] += 1
        return kw
      },
    }))
    return { rules, readCounts }
  }

  const batch1 = makeTrackedRules()
  const applied = applyPayeeRulesToMovements(baseLedger().movements, batch1.rules, categories)
  assert.equal(applied.matchedCount, 2)
  assert.deepEqual(batch1.readCounts, [1, 1, 1, 1])

  const batch2 = makeTrackedRules()
  const csv = [
    'Data,Descrizione,Importo,Valuta',
    '2026-02-02,ESSELUNGA SUPERSTORE,-64.50,EUR',
    '2026-02-05,Pizzeria Da Mario,-28.00,EUR',
    '2026-02-10,Bar Stazione,-4.20,EUR',
    '2026-02-12,Unmatched Shop,-15.00,EUR',
  ].join('\n')
  const preview = await prepareHistoryWithOptions(csv, 'acc-1', [], {
    payeeRules: batch2.rules,
    categories,
  })
  assert.equal(preview.movements.length, 4)
  assert.equal(preview.movements[0].categoryId, 'cat-food')
  assert.equal(preview.movements[1].categoryId, 'cat-dining')
  assert.equal(preview.movements[2].categoryId, undefined)
  assert.deepEqual(batch2.readCounts, [1, 1, 1, 1])
})

test('CSV import evaluates payee rules during preview, preserves deduplication, and persists manual overrides', async () => {
  const categories = [
    { id: 'cat-food', name: 'Spesa alimentare', color: 'forest' as const },
    { id: 'cat-utilities', name: 'Bollette', color: 'amber' as const },
  ]
  const payeeRules = [
    { id: 'r1', keyword: 'esselunga', categoryId: 'cat-food' },
    { id: 'r2', keyword: 'enel', categoryId: 'cat-utilities' },
  ]
  const csv = [
    'Data,Descrizione,Importo,Valuta',
    '2026-02-02,ESSELUNGA SUPERSTORE,-64.50,EUR',
    '2026-02-05,Bolletta Enel Energia,-92.00,EUR',
    '2026-02-10,Bar Stazione,-4.20,EUR',
  ].join('\n')

  const preview = await prepareHistoryWithOptions(csv, 'acc-1', [], {
    payeeRules,
    categories,
  })

  assert.equal(preview.movements.length, 3)
  assert.equal(preview.movements[0].categoryId, 'cat-food')
  assert.equal(preview.movements[1].categoryId, 'cat-utilities')
  assert.equal(preview.movements[2].categoryId, undefined)

  // Simulate manual override on row 3 before confirming import
  const overriddenMovements = preview.movements.map((m, idx) =>
    idx === 2 ? { ...m, categoryId: 'cat-food' } : m,
  )

  const afterImport = applyImportBatch(
    { ...baseLedger(), categories, payeeRules },
    {
      account: 'acc-1',
      fileName: 'febbraio.csv',
      movements: overriddenMovements,
      profile: {
        delimiter: ',',
        headerRow: 0,
        dateFormat: 'YYYY-MM-DD',
        numberFormat: '1,234.56',
        defaultCurrency: 'EUR',
        skipInvalidRows: true,
        columns: { date: 'Data', label: 'Descrizione', amount: 'Importo', currency: 'Valuta' },
      },
    },
  )

  // Re-importing the exact same CSV detects all 3 as duplicates even with rules enabled
  const reimport = await prepareHistoryWithOptions(csv, 'acc-1', afterImport.movements, {
    payeeRules,
    categories,
  })
  assert.equal(reimport.movements.length, 0)
  assert.equal(reimport.duplicates, 3)
  assert.equal(
    afterImport.movements.find((m) => m.label === 'Bar Stazione')?.categoryId,
    'cat-food',
  )
})

test('monthly budget breakdown computes rollover surplus, overspent deficit, non-rollover reset, and excludes transfers', () => {
  const ledger: Ledger = {
    accounts: [
      { id: 'acc-1', name: 'ING', provider: 'ING', opening: 500_000 },
      { id: 'acc-2', name: 'Revolut', provider: 'Revolut', opening: 0 },
    ],
    categories: [
      { id: 'cat-food', name: 'Alimentari', color: 'forest' },
      { id: 'cat-fun', name: 'Svago', color: 'plum' },
    ],
    budgets: [
      { categoryId: 'cat-food', monthlyLimitCents: 30_000, rollover: true, startMonth: '2026-01' },
      { categoryId: 'cat-fun', monthlyLimitCents: 10_000, rollover: false },
    ],
    movements: [
      // Month 1 (2026-01): food spent 220 EUR (surplus +80 EUR), fun spent 140 EUR (no rollover)
      {
        id: 'm1',
        account: 'acc-1',
        date: '2026-01-10',
        label: 'Spesa',
        cents: -22_000,
        kind: 'expense',
        categoryId: 'cat-food',
      },
      {
        id: 'm2',
        account: 'acc-1',
        date: '2026-01-12',
        label: 'Concerto',
        cents: -14_000,
        kind: 'expense',
        categoryId: 'cat-fun',
      },
      // Transfer with a stray categoryId MUST NOT count toward expense totals
      {
        id: 'm-tr',
        account: 'acc-1',
        date: '2026-01-15',
        label: 'Giroconto',
        cents: -50_000,
        kind: 'transfer',
        categoryId: 'cat-food',
      },
      // Month 2 (2026-02): food available = 300 + 80 = 380 EUR; spent 410 EUR -> remaining -30 EUR
      {
        id: 'm3',
        account: 'acc-1',
        date: '2026-02-08',
        label: 'Spesa grande',
        cents: -41_000,
        kind: 'expense',
        categoryId: 'cat-food',
      },
      {
        id: 'm4',
        account: 'acc-1',
        date: '2026-02-14',
        label: 'Cinema',
        cents: -2_500,
        kind: 'expense',
        categoryId: 'cat-fun',
      },
      {
        id: 'm5',
        account: 'acc-1',
        date: '2026-02-18',
        label: 'Altro non classificato',
        cents: -1_500,
        kind: 'expense',
      },
      // Month 3 (2026-03): food rollover = -30 EUR, available = 300 - 30 = 270 EUR; spent 100 EUR -> remaining +170 EUR
      {
        id: 'm6',
        account: 'acc-1',
        date: '2026-03-04',
        label: 'Spesa marzo',
        cents: -10_000,
        kind: 'expense',
        categoryId: 'cat-food',
      },
    ],
    spaces: [],
  }

  const jan = computeMonthlyCategoryBreakdown(ledger, '2026-01')
  const janFood = jan.rows.find((r) => r.category.id === 'cat-food')!
  assert.equal(janFood.budgetedCents, 30_000)
  assert.equal(janFood.rolloverCents, 0)
  assert.equal(janFood.spentCents, 22_000)
  assert.equal(janFood.remainingCents, 8_000)

  const feb = computeMonthlyCategoryBreakdown(ledger, '2026-02')
  const febFood = feb.rows.find((r) => r.category.id === 'cat-food')!
  const febFun = feb.rows.find((r) => r.category.id === 'cat-fun')!
  assert.equal(febFood.rolloverCents, 8_000)
  assert.equal(febFood.availableCents, 38_000)
  assert.equal(febFood.spentCents, 41_000)
  assert.equal(febFood.remainingCents, -3_000)
  // Non-rollover category resets to 0 rollover
  assert.equal(febFun.rolloverCents, 0)
  assert.equal(febFun.availableCents, 10_000)
  assert.equal(febFun.remainingCents, 7_500)
  assert.equal(feb.uncategorizedSpentCents, 1_500)
  assert.equal(feb.totalSpentCents, 45_000)

  const mar = computeMonthlyCategoryBreakdown(ledger, '2026-03')
  const marFood = mar.rows.find((r) => r.category.id === 'cat-food')!
  assert.equal(marFood.rolloverCents, -3_000)
  assert.equal(marFood.availableCents, 27_000)
  assert.equal(marFood.spentCents, 10_000)
  assert.equal(marFood.remainingCents, 17_000)

  // Removing a budget keeps category and spent tracking intact
  const withoutBudget = removeCategoryBudget(ledger, 'cat-fun')
  const febAfterRemove = computeMonthlyCategoryBreakdown(withoutBudget, '2026-02')
  const funRow = febAfterRemove.rows.find((r) => r.category.id === 'cat-fun')!
  assert.equal(funRow.hasBudget, false)
  assert.equal(funRow.spentCents, 2_500)
})

test('derivePeriodMovements filters by category and uncategorized, and Copilot context includes category totals and budget status', () => {
  const ledger: Ledger = {
    accounts: [{ id: 'acc-1', name: 'ING', provider: 'ING', opening: 100_000 }],
    categories: [{ id: 'cat-food', name: 'Alimentari', color: 'forest' }],
    budgets: [
      { categoryId: 'cat-food', monthlyLimitCents: 20_000, rollover: true, startMonth: '2026-02' },
    ],
    movements: [
      {
        id: 'm1',
        account: 'acc-1',
        date: '2026-02-05',
        label: 'Esselunga',
        cents: -7_500,
        kind: 'expense',
        categoryId: 'cat-food',
      },
      {
        id: 'm2',
        account: 'acc-1',
        date: '2026-02-10',
        label: 'Farmacia',
        cents: -2_000,
        kind: 'expense',
      },
      {
        id: 'm3',
        account: 'acc-1',
        date: '2026-02-12',
        label: 'Stipendio',
        cents: 200_000,
        kind: 'income',
      },
    ],
    spaces: [],
  }

  const validIds = new Set(['cat-food'])
  const onlyFood = derivePeriodMovements(ledger.movements, '2026-02-01', '2026-02-28', {
    categoryId: 'cat-food',
    validCategoryIds: validIds,
  })
  assert.equal(onlyFood.period.length, 1)
  assert.equal(onlyFood.periodExpenses, 7_500)

  const onlyUncat = derivePeriodMovements(ledger.movements, '2026-02-01', '2026-02-28', {
    categoryId: UNCATEGORIZED_FILTER,
    validCategoryIds: validIds,
  })
  assert.equal(onlyUncat.period.length, 2) // Farmacia + Stipendio
  assert.equal(onlyUncat.periodExpenses, 2_000)

  const allFeb = derivePeriodMovements(ledger.movements, '2026-02-01', '2026-02-28')
  const ctxRaw = buildPrivateLedgerCopilotContext({
    page: 'Spese',
    ledger,
    from: '2026-02-01',
    through: '2026-02-28',
    periodCount: allFeb.period.length,
    periodExpenses: allFeb.periodExpenses,
    sortedPeriod: allFeb.sortedPeriod,
    accountName: () => 'ING',
    balance: (_id, opening) => opening,
    money: formatCents,
    budgetMonth: '2026-02',
  })

  const ctx = JSON.parse(ctxRaw) as {
    categoriePeriodo: { categoria: string; speso: string }[]
    budgetMensile: {
      mese: string
      categorie: {
        nome: string
        budget: string
        speso: string
        residuo: string
        rollover: boolean
      }[]
    }
    movimentiRecenti: { descrizione: string; categoria?: string }[]
  }
  assert.equal(ctx.categoriePeriodo.length, 2)
  assert.equal(ctx.categoriePeriodo[0].categoria, 'Alimentari')
  assert.equal(ctx.budgetMensile.mese, '2026-02')
  assert.equal(ctx.budgetMensile.categorie[0].nome, 'Alimentari')
  assert.equal(ctx.budgetMensile.categorie[0].rollover, true)
  assert.equal(
    ctx.movimentiRecenti.find((m) => m.descrizione === 'Esselunga')?.categoria,
    'Alimentari',
  )
})

test('vault backward compatibility: unlocks legacy backup without categories/rules/budgets and persists them encrypted', async () => {
  const passphrase = 'passphrase-sicura-di-test-2026'
  const vault = await unlockVault(passphrase)
  const legacyPayload: Ledger = {
    accounts: [{ id: 'a1', name: 'Conto', provider: 'ING', opening: 10_000 }],
    movements: [
      {
        id: 'm1',
        account: 'a1',
        date: '2026-01-10',
        label: 'Spesa',
        cents: -3_000,
        kind: 'expense',
      },
    ],
    spaces: [],
  }
  await vault.save(legacyPayload)

  // Unlock legacy vault lacking categories, payeeRules, budgets
  const reopened = await unlockVault(passphrase)
  assert.equal(reopened.ledger.categories, undefined)
  assert.equal(reopened.ledger.payeeRules, undefined)
  assert.equal(reopened.ledger.budgets, undefined)

  // Breakdown works smoothly on legacy vault
  const breakdown = computeMonthlyCategoryBreakdown(reopened.ledger, '2026-01')
  assert.equal(breakdown.rows.length, 0)
  assert.equal(breakdown.uncategorizedSpentCents, 3_000)

  // Add category, rule, and budget and verify encrypted round-trip
  const c = createCategory(reopened.ledger, 'Casa', 'teal', 'cat-home')
  assert.equal(c.ok, true)
  if (!c.ok) return
  const r = createPayeeRule(c.ledger, 'spesa', 'cat-home', 'r-home')
  assert.equal(r.ok, true)
  if (!r.ok) return
  const b = upsertCategoryBudget(r.ledger, 'cat-home', 50_000, true, '2026-01')
  assert.equal(b.ok, true)
  if (!b.ok) return

  await reopened.save(b.ledger)
  const reopenedWithData = await unlockVault(passphrase)
  assert.equal(reopenedWithData.ledger.categories?.length, 1)
  assert.equal(reopenedWithData.ledger.payeeRules?.length, 1)
  assert.equal(reopenedWithData.ledger.budgets?.length, 1)
  assert.equal(reopenedWithData.ledger.budgets?.[0].monthlyLimitCents, 50_000)
})

test('deleteCategory clears categoryId on referencing personal recurring schedules without removing them', () => {
  let ledger: Ledger = {
    ...baseLedger(),
    categories: [
      { id: 'cat-casa', name: 'Casa', color: 'forest' },
      { id: 'cat-food', name: 'Alimentari', color: 'sage' },
    ],
    recurringSchedules: [
      {
        id: 's-casa',
        scope: 'personal',
        kind: 'expense',
        label: 'Affitto',
        cents: 72_000,
        account: 'acc-1',
        categoryId: 'cat-casa',
        frequency: 'monthly',
        dayOfMonth: 1,
        weekendShift: 'none',
        baseDueDate: '2026-12-01',
        nextDueDate: '2026-12-01',
      },
      {
        id: 's-food',
        scope: 'personal',
        kind: 'expense',
        label: 'Spesa settimanale',
        cents: 10_000,
        account: 'acc-1',
        categoryId: 'cat-food',
        frequency: 'weekly',
        weekendShift: 'none',
        baseDueDate: '2026-12-05',
        nextDueDate: '2026-12-05',
      },
    ],
  }

  ledger = deleteCategory(ledger, 'cat-casa')
  assert.equal(ledger.recurringSchedules?.length, 2)
  const casaSchedule = ledger.recurringSchedules?.find((s) => s.id === 's-casa')
  const foodSchedule = ledger.recurringSchedules?.find((s) => s.id === 's-food')
  assert.equal(
    casaSchedule?.scope === 'personal' ? casaSchedule.categoryId : 'unexpected',
    undefined,
  )
  assert.equal(
    foodSchedule?.scope === 'personal' ? foodSchedule.categoryId : 'unexpected',
    'cat-food',
  )
})
