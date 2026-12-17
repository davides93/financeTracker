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

export function derivePeriodMovements(
  movements: readonly Movement[] = [],
  from: string,
  through: string,
): { period: Movement[]; periodExpenses: number; sortedPeriod: Movement[] } {
  const period: Movement[] = []
  let periodExpenses = 0
  for (const movement of movements) {
    if ((!from || movement.date >= from) && (!through || movement.date <= through)) {
      period.push(movement)
      if (movement.kind === 'expense') periodExpenses -= movement.cents
    }
  }
  const sortedPeriod = [...period].sort((a, b) => b.date.localeCompare(a.date))
  return { period, periodExpenses, sortedPeriod }
}

export function reconcileAccountBalance(
  ledger: Ledger,
  params: {
    accountId: string
    statementBalanceCents: number
    statementDate: string
    adjustmentId?: string
  },
): { ledger: Ledger; diffCents: number; adjustmentMovement: Movement | null } {
  const account = ledger.accounts.find(a => a.id === params.accountId)
  if (!account) {
    throw new Error('Conto non trovato per la riconciliazione.')
  }
  const totals = buildAccountMovementTotals(ledger.movements)
  const currentBalanceCents = account.opening + (totals.get(account.id) ?? 0)
  const diffCents = params.statementBalanceCents - currentBalanceCents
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

  const nextLedger: Ledger = {
    ...ledger,
    accounts: ledger.accounts.map(a =>
      a.id === account.id
        ? {
          ...a,
          lastReconciledAt: params.statementDate,
          lastReconciledBalanceCents: params.statementBalanceCents,
        }
        : a,
    ),
    movements: adjustmentMovement ? [...ledger.movements, adjustmentMovement] : ledger.movements,
  }
  return { ledger: nextLedger, diffCents, adjustmentMovement }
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
