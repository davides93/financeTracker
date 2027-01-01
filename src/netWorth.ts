import {
  accountCurrency,
  DEFAULT_CURRENCY,
  isValidIsoDate,
  normalizeCurrency,
} from './formatters.ts'
import type {
  Account,
  AccountClassification,
  AccountSubtype,
  FxRateToEur,
  Ledger,
  Space,
} from './ledgerVault'
import {
  computeSpaceBalances,
  LOCAL_PARTICIPANT_ID,
  normalizeSpace,
  todayIsoDate,
} from './sharedSpaces.ts'

const investmentLabels: Record<string, string> = {
  directa: 'Directa',
  revolut: 'Revolut',
}

const ITALIAN_MONTH_SHORT = [
  'Gen',
  'Feb',
  'Mar',
  'Apr',
  'Mag',
  'Giu',
  'Lug',
  'Ago',
  'Set',
  'Ott',
  'Nov',
  'Dic',
] as const
const MAX_TREND_MONTHS = 6

export const ACCOUNT_CLASSIFICATION_LABELS: Record<AccountClassification, string> = {
  asset: 'Attività',
  liability: 'Passività',
}

export const ACCOUNT_SUBTYPE_LABELS: Record<AccountSubtype, string> = {
  checking: 'Conto corrente',
  savings: 'Conto deposito',
  credit_card: 'Carta di credito',
  loan: 'Prestito / Mutuo',
  other: 'Altro',
}

export function getAccountClassification(
  account: Pick<Account, 'classification'>,
): AccountClassification {
  return account.classification === 'liability' ? 'liability' : 'asset'
}

export function defaultClassificationForProvider(provider: string): {
  classification: AccountClassification
  subtype: AccountSubtype
} {
  if (provider === 'American Express') {
    return { classification: 'liability', subtype: 'credit_card' }
  }
  if (provider === 'Altro') {
    return { classification: 'asset', subtype: 'other' }
  }
  return { classification: 'asset', subtype: 'checking' }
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
  liabilitiesPct: number
}

export type NetWorthTrendPoint = {
  month: string
  label: string
  netWorthCents: number
}

export type NetWorthTrend = {
  points: NetWorthTrendPoint[]
  momChangeCents: number | null
  momChangePct: number | null
  hasConstantInvestments: boolean
  hasConstantSharedSpaces: boolean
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
  sharedAssetsCents: number
  sharedLiabilitiesCents: number
  totalAssetsCents: number
  liabilitiesCents: number
  offAccountSettlementCents: number
  totalNetWorthCents: number
  bankAccountCount: number
  assetAccountCount: number
  assetAccountProviders: string[]
  liabilityAccountCount: number
  liabilityAccountProviders: string[]
  overdraftAccountCount: number
  negativeSharedSpaceCount: number
  sharedSpaceCount: number
  hasPortfolio: boolean
  investmentAccounts: InvestmentAccountSummary[]
  latestInvestmentAsOf: string | null
  allocation: NetWorthAllocation
  trend: NetWorthTrend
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
  const account = ledger.accounts.find((a) => a.id === accountId)
  if (!account) return 0
  return (
    account.opening +
    ledger.movements.filter((m) => m.account === accountId).reduce((sum, m) => sum + m.cents, 0)
  )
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
      const sign =
        settlement.toParticipantId === LOCAL_PARTICIPANT_ID
          ? 1
          : settlement.fromParticipantId === LOCAL_PARTICIPANT_ID
            ? -1
            : 0
      if (sign === 0) continue
      const onAccount =
        settlement.linkedMovementId !== undefined &&
        (movementIds ??= new Set(ledger.movements.map((m) => m.id))).has(
          settlement.linkedMovementId,
        )
      if (!settlement.voidedAt && !onAccount) total += sign * settlement.cents
      else if (settlement.voidedAt && onAccount) total -= sign * settlement.cents
    }
  }
  return total
}

const precomputedMonthlyDeltas = new WeakMap<
  ReadonlyMap<string, number>,
  ReadonlyMap<string, ReadonlyMap<string, number>>
>()

export function registerAccountMonthlyDeltas(
  totals: ReadonlyMap<string, number>,
  monthlyByAccount: ReadonlyMap<string, ReadonlyMap<string, number>>,
): void {
  precomputedMonthlyDeltas.set(totals, monthlyByAccount)
}

function enumerateMonths(firstMonth: string, lastMonth: string): string[] {
  const [startYear, startMonth] = firstMonth.split('-').map(Number)
  const [endYear, endMonth] = lastMonth.split('-').map(Number)
  const months: string[] = []
  let year = startYear
  let month = startMonth
  while (year < endYear || (year === endYear && month <= endMonth)) {
    months.push(`${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`)
    month += 1
    if (month > 12) {
      month = 1
      year += 1
    }
  }
  return months
}

function formatMonthShortIt(ym: string): string {
  const monthNum = Number(ym.slice(5, 7))
  return ITALIAN_MONTH_SHORT[monthNum - 1] ?? ym
}

export function deriveMonthlyNetWorthTrend(
  ledger: Ledger,
  currentTotalNetWorthCents: number,
  options?: {
    hasPortfolio?: boolean
    precomputedMonthlyByAccount?: ReadonlyMap<string, ReadonlyMap<string, number>>
    skipMovementScan?: boolean
    today?: string
  },
): NetWorthTrend {
  const hasConstantInvestments =
    options?.hasPortfolio ?? Object.keys(ledger.portfolio?.config.accounts ?? {}).length > 0
  const hasConstantSharedSpaces = ledger.spaces.some((s) => s.expenses.length > 0)
  const monthlyDelta = new Map<string, number>()

  let monthlyByAccount = options?.precomputedMonthlyByAccount
  if (!monthlyByAccount && !options?.skipMovementScan) {
    const scanned = new Map<string, Map<string, number>>()
    for (const movement of ledger.movements) {
      if (!isValidIsoDate(movement.date)) continue
      const ym = movement.date.slice(0, 7)
      let byMonth = scanned.get(movement.account)
      if (!byMonth) {
        byMonth = new Map<string, number>()
        scanned.set(movement.account, byMonth)
      }
      byMonth.set(ym, (byMonth.get(ym) ?? 0) + movement.cents)
    }
    monthlyByAccount = scanned
  }
  for (const account of ledger.accounts) {
    for (const [ym, cents] of monthlyByAccount?.get(account.id) ?? []) {
      // Accounts without a rate are outside the EUR total, so their changes stay out too.
      const converted = convertCentsToEur(cents, accountCurrency(account), ledger.fxRatesToEur)
      if (converted) monthlyDelta.set(ym, (monthlyDelta.get(ym) ?? 0) + converted.eurCents)
    }
  }

  const distinctMonths = [...monthlyDelta.keys()].sort()
  if (distinctMonths.length < 2) {
    return {
      points: [],
      momChangeCents: null,
      momChangePct: null,
      hasConstantInvestments,
      hasConstantSharedSpaces,
    }
  }

  const firstMonth = distinctMonths[0]
  const currentMonth = (options?.today ?? todayIsoDate()).slice(0, 7)
  const lastMovementMonth = distinctMonths[distinctMonths.length - 1]
  const lastMonth = lastMovementMonth > currentMonth ? lastMovementMonth : currentMonth
  const allMonths = enumerateMonths(firstMonth, lastMonth)
  const windowMonths = allMonths.slice(-MAX_TREND_MONTHS)

  const balancesDescending: number[] = []
  let runningCents = currentTotalNetWorthCents
  for (let i = windowMonths.length - 1; i >= 0; i--) {
    balancesDescending.push(runningCents)
    const monthKey = windowMonths[i]
    runningCents -= monthlyDelta.get(monthKey) ?? 0
  }
  balancesDescending.reverse()

  const points: NetWorthTrendPoint[] = windowMonths.map((month, idx) => ({
    month,
    label: formatMonthShortIt(month),
    netWorthCents: balancesDescending[idx],
  }))

  // "This month" is the calendar month: neither the last month with movements nor a future one.
  let previous = currentTotalNetWorthCents
  for (const [month, cents] of monthlyDelta) {
    if (month >= currentMonth) previous -= cents
  }
  const momChangeCents = monthlyDelta.get(currentMonth) ?? 0
  const momChangePct = previous !== 0 ? (momChangeCents / Math.abs(previous)) * 100 : null

  return {
    points,
    momChangeCents,
    momChangePct,
    hasConstantInvestments,
    hasConstantSharedSpaces,
  }
}

export function computeNetWorth(
  ledger: Ledger,
  accountMovementTotals?: ReadonlyMap<string, number>,
  today: string = todayIsoDate(),
): NetWorthSummary {
  let movementsByAccount: ReadonlyMap<string, number>
  let precomputedMonthly: ReadonlyMap<string, ReadonlyMap<string, number>> | undefined
  let skipMovementScan = false
  if (accountMovementTotals) {
    movementsByAccount = accountMovementTotals
    precomputedMonthly = precomputedMonthlyDeltas.get(accountMovementTotals)
    skipMovementScan = !precomputedMonthly && accountMovementTotals.size === 0
  } else {
    const totals = new Map<string, number>()
    const monthlyByAccount = new Map<string, Map<string, number>>()
    for (const movement of ledger.movements) {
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
    movementsByAccount = totals
    precomputedMonthly = monthlyByAccount
  }

  let bankCashCents = 0
  let liabilitiesCents = 0
  let assetAccountCount = 0
  let liabilityAccountCount = 0
  let overdraftAccountCount = 0
  const assetProviders = new Set<string>()
  const liabilityProviders = new Set<string>()
  let convertedAccountCount = 0
  const unpricedAccounts: UnpricedAccountSummary[] = []
  const unpricedCurrencySet = new Set<string>()

  for (const account of ledger.accounts) {
    const rawBalanceCents = account.opening + (movementsByAccount.get(account.id) ?? 0)
    const classification = getAccountClassification(account)
    const currency = accountCurrency(account)
    const converted = convertCentsToEur(rawBalanceCents, currency, ledger.fxRatesToEur)
    if (!converted) {
      unpricedCurrencySet.add(currency)
      unpricedAccounts.push({
        accountId: account.id,
        accountName: account.name,
        currency,
        balanceCents: rawBalanceCents,
      })
    } else if (currency !== DEFAULT_CURRENCY) {
      convertedAccountCount++
    }
    // An account without a rate is still counted, but adds nothing to the EUR totals.
    const balance = converted?.eurCents ?? 0
    if (classification === 'liability') {
      liabilityAccountCount += 1
      if (account.provider) liabilityProviders.add(account.provider)
      if (balance <= 0) {
        liabilitiesCents += -balance
      } else {
        bankCashCents += balance
      }
    } else {
      assetAccountCount += 1
      if (account.provider) assetProviders.add(account.provider)
      if (balance >= 0) {
        bankCashCents += balance
      } else {
        overdraftAccountCount += 1
        liabilitiesCents += -balance
      }
    }
  }

  const unpricedCurrencies = [...unpricedCurrencySet].sort()

  const investmentAccounts: InvestmentAccountSummary[] = Object.entries(
    ledger.portfolio?.config.accounts ?? {},
  ).map(([key, account]) => ({
    key,
    label: account.label ?? investmentLabels[key] ?? key,
    cents: Math.round(account.initial_eur * 100),
    asOf: account.as_of,
  }))

  const investmentsCents = investmentAccounts.reduce((sum, account) => sum + account.cents, 0)
  const positiveInvestments = Math.max(0, investmentsCents)
  if (investmentsCents < 0) {
    liabilitiesCents += -investmentsCents
  }

  const latestInvestmentAsOf = investmentAccounts.reduce<string | null>(
    (latest, account) => (latest === null || account.asOf > latest ? account.asOf : latest),
    null,
  )

  let sharedNetCents = 0
  let sharedAssetsCents = 0
  let sharedLiabilitiesCents = 0
  let negativeSharedSpaceCount = 0
  for (const space of ledger.spaces) {
    const spaceNet = spaceNetBalanceCents(space)
    sharedNetCents += spaceNet
    if (spaceNet >= 0) {
      sharedAssetsCents += spaceNet
    } else {
      negativeSharedSpaceCount += 1
      sharedLiabilitiesCents += -spaceNet
    }
  }
  liabilitiesCents += sharedLiabilitiesCents

  const totalAssetsCents = bankCashCents + positiveInvestments + sharedAssetsCents
  const offAccountSettlementCents = offAccountSettlements(ledger)

  const totalNetWorthCents = totalAssetsCents - liabilitiesCents + offAccountSettlementCents

  const sharedAllocationCents = Math.max(0, sharedAssetsCents + offAccountSettlementCents)
  const grossTotal = bankCashCents + positiveInvestments + sharedAllocationCents + liabilitiesCents
  const allocation: NetWorthAllocation =
    grossTotal > 0
      ? {
          bankPct: (bankCashCents / grossTotal) * 100,
          investmentsPct: (positiveInvestments / grossTotal) * 100,
          sharedPct: (sharedAllocationCents / grossTotal) * 100,
          liabilitiesPct: (liabilitiesCents / grossTotal) * 100,
        }
      : { bankPct: 0, investmentsPct: 0, sharedPct: 0, liabilitiesPct: 0 }

  const hasPortfolio = investmentAccounts.length > 0
  const trend = deriveMonthlyNetWorthTrend(ledger, totalNetWorthCents, {
    hasPortfolio,
    precomputedMonthlyByAccount: precomputedMonthly,
    skipMovementScan,
    today,
  })

  return {
    bankCashCents,
    investmentsCents,
    sharedNetCents,
    sharedAssetsCents,
    sharedLiabilitiesCents,
    totalAssetsCents,
    liabilitiesCents,
    offAccountSettlementCents,
    totalNetWorthCents,
    bankAccountCount: ledger.accounts.length,
    assetAccountCount,
    assetAccountProviders: [...assetProviders],
    liabilityAccountCount,
    liabilityAccountProviders: [...liabilityProviders],
    overdraftAccountCount,
    negativeSharedSpaceCount,
    sharedSpaceCount: ledger.spaces.length,
    hasPortfolio,
    investmentAccounts,
    latestInvestmentAsOf,
    allocation,
    trend,
    unpricedCurrencies,
    unpricedAccounts,
    convertedAccountCount,
  }
}
