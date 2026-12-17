import { isValidIsoDate } from './formatters.ts'
import type { Account, Report } from './portfolioReport.ts'
import { computeCostBasisMetrics, recalculateScenarios, roundCents } from './revolutPricing.ts'

export type PacFrequency = 'none' | 'monthly' | 'weekly'

export type ManualHolding = {
  id: string
  symbol: string
  name: string
  quantity: number
  average_cost_eur: number
  current_price_eur: number
}

export type ManualPortfolioAccount = {
  id: string
  name: string
  as_of: string
  cash_eur: number
  pac_frequency: PacFrequency
  pac_amount_eur: number
  holdings: ManualHolding[]
}

export type HoldingMetrics = {
  market_value_eur: number
  cost_basis_eur: number
  unrealized_gain_eur: number
  return_pct?: number
}

export type ManualAccountSummary = {
  holdings_value_eur: number
  holdings_cost_eur: number
  initial_eur: number
  cost_basis_eur: number
  unrealized_gain_eur: number
  return_pct?: number
  monthly_eur?: number
  weekly_eur?: number
}

export type ManualAccountInput = {
  name: string
  as_of: string
  cash_eur: number
  pac_frequency: PacFrequency
  pac_amount_eur: number
}

export type ManualHoldingInput = {
  symbol: string
  name?: string
  quantity: number
  average_cost_eur: number
  current_price_eur: number
}

export function parseDecimalInput(raw: string): number {
  const trimmed = raw.trim().replace(',', '.')
  if (!trimmed) return NaN
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : NaN
}

export function validateManualAccountInput(input: ManualAccountInput): Record<string, string> {
  const errors: Record<string, string> = {}
  const trimmedName = input.name.trim()
  if (!trimmedName) {
    errors.name = 'Inserisci il nome del conto.'
  } else if (trimmedName.length > 60) {
    errors.name = 'Il nome del conto non può superare 60 caratteri.'
  }
  if (!isValidIsoDate(input.as_of)) {
    errors.as_of = 'Inserisci una data ISO valida (AAAA-MM-GG).'
  }
  if (!Number.isFinite(input.cash_eur) || input.cash_eur < 0) {
    errors.cash_eur = 'La liquidità deve essere un numero finito non negativo.'
  }
  if (input.pac_frequency !== 'none' && input.pac_frequency !== 'monthly' && input.pac_frequency !== 'weekly') {
    errors.pac_frequency = 'Seleziona una frequenza PAC valida.'
  }
  if (input.pac_frequency !== 'none') {
    if (!Number.isFinite(input.pac_amount_eur) || input.pac_amount_eur < 0) {
      errors.pac_amount_eur = 'L’importo del PAC deve essere un numero finito non negativo.'
    }
  }
  return errors
}

export function validateManualHoldingInput(input: ManualHoldingInput): Record<string, string> {
  const errors: Record<string, string> = {}
  const symbol = input.symbol.trim()
  if (!symbol) {
    errors.symbol = 'Inserisci il ticker o simbolo del titolo.'
  } else if (symbol.length > 24) {
    errors.symbol = 'Il simbolo non può superare 24 caratteri.'
  }
  const name = (input.name ?? '').trim()
  if (name.length > 80) {
    errors.name = 'Il nome del titolo non può superare 80 caratteri.'
  }
  if (!Number.isFinite(input.quantity) || input.quantity <= 0) {
    errors.quantity = 'La quantità deve essere un numero finito maggiore di zero.'
  }
  if (!Number.isFinite(input.average_cost_eur) || input.average_cost_eur < 0) {
    errors.average_cost_eur = 'Il prezzo medio di carico deve essere un numero finito non negativo.'
  }
  if (!Number.isFinite(input.current_price_eur) || input.current_price_eur < 0) {
    errors.current_price_eur = 'Il prezzo attuale deve essere un numero finito non negativo.'
  }
  return errors
}

export function slugifyAccountId(name: string, existingKeys: Iterable<string>): string {
  const used = new Set(existingKeys)
  const raw = name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  let base = /^[a-z]/.test(raw) ? raw.slice(0, 34) : `conto-${raw}`.replace(/-+$/, '').slice(0, 34)
  if (!/^[a-z][a-z0-9_-]{0,39}$/.test(base)) base = 'conto-manuale'
  if (!used.has(base)) return base
  for (let i = 2; i < 10_000; i++) {
    const candidate = `${base.slice(0, 34)}-${i}`
    if (!used.has(candidate)) return candidate
  }
  return `conto-${Date.now()}`
}

export function computeHoldingMetrics(holding: Pick<ManualHolding, 'quantity' | 'average_cost_eur' | 'current_price_eur'>): HoldingMetrics {
  const market_value_eur = roundCents(holding.quantity * holding.current_price_eur)
  const cost_basis_eur = roundCents(holding.quantity * holding.average_cost_eur)
  const { unrealized_gain_eur, return_pct } = computeCostBasisMetrics(market_value_eur, cost_basis_eur)
  return { market_value_eur, cost_basis_eur, unrealized_gain_eur, return_pct }
}

export function computeManualAccountSummary(account: ManualPortfolioAccount): ManualAccountSummary {
  let holdingsValue = 0
  let holdingsCost = 0
  for (const holding of account.holdings) {
    const metrics = computeHoldingMetrics(holding)
    holdingsValue += metrics.market_value_eur
    holdingsCost += metrics.cost_basis_eur
  }
  const holdings_value_eur = roundCents(holdingsValue)
  const holdings_cost_eur = roundCents(holdingsCost)
  const cash = roundCents(account.cash_eur)
  const initial_eur = roundCents(holdings_value_eur + cash)
  const cost_basis_eur = roundCents(holdings_cost_eur + cash)
  const { unrealized_gain_eur, return_pct } = computeCostBasisMetrics(initial_eur, cost_basis_eur)
  const pacAmount = account.pac_frequency === 'none' ? 0 : roundCents(account.pac_amount_eur)
  return {
    holdings_value_eur,
    holdings_cost_eur,
    initial_eur,
    cost_basis_eur,
    unrealized_gain_eur,
    return_pct,
    monthly_eur: account.pac_frequency === 'monthly' && pacAmount > 0 ? pacAmount : undefined,
    weekly_eur: account.pac_frequency === 'weekly' && pacAmount > 0 ? pacAmount : undefined,
  }
}

export function toReportAccount(account: ManualPortfolioAccount): Account {
  const summary = computeManualAccountSummary(account)
  return {
    initial_eur: summary.initial_eur,
    as_of: account.as_of,
    label: account.name,
    ...(summary.monthly_eur !== undefined ? { monthly_eur: summary.monthly_eur } : {}),
    ...(summary.weekly_eur !== undefined ? { weekly_eur: summary.weekly_eur } : {}),
    cost_basis_eur: summary.cost_basis_eur,
    unrealized_gain_eur: summary.unrealized_gain_eur,
    ...(summary.return_pct !== undefined ? { return_pct: summary.return_pct } : {}),
  }
}

export function syncManualPortfolioToReport(
  manualAccounts: ManualPortfolioAccount[],
  previousManualIds: Iterable<string>,
  existingReport?: Report,
): Report | undefined {
  const prevSet = new Set(previousManualIds)
  const accounts: Record<string, Account> = {}

  if (existingReport) {
    for (const [key, account] of Object.entries(existingReport.config.accounts)) {
      if (!prevSet.has(key)) {
        accounts[key] = account
      }
    }
  }

  for (const manual of manualAccounts) {
    const errors = validateManualAccountInput(manual)
    if (Object.keys(errors).length > 0) {
      throw new Error(Object.values(errors)[0])
    }
    for (const holding of manual.holdings) {
      const hErrors = validateManualHoldingInput(holding)
      if (Object.keys(hErrors).length > 0) {
        throw new Error(Object.values(hErrors)[0])
      }
    }
    accounts[manual.id] = toReportAccount(manual)
  }

  const allAccounts = Object.values(accounts)
  if (allAccounts.length === 0) return undefined

  const startDate = allAccounts.reduce(
    (latest, account) => (account.as_of > latest ? account.as_of : latest),
    allAccounts[0].as_of,
  )

  const results = recalculateScenarios(accounts, startDate, existingReport?.results, { fillMissingRates: true })

  return {
    ...(existingReport ? existingReport : { audit: { snapshot_cash_difference_eur: null } }),
    config: { accounts },
    results,
  }
}
