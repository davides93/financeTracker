import { formatItalianDate } from './formatDate.ts'

const eurFormatter = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' })

export function formatEur(amount: number): string {
  return eurFormatter.format(amount)
}

const currencyFormatters = new Map<string, Intl.NumberFormat>([['EUR', eurFormatter]])

export function formatCurrency(amount: number, currency: string): string {
  if (currency === 'EUR') return eurFormatter.format(amount)
  let formatter = currencyFormatters.get(currency)
  if (!formatter) {
    try {
      formatter = new Intl.NumberFormat('it-IT', { style: 'currency', currency })
      currencyFormatters.set(currency, formatter)
    } catch {
      return `${amount.toFixed(2)} ${currency}`
    }
  }
  return formatter.format(amount)
}

export function formatCents(cents: number): string {
  return eurFormatter.format(cents / 100)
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
  if (typeof plan.monthly_eur === 'number' && Number.isFinite(plan.monthly_eur) && plan.monthly_eur > 0) {
    parts.push(`${formatEur(plan.monthly_eur)} al mese`)
  }
  if (typeof plan.weekly_eur === 'number' && Number.isFinite(plan.weekly_eur) && plan.weekly_eur > 0) {
    parts.push(`${formatEur(plan.weekly_eur)} alla settimana`)
  }
  return parts.length > 0 ? `PAC: ${parts.join(' + ')}` : 'Nessun piano di accumulo attivo'
}
