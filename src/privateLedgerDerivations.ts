import type { Account, Category, Ledger, Movement } from './ledgerVault.ts'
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

export function buildAccountMovementStats(movements: readonly Movement[] = []): {
  totals: Map<string, number>
  counts: Map<string, number>
} {
  const totals = new Map<string, number>()
  const counts = new Map<string, number>()
  for (const movement of movements) {
    totals.set(movement.account, (totals.get(movement.account) ?? 0) + movement.cents)
    counts.set(movement.account, (counts.get(movement.account) ?? 0) + 1)
  }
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

export function buildTransferPairMap(movements: readonly Movement[] = []): Map<string, Movement> {
  const groups = new Map<string, Movement[]>()
  for (const movement of movements) {
    if (!movement.transferGroup) continue
    const legs = groups.get(movement.transferGroup)
    if (legs) legs.push(movement)
    else groups.set(movement.transferGroup, [movement])
  }

  const pairs = new Map<string, Movement>()
  for (const legs of groups.values()) {
    if (legs.length < 2) continue
    const first = legs[0]
    const second = legs.find(m => m.id !== first.id)
    if (!second) continue
    for (const leg of legs) {
      if (!pairs.has(leg.id)) {
        pairs.set(leg.id, leg.id === first.id ? second : first)
      }
    }
  }
  return pairs
}

export function deriveVisibleSelection(
  selectedMovementIds: readonly string[],
  periodIds: ReadonlySet<string>,
): { visibleSelectedIds: string[]; visibleSelectedSet: Set<string> } {
  const visibleSelectedSet = new Set<string>()
  if (selectedMovementIds.length === 0 || periodIds.size === 0) {
    return { visibleSelectedIds: [], visibleSelectedSet }
  }
  const visibleSelectedIds: string[] = []
  for (const id of selectedMovementIds) {
    if (periodIds.has(id)) {
      visibleSelectedIds.push(id)
      visibleSelectedSet.add(id)
    }
  }
  return { visibleSelectedIds, visibleSelectedSet }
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

export function accountBalanceAt(ledger: Ledger, accountId: string, date: string): number {
  const account = ledger.accounts.find(a => a.id === accountId)
  if (!account) return 0
  return ledger.movements.reduce(
    (sum, m) => (m.account === accountId && m.date <= date ? sum + m.cents : sum),
    account.opening,
  )
}

export type LaterCheck = { date: string; balanceCents: number; effect: 'kept' | 'restored' | 'stale' }

// What an earlier check, off by diffCents, means for a later statement:
// - kept: the later balance still matches, so it must not move;
// - restored: rows changed after the later check, and this difference alone brings its balance back;
// - stale: rows changed, but its adjustment is still there and may already include this difference. The balance
//   does not move, and the user has to check that statement again.
export function laterCheck(ledger: Ledger, accountId: string, statementDate: string, diffCents: number): LaterCheck | null {
  const account = ledger.accounts.find(a => a.id === accountId)
  if (!account?.lastReconciledAt || account.lastReconciledAt <= statementDate) return null
  const date = account.lastReconciledAt
  const balanceCents = account.lastReconciledBalanceCents
  if (balanceCents === undefined) return null
  const current = accountBalanceAt(ledger, accountId, date)
  if (current === balanceCents) return { date, balanceCents, effect: 'kept' }
  if (current + diffCents === balanceCents) return { date, balanceCents, effect: 'restored' }
  return laterAdjustments(ledger, accountId, statementDate, date).length > 0
    ? { date, balanceCents, effect: 'stale' }
    : null
}

function laterAdjustments(ledger: Ledger, accountId: string, after: string, through: string): Movement[] {
  return ledger.movements
    .filter(m => m.account === accountId && m.kind === 'adjustment' && m.date > after && m.date <= through)
    .sort((a, b) => a.date.localeCompare(b.date))
}

export function reconcileAccountBalance(
  ledger: Ledger,
  params: {
    accountId: string
    statementBalanceCents: number
    statementDate: string
    adjustmentId?: string
  },
): { ledger: Ledger; diffCents: number; adjustmentMovement: Movement | null; later: LaterCheck | null } {
  const account = ledger.accounts.find(a => a.id === params.accountId)
  if (!account) {
    throw new Error('Conto non trovato per la riconciliazione.')
  }
  // Movements after the statement date are not part of the statement.
  const diffCents = params.statementBalanceCents - accountBalanceAt(ledger, account.id, params.statementDate)
  const adjustmentMovement: Movement | null = diffCents === 0
    ? null
    : {
      id: params.adjustmentId ?? crypto.randomUUID(),
      account: account.id,
      date: params.statementDate,
      label: 'Rettifica di riconciliazione',
      cents: diffCents,
      kind: 'adjustment',
    }
  const later = laterCheck(ledger, account.id, params.statementDate, diffCents)
  let movements = ledger.movements
  if (adjustmentMovement && later && later.effect !== 'restored') {
    // The difference was already inside the later balance: move it here instead of counting it twice.
    const [included] = laterAdjustments(ledger, account.id, params.statementDate, later.date)
    movements = included
      ? movements.flatMap(m => {
        if (m.id !== included.id) return [m]
        return m.cents === diffCents ? [] : [{ ...m, cents: m.cents - diffCents }]
      })
      : [...movements, {
        ...adjustmentMovement,
        id: crypto.randomUUID(),
        date: later.date,
        cents: -diffCents,
      }]
  }

  const nextLedger: Ledger = {
    ...ledger,
    accounts: ledger.accounts.map(a =>
      a.id === account.id && !later
        ? {
          ...a,
          lastReconciledAt: params.statementDate,
          lastReconciledBalanceCents: params.statementBalanceCents,
        }
        : a,
    ),
    movements: adjustmentMovement ? [...movements, adjustmentMovement] : movements,
  }
  return { ledger: nextLedger, diffCents, adjustmentMovement, later }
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
