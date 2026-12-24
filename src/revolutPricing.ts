import { isValidIsoDate } from './formatters.ts'
import type { RevolutSnapshot } from './RevolutInvestments'
import type { Report } from './portfolioReport'

export type Quote = { broker_ticker: string; isin: string; ticker: string; market: string; currency: string; price: number; source: string }
export type QuoteFile = { as_of: string; quotes: Quote[] }
export type Valuation = { as_of: string; total_eur: number; rows: (Quote & { quantity: number; value_eur: number })[]; cash_eur: number; missing: string[]; blockers: string[] }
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
  previousReport: Report,
  snapshot: RevolutSnapshot,
  confirmedAt = new Date().toISOString(),
): SavedValuation {
  const rawPrevious = previousReport.config?.accounts?.revolut?.initial_eur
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
const day = 86400000
export function buildQuoteTemplate(snapshot: RevolutSnapshot, today = new Date().toISOString().slice(0, 10)): QuoteFile {
  return {
    as_of: today,
    quotes: snapshot.positions
      .filter(p => p.open)
      .map(p => ({
        broker_ticker: p.broker_ticker,
        isin: 'SOSTITUISCI_ISIN_12_CARATTERI',
        ticker: 'SOSTITUISCI_TICKER_MERCATO',
        market: 'SOSTITUISCI_MIC_4_CARATTERI',
        currency: p.currency,
        price: 0,
        source: 'https://esempio.invalid/sostituisci-con-fonte-https',
      })),
  }
}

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
  const rows: Valuation['rows'] = []
  const seen = new Set<string>()
  for (const p of snapshot.positions.filter(p => p.open)) {
    const q = quotes.quotes.find(q => q.broker_ticker === p.broker_ticker && q.currency === p.currency)
    const quantity = Number(p.quantity)
    if (!q || !Number.isFinite(quantity) || quantity <= 0) { missing.push(`${p.broker_ticker} (${p.currency})`); continue }
    const key = `${q.isin}:${q.market}`
    if (seen.has(key)) blockers.push('Più posizioni associate allo stesso ISIN e mercato: riconciliare.')
    seen.add(key)
    rows.push({ ...q, quantity, value_eur: quantity * q.price })
  }
  let cash_eur = 0
  for (const [currency, amount] of Object.entries(snapshot.cash)) {
    const cash = Number(amount)
    if (!Number.isFinite(cash)) blockers.push('Cassa non valida.')
    else if (currency !== 'EUR' && cash !== 0) blockers.push(`Cambio ${currency}/EUR non disponibile.`)
    else if (currency === 'EUR') cash_eur += cash
  }
  if (missing.length) blockers.push('Copertura incompleta delle posizioni.')
  const total_eur = Math.round((cash_eur + rows.reduce((sum, row) => sum + row.value_eur, 0)) * 100) / 100
  if (!Number.isFinite(total_eur) || total_eur < 0) blockers.push('Totale non valido.')
  return { as_of: quotes.as_of, total_eur, rows, cash_eur, missing, blockers }
}
function monthDate(start: Date, months: number) {
  const date = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + months, 1))
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate()
  date.setUTCDate(Math.min(start.getUTCDate(), last))
  return date.toISOString().slice(0, 10)
}
// Same convention as forecasting/scenarios.py: ACT/365.25, contributions at day end.
export function applyValuation(report: Report, value: Valuation): Report {
  if (value.blockers.length || !report.config.accounts.revolut) throw new Error('Valorizzazione incompleta o conto Revolut assente.')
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
