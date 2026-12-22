import type { Ledger, Space } from './ledgerVault'
import { computeSpaceBalances, LOCAL_PARTICIPANT_ID, normalizeSpace } from './sharedSpaces.ts'

const investmentLabels: Record<string, string> = {
  directa: 'Directa',
  revolut: 'Revolut',
}

export type InvestmentAccountSummary = {
  key: string
  label: string
  cents: number
  asOf: string
}

export type NetWorthAllocation = {
  bankPct: number
  investmentsPct: number
  sharedPct: number
}

export type NetWorthSummary = {
  bankCashCents: number
  investmentsCents: number
  sharedNetCents: number
  offAccountSettlementCents: number
  totalNetWorthCents: number
  bankAccountCount: number
  sharedSpaceCount: number
  hasPortfolio: boolean
  investmentAccounts: InvestmentAccountSummary[]
  latestInvestmentAsOf: string | null
  allocation: NetWorthAllocation
}

export function accountBalanceCents(ledger: Ledger, accountId: string): number {
  const account = ledger.accounts.find(a => a.id === accountId)
  if (!account) return 0
  return account.opening + ledger.movements
    .filter(m => m.account === accountId)
    .reduce((sum, m) => sum + m.cents, 0)
}

export function spaceNetBalanceCents(space: Space): number {
  return computeSpaceBalances(space).myNetCents
}

// My settlements whose money is not visible in the account balances (positive: received).
// An active settlement with no movement was paid outside the accounts; a voided one whose
// movement was kept leaves cash on the account that no longer settles anything.
function offAccountSettlements(ledger: Ledger): number {
  let movementIds: Set<string> | undefined
  let total = 0
  for (const space of ledger.spaces) {
    for (const settlement of normalizeSpace(space).settlements) {
      const sign = settlement.toParticipantId === LOCAL_PARTICIPANT_ID
        ? 1
        : settlement.fromParticipantId === LOCAL_PARTICIPANT_ID ? -1 : 0
      if (sign === 0) continue
      const onAccount = settlement.linkedMovementId !== undefined &&
        (movementIds ??= new Set(ledger.movements.map(m => m.id))).has(settlement.linkedMovementId)
      if (!settlement.voidedAt && !onAccount) total += sign * settlement.cents
      else if (settlement.voidedAt && onAccount) total -= sign * settlement.cents
    }
  }
  return total
}

export function computeNetWorth(
  ledger: Ledger,
  accountMovementTotals?: ReadonlyMap<string, number>,
): NetWorthSummary {
  let movementsByAccount: ReadonlyMap<string, number>
  if (accountMovementTotals) {
    movementsByAccount = accountMovementTotals
  } else {
    const totals = new Map<string, number>()
    for (const movement of ledger.movements) {
      totals.set(movement.account, (totals.get(movement.account) ?? 0) + movement.cents)
    }
    movementsByAccount = totals
  }

  const bankCashCents = ledger.accounts.reduce(
    (sum, account) => sum + account.opening + (movementsByAccount.get(account.id) ?? 0),
    0,
  )

  const investmentAccounts: InvestmentAccountSummary[] = Object.entries(ledger.portfolio?.config.accounts ?? {}).map(
    ([key, account]) => ({
      key,
      label: investmentLabels[key] ?? key,
      cents: Math.round(account.initial_eur * 100),
      asOf: account.as_of,
    }),
  )

  const investmentsCents = investmentAccounts.reduce((sum, account) => sum + account.cents, 0)

  const latestInvestmentAsOf = investmentAccounts.reduce<string | null>(
    (latest, account) => (latest === null || account.asOf > latest ? account.asOf : latest),
    null,
  )

  const sharedNetCents = ledger.spaces.reduce((sum, space) => sum + spaceNetBalanceCents(space), 0)

  const offAccountSettlementCents = offAccountSettlements(ledger)

  const totalNetWorthCents = bankCashCents + investmentsCents + sharedNetCents + offAccountSettlementCents

  const positiveBank = Math.max(0, bankCashCents)
  const positiveInvestments = Math.max(0, investmentsCents)
  const positiveShared = Math.max(0, sharedNetCents + offAccountSettlementCents)
  const positiveTotal = positiveBank + positiveInvestments + positiveShared

  const allocation: NetWorthAllocation = positiveTotal > 0
    ? {
        bankPct: (positiveBank / positiveTotal) * 100,
        investmentsPct: (positiveInvestments / positiveTotal) * 100,
        sharedPct: (positiveShared / positiveTotal) * 100,
      }
    : { bankPct: 0, investmentsPct: 0, sharedPct: 0 }

  return {
    bankCashCents,
    investmentsCents,
    sharedNetCents,
    offAccountSettlementCents,
    totalNetWorthCents,
    bankAccountCount: ledger.accounts.length,
    sharedSpaceCount: ledger.spaces.length,
    hasPortfolio: investmentAccounts.length > 0,
    investmentAccounts,
    latestInvestmentAsOf,
    allocation,
  }
}
