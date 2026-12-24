import type { Account, Category, Ledger, Movement } from './ledgerVault.ts'
import { isValidIsoDate } from './formatters.ts'
import type { NetWorthSummary } from './netWorth.ts'
import { registerAccountMonthlyDeltas } from './netWorth.ts'
import {
  buildCategoryMap,
  computeMonthlyCategoryBreakdown,
  computePeriodCategorySpending,
  getDefaultBudgetMonth,
  UNCATEGORIZED_FILTER,
} from './categoriesBudgets.ts'
import type { DueScheduleItem } from './recurringSchedules.ts'
import { formatFrequencyLabel, scheduleSignedCents } from './recurringSchedules.ts'

export function buildAccountNames(accounts: readonly Account[] = []): Map<string, string> {
  const names = new Map<string, string>()
  for (const account of accounts) {
    if (!names.has(account.id)) names.set(account.id, account.name)
  }
  return names
}

export function buildAccountMovementTotals(movements: readonly Movement[] = []): Map<string, number> {
  const totals = new Map<string, number>()
  const monthlyByAccount = new Map<string, Map<string, number>>()
  for (const movement of movements) {
    totals.set(movement.account, (totals.get(movement.account) ?? 0) + movement.cents)
    if (isValidIsoDate(movement.date)) {
      const ym = movement.date.slice(0, 7)
      let byMonth = monthlyByAccount.get(movement.account)
      if (!byMonth) {
        byMonth = new Map<string, number>()
        monthlyByAccount.set(movement.account, byMonth)
      }
      byMonth.set(ym, (byMonth.get(ym) ?? 0) + movement.cents)
    }
  }
  registerAccountMonthlyDeltas(totals, monthlyByAccount)
  return totals
}

export function buildAccountMovementStats(movements: readonly Movement[] = []): {
  totals: Map<string, number>
  counts: Map<string, number>
} {
  const totals = new Map<string, number>()
  const counts = new Map<string, number>()
  const monthlyByAccount = new Map<string, Map<string, number>>()
  for (const movement of movements) {
    totals.set(movement.account, (totals.get(movement.account) ?? 0) + movement.cents)
    counts.set(movement.account, (counts.get(movement.account) ?? 0) + 1)
    if (isValidIsoDate(movement.date)) {
      const ym = movement.date.slice(0, 7)
      let byMonth = monthlyByAccount.get(movement.account)
      if (!byMonth) {
        byMonth = new Map<string, number>()
        monthlyByAccount.set(movement.account, byMonth)
      }
      byMonth.set(ym, (byMonth.get(ym) ?? 0) + movement.cents)
    }
  }
  registerAccountMonthlyDeltas(totals, monthlyByAccount)
  return { totals, counts }
}

export function countUncategorizedMovements(
  movements: readonly Movement[] = [],
  categoryMap: ReadonlyMap<string, Category>,
): number {
  let count = 0
  for (const movement of movements) {
    if (movement.kind !== 'transfer' && (!movement.categoryId || !categoryMap.has(movement.categoryId))) {
      count += 1
    }
  }
  return count
}

export type MovementFilters = {
  query?: string
  accountId?: string
  kind?: Movement['kind'] | ''
  accountNames?: ReadonlyMap<string, string>
  categoryId?: string
  validCategoryIds?: ReadonlySet<string>
}

export function derivePeriodMovements(
  movements: readonly Movement[] = [],
  from: string,
  through: string,
  filters?: MovementFilters,
): { period: Movement[]; periodExpenses: number; sortedPeriod: Movement[] } {
  const normalizedQuery = filters?.query?.trim().toLowerCase() ?? ''
  const accountId = filters?.accountId ?? ''
  const kind = filters?.kind ?? ''
  const accountNames = filters?.accountNames
  const categoryId = filters?.categoryId ?? ''
  const validCategoryIds = filters?.validCategoryIds
  const period: Movement[] = []
  let periodExpenses = 0
  for (const movement of movements) {
    if (from && movement.date < from) continue
    if (through && movement.date > through) continue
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
    if (movement.kind === 'expense') periodExpenses -= movement.cents
  }
  const sortedPeriod = [...period].sort((a, b) => b.date.localeCompare(a.date))
  return { period, periodExpenses, sortedPeriod }
}

export function buildPrivateLedgerCopilotContext({
  page,
  ledger,
  from,
  through,
  periodCount,
  periodExpenses,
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
  periodCount: number
  periodExpenses: number
  sortedPeriod: readonly Movement[]
  accountName: (id: string) => string
  balance: (id: string, opening: number) => number
  money: (cents: number) => string
  netWorth?: NetWorthSummary
  budgetMonth?: string
  dueSchedules?: readonly DueScheduleItem[]
}): string {
  const categories = ledger.categories ?? []
  const budgets = ledger.budgets ?? []
  const hasCategoriesOrBudgets = categories.length > 0 || budgets.length > 0
  const categoryMap = hasCategoriesOrBudgets ? buildCategoryMap(categories) : undefined
  const activeMonth = hasCategoriesOrBudgets
    ? (budgetMonth || getDefaultBudgetMonth(ledger.movements, from, through))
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
          attivita: money(netWorth.totalAssetsCents),
          passivita: netWorth.liabilitiesCents > 0 ? money(-netWorth.liabilitiesCents) : money(0),
          liquiditaConti: money(netWorth.bankCashCents),
          investimenti: money(netWorth.investmentsCents),
          spaziCondivisi: netWorth.sharedNetCents > 0 ? `+${money(netWorth.sharedNetCents)}` : money(netWorth.sharedNetCents),
          variazioneMensile: netWorth.trend.momChangeCents !== null
            ? (netWorth.trend.momChangeCents > 0 ? `+${money(netWorth.trend.momChangeCents)}` : money(netWorth.trend.momChangeCents))
            : null,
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
        periodo: { dal: from || null, al: through || null, numeroMovimenti: periodCount, uscite: money(periodExpenses) },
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
