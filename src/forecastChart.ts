export type ForecastPoint = {
  date: string
  total_eur: number
  capital_without_returns_eur: number
}

export type YAxisTick = {
  value: number
  label: string
  y: number
}

export type XAxisTick = {
  date: string
  label: string
  x: number
}

export type ForecastChartGeometry = {
  width: number
  height: number
  plotLeft: number
  plotRight: number
  plotTop: number
  plotBottom: number
  yTicks: YAxisTick[]
  xTicks: XAxisTick[]
  totalPoints: string
  capitalPoints: string
  totalEnd: { x: number; y: number } | null
  capitalEnd: { x: number; y: number } | null
}

const CHART_WIDTH = 800
const CHART_HEIGHT = 280
const PLOT_TOP = 20
const PLOT_BOTTOM = 240
const PLOT_RIGHT = 776

const eurTickFormatter = new Intl.NumberFormat('it-IT', {
  style: 'currency',
  currency: 'EUR',
  maximumFractionDigits: 0,
})

const eurDecimalTickFormatter = new Intl.NumberFormat('it-IT', {
  style: 'currency',
  currency: 'EUR',
  maximumFractionDigits: 2,
})

function formatEurTick(value: number, step: number): string {
  const normalized = Object.is(value, -0) ? 0 : value
  return step < 1 ? eurDecimalTickFormatter.format(normalized) : eurTickFormatter.format(normalized)
}

export function computeNiceYAxis(
  maxValue: number,
  targetSteps = 4,
): {
  max: number
  step: number
  values: number[]
  labels: string[]
} {
  const safeMax = Number.isFinite(maxValue) && maxValue > 0 ? maxValue : 1000
  const roughStep = safeMax / Math.max(1, targetSteps)
  const magnitude = Math.pow(10, Math.floor(Math.log10(roughStep)))
  const fraction = roughStep / magnitude

  let niceFraction: number
  if (fraction <= 1) niceFraction = 1
  else if (fraction <= 2) niceFraction = 2
  else if (fraction <= 2.5) niceFraction = 2.5
  else if (fraction <= 5) niceFraction = 5
  else niceFraction = 10

  const step = niceFraction * magnitude
  const max = Math.ceil(safeMax / step) * step
  const count = Math.round(max / step)
  const values: number[] = []
  for (let i = 0; i <= count; i++) {
    const val = Math.round(i * step * 100) / 100
    values.push(val)
  }
  const labels = values.map((v) => formatEurTick(v, step))
  return { max, step, values, labels }
}

function formatXAxisDate(iso: string, includeMonth: boolean): string {
  const [year = iso, month = ''] = iso.split('-')
  return includeMonth && month ? `${month}/${year}` : year
}

export function computeXAxisTicks(
  path: readonly ForecastPoint[],
  plotLeft: number,
  plotRight: number,
  maxTicks = 6,
): XAxisTick[] {
  if (path.length === 0) return []
  if (path.length === 1) {
    return [
      {
        date: path[0].date,
        label: formatXAxisDate(path[0].date, false),
        x: plotLeft,
      },
    ]
  }

  const tickCount = Math.min(maxTicks, path.length)
  const indices: number[] = []
  for (let i = 0; i < tickCount; i++) {
    const index = Math.round((i * (path.length - 1)) / (tickCount - 1))
    if (indices[indices.length - 1] !== index) {
      indices.push(index)
    }
  }

  const years = indices.map((i) => path[i].date.slice(0, 4))
  const hasDuplicateYears = new Set(years).size < years.length
  const span = plotRight - plotLeft

  return indices.map((index) => ({
    date: path[index].date,
    label: formatXAxisDate(path[index].date, hasDuplicateYears),
    x: Math.round((plotLeft + (index / (path.length - 1)) * span) * 10) / 10,
  }))
}

export function buildForecastChartGeometry(path: readonly ForecastPoint[]): ForecastChartGeometry {
  const rawMax = path.reduce(
    (highest, point) => Math.max(highest, point.total_eur, point.capital_without_returns_eur),
    0,
  )
  const axis = computeNiceYAxis(rawMax)
  const maxLabelLength = axis.labels.reduce((len, label) => Math.max(len, label.length), 0)
  const plotLeft = Math.max(76, Math.min(130, Math.ceil(maxLabelLength * 7.2 + 18)))
  const plotHeight = PLOT_BOTTOM - PLOT_TOP
  const plotWidth = PLOT_RIGHT - plotLeft

  const toY = (value: number) => {
    const clamped = Math.max(0, value)
    return Math.round((PLOT_BOTTOM - (clamped / axis.max) * plotHeight) * 10) / 10
  }

  const toX = (index: number) => {
    if (path.length <= 1) return plotLeft
    return Math.round((plotLeft + (index / (path.length - 1)) * plotWidth) * 10) / 10
  }

  const yTicks: YAxisTick[] = axis.values
    .map((value, idx) => ({
      value,
      label: axis.labels[idx],
      y: toY(value),
    }))
    .reverse()

  const xTicks = computeXAxisTicks(path, plotLeft, PLOT_RIGHT)

  const totalCoords = path.map((p, i) => ({ x: toX(i), y: toY(p.total_eur) }))
  const capitalCoords = path.map((p, i) => ({ x: toX(i), y: toY(p.capital_without_returns_eur) }))

  return {
    width: CHART_WIDTH,
    height: CHART_HEIGHT,
    plotLeft,
    plotRight: PLOT_RIGHT,
    plotTop: PLOT_TOP,
    plotBottom: PLOT_BOTTOM,
    yTicks,
    xTicks,
    totalPoints: totalCoords.map((c) => `${c.x},${c.y}`).join(' '),
    capitalPoints: capitalCoords.map((c) => `${c.x},${c.y}`).join(' '),
    totalEnd: totalCoords.length > 0 ? totalCoords[totalCoords.length - 1] : null,
    capitalEnd: capitalCoords.length > 0 ? capitalCoords[capitalCoords.length - 1] : null,
  }
}
