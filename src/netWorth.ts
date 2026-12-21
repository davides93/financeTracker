import { accountCurrency, DEFAULT_CURRENCY, normalizeCurrency } from './formatters.ts'
import type { FxRateToEur, Ledger, Space } from './ledgerVault'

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

export type UnpricedAccountSummary = {
  accountId: string
  accountName: string
  currency: string
  balanceCents: number
}

export type NetWorthSummary = {
  bankCashCents: number
  investmentsCents: number
  sharedNetCents: number
  totalNetWorthCents: number
  bankAccountCount: number
  sharedSpaceCount: number
  hasPortfolio: boolean
  investmentAccounts: InvestmentAccountSummary[]
  latestInvestmentAsOf: string | null
  allocation: NetWorthAllocation
  unpricedCurrencies: string[]
  unpricedAccounts: UnpricedAccountSummary[]
  convertedAccountCount: number
}

export function convertCentsToEur(
  cents: number,
  currency: string,
  fxRatesToEur?: Record<string, FxRateToEur>,
): { eurCents: number; rate: number; updatedAt: string } | null {
  const code = normalizeCurrency(currency)
  if (code === DEFAULT_CURRENCY) {
    return { eurCents: cents, rate: 1, updatedAt: '' }
  }
  const entry = fxRatesToEur?.[code]
  if (!entry || typeof entry.rate !== 'number' || !Number.isFinite(entry.rate) || entry.rate <= 0) {
    return null
  }
  return {
    eurCents: Math.round(cents * entry.rate),
    rate: entry.rate,
    updatedAt: entry.updatedAt,
  }
}

export function accountBalanceCents(ledger: Ledger, accountId: string): number {
  const account = ledger.accounts.find(a => a.id === accountId)
  if (!account) return 0
  return account.opening + ledger.movements
    .filter(m => m.account === accountId)
    .reduce((sum, m) => sum + m.cents, 0)
}

export function spaceNetBalanceCents(space: Space): number {
  return space.expenses.reduce(
    (sum, expense) => sum + (expense.payer === 'me' ? Math.floor(expense.cents / 2) : -Math.ceil(expense.cents / 2)),
    0,
  )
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

  let bankCashCents = 0
  let convertedAccountCount = 0
  const unpricedAccounts: UnpricedAccountSummary[] = []
  const unpricedCurrencySet = new Set<string>()

  for (const account of ledger.accounts) {
    const rawBalanceCents = account.opening + (movementsByAccount.get(account.id) ?? 0)
    const currency = accountCurrency(account)
    if (currency === DEFAULT_CURRENCY) {
      bankCashCents += rawBalanceCents
      continue
    }
    const converted = convertCentsToEur(rawBalanceCents, currency, ledger.fxRatesToEur)
    if (converted) {
      bankCashCents += converted.eurCents
      convertedAccountCount++
    } else {
      unpricedCurrencySet.add(currency)
      unpricedAccounts.push({
        accountId: account.id,
        accountName: account.name,
        currency,
        balanceCents: rawBalanceCents,
      })
    }
  }

  const unpricedCurrencies = [...unpricedCurrencySet].sort()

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

  const totalNetWorthCents = bankCashCents + investmentsCents + sharedNetCents

  const positiveBank = Math.max(0, bankCashCents)
  const positiveInvestments = Math.max(0, investmentsCents)
  const positiveShared = Math.max(0, sharedNetCents)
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
    totalNetWorthCents,
    bankAccountCount: ledger.accounts.length,
    sharedSpaceCount: ledger.spaces.length,
    hasPortfolio: investmentAccounts.length > 0,
    investmentAccounts,
    latestInvestmentAsOf,
    allocation,
    unpricedCurrencies,
    unpricedAccounts,
    convertedAccountCount,
  }
}
