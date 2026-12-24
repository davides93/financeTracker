import { createEurConverter } from './eurConversion.ts'
import type { EurRates } from './eurConversion.ts'
import { isValidIsoDate } from './formatters.ts'
import type { ForecastSettings, Movement, SavingsGoal } from './ledgerVault.ts'

export const MIN_HORIZON_YEARS = 1
export const MAX_HORIZON_YEARS = 40
export const MIN_ANNUAL_RATE_PCT = -99
export const MAX_ANNUAL_RATE_PCT = 50
export const DEFAULT_FORECAST_SETTINGS: ForecastSettings = {
  capitalBase: 'net-worth',
  annualReturnPct: 5,
  horizonYears: 15,
  inflationPct: 2,
  showPurchasingPower: false,
}

const MS_PER_DAY = 86_400_000
const DAYS_PER_YEAR = 365.25

const IT_MONTHS_SHORT = [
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
]
const compactEurFormatter = new Intl.NumberFormat('it-IT', {
  style: 'currency',
  currency: 'EUR',
  maximumFractionDigits: 0,
})

export type ForecastInput = {
  startDate: string
  years: number
  initialEur: number
  monthlyContributionEur: number
  weeklyContributionEur?: number
  annualReturnRate: number
  inflationRate: number
}

export type ForecastPoint = {
  date: string
  totalEur: number
  newContributionsEur: number
  capitalWithoutReturnsEur: number
  growthEur: number
  purchasingPowerEur: number
}

export type ForecastProjection = {
  startDate: string
  endDate: string
  method: string
  final: ForecastPoint
  path: ForecastPoint[]
}

export type DerivedMonthlySavings = {
  suggestedMonthlyCents: number
  rawAverageMonthlyCents: number
  monthsCount: number
}

export type GoalEvaluation = {
  goal: SavingsGoal
  currentCents: number
  progressPct: number
  reached: boolean
  estimatedDate: string | null
  onTrack: boolean
}

function parseIsoUtc(iso: string): Date {
  const [year, month, day] = iso.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day))
}

function formatUtcIso(date: Date): string {
  const y = String(date.getUTCFullYear()).padStart(4, '0')
  const m = String(date.getUTCMonth() + 1).padStart(2, '0')
  const d = String(date.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/**
 * Mirrors `forecasting/scenarios.py:add_months`, clamping day-of-month to the target month's length.
 */
export function addMonthsIso(startIso: string, count: number): string {
  if (!isValidIsoDate(startIso)) throw new Error('Data iniziale non valida.')
  if (!Number.isInteger(count)) throw new Error('Numero di mesi non valido.')
  const [startYear, startMonth, startDay] = startIso.split('-').map(Number)
  const totalMonths = startYear * 12 + (startMonth - 1) + count
  const year = Math.floor(totalMonths / 12)
  const month0 = totalMonths - year * 12
  const lastDay = new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate()
  const day = Math.min(startDay, lastDay)
  return formatUtcIso(new Date(Date.UTC(year, month0, day)))
}

function daysBetweenIso(fromIso: string, toIso: string): number {
  return Math.round((parseIsoUtc(toIso).getTime() - parseIsoUtc(fromIso).getTime()) / MS_PER_DAY)
}

export function validateForecastInput(input: ForecastInput): void {
  if (!isValidIsoDate(input.startDate)) {
    throw new Error('La data di partenza della proiezione non è valida.')
  }
  if (
    !Number.isInteger(input.years) ||
    input.years < MIN_HORIZON_YEARS ||
    input.years > MAX_HORIZON_YEARS
  ) {
    throw new Error(
      `L’orizzonte deve essere un numero intero tra ${MIN_HORIZON_YEARS} e ${MAX_HORIZON_YEARS} anni.`,
    )
  }
  if (!Number.isFinite(input.initialEur)) {
    throw new Error('Il capitale iniziale deve essere un valore numerico finito.')
  }
  if (!Number.isFinite(input.monthlyContributionEur) || input.monthlyContributionEur < 0) {
    throw new Error('Il risparmio mensile deve essere un valore finito non negativo.')
  }
  const weekly = input.weeklyContributionEur ?? 0
  if (!Number.isFinite(weekly) || weekly < 0) {
    throw new Error('Il contributo settimanale deve essere un valore finito non negativo.')
  }
  if (!Number.isFinite(input.annualReturnRate) || input.annualReturnRate <= -1) {
    throw new Error('Il rendimento annuo deve essere finito e superiore a -100%.')
  }
  if (!Number.isFinite(input.inflationRate) || input.inflationRate <= -1) {
    throw new Error('L’inflazione annua deve essere finita e superiore a -100%.')
  }
}

/**
 * Deterministic client-side projection matching `forecasting/scenarios.py:L33-L87`:
 * ACT/365.25 compounding, contributions at end of day, and inflation-adjusted purchasing power.
 */
export function projectSavings(input: ForecastInput): ForecastProjection {
  validateForecastInput(input)

  const { startDate, years, initialEur, monthlyContributionEur, annualReturnRate, inflationRate } =
    input
  const weeklyContributionEur = input.weeklyContributionEur ?? 0
  const endDate = addMonthsIso(startDate, years * 12)

  const events = new Map<string, number>()
  if (monthlyContributionEur > 0) {
    for (let n = 1; n <= years * 12; n++) {
      const paymentDate = addMonthsIso(startDate, n)
      if (paymentDate > endDate) break
      events.set(paymentDate, (events.get(paymentDate) ?? 0) + monthlyContributionEur)
    }
  }
  if (weeklyContributionEur > 0) {
    const startMs = parseIsoUtc(startDate).getTime()
    const endMs = parseIsoUtc(endDate).getTime()
    for (let t = startMs + 7 * MS_PER_DAY; t <= endMs; t += 7 * MS_PER_DAY) {
      const paymentDate = formatUtcIso(new Date(t))
      events.set(paymentDate, (events.get(paymentDate) ?? 0) + weeklyContributionEur)
    }
  }

  const dateSet = new Set<string>()
  for (let i = 0; i <= years * 12; i++) {
    dateSet.add(addMonthsIso(startDate, i))
  }
  for (const eventDate of events.keys()) {
    dateSet.add(eventDate)
  }
  const dates = [...dateSet].sort()

  let balance = initialEur
  let contributed = 0
  let previous = startDate
  const path: ForecastPoint[] = []

  for (const current of dates) {
    const dt = daysBetweenIso(previous, current) / DAYS_PER_YEAR
    balance *= Math.pow(1 + annualReturnRate, dt)
    const payment = events.get(current) ?? 0
    balance += payment
    contributed += payment

    const elapsedYears = daysBetweenIso(startDate, current) / DAYS_PER_YEAR
    const capitalWithoutReturnsEur = initialEur + contributed
    const purchasingPowerEur = balance / Math.pow(1 + inflationRate, elapsedYears)
    if (!Number.isFinite(balance) || !Number.isFinite(purchasingPowerEur)) {
      throw new Error('Proiezione fuori intervallo numerico.')
    }

    path.push({
      date: current,
      totalEur: balance,
      newContributionsEur: contributed,
      capitalWithoutReturnsEur,
      growthEur: balance - capitalWithoutReturnsEur,
      purchasingPowerEur,
    })
    previous = current
  }

  return {
    startDate,
    endDate,
    method:
      'Constant effective annual net-cost rates; before personal taxes; ACT/365.25; contributions at end of day.',
    final: path[path.length - 1],
    path,
  }
}

/**
 * Derives a default monthly savings amount from recent `income` and `expense` movements,
 * strictly excluding `transfer` rows.
 */
export function deriveMonthlySavings(
  movements: Movement[],
  windowMonths = 6,
  rates?: EurRates,
): DerivedMonthlySavings {
  const toEur = rates ? createEurConverter(rates) : null
  const safeWindow = Math.max(1, Math.floor(windowMonths))
  const byMonth = new Map<string, number>()

  for (const movement of movements) {
    if (movement.kind !== 'income' && movement.kind !== 'expense') continue
    if (!isValidIsoDate(movement.date) || !Number.isFinite(movement.cents)) continue
    const monthKey = movement.date.slice(0, 7)
    const eurCents = toEur ? toEur(movement).eurCents : movement.cents
    if (eurCents === null) continue // No rate for this currency: the raw amount is not in EUR.
    // Shared expenses count for the personal share only, as in the monthly totals.
    const savedCents =
      movement.kind === 'expense' && movement.personalExpenseCents !== undefined
        ? -movement.personalExpenseCents
        : eurCents
    byMonth.set(monthKey, (byMonth.get(monthKey) ?? 0) + savedCents)
  }

  if (byMonth.size === 0) {
    return { suggestedMonthlyCents: 0, rawAverageMonthlyCents: 0, monthsCount: 0 }
  }

  const recentMonths = [...byMonth.keys()].sort().slice(-safeWindow)
  const netCents = recentMonths.reduce((sum, month) => sum + (byMonth.get(month) ?? 0), 0)
  const rawAverageMonthlyCents = Math.round(netCents / recentMonths.length)

  return {
    suggestedMonthlyCents: Math.max(0, rawAverageMonthlyCents),
    rawAverageMonthlyCents,
    monthsCount: recentMonths.length,
  }
}

/**
 * Evaluates a savings goal against current cash and the active projection curve
 * (extending up to MAX_HORIZON_YEARS if the goal is reached beyond the currently displayed horizon).
 */
export function evaluateGoal(
  goal: SavingsGoal,
  options: {
    currentCents: number
    projection: ForecastProjection
    annualReturnRate: number
    inflationRate: number
    monthlyContributionEur: number
    initialEur: number
  },
): GoalEvaluation {
  const {
    currentCents,
    projection,
    annualReturnRate,
    inflationRate,
    monthlyContributionEur,
    initialEur,
  } = options
  const targetCents = Math.max(0, goal.targetCents)
  const reached = currentCents >= targetCents
  const progressPct =
    targetCents === 0
      ? 100
      : Math.max(0, Math.min(100, Math.round((Math.max(0, currentCents) / targetCents) * 100)))

  if (reached) {
    return {
      goal,
      currentCents,
      progressPct: 100,
      reached: true,
      estimatedDate: projection.startDate,
      onTrack: true,
    }
  }

  const targetEur = targetCents / 100
  const hitInPath = projection.path.find((point) => point.totalEur >= targetEur)
  let estimatedDate: string | null = hitInPath ? hitInPath.date : null

  if (
    !estimatedDate &&
    projection.endDate < addMonthsIso(projection.startDate, MAX_HORIZON_YEARS * 12)
  ) {
    const extended = projectSavings({
      startDate: projection.startDate,
      years: MAX_HORIZON_YEARS,
      initialEur,
      monthlyContributionEur,
      annualReturnRate,
      inflationRate,
    })
    const hitExtended = extended.path.find((point) => point.totalEur >= targetEur)
    estimatedDate = hitExtended ? hitExtended.date : null
  }

  return {
    goal,
    currentCents,
    progressPct,
    reached: false,
    estimatedDate,
    onTrack: estimatedDate !== null && estimatedDate <= goal.targetDate,
  }
}

export function sanitizeForecastSettings(
  saved: ForecastSettings | undefined,
  fallback: ForecastSettings = DEFAULT_FORECAST_SETTINGS,
): ForecastSettings {
  if (!saved) return { ...fallback }
  const capitalBase =
    saved.capitalBase === 'cash' || saved.capitalBase === 'net-worth'
      ? saved.capitalBase
      : fallback.capitalBase
  const horizonYears = Number.isInteger(saved.horizonYears)
    ? Math.max(MIN_HORIZON_YEARS, Math.min(MAX_HORIZON_YEARS, saved.horizonYears))
    : fallback.horizonYears
  const annualReturnPct =
    Number.isFinite(saved.annualReturnPct) && saved.annualReturnPct > -100
      ? Math.max(MIN_ANNUAL_RATE_PCT, Math.min(MAX_ANNUAL_RATE_PCT, saved.annualReturnPct))
      : fallback.annualReturnPct
  const inflationPct =
    Number.isFinite(saved.inflationPct) && saved.inflationPct > -100
      ? Math.max(MIN_ANNUAL_RATE_PCT, Math.min(MAX_ANNUAL_RATE_PCT, saved.inflationPct))
      : fallback.inflationPct
  const monthlySavingsCents =
    saved.monthlySavingsCents !== undefined &&
    Number.isFinite(saved.monthlySavingsCents) &&
    saved.monthlySavingsCents >= 0
      ? Math.round(saved.monthlySavingsCents)
      : undefined
  const showPurchasingPower =
    typeof saved.showPurchasingPower === 'boolean'
      ? saved.showPurchasingPower
      : fallback.showPurchasingPower

  return {
    capitalBase,
    monthlySavingsCents,
    annualReturnPct,
    horizonYears,
    inflationPct,
    showPurchasingPower,
  }
}

export function formatCompactEur(amountEur: number): string {
  return compactEurFormatter.format(Math.round(amountEur))
}

export function formatMonthYearIt(iso: string): string {
  if (!isValidIsoDate(iso)) return iso
  const [year, month] = iso.split('-').map(Number)
  return `${IT_MONTHS_SHORT[month - 1]} ${year}`
}
