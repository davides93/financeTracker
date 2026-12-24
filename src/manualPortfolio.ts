import { isValidIsoDate } from './formatters.ts'
import type { Account, Report } from './portfolioReport.ts'
import {
  applyValuation,
  computeCostBasisMetrics,
  recalculateScenarios,
  roundCents,
} from './revolutPricing.ts'
import type { Valuation, ValuationAcknowledgments } from './revolutPricing.ts'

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
  if (
    input.pac_frequency !== 'none' &&
    input.pac_frequency !== 'monthly' &&
    input.pac_frequency !== 'weekly'
  ) {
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

// Manual accounts have their own identity, never derived from the name,
// so they cannot take the key of an imported account.
const MANUAL_ID_PREFIX = 'manual-'

export function newManualAccountId(): string {
  return MANUAL_ID_PREFIX + crypto.randomUUID().replaceAll('-', '')
}

export function computeHoldingMetrics(
  holding: Pick<ManualHolding, 'quantity' | 'average_cost_eur' | 'current_price_eur'>,
): HoldingMetrics {
  const market_value_eur = roundCents(holding.quantity * holding.current_price_eur)
  const cost_basis_eur = roundCents(holding.quantity * holding.average_cost_eur)
  const { unrealized_gain_eur, return_pct } = computeCostBasisMetrics(
    market_value_eur,
    cost_basis_eur,
  )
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

  const results = recalculateScenarios(accounts, startDate, existingReport?.results, {
    fillMissingRates: true,
  })

  return {
    ...(existingReport ? existingReport : { audit: { snapshot_cash_difference_eur: null } }),
    config: { accounts },
    results,
  }
}

// Manual accounts saved before the prefix used their name as key. Such a key may now
// hold an imported or valued account, which must not be read as the manual one.
export function ownsReportEntry(
  report: Report | undefined,
  manual: ManualPortfolioAccount,
): boolean {
  const entry = report?.config.accounts[manual.id]
  if (!entry || manual.id.startsWith(MANUAL_ID_PREFIX)) return true
  const projected = toReportAccount(manual)
  return (
    entry.label === projected.label &&
    entry.initial_eur === projected.initial_eur &&
    entry.as_of === projected.as_of
  )
}

// Moves to a new identity the old manual keys that belong, or are about to belong, to another account.
function separateManualAccounts(
  manualAccounts: ManualPortfolioAccount[],
  report: Report | undefined,
  incomingKeys: string[] = [],
): ManualPortfolioAccount[] {
  return manualAccounts.map((manual) => {
    if (manual.id.startsWith(MANUAL_ID_PREFIX)) return manual
    const taken = incomingKeys.includes(manual.id) || !ownsReportEntry(report, manual)
    return taken ? { ...manual, id: newManualAccountId() } : manual
  })
}

// Apply a manual create, edit or delete without touching accounts that are not manual.
export function updateManualAccounts(
  previous: ManualPortfolioAccount[],
  next: ManualPortfolioAccount[],
  report: Report | undefined,
): { manualAccounts: ManualPortfolioAccount[]; report: Report | undefined } {
  const separated = separateManualAccounts(previous, report)
  const renamed = new Map(previous.map((manual, i) => [manual.id, separated[i].id]))
  const manualAccounts = next.map((manual) => ({
    ...manual,
    id: renamed.get(manual.id) ?? manual.id,
  }))
  const ownedIds = previous
    .filter((manual) => renamed.get(manual.id) === manual.id)
    .map((manual) => manual.id)
  return { manualAccounts, report: syncManualPortfolioToReport(manualAccounts, ownedIds, report) }
}

// Imports leave out-of-report accounts in place, so a closed one can only go away on request.
export function removeImportedAccount(
  key: string,
  report: Report,
  manualAccounts: ManualPortfolioAccount[],
): { manualAccounts: ManualPortfolioAccount[]; report: Report | undefined } {
  const { directa_history, ...rest } = report
  const base: Report = {
    ...rest,
    config: {
      accounts: Object.fromEntries(
        Object.entries(report.config.accounts).filter(([id]) => id !== key),
      ),
    },
    ...(key === 'directa'
      ? { audit: { snapshot_cash_difference_eur: null } }
      : directa_history && { directa_history }),
  }
  // Separate the manual keys against the report that still holds the removed account.
  const separated = separateManualAccounts(manualAccounts, report)
  const ownedIds = manualAccounts
    .filter((manual, i) => separated[i].id === manual.id)
    .map((manual) => manual.id)
  return {
    manualAccounts: separated,
    report: syncManualPortfolioToReport(separated, ownedIds, base),
  }
}

// An imported report replaces the accounts it contains and leaves every other one in place.
export function mergeImportedReport(
  imported: Report,
  current: Report | undefined,
  manualAccounts: ManualPortfolioAccount[],
): { manualAccounts: ManualPortfolioAccount[]; report: Report } {
  const incoming = Object.keys(imported.config.accounts)
  const separated = separateManualAccounts(manualAccounts, current, incoming)
  const ownedIds = new Set(
    manualAccounts.filter((manual, i) => separated[i].id === manual.id).map((manual) => manual.id),
  )
  const kept = Object.fromEntries(
    Object.entries(current?.config.accounts ?? {}).filter(
      ([key]) => !incoming.includes(key) && !ownedIds.has(key),
    ),
  )
  if (!separated.length && !Object.keys(kept).length)
    return { manualAccounts: separated, report: imported }

  const results = Object.fromEntries(
    Object.entries(imported.results).map(([name, scenario]) => {
      const keptRates = Object.fromEntries(
        Object.entries(current?.results[name]?.rates ?? {}).filter(([key]) =>
          Object.hasOwn(kept, key),
        ),
      )
      return [name, { ...scenario, rates: { ...keptRates, ...scenario.rates } }]
    }),
  )
  const keepsDirecta = Object.hasOwn(kept, 'directa')
  const base: Report = {
    config: { accounts: { ...kept, ...imported.config.accounts } },
    results,
    audit: keepsDirecta && current ? current.audit : imported.audit,
    directa_history: keepsDirecta ? current?.directa_history : imported.directa_history,
  }
  // Recalculates the scenarios, because the total is no longer the one in the imported file.
  return { manualAccounts: separated, report: syncManualPortfolioToReport(separated, [], base)! }
}

// The valuation writes the "revolut" key: an old manual account using it moves aside first.
export function applyRevolutValuation(
  report: Report | undefined,
  manualAccounts: ManualPortfolioAccount[],
  value: Valuation,
  acknowledgments: ValuationAcknowledgments = {},
): {
  manualAccounts: ManualPortfolioAccount[]
  report: Report
  previousReport: Report | undefined
} {
  const holder = manualAccounts.find((manual) => manual.id === 'revolut')
  if (!holder)
    return {
      manualAccounts,
      report: applyValuation(report, value, acknowledgments),
      previousReport: report,
    }
  const separated = separateManualAccounts(manualAccounts, report, ['revolut'])
  let previousReport = report
  if (report && ownsReportEntry(report, holder)) {
    const { revolut: _manual, ...others } = report.config.accounts
    previousReport = Object.keys(others).length
      ? { ...report, config: { accounts: others } }
      : undefined
  }
  const valued = applyValuation(previousReport, value, acknowledgments)
  return {
    manualAccounts: separated,
    report: syncManualPortfolioToReport(separated, [], valued)!,
    previousReport,
  }
}
