import { createEurConverter, type EurRates } from './eurConversion.ts'
import type {
  Category,
  CategoryBudget,
  CategoryColorToken,
  Ledger,
  Movement,
  PayeeRule,
} from './ledgerVault.ts'

export const UNCATEGORIZED_FILTER = '__uncategorized__'

export type CategoryColorMeta = {
  token: CategoryColorToken
  label: string
  accent: string
  softBg: string
}

export const CATEGORY_COLORS: readonly CategoryColorMeta[] = [
  { token: 'forest', label: 'Verde bosco', accent: '#1e5b42', softBg: '#e8f3ec' },
  { token: 'sage', label: 'Salvia', accent: '#446a52', softBg: '#edf4ef' },
  { token: 'amber', label: 'Ambra', accent: '#996212', softBg: '#fbf1de' },
  { token: 'terracotta', label: 'Terracotta', accent: '#a8422b', softBg: '#faeae5' },
  { token: 'slate', label: 'Ardesia', accent: '#42596b', softBg: '#eaeff3' },
  { token: 'plum', label: 'Prugna', accent: '#73426c', softBg: '#f4eaf2' },
  { token: 'teal', label: 'Ottanio', accent: '#1b6b73', softBg: '#e6f3f4' },
  { token: 'ochre', label: 'Ocra', accent: '#80681f', softBg: '#f7f2df' },
]

const COLOR_MAP = new Map<CategoryColorToken, CategoryColorMeta>(
  CATEGORY_COLORS.map((entry) => [entry.token, entry]),
)

export function getCategoryColor(token?: CategoryColorToken): CategoryColorMeta {
  return (token ? COLOR_MAP.get(token) : undefined) ?? CATEGORY_COLORS[0]
}

export function isValidCategoryColor(value: string): value is CategoryColorToken {
  return COLOR_MAP.has(value as CategoryColorToken)
}

export function buildCategoryMap(categories: readonly Category[] = []): Map<string, Category> {
  const map = new Map<string, Category>()
  for (const cat of categories) {
    if (!map.has(cat.id)) map.set(cat.id, cat)
  }
  return map
}

export function createCategory(
  ledger: Ledger,
  name: string,
  color?: CategoryColorToken,
  id: string = crypto.randomUUID(),
): { ok: true; ledger: Ledger; category: Category } | { ok: false; error: string } {
  const trimmed = name.trim()
  if (!trimmed) {
    return { ok: false, error: 'Inserisci un nome per la categoria.' }
  }
  if (trimmed.length > 60) {
    return { ok: false, error: 'Il nome della categoria non può superare 60 caratteri.' }
  }
  const existing = ledger.categories ?? []
  const lower = trimmed.toLowerCase()
  if (existing.some((c) => c.name.trim().toLowerCase() === lower)) {
    return { ok: false, error: 'Esiste già una categoria con questo nome.' }
  }
  const category: Category = color ? { id, name: trimmed, color } : { id, name: trimmed }
  return {
    ok: true,
    category,
    ledger: {
      ...ledger,
      categories: [...existing, category],
    },
  }
}

export function renameCategory(
  ledger: Ledger,
  categoryId: string,
  name: string,
  color?: CategoryColorToken,
): { ok: true; ledger: Ledger } | { ok: false; error: string } {
  const existing = ledger.categories ?? []
  if (!existing.some((c) => c.id === categoryId)) {
    return { ok: false, error: 'Categoria non trovata.' }
  }
  const trimmed = name.trim()
  if (!trimmed) {
    return { ok: false, error: 'Inserisci un nome per la categoria.' }
  }
  if (trimmed.length > 60) {
    return { ok: false, error: 'Il nome della categoria non può superare 60 caratteri.' }
  }
  const lower = trimmed.toLowerCase()
  if (existing.some((c) => c.id !== categoryId && c.name.trim().toLowerCase() === lower)) {
    return { ok: false, error: 'Esiste già un’altra categoria con questo nome.' }
  }
  return {
    ok: true,
    ledger: {
      ...ledger,
      categories: existing.map((c) => {
        if (c.id !== categoryId) return c
        return color ? { id: c.id, name: trimmed, color } : { id: c.id, name: trimmed }
      }),
    },
  }
}

export function deleteCategory(ledger: Ledger, categoryId: string): Ledger {
  const categories = (ledger.categories ?? []).filter((c) => c.id !== categoryId)
  const movements = ledger.movements.map((m) => {
    if (m.categoryId !== categoryId) return m
    const next: Movement = { ...m }
    delete next.categoryId
    return next
  })
  const payeeRules = ledger.payeeRules
    ? ledger.payeeRules.filter((r) => r.categoryId !== categoryId)
    : undefined
  const budgets = ledger.budgets
    ? ledger.budgets.filter((b) => b.categoryId !== categoryId)
    : undefined
  const recurringSchedules = ledger.recurringSchedules
    ? ledger.recurringSchedules.map((s) => {
        if (s.scope !== 'personal' || s.categoryId !== categoryId) return s
        const next = { ...s }
        delete next.categoryId
        return next
      })
    : undefined

  return {
    ...ledger,
    categories,
    movements,
    ...(payeeRules !== undefined ? { payeeRules } : {}),
    ...(budgets !== undefined ? { budgets } : {}),
    ...(recurringSchedules !== undefined ? { recurringSchedules } : {}),
  }
}

export function assignMovementCategory(
  ledger: Ledger,
  movementId: string,
  categoryId?: string,
): Ledger {
  const validIds = new Set((ledger.categories ?? []).map((c) => c.id))
  const resolvedId = categoryId && validIds.has(categoryId) ? categoryId : undefined
  return {
    ...ledger,
    movements: ledger.movements.map((m) => {
      if (m.id !== movementId || m.kind === 'transfer') return m
      if (resolvedId) return { ...m, categoryId: resolvedId }
      if (m.categoryId === undefined) return m
      const next: Movement = { ...m }
      delete next.categoryId
      return next
    }),
  }
}

export function createPayeeRule(
  ledger: Ledger,
  keyword: string,
  categoryId: string,
  id: string = crypto.randomUUID(),
): { ok: true; ledger: Ledger; rule: PayeeRule } | { ok: false; error: string } {
  const trimmed = keyword.trim()
  if (!trimmed) {
    return { ok: false, error: 'Inserisci una parola chiave da cercare nella descrizione.' }
  }
  if (trimmed.length > 80) {
    return { ok: false, error: 'La parola chiave non può superare 80 caratteri.' }
  }
  const categories = ledger.categories ?? []
  if (!categories.some((c) => c.id === categoryId)) {
    return { ok: false, error: 'Seleziona una categoria valida per la regola.' }
  }
  const rule: PayeeRule = { id, keyword: trimmed, categoryId }
  return {
    ok: true,
    rule,
    ledger: {
      ...ledger,
      payeeRules: [...(ledger.payeeRules ?? []), rule],
    },
  }
}

export function deletePayeeRule(ledger: Ledger, ruleId: string): Ledger {
  return {
    ...ledger,
    payeeRules: (ledger.payeeRules ?? []).filter((r) => r.id !== ruleId),
  }
}

export function movePayeeRule(ledger: Ledger, ruleId: string, direction: 'up' | 'down'): Ledger {
  const rules = [...(ledger.payeeRules ?? [])]
  const index = rules.findIndex((r) => r.id === ruleId)
  if (index < 0) return ledger
  const targetIndex = direction === 'up' ? index - 1 : index + 1
  if (targetIndex < 0 || targetIndex >= rules.length) return ledger
  const [item] = rules.splice(index, 1)
  rules.splice(targetIndex, 0, item)
  return {
    ...ledger,
    payeeRules: rules,
  }
}

export type PreparedPayeeRule = {
  keyword: string
  categoryId: string
}

export function preparePayeeRules(
  rules: readonly PayeeRule[] = [],
  validCategoryIds?: ReadonlySet<string>,
): PreparedPayeeRule[] {
  if (rules.length === 0) return []
  const prepared: PreparedPayeeRule[] = []
  for (const rule of rules) {
    const keyword = rule.keyword.trim().toLowerCase()
    if (!keyword) continue
    if (validCategoryIds && !validCategoryIds.has(rule.categoryId)) continue
    prepared.push({ keyword, categoryId: rule.categoryId })
  }
  return prepared
}

export function matchPreparedPayeeRule(
  label: string,
  preparedRules: readonly PreparedPayeeRule[],
): string | undefined {
  if (preparedRules.length === 0) return undefined
  const haystack = label.toLowerCase()
  for (const rule of preparedRules) {
    if (haystack.includes(rule.keyword)) return rule.categoryId
  }
  return undefined
}

export function matchPayeeRule(
  label: string,
  rules: readonly PayeeRule[] = [],
  validCategoryIds?: ReadonlySet<string>,
): string | undefined {
  if (rules.length === 0) return undefined
  const haystack = label.toLowerCase()
  for (const rule of rules) {
    const needle = rule.keyword.trim().toLowerCase()
    if (!needle) continue
    if (validCategoryIds && !validCategoryIds.has(rule.categoryId)) continue
    if (haystack.includes(needle)) return rule.categoryId
  }
  return undefined
}

export function applyPayeeRulesToMovements(
  movements: readonly Movement[],
  rules: readonly PayeeRule[] = [],
  categories?: readonly Category[],
): { movements: Movement[]; matchedCount: number } {
  if (rules.length === 0) {
    return { movements: [...movements], matchedCount: 0 }
  }
  const validIds = categories ? new Set(categories.map((c) => c.id)) : undefined
  const preparedRules = preparePayeeRules(rules, validIds)
  if (preparedRules.length === 0) {
    return { movements: [...movements], matchedCount: 0 }
  }
  let matchedCount = 0
  const updated = movements.map((m) => {
    if (m.kind === 'transfer') return m
    const hasValidCategory = Boolean(m.categoryId && (!validIds || validIds.has(m.categoryId)))
    if (hasValidCategory) return m
    const matched = matchPreparedPayeeRule(m.label, preparedRules)
    if (!matched) return m
    matchedCount++
    return { ...m, categoryId: matched }
  })
  return { movements: updated, matchedCount }
}

export function applyPayeeRulesToLedger(ledger: Ledger): { ledger: Ledger; matchedCount: number } {
  const { movements, matchedCount } = applyPayeeRulesToMovements(
    ledger.movements,
    ledger.payeeRules ?? [],
    ledger.categories ?? [],
  )
  if (matchedCount === 0) return { ledger, matchedCount: 0 }
  return {
    ledger: { ...ledger, movements },
    matchedCount,
  }
}

export function upsertCategoryBudget(
  ledger: Ledger,
  categoryId: string,
  monthlyLimitCents: number,
  rollover: boolean,
  startMonth?: string,
): { ok: true; ledger: Ledger } | { ok: false; error: string } {
  if (!(ledger.categories ?? []).some((c) => c.id === categoryId)) {
    return { ok: false, error: 'Categoria non trovata.' }
  }
  if (!Number.isInteger(monthlyLimitCents) || monthlyLimitCents < 0) {
    return { ok: false, error: 'Inserisci un limite mensile valido maggiore o uguale a zero.' }
  }
  const existing = ledger.budgets ?? []
  const prev = existing.find((b) => b.categoryId === categoryId)
  const resolvedStart = rollover
    ? prev?.rollover && prev.startMonth
      ? prev.startMonth
      : startMonth
    : undefined
  const nextEntry: CategoryBudget = {
    categoryId,
    monthlyLimitCents,
    rollover,
    ...(resolvedStart ? { startMonth: resolvedStart } : {}),
  }
  const nextBudgets = prev
    ? existing.map((b) => (b.categoryId === categoryId ? nextEntry : b))
    : [...existing, nextEntry]
  return {
    ok: true,
    ledger: {
      ...ledger,
      budgets: nextBudgets,
    },
  }
}

export function removeCategoryBudget(ledger: Ledger, categoryId: string): Ledger {
  return {
    ...ledger,
    budgets: (ledger.budgets ?? []).filter((b) => b.categoryId !== categoryId),
  }
}

const MONTH_PATTERN = /^(\d{4})-(\d{2})$/

export function isValidYearMonth(ym: string): boolean {
  const match = MONTH_PATTERN.exec(ym)
  if (!match) return false
  const month = Number(match[2])
  return month >= 1 && month <= 12
}

export function stepYearMonth(ym: string, deltaMonths: number): string {
  const match = MONTH_PATTERN.exec(ym)
  if (!match) return ym
  const year = Number(match[1])
  const month = Number(match[2])
  const total = year * 12 + (month - 1) + deltaMonths
  const nextYear = Math.floor(total / 12)
  const nextMonth = (((total % 12) + 12) % 12) + 1
  return `${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}`
}

export function getDefaultBudgetMonth(
  movements: readonly Movement[] = [],
  from = '',
  through = '',
  fallbackMonth?: string,
): string {
  if (through && through.length >= 7 && isValidYearMonth(through.slice(0, 7))) {
    return through.slice(0, 7)
  }
  if (from && from.length >= 7 && isValidYearMonth(from.slice(0, 7))) {
    return from.slice(0, 7)
  }
  let latest = ''
  for (const m of movements) {
    if (m.date.length >= 7) {
      const ym = m.date.slice(0, 7)
      if (isValidYearMonth(ym) && ym > latest) latest = ym
    }
  }
  if (latest) return latest
  if (fallbackMonth && isValidYearMonth(fallbackMonth)) return fallbackMonth
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

const monthLabelFormatter = new Intl.DateTimeFormat('it-IT', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
})

export function formatYearMonthIt(ym: string): string {
  const match = MONTH_PATTERN.exec(ym)
  if (!match) return ym
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1))
  if (!Number.isFinite(+date)) return ym
  const formatted = monthLabelFormatter.format(date)
  return formatted.charAt(0).toUpperCase() + formatted.slice(1)
}

export type CategoryBudgetRow = {
  category: Category
  hasBudget: boolean
  rolloverEnabled: boolean
  budgetedCents: number
  rolloverCents: number
  availableCents: number
  spentCents: number
  remainingCents: number
}

export type MonthlyCategoryBreakdown = {
  month: string
  rows: CategoryBudgetRow[]
  uncategorizedSpentCents: number
  totalBudgetedCents: number
  totalRolloverCents: number
  totalAvailableCents: number
  totalSpentCents: number
  totalRemainingCents: number
  /** Currencies whose expenses are missing from these figures because there is no rate to EUR. */
  unpricedCurrencies: string[]
}

const MAX_ROLLOVER_MONTHS = 1200

export function computeMonthlyCategoryBreakdown(
  ledger: Ledger,
  targetMonth: string,
): MonthlyCategoryBreakdown {
  const categories = ledger.categories ?? []
  const budgets = ledger.budgets ?? []
  const categoryIds = new Set(categories.map((c) => c.id))
  const budgetByCategory = new Map<string, CategoryBudget>()
  for (const b of budgets) {
    if (categoryIds.has(b.categoryId)) budgetByCategory.set(b.categoryId, b)
  }

  // Group expense spending (strictly excluding transfers and income) by categoryId -> YYYY-MM -> cents.
  const spentByCategoryMonth = new Map<string, Map<string, number>>()
  const earliestExpenseMonthByCategory = new Map<string, string>()
  let uncategorizedSpentCents = 0
  const toEur = createEurConverter(ledger)
  const unpriced = new Set<string>()

  for (const m of ledger.movements) {
    if (m.kind !== 'expense') continue
    const ym = m.date.slice(0, 7)
    if (!isValidYearMonth(ym)) continue
    const { eurCents, currency } = toEur(m)
    const expenseCents = eurCents === null ? 0 : (m.personalExpenseCents ?? -eurCents)
    const validCategoryId = m.categoryId && categoryIds.has(m.categoryId) ? m.categoryId : undefined
    if (eurCents === null) {
      const feedsRollover =
        validCategoryId && ym < targetMonth && budgetByCategory.get(validCategoryId)?.rollover
      if (ym === targetMonth || feedsRollover) unpriced.add(currency)
    }

    if (!validCategoryId) {
      if (ym === targetMonth) uncategorizedSpentCents += expenseCents
      continue
    }

    let monthMap = spentByCategoryMonth.get(validCategoryId)
    if (!monthMap) {
      monthMap = new Map<string, number>()
      spentByCategoryMonth.set(validCategoryId, monthMap)
    }
    monthMap.set(ym, (monthMap.get(ym) ?? 0) + expenseCents)

    const prevEarliest = earliestExpenseMonthByCategory.get(validCategoryId)
    if (!prevEarliest || ym < prevEarliest) {
      earliestExpenseMonthByCategory.set(validCategoryId, ym)
    }
  }

  const rows: CategoryBudgetRow[] = []
  let totalBudgetedCents = 0
  let totalRolloverCents = 0
  let totalAvailableCents = 0
  let totalSpentCents = uncategorizedSpentCents
  let totalRemainingCents = 0

  for (const category of categories) {
    const budget = budgetByCategory.get(category.id)
    const monthMap = spentByCategoryMonth.get(category.id)
    const spentCents = monthMap?.get(targetMonth) ?? 0
    const hasBudget = Boolean(budget)
    const rolloverEnabled = Boolean(budget?.rollover)
    const budgetedCents = budget?.monthlyLimitCents ?? 0

    let rolloverCents = 0
    if (budget && budget.rollover && isValidYearMonth(targetMonth)) {
      const earliestExpense = earliestExpenseMonthByCategory.get(category.id)
      let startMonth: string | undefined
      if (budget.startMonth && isValidYearMonth(budget.startMonth)) {
        startMonth =
          earliestExpense && earliestExpense < budget.startMonth
            ? earliestExpense
            : budget.startMonth
      } else {
        startMonth = earliestExpense
      }

      if (startMonth && startMonth < targetMonth) {
        let cursor = startMonth
        let steps = 0
        while (cursor < targetMonth && steps < MAX_ROLLOVER_MONTHS) {
          const monthSpent = monthMap?.get(cursor) ?? 0
          rolloverCents = rolloverCents + budgetedCents - monthSpent
          cursor = stepYearMonth(cursor, 1)
          steps++
        }
      }
    }

    const availableCents = hasBudget ? budgetedCents + rolloverCents : 0
    const remainingCents = hasBudget ? availableCents - spentCents : 0

    rows.push({
      category,
      hasBudget,
      rolloverEnabled,
      budgetedCents,
      rolloverCents,
      availableCents,
      spentCents,
      remainingCents,
    })

    totalSpentCents += spentCents
    if (hasBudget) {
      totalBudgetedCents += budgetedCents
      totalRolloverCents += rolloverCents
      totalAvailableCents += availableCents
      totalRemainingCents += remainingCents
    }
  }

  return {
    month: targetMonth,
    rows,
    uncategorizedSpentCents,
    totalBudgetedCents,
    totalRolloverCents,
    totalAvailableCents,
    totalSpentCents,
    totalRemainingCents,
    unpricedCurrencies: [...unpriced].sort(),
  }
}

export type PeriodCategoryTotal = {
  categoryId: string | null
  name: string
  spentCents: number
}

export function computePeriodCategorySpending(
  movements: readonly Movement[],
  categories: readonly Category[] = [],
  eur?: EurRates,
): PeriodCategoryTotal[] {
  const categoryMap = buildCategoryMap(categories)
  const totals = new Map<string | null, number>()
  const toEur = eur ? createEurConverter(eur) : undefined
  for (const m of movements) {
    if (m.kind !== 'expense') continue
    const cents = toEur ? toEur(m).eurCents : m.cents
    if (cents === null) continue
    const key = m.categoryId && categoryMap.has(m.categoryId) ? m.categoryId : null
    totals.set(key, (totals.get(key) ?? 0) + (m.personalExpenseCents ?? -cents))
  }
  const result: PeriodCategoryTotal[] = []
  for (const cat of categories) {
    const spent = totals.get(cat.id) ?? 0
    if (spent > 0) result.push({ categoryId: cat.id, name: cat.name, spentCents: spent })
  }
  const uncategorized = totals.get(null) ?? 0
  if (uncategorized > 0) {
    result.push({ categoryId: null, name: 'Senza categoria', spentCents: uncategorized })
  }
  return result.sort((a, b) => b.spentCents - a.spentCents)
}
