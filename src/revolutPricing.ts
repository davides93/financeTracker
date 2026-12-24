import { isValidIsoDate } from './formatters.ts'
import type { RevolutSnapshot } from './RevolutInvestments'
import type { Account, Report, Scenario } from './portfolioReport'

export type Quote = {
  broker_ticker: string
  isin: string
  ticker: string
  market: string
  currency: string
  price: number
  source: string
  cost_basis_eur?: number
}
export type QuoteFile = { as_of: string; quotes: Quote[] }
export type ValuationRow = Quote & {
  quantity: number
  value_eur: number
  cost_basis_eur?: number
  unrealized_gain_eur?: number
  return_pct?: number
}
export type Valuation = {
  as_of: string
  total_eur: number
  rows: ValuationRow[]
  cash_eur: number
  missing: string[]
  blockers: string[]
  cost_basis_eur?: number
  unrealized_gain_eur?: number
  return_pct?: number
}
export type SnapshotSummary = { first_transaction: string; last_transaction: string; transaction_count: number }
export type SavedValuation = {
  value: Valuation
  previousInitialEur: number
  snapshotSummary?: SnapshotSummary
  confirmedAt: string
  previousReport?: Report
  snapshot?: RevolutSnapshot
}
function extractSnapshotSummary(source: unknown): SnapshotSummary | undefined {
  if (!source || typeof source !== 'object') return undefined
  const s = source as Record<string, unknown>
  if (
    typeof s.first_transaction === 'string' &&
    typeof s.last_transaction === 'string' &&
    typeof s.transaction_count === 'number' &&
    Number.isFinite(s.transaction_count)
  ) {
    return {
      first_transaction: s.first_transaction,
      last_transaction: s.last_transaction,
      transaction_count: s.transaction_count,
    }
  }
  return undefined
}
export function getPreviousInitialEur(saved: { previousInitialEur?: number; previousReport?: Report }): number {
  if (typeof saved.previousInitialEur === 'number' && Number.isFinite(saved.previousInitialEur)) {
    return saved.previousInitialEur
  }
  const legacy = saved.previousReport?.config?.accounts?.revolut?.initial_eur
  return typeof legacy === 'number' && Number.isFinite(legacy) ? legacy : 0
}
export function createSavedValuation(
  value: Valuation,
  previousReport: Report | undefined,
  snapshot: RevolutSnapshot,
  confirmedAt = new Date().toISOString(),
): SavedValuation {
  const rawPrevious = previousReport?.config?.accounts?.revolut?.initial_eur
  const previousInitialEur = typeof rawPrevious === 'number' && Number.isFinite(rawPrevious) ? rawPrevious : 0
  return {
    value,
    previousInitialEur,
    snapshotSummary: {
      first_transaction: snapshot.first_transaction,
      last_transaction: snapshot.last_transaction,
      transaction_count: snapshot.transaction_count,
    },
    confirmedAt,
  }
}
export function normalizeSavedValuation(saved: SavedValuation): SavedValuation {
  const previousInitialEur = getPreviousInitialEur(saved)
  const snapshotSummary = extractSnapshotSummary(saved.snapshotSummary) ?? extractSnapshotSummary(saved.snapshot)
  const normalized: SavedValuation = {
    value: saved.value,
    previousInitialEur,
    confirmedAt: saved.confirmedAt,
  }
  if (snapshotSummary) normalized.snapshotSummary = snapshotSummary
  return normalized
}

export const DEFAULT_SCENARIO_RATES: Record<string, number> = {
  avverso: -0.02,
  invariato: 0,
  esempio: 0.05,
  favorevole: 0.08,
}

export function roundCents(value: number): number {
  return Math.round(value * 100) / 100
}

export function computeCostBasisMetrics(marketValueEur: number, costBasisEur: number): {
  unrealized_gain_eur: number
  return_pct?: number
} {
  if (!Number.isFinite(marketValueEur) || !Number.isFinite(costBasisEur) || costBasisEur < 0) {
    throw new Error('Valore di mercato o costo di carico non valido.')
  }
  const unrealized_gain_eur = roundCents(marketValueEur - costBasisEur)
  const return_pct = costBasisEur > 0 ? unrealized_gain_eur / costBasisEur : undefined
  return { unrealized_gain_eur, ...(return_pct !== undefined ? { return_pct } : {}) }
}
const day = 86400000
function isNonEmptyBoundedString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 500
}

export function parseQuotes(text: string, today = new Date().toISOString().slice(0, 10)): QuoteFile {
  if (text.length > 500000) throw new Error('File quotazioni troppo grande (massimo 500 KB).')
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('File quotazioni non valido: sintassi JSON non corretta.')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Struttura del file quotazioni non valida.')
  }
  const file = parsed as QuoteFile
  if (!isValidIsoDate(file.as_of)) {
    throw new Error('Data delle quotazioni (as_of) non valida (atteso formato AAAA-MM-GG).')
  }
  if (file.as_of > today) {
    throw new Error('La data delle quotazioni non può essere nel futuro.')
  }
  if (!Array.isArray(file.quotes)) {
    throw new Error('Elenco quotazioni mancante o non valido.')
  }
  if (file.quotes.length > 500) {
    throw new Error('Elenco quotazioni troppo lungo (massimo 500 righe).')
  }
  const keys = new Set<string>()
  for (let index = 0; index < file.quotes.length; index++) {
    const raw = file.quotes[index] as unknown
    const position = index + 1
    const rawTicker = raw && typeof raw === 'object' && !Array.isArray(raw) && typeof (raw as Record<string, unknown>).broker_ticker === 'string'
      ? ((raw as Record<string, unknown>).broker_ticker as string).trim()
      : ''
    const label = rawTicker.length > 0 && rawTicker.length <= 100
      ? `Quotazione #${position} (${rawTicker})`
      : `Quotazione #${position}`
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error(`${label}: formato non valido.`)
    }
    const q = raw as Quote
    if (!isNonEmptyBoundedString(q.broker_ticker)) {
      throw new Error(`${label}: ticker broker (broker_ticker) mancante o non valido.`)
    }
    if (!isNonEmptyBoundedString(q.isin) || !/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(q.isin)) {
      throw new Error(`${label}: codice ISIN non valido (attesi 12 caratteri, es. IE00BK5BQT80).`)
    }
    if (!isNonEmptyBoundedString(q.ticker)) {
      throw new Error(`${label}: ticker mancante o non valido.`)
    }
    if (!isNonEmptyBoundedString(q.market) || !/^[A-Z0-9]{4}$/.test(q.market)) {
      throw new Error(`${label}: codice di borsa non valido (atteso codice a 4 caratteri, es. XMIL).`)
    }
    if (!isNonEmptyBoundedString(q.currency) || q.currency !== 'EUR') {
      throw new Error(`${label}: valuta non valida (sono supportate solo quotazioni in EUR).`)
    }
    if (typeof q.price !== 'number' || !Number.isFinite(q.price) || q.price <= 0) {
      throw new Error(`${label}: prezzo non valido (atteso un numero positivo).`)
    }
    if (q.cost_basis_eur !== undefined && (typeof q.cost_basis_eur !== 'number' || !Number.isFinite(q.cost_basis_eur) || q.cost_basis_eur < 0)) {
      throw new Error(`${label}: costo di carico non valido (atteso un numero non negativo).`)
    }
    if (!isNonEmptyBoundedString(q.source) || !/^https:\/\//.test(q.source)) {
      throw new Error(`${label}: fonte non valida (indica un indirizzo HTTPS verificabile).`)
    }
    let url: URL
    try {
      url = new URL(q.source)
    } catch {
      throw new Error(`${label}: fonte non valida (indica un indirizzo HTTPS verificabile).`)
    }
    if (url.username || url.password) {
      throw new Error(`${label}: la fonte HTTPS non deve contenere credenziali.`)
    }
    const key = `${q.broker_ticker}:${q.currency}`
    if (keys.has(key)) {
      throw new Error(`${label}: quotazione duplicata per ticker ${q.broker_ticker} e valuta ${q.currency}.`)
    }
    keys.add(key)
  }
  return file
}
export function valueRevolut(snapshot: RevolutSnapshot, quotes: QuoteFile, today = new Date().toISOString().slice(0, 10)): Valuation {
  const blockers: string[] = []
  if (quotes.as_of < snapshot.last_transaction.slice(0, 10)) blockers.push('Le quotazioni precedono gli ultimi movimenti.')
  if (Date.parse(today) - Date.parse(quotes.as_of) > 7 * day) blockers.push('Quotazioni più vecchie di sette giorni: aggiornare il file.')
  if (snapshot.warnings.length) blockers.push('Eventi societari (come frazionamenti o dividendi) o variazioni anomale da riconciliare nello storico.')
  const missing: string[] = []
  const rows: ValuationRow[] = []
  const seen = new Set<string>()
  for (const p of snapshot.positions.filter(p => p.open)) {
    const q = quotes.quotes.find(q => q.broker_ticker === p.broker_ticker && q.currency === p.currency)
    const quantity = Number(p.quantity)
    if (!q || !Number.isFinite(quantity) || quantity <= 0) { missing.push(`${p.broker_ticker} (${p.currency})`); continue }
    const key = `${q.isin}:${q.market}`
    if (seen.has(key)) blockers.push('Più posizioni associate allo stesso ISIN e mercato: riconciliare.')
    seen.add(key)
    const value_eur = quantity * q.price
    const rawCostBasis = q.cost_basis_eur ?? p.cost_basis_eur
    if (rawCostBasis !== undefined && (!Number.isFinite(rawCostBasis) || rawCostBasis < 0)) {
      blockers.push(`Costo di carico non valido per ${p.broker_ticker}.`)
      rows.push({ ...q, quantity, value_eur })
    } else if (rawCostBasis !== undefined) {
      const cost_basis_eur = roundCents(rawCostBasis)
      const metrics = computeCostBasisMetrics(value_eur, cost_basis_eur)
      rows.push({ ...q, quantity, value_eur, cost_basis_eur, ...metrics })
    } else {
      rows.push({ ...q, quantity, value_eur })
    }
  }
  let cash_eur = 0
  for (const [currency, amount] of Object.entries(snapshot.cash)) {
    const cash = Number(amount)
    if (!Number.isFinite(cash)) blockers.push('Cassa non valida.')
    else if (currency !== 'EUR' && cash !== 0) blockers.push(`Cambio ${currency}/EUR non disponibile.`)
    else if (currency === 'EUR') cash_eur += cash
  }
  if (missing.length) blockers.push('Copertura incompleta delle posizioni.')
  const total_eur = roundCents(cash_eur + rows.reduce((sum, row) => sum + row.value_eur, 0))
  if (!Number.isFinite(total_eur) || total_eur < 0) blockers.push('Totale non valido.')

  const hasCompleteCostBasis = rows.length > 0
    ? rows.every(row => row.cost_basis_eur !== undefined)
    : cash_eur >= 0 && missing.length === 0
  let costMetrics: { cost_basis_eur?: number; unrealized_gain_eur?: number; return_pct?: number } = {}
  if (hasCompleteCostBasis && Number.isFinite(total_eur) && total_eur >= 0 && cash_eur >= 0) {
    const cost_basis_eur = roundCents(cash_eur + rows.reduce((sum, row) => sum + (row.cost_basis_eur ?? 0), 0))
    const metrics = computeCostBasisMetrics(total_eur, cost_basis_eur)
    costMetrics = { cost_basis_eur, ...metrics }
  }

  return { as_of: quotes.as_of, total_eur, rows, cash_eur, missing, blockers, ...costMetrics }
}
function monthDate(start: Date, months: number) {
  const date = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + months, 1))
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate()
  date.setUTCDate(Math.min(start.getUTCDate(), last))
  return date.toISOString().slice(0, 10)
}
// Same convention as forecasting/scenarios.py: ACT/365.25, contributions at day end.
export function recalculateScenarios(
  accounts: Record<string, Account>,
  startDate: string,
  existingResults?: Record<string, Scenario>,
  options?: { fillMissingRates?: boolean },
): Record<string, Scenario> {
  if (!isValidIsoDate(startDate)) throw new Error('Data di partenza degli scenari non valida.')
  const accountKeys = Object.keys(accounts)
  if (!accountKeys.length) throw new Error('Nessun conto disponibile per calcolare gli scenari.')
  const start = new Date(startDate)
  const end = monthDate(start, 60)
  const checkpoints = new Set(Array.from({ length: 61 }, (_, i) => monthDate(start, i)))
  const events: Record<string, Record<string, number>> = {}
  for (const [key, account] of Object.entries(accounts)) {
    if ([account.initial_eur, account.monthly_eur ?? 0, account.weekly_eur ?? 0].some(n => !Number.isFinite(n) || n < 0)) throw new Error('Saldo o PAC non valido.')
    events[key] = {}
    for (let i = 1; i <= 60; i++) events[key][monthDate(start, i)] = account.monthly_eur ?? 0
    for (let t = +start + 7 * day; t <= Date.parse(end); t += 7 * day) {
      const date = new Date(t).toISOString().slice(0, 10)
      events[key][date] = (events[key][date] ?? 0) + (account.weekly_eur ?? 0)
    }
    for (const [date, amount] of Object.entries(events[key])) if (amount) checkpoints.add(date)
  }

  const scenarioRateMap: Record<string, Record<string, number>> = existingResults && Object.keys(existingResults).length > 0
    ? Object.fromEntries(Object.entries(existingResults).map(([name, scenario]) => {
        const rates: Record<string, number> = {}
        const fallbackRate = DEFAULT_SCENARIO_RATES[name] ?? 0
        for (const key of accountKeys) {
          if (Object.hasOwn(scenario.rates, key)) {
            rates[key] = scenario.rates[key]
          } else if (options?.fillMissingRates) {
            rates[key] = fallbackRate
          }
        }
        return [name, rates]
      }))
    : Object.fromEntries(Object.entries(DEFAULT_SCENARIO_RATES).map(([name, rate]) => [
        name,
        Object.fromEntries(accountKeys.map(key => [key, rate])),
      ]))

  return Object.fromEntries(Object.entries(scenarioRateMap).map(([name, rates]) => {
    const balances = Object.fromEntries(Object.entries(accounts).map(([k, a]) => [k, a.initial_eur]))
    const initial = Object.values(balances).reduce((a, b) => a + b, 0)
    let contributed = 0, previous = +start
    for (const key of accountKeys) if (!Number.isFinite(rates[key]) || rates[key] <= -1) throw new Error('Tasso mancante o non valido.')
    const path = [...checkpoints].sort().map(date => {
      const dt = (Date.parse(date) - previous) / day / 365.25
      for (const key of accountKeys) {
        const payment = events[key][date] ?? 0
        balances[key] = balances[key] * (1 + rates[key]) ** dt + payment
        contributed += payment
      }
      previous = Date.parse(date)
      const total_eur = Object.values(balances).reduce((a, b) => a + b, 0)
      if (!Number.isFinite(total_eur)) throw new Error('Scenario fuori intervallo.')
      return { date, total_eur, capital_without_returns_eur: initial + contributed }
    })
    return [name, { rates, path, final: path[path.length - 1] }]
  }))
}

export function applyValuation(report: Report | undefined, value: Valuation): Report {
  if (value.blockers.length) throw new Error('Valorizzazione incompleta o bloccata.')
  const costFields = value.cost_basis_eur !== undefined
    ? {
        cost_basis_eur: value.cost_basis_eur,
        unrealized_gain_eur: value.unrealized_gain_eur,
        ...(value.return_pct !== undefined ? { return_pct: value.return_pct } : {}),
      }
    : {}
  if (!report) {
    const accounts: Record<string, Account> = {
      revolut: {
        initial_eur: value.total_eur,
        as_of: value.as_of,
        ...costFields,
      },
    }
    const results = recalculateScenarios(accounts, value.as_of)
    return {
      config: { accounts },
      results,
      audit: { snapshot_cash_difference_eur: null },
    }
  }
  if (Object.values(report.config.accounts).some(a => a.as_of > value.as_of)) throw new Error('La data delle quotazioni precede un conto nel rapporto.')
  const hadRevolut = Object.hasOwn(report.config.accounts, 'revolut')
  const existingRevolut = report.config.accounts.revolut
  const nextRevolut: Account = {
    ...(existingRevolut ?? {}),
    initial_eur: value.total_eur,
    as_of: value.as_of,
    ...costFields,
  }
  if (value.cost_basis_eur === undefined) {
    delete nextRevolut.cost_basis_eur
    delete nextRevolut.unrealized_gain_eur
    delete nextRevolut.return_pct
  }
  const accounts: Record<string, Account> = {
    ...report.config.accounts,
    revolut: nextRevolut,
  }
  const results = recalculateScenarios(accounts, value.as_of, report.results, { fillMissingRates: !hadRevolut })
  return { ...report, config: { accounts }, results }
}
