import type { Account, Ledger, Movement } from './ledgerVault.ts'
import type { NetWorthSummary } from './netWorth.ts'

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

export type MovementFilters = {
  query?: string
  accountId?: string
  kind?: Movement['kind'] | ''
  accountNames?: ReadonlyMap<string, string>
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
  const period: Movement[] = []
  let periodExpenses = 0
  for (const movement of movements) {
    if (from && movement.date < from) continue
    if (through && movement.date > through) continue
    if (accountId && movement.account !== accountId) continue
    if (kind && movement.kind !== kind) continue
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
}): string {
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
        periodo: { dal: from || null, al: through || null, numeroMovimenti: periodCount, uscite: money(periodExpenses) },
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
