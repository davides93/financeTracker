import type { Account, Ledger, Movement } from './ledgerVault.ts'
import type { NetWorthSummary } from './netWorth.ts'

export type MovementKindFilter = '' | Movement['kind']

export type MovementFilters = {
  query: string
  account: string
  kind: MovementKindFilter
  from: string
  through: string
}

export const EMPTY_MOVEMENT_FILTERS: MovementFilters = {
  query: '',
  account: '',
  kind: '',
  from: '',
  through: '',
}

export function hasActiveMovementFilters(filters: MovementFilters): boolean {
  return Boolean(
    filters.query.trim()
    || filters.account
    || filters.kind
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
  fromOrFilters: string | MovementFilters = '',
  through = '',
): {
  period: Movement[]
  periodIncome: number
  periodExpenses: number
  periodNet: number
  sortedPeriod: Movement[]
} {
  const filters: MovementFilters = typeof fromOrFilters === 'string'
    ? { query: '', account: '', kind: '', from: fromOrFilters, through }
    : fromOrFilters
  const normalizedQuery = filters.query.trim().toLowerCase()
  const { account, kind, from, through: endDate } = filters

  const period: Movement[] = []
  let periodIncome = 0
  let periodExpenses = 0
  for (const movement of movements) {
    if (from && movement.date < from) continue
    if (endDate && movement.date > endDate) continue
    if (account && movement.account !== account) continue
    if (kind && movement.kind !== kind) continue
    if (normalizedQuery && !movement.label.toLowerCase().includes(normalizedQuery)) continue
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
}: {
  page: string
  ledger: Ledger
  from: string
  through: string
  filters?: MovementFilters
  periodCount: number
  periodIncome?: number
  periodExpenses: number
  periodNet?: number
  sortedPeriod: readonly Movement[]
  accountName: (id: string) => string
  balance: (id: string, opening: number) => number
  money: (cents: number) => string
  netWorth?: NetWorthSummary
}): string {
  const effectiveFrom = filters ? filters.from : from
  const effectiveThrough = filters ? filters.through : through
  const trimmedQuery = filters?.query.trim() ?? ''
  return JSON.stringify(page === 'Condivisi'
    ? { spazi: ledger.spaces }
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
        movimentiRecenti: sortedPeriod.slice(0, 12).map(m => ({
          data: m.date,
          descrizione: m.label,
          conto: accountName(m.account),
          importo: money(m.cents),
          tipo: m.kind,
        })),
      }),
    })
}
