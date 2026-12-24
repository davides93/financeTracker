import { formatItalianDate } from './formatDate.ts'

export const DEFAULT_CURRENCY = 'EUR'

export type CurrencyOption = {
  code: string
  label: string
}

export const SUPPORTED_CURRENCIES: readonly CurrencyOption[] = [
  { code: 'EUR', label: 'EUR — Euro' },
  { code: 'USD', label: 'USD — Dollaro USA' },
  { code: 'GBP', label: 'GBP — Sterlina' },
  { code: 'CHF', label: 'CHF — Franco svizzero' },
  { code: 'CAD', label: 'CAD — Dollaro canadese' },
  { code: 'AUD', label: 'AUD — Dollaro australiano' },
  { code: 'JPY', label: 'JPY — Yen giapponese' },
  { code: 'SEK', label: 'SEK — Corona svedese' },
  { code: 'NOK', label: 'NOK — Corona norvegese' },
  { code: 'DKK', label: 'DKK — Corona danese' },
  { code: 'PLN', label: 'PLN — Złoty polacco' },
  { code: 'CZK', label: 'CZK — Corona ceca' },
  { code: 'NZD', label: 'NZD — Dollaro neozelandese' },
  { code: 'SGD', label: 'SGD — Dollaro di Singapore' },
  { code: 'HKD', label: 'HKD — Dollaro di Hong Kong' },
  { code: 'CNY', label: 'CNY — Yuan cinese' },
]

export function normalizeCurrency(code?: string): string {
  const cleaned = code?.trim().toUpperCase() ?? ''
  return /^[A-Z]{3}$/.test(cleaned) ? cleaned : DEFAULT_CURRENCY
}

export function accountCurrency(account?: { currency?: string }): string {
  return normalizeCurrency(account?.currency)
}

const currencyFormatters = new Map<string, Intl.NumberFormat>()
const eurFormatter = new Intl.NumberFormat('it-IT', {
  style: 'currency',
  currency: DEFAULT_CURRENCY,
})
currencyFormatters.set(DEFAULT_CURRENCY, eurFormatter)

const fxRateFormatter = new Intl.NumberFormat('it-IT', {
  minimumFractionDigits: 4,
  // The rate field is filled with this text: rounding here would change the rate on the next save.
  maximumFractionDigits: 10,
  useGrouping: false,
})

function getCurrencyFormatter(currency: string): Intl.NumberFormat | null {
  const code = normalizeCurrency(currency)
  const cached = currencyFormatters.get(code)
  if (cached) return cached
  try {
    const formatter = new Intl.NumberFormat('it-IT', { style: 'currency', currency: code })
    currencyFormatters.set(code, formatter)
    return formatter
  } catch {
    return null
  }
}

export function formatEur(amount: number): string {
  return eurFormatter.format(amount)
}

export function formatCurrency(amount: number, currency: string): string {
  // An unknown code must stay visible: normalizing it would print the amount as euros.
  const formatter =
    normalizeCurrency(currency) === currency.trim().toUpperCase()
      ? getCurrencyFormatter(currency)
      : null
  return formatter ? formatter.format(amount) : `${amount.toFixed(2)} ${currency}`
}

export function formatCurrencyCents(cents: number, currency: string = DEFAULT_CURRENCY): string {
  const code = normalizeCurrency(currency)
  const formatter = getCurrencyFormatter(code)
  if (formatter) return formatter.format(cents / 100)
  return `${(cents / 100).toFixed(2)} ${code}`
}

export function formatCents(cents: number, currency: string = DEFAULT_CURRENCY): string {
  return formatCurrencyCents(cents, currency)
}

export function formatFxRate(rate: number): string {
  return fxRateFormatter.format(rate)
}

export function parseFxRate(value: string): number {
  const normalized = value.trim().replace(',', '.')
  if (!/^\d{1,6}(\.\d{1,6})?$/.test(normalized)) return NaN
  const parsed = Number(normalized)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : NaN
}

export function parseEurCents(value: string): number {
  const normalized = value.replace(',', '.')
  return /^-?\d{1,9}(\.\d{1,2})?$/.test(normalized) ? Math.round(Number(normalized) * 100) : NaN
}

export function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(value)
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === value
}

export function formatIsoDateIt(iso: string): string {
  return formatItalianDate(iso)
}

export function formatPac(plan: { monthly_eur?: number; weekly_eur?: number }): string {
  const parts: string[] = []
  if (
    typeof plan.monthly_eur === 'number' &&
    Number.isFinite(plan.monthly_eur) &&
    plan.monthly_eur > 0
  ) {
    parts.push(`${formatEur(plan.monthly_eur)} al mese`)
  }
  if (
    typeof plan.weekly_eur === 'number' &&
    Number.isFinite(plan.weekly_eur) &&
    plan.weekly_eur > 0
  ) {
    parts.push(`${formatEur(plan.weekly_eur)} alla settimana`)
  }
  return parts.length > 0 ? `PAC: ${parts.join(' + ')}` : 'Nessun piano di accumulo attivo'
}
