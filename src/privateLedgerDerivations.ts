import type { Account, Category, Ledger, Movement } from './ledgerVault.ts'
import type { NetWorthSummary } from './netWorth.ts'
import { registerAccountMonthlyDeltas } from './netWorth.ts'
import { buildSpaceCopilotSummary } from './sharedSpaces.ts'
import { indexMovementLinks, linkedMovementMessage, withoutShare } from './movementLinks.ts'
import {
  buildCategoryMap,
  computeMonthlyCategoryBreakdown,
  computePeriodCategorySpending,
  getDefaultBudgetMonth,
  UNCATEGORIZED_FILTER,
} from './categoriesBudgets.ts'
import { createEurConverter, type EurRates } from './eurConversion.ts'
import { accountCurrency, DEFAULT_CURRENCY, formatCents, isValidIsoDate } from './formatters.ts'
import type { DueScheduleItem } from './recurringSchedules.ts'
import { formatFrequencyLabel, scheduleSignedCents } from './recurringSchedules.ts'
import { extractTags, normalizeTag } from './transactionTags.ts'

export type MovementKindFilter = '' | Movement['kind']

export type MovementFilters = {
  query: string
  account: string
  kind: MovementKindFilter
  categoryId: string
  from: string
  through: string
  tags?: readonly string[]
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
  tags?: readonly string[]
  /** Converts the period totals to EUR. With an account filter they stay in that account's currency. */
  eur?: EurRates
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
    filters.query?.trim() ||
    filters.account ||
    filters.kind ||
    filters.categoryId ||
    filters.from ||
    filters.through ||
    (filters.tags && filters.tags.length > 0),
  )
}

export function buildAccountNames(accounts: readonly Account[] = []): Map<string, string> {
  const names = new Map<string, string>()
  for (const account of accounts) {
    if (!names.has(account.id)) names.set(account.id, account.name)
  }
  return names
}

export function buildAccountMovementTotals(
  movements: readonly Movement[] = [],
): Map<string, number> {
  const totals = new Map<string, number>()
  const monthlyByAccount = new Map<string, Map<string, number>>()
  // Many movements share a date, so each distinct date is validated once.
  const monthByDate = new Map<string, string | null>()
  for (const movement of movements) {
    totals.set(movement.account, (totals.get(movement.account) ?? 0) + movement.cents)
    let ym = monthByDate.get(movement.date)
    if (ym === undefined) {
      ym = isValidIsoDate(movement.date) ? movement.date.slice(0, 7) : null
      monthByDate.set(movement.date, ym)
    }
    if (ym !== null) {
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
    if (
      movement.kind !== 'transfer' &&
      (!movement.categoryId || !categoryMap.has(movement.categoryId))
    ) {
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
    const second = legs.find((m) => m.id !== first.id)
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
  /** Currency of all the period totals. */
  periodExpensesCurrency: string
  unpricedCurrencies: string[]
  sortedPeriod: Movement[]
} {
  const from = typeof fromOrFilters === 'string' ? fromOrFilters : (fromOrFilters.from ?? '')
  const endDate = typeof fromOrFilters === 'string' ? through : (fromOrFilters.through ?? '')
  const opts: DeriveMovementFilterOptions =
    typeof fromOrFilters === 'string' ? (extraFilters ?? {}) : { ...fromOrFilters, ...extraFilters }

  const normalizedQuery = opts.query?.trim().toLowerCase() ?? ''
  const accountId = opts.accountId ?? opts.account ?? ''
  const kind = opts.kind ?? ''
  const accountNames = opts.accountNames
  const categoryId = opts.categoryId ?? ''
  const validCategoryIds = opts.validCategoryIds

  const normalizedTags =
    opts.tags && opts.tags.length > 0
      ? opts.tags.map(normalizeTag).filter((t): t is string => t !== null)
      : []
  const period: Movement[] = []
  let periodIncome = 0
  let periodExpenses = 0
  const filtered = accountId ? opts.eur?.accounts.find((a) => a.id === accountId) : undefined
  const periodExpensesCurrency = filtered ? accountCurrency(filtered) : DEFAULT_CURRENCY
  const toEur = opts.eur && !accountId ? createEurConverter(opts.eur) : undefined
  const unpriced = new Set<string>()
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
    if (normalizedTags.length > 0) {
      if (!movement.notes) continue
      const movementTags = extractTags(movement.notes)
      if (!normalizedTags.every((tag) => movementTags.includes(tag))) continue
    }
    if (normalizedQuery) {
      const resolvedAccount = accountNames?.get(movement.account) ?? 'Conto'
      if (
        !movement.label.toLowerCase().includes(normalizedQuery) &&
        !movement.date.toLowerCase().includes(normalizedQuery) &&
        !resolvedAccount.toLowerCase().includes(normalizedQuery) &&
        !(movement.notes?.toLowerCase().includes(normalizedQuery) ?? false)
      ) {
        continue
      }
    }
    period.push(movement)
    if (movement.kind !== 'income' && movement.kind !== 'expense') continue
    let cents = movement.cents
    if (toEur) {
      const { eurCents, currency } = toEur(movement)
      if (eurCents === null) {
        unpriced.add(currency)
        continue
      }
      cents = eurCents
    }
    if (movement.kind === 'income') periodIncome += cents
    else periodExpenses += movement.personalExpenseCents ?? -cents
  }
  const periodNet = periodIncome - periodExpenses
  const sortedPeriod = [...period].sort((a, b) => b.date.localeCompare(a.date))
  return {
    period,
    periodIncome,
    periodExpenses,
    periodNet,
    periodExpensesCurrency,
    unpricedCurrencies: [...unpriced].sort(),
    sortedPeriod,
  }
}

export function pruneSelectedMovementIds(
  selectedIds: ReadonlySet<string>,
  visibleMovements: readonly Movement[],
): Set<string> {
  if (selectedIds.size === 0) return new Set()
  const visibleIds = new Set(visibleMovements.map((m) => m.id))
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
  if (selectedIds.size === 0 || !ledger.accounts.some((a) => a.id === targetAccountId)) {
    return ledger
  }
  return {
    ...ledger,
    movements: ledger.movements.map((m) =>
      selectedIds.has(m.id) ? { ...m, account: targetAccountId } : m,
    ),
  }
}

export function applyBulkKindChange(
  ledger: Ledger,
  selectedIds: ReadonlySet<string>,
  targetKind: 'expense' | 'income',
): Ledger {
  if (selectedIds.size === 0) return ledger
  const links = indexMovementLinks(ledger)
  const linkedGroups = new Map(
    ledger.movements.flatMap((m) => {
      const link = links.get(m.id)
      return m.transferGroup && link ? [[m.transferGroup, link] as const] : []
    }),
  )
  for (const m of ledger.movements) {
    if (!selectedIds.has(m.id)) continue
    const link =
      links.get(m.id) ?? (m.transferGroup ? linkedGroups.get(m.transferGroup) : undefined)
    if (link && m.kind !== targetKind) throw new Error(linkedMovementMessage(link))
  }
  const affectedTransferGroups = new Set<string>()
  for (const m of ledger.movements) {
    if (selectedIds.has(m.id) && m.transferGroup) {
      affectedTransferGroups.add(m.transferGroup)
    }
  }
  return {
    ...ledger,
    movements: ledger.movements.map((m) => {
      if (selectedIds.has(m.id)) {
        const magnitude = Math.abs(m.cents)
        if (links.has(m.id)) return m
        const { transferGroup: _removed, ...rest } = withoutShare(m)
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

export function applyBulkDelete(ledger: Ledger, selectedIds: ReadonlySet<string>): Ledger {
  if (selectedIds.size === 0) return ledger
  return {
    ...ledger,
    movements: ledger.movements.filter((m) => !selectedIds.has(m.id)),
  }
}

export function accountBalanceAt(ledger: Ledger, accountId: string, date: string): number {
  const account = ledger.accounts.find((a) => a.id === accountId)
  if (!account) return 0
  return ledger.movements.reduce(
    (sum, m) => (m.account === accountId && m.date <= date ? sum + m.cents : sum),
    account.opening,
  )
}

// True when movements or the opening balance changed after the check, so the balance the user
// verified is no longer the one the ledger gives for that day. Old checks stored no balance.
export function isVerifiedBalanceOutdated(ledger: Ledger, account: Account): boolean {
  if (!account.lastReconciledAt || account.lastReconciledBalanceCents === undefined) return false
  return (
    accountBalanceAt(ledger, account.id, account.lastReconciledAt) !==
    account.lastReconciledBalanceCents
  )
}

export type LaterCheck = {
  date: string
  balanceCents: number
  effect: 'kept' | 'restored' | 'stale'
}

// What an earlier check, off by diffCents, means for a later statement:
// - kept: the later balance still matches, so it must not move;
// - restored: rows changed after the later check, and this difference alone brings its balance back;
// - stale: rows changed, but its adjustment is still there and may already include this difference. The balance
//   does not move, and the user has to check that statement again.
export function laterCheck(
  ledger: Ledger,
  accountId: string,
  statementDate: string,
  diffCents: number,
): LaterCheck | null {
  const account = ledger.accounts.find((a) => a.id === accountId)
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

function laterAdjustments(
  ledger: Ledger,
  accountId: string,
  after: string,
  through: string,
): Movement[] {
  return ledger.movements
    .filter(
      (m) =>
        m.account === accountId && m.kind === 'adjustment' && m.date > after && m.date <= through,
    )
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
): {
  ledger: Ledger
  diffCents: number
  adjustmentMovement: Movement | null
  later: LaterCheck | null
} {
  const account = ledger.accounts.find((a) => a.id === params.accountId)
  if (!account) {
    throw new Error('Conto non trovato per la riconciliazione.')
  }
  // Movements after the statement date are not part of the statement.
  const diffCents =
    params.statementBalanceCents - accountBalanceAt(ledger, account.id, params.statementDate)
  const adjustmentMovement: Movement | null =
    diffCents === 0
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
      ? movements.flatMap((m) => {
          if (m.id !== included.id) return [m]
          return m.cents === diffCents ? [] : [{ ...m, cents: m.cents - diffCents }]
        })
      : [
          ...movements,
          {
            ...adjustmentMovement,
            id: crypto.randomUUID(),
            date: later.date,
            cents: -diffCents,
          },
        ]
  }

  const nextLedger: Ledger = {
    ...ledger,
    accounts: ledger.accounts.map((a) =>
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
  filters,
  periodCount,
  periodIncome,
  periodExpenses,
  periodNet,
  periodExpensesCurrency = DEFAULT_CURRENCY,
  unpricedCurrencies = [],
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
  periodExpensesCurrency?: string
  unpricedCurrencies?: readonly string[]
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
    ? budgetMonth || getDefaultBudgetMonth(ledger.movements, effectiveFrom, effectiveThrough)
    : ''
  const monthlyBreakdown = hasCategoriesOrBudgets
    ? computeMonthlyCategoryBreakdown(ledger, activeMonth)
    : undefined
  const periodCategorySpending = hasCategoriesOrBudgets
    ? computePeriodCategorySpending(sortedPeriod, categories, ledger)
    : undefined
  // With a filter on one foreign account the period is in its currency, but categories are always in EUR.
  const categoriesWithoutRate =
    periodExpensesCurrency !== DEFAULT_CURRENCY && !ledger.fxRatesToEur?.[periodExpensesCurrency]
  const currencies = new Map(ledger.accounts.map((a) => [a.id, accountCurrency(a)]))
  // `money` formats EUR; amounts that belong to a foreign account keep their own currency.
  const inCurrency = (cents: number, currency = DEFAULT_CURRENCY) =>
    currency === DEFAULT_CURRENCY ? money(cents) : formatCents(cents, currency)
  const accountMoney = (cents: number, accountId: string) =>
    inCurrency(cents, currencies.get(accountId))
  const spaceNames = new Map(ledger.spaces.map((s) => [s.id, s.name]))
  const formattedDueSchedules =
    dueSchedules && dueSchedules.length > 0
      ? dueSchedules.slice(0, 12).map(({ schedule, status }) => ({
          descrizione: schedule.label,
          scadenza: schedule.nextDueDate,
          stato: status === 'overdue' ? 'scaduta' : status === 'today' ? 'oggi' : 'in arrivo',
          frequenza: formatFrequencyLabel(schedule.frequency),
          importo:
            schedule.scope === 'personal'
              ? accountMoney(scheduleSignedCents(schedule), schedule.account)
              : money(scheduleSignedCents(schedule)),
          ambito:
            schedule.scope === 'personal'
              ? accountName(schedule.account)
              : `Spazio: ${spaceNames.get(schedule.spaceId) ?? 'Condiviso'}`,
        }))
      : undefined
  return JSON.stringify(
    page === 'Condivisi'
      ? {
          spazi: ledger.spaces.map((space) => buildSpaceCopilotSummary(space, money)),
          ...(formattedDueSchedules && { scadenzeInArrivo: formattedDueSchedules }),
        }
      : {
          ...(page === 'Panoramica' &&
            netWorth && {
              patrimonioNetto: {
                totale: money(netWorth.totalNetWorthCents),
                attivita: money(netWorth.totalAssetsCents),
                passivita:
                  netWorth.liabilitiesCents > 0 ? money(-netWorth.liabilitiesCents) : money(0),
                liquiditaConti: money(netWorth.bankCashCents),
                investimenti: money(netWorth.investmentsCents),
                spaziCondivisi:
                  netWorth.sharedNetCents > 0
                    ? `+${money(netWorth.sharedNetCents)}`
                    : money(netWorth.sharedNetCents),
                variazioneMensile:
                  netWorth.trend.momChangeCents !== null
                    ? netWorth.trend.momChangeCents > 0
                      ? `+${money(netWorth.trend.momChangeCents)}`
                      : money(netWorth.trend.momChangeCents)
                    : null,
                contiInvestimento: netWorth.investmentAccounts.map((a) => ({
                  nome: a.label,
                  valore: money(a.cents),
                  al: a.asOf,
                })),
                numeroSpaziCondivisi: netWorth.sharedSpaceCount,
                ...(netWorth.unpricedCurrencies.length > 0 && {
                  contiEsclusiSenzaCambio: netWorth.unpricedCurrencies,
                }),
                ...(netWorth.offAccountSettlementCents !== 0 && {
                  rimborsiFuoriDaiConti: money(netWorth.offAccountSettlementCents),
                }),
              },
            }),
          conti: ledger.accounts.map((a) => ({
            nome: a.name,
            saldo: accountMoney(balance(a.id, a.opening), a.id),
          })),
          ...(page !== 'Conti' && {
            periodo: {
              dal: effectiveFrom || null,
              al: effectiveThrough || null,
              ...(trimmedQuery ? { ricerca: trimmedQuery } : {}),
              ...(filters?.account ? { conto: accountName(filters.account) } : {}),
              ...(filters?.kind ? { tipo: filters.kind } : {}),
              ...(filters?.tags && filters.tags.length > 0 ? { tag: filters.tags } : {}),
              numeroMovimenti: periodCount,
              ...(periodIncome !== undefined
                ? { entrate: inCurrency(periodIncome, periodExpensesCurrency) }
                : {}),
              uscite: inCurrency(periodExpenses, periodExpensesCurrency),
              ...(periodNet !== undefined
                ? {
                    flussoNetto: `${periodNet > 0 ? '+' : ''}${inCurrency(periodNet, periodExpensesCurrency)}`,
                  }
                : {}),
              ...(unpricedCurrencies.length > 0 && { speseEscluseSenzaCambio: unpricedCurrencies }),
            },
            ...(hasCategoriesOrBudgets &&
              periodCategorySpending && {
                categoriePeriodo: periodCategorySpending.map((entry) => ({
                  categoria: entry.name,
                  speso: money(entry.spentCents),
                })),
                ...(categoriesWithoutRate && {
                  notaCategoriePeriodo: `Spese per categoria non disponibili: manca il tasso di cambio ${periodExpensesCurrency}/EUR.`,
                }),
              }),
            ...(hasCategoriesOrBudgets &&
              monthlyBreakdown && {
                budgetMensile: {
                  mese: monthlyBreakdown.month,
                  totaleBudget: money(monthlyBreakdown.totalBudgetedCents),
                  totaleRiporto: money(monthlyBreakdown.totalRolloverCents),
                  totaleSpeso: money(monthlyBreakdown.totalSpentCents),
                  totaleResiduo: money(monthlyBreakdown.totalRemainingCents),
                  senzaCategoria: money(monthlyBreakdown.uncategorizedSpentCents),
                  ...(monthlyBreakdown.unpricedCurrencies.length > 0 && {
                    speseEscluseSenzaCambio: monthlyBreakdown.unpricedCurrencies,
                  }),
                  categorie: monthlyBreakdown.rows.map((row) => ({
                    nome: row.category.name,
                    budget: row.hasBudget ? money(row.budgetedCents) : null,
                    riporto: row.rolloverEnabled ? money(row.rolloverCents) : null,
                    speso: money(row.spentCents),
                    residuo: row.hasBudget ? money(row.remainingCents) : null,
                    rollover: row.rolloverEnabled,
                  })),
                },
              }),
            movimentiRecenti: sortedPeriod.slice(0, 12).map((m) => {
              const categoryName = m.categoryId ? categoryMap?.get(m.categoryId)?.name : undefined
              const tags = extractTags(m.notes)
              return {
                data: m.date,
                descrizione: m.label,
                conto: accountName(m.account),
                importo: accountMoney(m.cents, m.account),
                tipo: m.kind,
                ...(categoryName ? { categoria: categoryName } : {}),
                ...(m.notes ? { note: m.notes } : {}),
                ...(tags.length > 0 ? { tag: tags } : {}),
              }
            }),
            ...(formattedDueSchedules && { scadenzeInArrivo: formattedDueSchedules }),
          }),
        },
  )
}
