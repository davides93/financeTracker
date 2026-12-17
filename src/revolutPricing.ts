import { isValidIsoDate } from './formatters.ts'
import type { RevolutSnapshot } from './RevolutInvestments'
import type { Report } from './portfolioReport'

export type Quote = { broker_ticker: string; isin: string; ticker: string; market: string; currency: string; price: number; source: string }
export type QuoteFile = { as_of: string; quotes: Quote[]; fx_rates?: Record<string, number> }
export type ValuationRow = Quote & { quantity: number; value_native: number; fx_rate: number | null; value_eur: number | null }
export type CashConversion = { currency: string; amount: number; fx_rate: number | null; value_eur: number | null }
export type MissingPosition = { broker_ticker: string; currency: string; quantity: string; isin?: string }
export type ValuationAcknowledgments = { stale_quotes?: boolean; snapshot_warnings?: boolean }
export type Valuation = {
  as_of: string
  total_eur: number
  rows: ValuationRow[]
  cash_eur: number
  cash_breakdown: CashConversion[]
  missing: string[]
  missing_positions: MissingPosition[]
  missing_fx: string[]
  fx_rates: Record<string, number>
  blockers: string[]
  stale_quotes: boolean
  snapshot_warnings: boolean
}

const day = 86400000
const ISO_CURRENCY_RE = /^[A-Z]{3}$/
const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/
const MIC_RE = /^[A-Z0-9]{4}$/

export function isValidCurrencyCode(currency: unknown): currency is string {
  return typeof currency === 'string' && ISO_CURRENCY_RE.test(currency)
}

export function parsePositiveNumber(raw: string): number {
  const normalized = raw.trim().replace(',', '.')
  if (!normalized || !/^\d+(\.\d+)?$/.test(normalized)) return NaN
  const value = Number(normalized)
  return Number.isFinite(value) && value > 0 ? value : NaN
}

export function validateHttpsSource(source: unknown): string | null {
  if (typeof source !== 'string' || !source.trim() || source.length > 500) {
    return 'Indica una fonte HTTPS verificabile per ogni prezzo.'
  }
  if (!/^https:\/\//.test(source)) {
    return 'Indica una fonte HTTPS verificabile per ogni prezzo.'
  }
  try {
    const url = new URL(source)
    if (url.protocol !== 'https:' || !url.hostname) {
      return 'Indica una fonte HTTPS verificabile per ogni prezzo.'
    }
    if (url.username || url.password) {
      return 'La fonte non deve contenere credenziali.'
    }
  } catch {
    return 'Indica una fonte HTTPS verificabile per ogni prezzo.'
  }
  return null
}

export function validateQuote(q: Quote): string | null {
  if (
    !q ||
    ['broker_ticker', 'isin', 'ticker', 'market', 'currency', 'source'].some(
      k => typeof q[k as keyof Quote] !== 'string' || !String(q[k as keyof Quote]).trim() || String(q[k as keyof Quote]).length > 500,
    ) ||
    !ISIN_RE.test(q.isin) ||
    !MIC_RE.test(q.market) ||
    !isValidCurrencyCode(q.currency) ||
    typeof q.price !== 'number' ||
    !Number.isFinite(q.price) ||
    q.price <= 0
  ) {
    return 'Quotazione non valida: servono ISIN, ticker, MIC, prezzo positivo e valuta ISO a 3 lettere.'
  }
  return validateHttpsSource(q.source)
}

export function validateFxRates(fxRates: unknown): Record<string, number> | undefined {
  if (fxRates === undefined) return undefined
  if (!fxRates || typeof fxRates !== 'object' || Array.isArray(fxRates)) {
    throw new Error('Mappa fx_rates non valida.')
  }
  const entries = Object.entries(fxRates as Record<string, unknown>)
  if (entries.length > 200) throw new Error('Troppi tassi di cambio in fx_rates.')
  const result: Record<string, number> = {}
  for (const [currency, rate] of entries) {
    if (!isValidCurrencyCode(currency)) {
      throw new Error(`Valuta fx_rates non valida: ${currency}.`)
    }
    if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
      throw new Error(`Tasso di cambio ${currency}/EUR non valido: deve essere positivo e finito.`)
    }
    if (currency === 'EUR' && rate !== 1) {
      throw new Error('Il tasso EUR/EUR deve essere uguale a 1.')
    }
    result[currency] = rate
  }
  return result
}

function resolveFxRate(fxRates: Record<string, number> | undefined, currency: string): number | null {
  if (currency === 'EUR') return 1
  if (!fxRates || !Object.hasOwn(fxRates, currency)) return null
  const rate = fxRates[currency]
  return typeof rate === 'number' && Number.isFinite(rate) && rate > 0 ? rate : null
}

export function parseQuotes(text: string, today = new Date().toISOString().slice(0, 10)): QuoteFile {
  if (text.length > 500000) throw new Error('File quotazioni troppo grande.')
  const file = JSON.parse(text) as QuoteFile
  if (!file || !isValidIsoDate(file.as_of) || file.as_of > today || !Array.isArray(file.quotes) || file.quotes.length > 500) throw new Error('Data o elenco quotazioni non valido.')
  const fx_rates = validateFxRates(file.fx_rates)
  const keys = new Set<string>()
  for (const q of file.quotes) {
    const quoteError = validateQuote(q)
    if (quoteError) throw new Error(quoteError)
    const key = `${q.broker_ticker}:${q.currency}`
    if (keys.has(key)) throw new Error('Associazione duplicata per ticker e valuta.')
    keys.add(key)
  }
  return fx_rates ? { as_of: file.as_of, quotes: file.quotes, fx_rates } : { as_of: file.as_of, quotes: file.quotes }
}

export function valueRevolut(snapshot: RevolutSnapshot, quotes: QuoteFile, today = new Date().toISOString().slice(0, 10)): Valuation {
  const blockers: string[] = []
  if (quotes.as_of < snapshot.last_transaction.slice(0, 10)) blockers.push('Le quotazioni precedono gli ultimi movimenti.')
  const stale_quotes = Date.parse(today) - Date.parse(quotes.as_of) > 7 * day
  const snapshot_warnings = snapshot.warnings.length > 0
  const missing: string[] = []
  const missing_positions: MissingPosition[] = []
  const missingFxSet = new Set<string>()
  const usedFxRates: Record<string, number> = {}
  const rows: ValuationRow[] = []
  const seen = new Set<string>()

  for (const p of snapshot.positions.filter(p => p.open)) {
    const quantity = Number(p.quantity)
    if (p.currency !== 'EUR') {
      const rate = resolveFxRate(quotes.fx_rates, p.currency)
      if (rate === null) missingFxSet.add(p.currency)
      else usedFxRates[p.currency] = rate
    }
    const q = quotes.quotes.find(q => q.broker_ticker === p.broker_ticker && q.currency === p.currency)
    if (!q || !Number.isFinite(quantity) || quantity <= 0) {
      missing.push(`${p.broker_ticker} (${p.currency})`)
      missing_positions.push({ broker_ticker: p.broker_ticker, currency: p.currency, quantity: p.quantity, ...(p.isin ? { isin: p.isin } : {}) })
      continue
    }
    const key = `${q.isin}:${q.market}`
    if (seen.has(key)) blockers.push('Più posizioni associate allo stesso ISIN e mercato: riconciliare.')
    seen.add(key)
    const value_native = quantity * q.price
    const fx_rate = resolveFxRate(quotes.fx_rates, q.currency)
    const value_eur = fx_rate !== null ? value_native * fx_rate : null
    rows.push({ ...q, quantity, value_native, fx_rate, value_eur })
  }

  let cash_eur = 0
  const cash_breakdown: CashConversion[] = []
  for (const [currency, amount] of Object.entries(snapshot.cash)) {
    const cash = Number(amount)
    if (!Number.isFinite(cash)) {
      blockers.push('Cassa non valida.')
    } else if (currency === 'EUR') {
      cash_eur += cash
      if (cash !== 0) cash_breakdown.push({ currency: 'EUR', amount: cash, fx_rate: 1, value_eur: cash })
    } else if (cash !== 0) {
      const rate = resolveFxRate(quotes.fx_rates, currency)
      if (rate === null) {
        missingFxSet.add(currency)
        cash_breakdown.push({ currency, amount: cash, fx_rate: null, value_eur: null })
      } else {
        usedFxRates[currency] = rate
        const converted = cash * rate
        cash_eur += converted
        cash_breakdown.push({ currency, amount: cash, fx_rate: rate, value_eur: converted })
      }
    }
  }

  const missing_fx = [...missingFxSet].sort()
  for (const currency of missing_fx) {
    blockers.push(`Cambio ${currency}/EUR non disponibile.`)
  }
  if (missing.length) blockers.push('Copertura incompleta delle posizioni.')
  const total_eur = Math.round((cash_eur + rows.reduce((sum, row) => sum + (row.value_eur ?? 0), 0)) * 100) / 100
  if (!Number.isFinite(total_eur) || total_eur < 0) blockers.push('Totale non valido.')
  return {
    as_of: quotes.as_of,
    total_eur,
    rows,
    cash_eur: Math.round(cash_eur * 100) / 100,
    cash_breakdown,
    missing,
    missing_positions,
    missing_fx,
    fx_rates: usedFxRates,
    blockers,
    stale_quotes,
    snapshot_warnings,
  }
}

function monthDate(start: Date, months: number) {
  const date = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + months, 1))
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate()
  date.setUTCDate(Math.min(start.getUTCDate(), last))
  return date.toISOString().slice(0, 10)
}
// Same convention as forecasting/scenarios.py: ACT/365.25, contributions at day end.
export function applyValuation(report: Report, value: Valuation, acknowledgments: ValuationAcknowledgments = {}): Report {
  if (value.blockers.length || !report.config.accounts.revolut) throw new Error('Valorizzazione incompleta o conto Revolut assente.')
  if (value.stale_quotes && !acknowledgments.stale_quotes) throw new Error('Conferma esplicitamente l’uso di quotazioni più vecchie di sette giorni.')
  if (value.snapshot_warnings && !acknowledgments.snapshot_warnings) throw new Error('Conferma esplicitamente di aver verificato le anomalie dello storico Revolut.')
  if (Object.values(report.config.accounts).some(a => a.as_of > value.as_of)) throw new Error('La data delle quotazioni precede un conto nel rapporto.')
  const accounts = { ...report.config.accounts, revolut: { ...report.config.accounts.revolut, initial_eur: value.total_eur, as_of: value.as_of } }
  const start = new Date(value.as_of)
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
  const results = Object.fromEntries(Object.entries(report.results).map(([name, scenario]) => {
    const balances = Object.fromEntries(Object.entries(accounts).map(([k, a]) => [k, a.initial_eur]))
    const initial = Object.values(balances).reduce((a, b) => a + b, 0)
    let contributed = 0, previous = +start
    for (const key of Object.keys(accounts)) if (!Number.isFinite(scenario.rates[key]) || scenario.rates[key] <= -1) throw new Error('Tasso mancante o non valido.')
    const path = [...checkpoints].sort().map(date => {
      const dt = (Date.parse(date) - previous) / day / 365.25
      for (const key of Object.keys(accounts)) {
        const payment = events[key][date] ?? 0
        balances[key] = balances[key] * (1 + scenario.rates[key]) ** dt + payment
        contributed += payment
      }
      previous = Date.parse(date)
      const total_eur = Object.values(balances).reduce((a, b) => a + b, 0)
      if (!Number.isFinite(total_eur)) throw new Error('Scenario fuori intervallo.')
      return { date, total_eur, capital_without_returns_eur: initial + contributed }
    })
    return [name, { rates: scenario.rates, path, final: path[path.length - 1] }]
  }))
  return { ...report, config: { accounts }, results }
}
