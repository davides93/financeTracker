import type { Account, Ledger, Movement } from './ledgerVault.ts'
import type { NetWorthSummary } from './netWorth.ts'
import {
  buildCategoryMap,
  computeMonthlyCategoryBreakdown,
  computePeriodCategorySpending,
  getDefaultBudgetMonth,
  UNCATEGORIZED_FILTER,
} from './categoriesBudgets.ts'
import type { DueScheduleItem } from './recurringSchedules.ts'
import { formatFrequencyLabel, scheduleSignedCents } from './recurringSchedules.ts'

export type MovementKindFilter = '' | Movement['kind']

export type MovementFilters = {
  query: string
  account: string
  kind: MovementKindFilter
  categoryId: string
  from: string
  through: string
}

export type DeriveMovementFilterOptions = {
  query?: string
  account?: string
  accountId?: string
  kind?: MovementKindFilter
  accountNames?: ReadonlyMap<string, string>
  categoryId?: string
  validCategoryIds?: ReadonlySet<string>
  from?: string
  through?: string
}

export const EMPTY_MOVEMENT_FILTERS: MovementFilters = {
  query: '',
  account: '',
  kind: '',
  categoryId: '',
  from: '',
  through: '',
}

export function hasActiveMovementFilters(filters: Partial<MovementFilters>): boolean {
  return Boolean(
    filters.query?.trim()
    || filters.account
    || filters.kind
    || filters.categoryId
    || filters.from
    || filters.through,
  )
}

export function buildAccountNames(accounts: readonly Account[] = []): Map<string, string> {
  const names = new Map<string, string>()
  for (const account of accounts) {
    if (!names.has(account.id)) names.set(account.id, account.name)
  }
  return names
}

export function buildAccountMovementTotals(movements: readonly Movement[] = []): Map<string, number> {
  const totals = new Map<string, number>()
  for (const movement of movements) {
    totals.set(movement.account, (totals.get(movement.account) ?? 0) + movement.cents)
  }
  return totals
}

export function derivePeriodMovements(
  movements: readonly Movement[] = [],
  fromOrFilters: string | DeriveMovementFilterOptions = '',
  through = '',
  extraFilters?: DeriveMovementFilterOptions,
): {
  period: Movement[]
  periodIncome: number
  periodExpenses: number
  periodNet: number
  sortedPeriod: Movement[]
} {
  const from = typeof fromOrFilters === 'string' ? fromOrFilters : (fromOrFilters.from ?? '')
  const endDate = typeof fromOrFilters === 'string' ? through : (fromOrFilters.through ?? '')
  const opts: DeriveMovementFilterOptions = typeof fromOrFilters === 'string'
    ? (extraFilters ?? {})
    : { ...fromOrFilters, ...extraFilters }

  const normalizedQuery = opts.query?.trim().toLowerCase() ?? ''
  const accountId = opts.accountId ?? opts.account ?? ''
  const kind = opts.kind ?? ''
  const accountNames = opts.accountNames
  const categoryId = opts.categoryId ?? ''
  const validCategoryIds = opts.validCategoryIds

  const period: Movement[] = []
  let periodIncome = 0
  let periodExpenses = 0
  for (const movement of movements) {
    if (from && movement.date < from) continue
    if (endDate && movement.date > endDate) continue
    if (accountId && movement.account !== accountId) continue
    if (kind && movement.kind !== kind) continue
    if (categoryId) {
      if (categoryId === UNCATEGORIZED_FILTER) {
        const hasValidCategory = Boolean(
          movement.categoryId && (!validCategoryIds || validCategoryIds.has(movement.categoryId)),
        )
        if (hasValidCategory) continue
      } else if (movement.categoryId !== categoryId) {
        continue
      }
    }
    if (normalizedQuery) {
      const resolvedAccount = accountNames?.get(movement.account) ?? 'Conto'
      if (
        !movement.label.toLowerCase().includes(normalizedQuery)
        && !movement.date.toLowerCase().includes(normalizedQuery)
        && !resolvedAccount.toLowerCase().includes(normalizedQuery)
      ) {
        continue
      }
    }
    period.push(movement)
    if (movement.kind === 'income') periodIncome += movement.cents
    else if (movement.kind === 'expense') periodExpenses -= movement.cents
  }
  const periodNet = periodIncome - periodExpenses
  const sortedPeriod = [...period].sort((a, b) => b.date.localeCompare(a.date))
  return { period, periodIncome, periodExpenses, periodNet, sortedPeriod }
}

export function pruneSelectedMovementIds(
  selectedIds: ReadonlySet<string>,
  visibleMovements: readonly Movement[],
): Set<string> {
  if (selectedIds.size === 0) return new Set()
  const visibleIds = new Set(visibleMovements.map(m => m.id))
  const next = new Set<string>()
  for (const id of selectedIds) {
    if (visibleIds.has(id)) next.add(id)
  }
  return next
}

export function applyBulkAccountChange(
  ledger: Ledger,
  selectedIds: ReadonlySet<string>,
  targetAccountId: string,
): Ledger {
  if (selectedIds.size === 0 || !ledger.accounts.some(a => a.id === targetAccountId)) {
    return ledger
  }
  return {
    ...ledger,
    movements: ledger.movements.map(m => (selectedIds.has(m.id) ? { ...m, account: targetAccountId } : m)),
  }
}

export function applyBulkKindChange(
  ledger: Ledger,
  selectedIds: ReadonlySet<string>,
  targetKind: 'expense' | 'income',
): Ledger {
  if (selectedIds.size === 0) return ledger
  const affectedTransferGroups = new Set<string>()
  for (const m of ledger.movements) {
    if (selectedIds.has(m.id) && m.transferGroup) {
      affectedTransferGroups.add(m.transferGroup)
    }
  }
  return {
    ...ledger,
    movements: ledger.movements.map(m => {
      if (selectedIds.has(m.id)) {
        const magnitude = Math.abs(m.cents)
        const { transferGroup: _removed, ...rest } = m
        return {
          ...rest,
          kind: targetKind,
          cents: targetKind === 'income' ? magnitude : -magnitude,
        }
      }
      if (m.transferGroup && affectedTransferGroups.has(m.transferGroup)) {
        const { transferGroup: _removed, ...rest } = m
        return {
          ...rest,
          kind: m.cents < 0 ? 'expense' : 'income',
        }
      }
      return m
    }),
  }
}

export function applyBulkDelete(
  ledger: Ledger,
  selectedIds: ReadonlySet<string>,
): Ledger {
  if (selectedIds.size === 0) return ledger
  return {
    ...ledger,
    movements: ledger.movements.filter(m => !selectedIds.has(m.id)),
  }
}

export function buildPrivateLedgerCopilotContext({
  page,
  ledger,
  from,
  through,
  filters,
  periodCount,
  periodIncome,
  periodExpenses,
  periodNet,
  sortedPeriod,
  accountName,
  balance,
  money,
  netWorth,
  budgetMonth,
  dueSchedules,
}: {
  page: string
  ledger: Ledger
  from: string
  through: string
  filters?: Partial<MovementFilters>
  periodCount: number
  periodIncome?: number
  periodExpenses: number
  periodNet?: number
  sortedPeriod: readonly Movement[]
  accountName: (id: string) => string
  balance: (id: string, opening: number) => number
  money: (cents: number) => string
  netWorth?: NetWorthSummary
  budgetMonth?: string
  dueSchedules?: readonly DueScheduleItem[]
}): string {
  const effectiveFrom = filters?.from ?? from
  const effectiveThrough = filters?.through ?? through
  const trimmedQuery = filters?.query?.trim() ?? ''
  const categories = ledger.categories ?? []
  const budgets = ledger.budgets ?? []
  const hasCategoriesOrBudgets = categories.length > 0 || budgets.length > 0
  const categoryMap = hasCategoriesOrBudgets ? buildCategoryMap(categories) : undefined
  const activeMonth = hasCategoriesOrBudgets
    ? (budgetMonth || getDefaultBudgetMonth(ledger.movements, effectiveFrom, effectiveThrough))
    : ''
  const monthlyBreakdown = hasCategoriesOrBudgets
    ? computeMonthlyCategoryBreakdown(ledger, activeMonth)
    : undefined
  const periodCategorySpending = hasCategoriesOrBudgets
    ? computePeriodCategorySpending(sortedPeriod, categories)
    : undefined
  const spaceNames = new Map(ledger.spaces.map(s => [s.id, s.name]))
  const formattedDueSchedules = dueSchedules && dueSchedules.length > 0
    ? dueSchedules.slice(0, 12).map(({ schedule, status }) => ({
        descrizione: schedule.label,
        scadenza: schedule.nextDueDate,
        stato: status === 'overdue' ? 'scaduta' : status === 'today' ? 'oggi' : 'in arrivo',
        frequenza: formatFrequencyLabel(schedule.frequency),
        importo: money(scheduleSignedCents(schedule)),
        ambito: schedule.scope === 'personal'
          ? accountName(schedule.account)
          : `Spazio: ${spaceNames.get(schedule.spaceId) ?? 'Condiviso'}`,
      }))
    : undefined
  return JSON.stringify(page === 'Condivisi'
    ? {
      spazi: ledger.spaces,
      ...(formattedDueSchedules && { scadenzeInArrivo: formattedDueSchedules }),
    }
    : {
      ...(page === 'Panoramica' && netWorth && {
        patrimonioNetto: {
          totale: money(netWorth.totalNetWorthCents),
          liquiditaConti: money(netWorth.bankCashCents),
          investimenti: money(netWorth.investmentsCents),
          spaziCondivisi: netWorth.sharedNetCents > 0 ? `+${money(netWorth.sharedNetCents)}` : money(netWorth.sharedNetCents),
          contiInvestimento: netWorth.investmentAccounts.map(a => ({
            nome: a.label,
            valore: money(a.cents),
            al: a.asOf,
          })),
          numeroSpaziCondivisi: netWorth.sharedSpaceCount,
        },
      }),
      conti: ledger.accounts.map(a => ({ nome: a.name, saldo: money(balance(a.id, a.opening)) })),
      ...(page !== 'Conti' && {
        periodo: {
          dal: effectiveFrom || null,
          al: effectiveThrough || null,
          ...(trimmedQuery ? { ricerca: trimmedQuery } : {}),
          ...(filters?.account ? { conto: accountName(filters.account) } : {}),
          ...(filters?.kind ? { tipo: filters.kind } : {}),
          numeroMovimenti: periodCount,
          ...(periodIncome !== undefined ? { entrate: money(periodIncome) } : {}),
          uscite: money(periodExpenses),
          ...(periodNet !== undefined ? { flussoNetto: periodNet > 0 ? `+${money(periodNet)}` : money(periodNet) } : {}),
        },
        ...(hasCategoriesOrBudgets && periodCategorySpending && {
          categoriePeriodo: periodCategorySpending.map(entry => ({
            categoria: entry.name,
            speso: money(entry.spentCents),
          })),
        }),
        ...(hasCategoriesOrBudgets && monthlyBreakdown && {
          budgetMensile: {
            mese: monthlyBreakdown.month,
            totaleBudget: money(monthlyBreakdown.totalBudgetedCents),
            totaleRiporto: money(monthlyBreakdown.totalRolloverCents),
            totaleSpeso: money(monthlyBreakdown.totalSpentCents),
            totaleResiduo: money(monthlyBreakdown.totalRemainingCents),
            senzaCategoria: money(monthlyBreakdown.uncategorizedSpentCents),
            categorie: monthlyBreakdown.rows.map(row => ({
              nome: row.category.name,
              budget: row.hasBudget ? money(row.budgetedCents) : null,
              riporto: row.rolloverEnabled ? money(row.rolloverCents) : null,
              speso: money(row.spentCents),
              residuo: row.hasBudget ? money(row.remainingCents) : null,
              rollover: row.rolloverEnabled,
            })),
          },
        }),
        movimentiRecenti: sortedPeriod.slice(0, 12).map(m => {
          const categoryName = m.categoryId ? categoryMap?.get(m.categoryId)?.name : undefined
          return {
            data: m.date,
            descrizione: m.label,
            conto: accountName(m.account),
            importo: money(m.cents),
            tipo: m.kind,
            ...(categoryName ? { categoria: categoryName } : {}),
          }
        }),
        ...(formattedDueSchedules && { scadenzeInArrivo: formattedDueSchedules }),
      }),
    })
}
