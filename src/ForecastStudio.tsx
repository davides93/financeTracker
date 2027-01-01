import { useEffect, useMemo, useRef, useState } from 'react'
import { LiveStatus } from './LiveStatus'
import { LocalCopilotDrawer, LocalCopilotTrigger } from './LocalCopilot'
import { FormErrorSummary, FormField } from './FormField'
import { Icon } from './Icon'
import { useFieldErrors } from './useFieldErrors'
import {
  formatCents,
  formatEur,
  formatIsoDateIt,
  isValidIsoDate,
  parseEurCents,
} from './formatters'
import { saveGoal } from './ledgerOperations'
import { computeNetWorth } from './netWorth'
import { todayIsoDate } from './recurringSchedules'
import { useFocusHandoff } from './useFocusHandoff'
import {
  DEFAULT_FORECAST_SETTINGS,
  MAX_ANNUAL_RATE_PCT,
  MAX_HORIZON_YEARS,
  MIN_ANNUAL_RATE_PCT,
  MIN_HORIZON_YEARS,
  deriveMonthlySavings,
  evaluateGoal,
  formatCompactEur,
  formatMonthYearIt,
  projectSavings,
  sanitizeForecastSettings,
} from './forecastEngine'
import type { ForecastCapitalBase, ForecastSettings, Ledger, SavingsGoal } from './ledgerVault'
import './ForecastStudio.css'

const CHART_WIDTH = 820
const CHART_HEIGHT = 260
const PAD_LEFT = 76
const PAD_RIGHT = 20
const PAD_TOP = 20
const PAD_BOTTOM = 40
const PLOT_WIDTH = CHART_WIDTH - PAD_LEFT - PAD_RIGHT
const PLOT_HEIGHT = CHART_HEIGHT - PAD_TOP - PAD_BOTTOM

const SCENARIO_LABELS: Record<string, string> = {
  esempio: 'Esempio',
  avverso: 'Avverso',
  favorevole: 'Favorevole',
  invariato: 'Rendimento zero',
}

const GOAL_FIELD_LABELS: Record<string, string> = {
  title: 'Nome obiettivo',
  target: 'Importo obiettivo',
  targetDate: 'Data obiettivo',
  monthlyTarget: 'Contributo mensile',
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function roundToHalf(value: number): number {
  return Math.round(value * 10) / 10
}

function niceAxisTicks(
  minValue: number,
  maxValue: number,
  tickCount = 4,
): { min: number; max: number; ticks: number[] } {
  const safeMin = Math.min(0, minValue)
  const safeMax = Math.max(maxValue, safeMin + 1000)
  const rawStep = (safeMax - safeMin) / Math.max(1, tickCount - 1)
  const magnitude = Math.pow(10, Math.floor(Math.log10(rawStep)))
  const residual = rawStep / magnitude
  const niceFactor =
    residual <= 1 ? 1 : residual <= 2 ? 2 : residual <= 2.5 ? 2.5 : residual <= 5 ? 5 : 10
  const step = niceFactor * magnitude
  const axisMin = Math.floor(safeMin / step) * step
  const axisMax = Math.ceil(safeMax / step) * step
  const ticks: number[] = []
  for (let v = axisMin; v <= axisMax + step * 0.001; v += step) {
    ticks.push(Math.round(v))
  }
  return { min: axisMin, max: axisMax, ticks }
}

function defaultGoalDateIso(todayIso: string): string {
  const [y, m, d] = todayIso.split('-').map(Number)
  return `${y + 2}-${String(m).padStart(2, '0')}-${String(Math.min(d, 28)).padStart(2, '0')}`
}

export function ForecastStudio({
  ledger,
  save,
  saving = false,
  isDemo = false,
  onExitDemo,
  onLock,
  onNotify,
  focusHeading = false,
  onFocusHandled,
  copilotAvailable = false,
  copilotOpen = false,
  onToggleCopilot,
  onCloseCopilot,
}: {
  ledger: Ledger
  saving?: boolean
  isDemo?: boolean
  onExitDemo?: () => void
  onLock?: () => void
  onNotify?: (message: string) => void
  focusHeading?: boolean
  onFocusHandled?: () => void
  copilotAvailable?: boolean
  copilotOpen?: boolean
  onToggleCopilot?: () => void
  onCloseCopilot?: () => void
  save: (updater: (current: Ledger) => Ledger, label?: string) => Promise<void>
}) {
  const [todayIso] = useState(() => todayIsoDate())
  const netWorth = useMemo(() => computeNetWorth(ledger), [ledger])
  const derivedSavings = useMemo(
    () =>
      deriveMonthlySavings(ledger.movements, 6, {
        accounts: ledger.accounts,
        fxRatesToEur: ledger.fxRatesToEur,
      }),
    [ledger.movements, ledger.accounts, ledger.fxRatesToEur],
  )

  const initialSettings = useMemo(
    () => sanitizeForecastSettings(ledger.forecastSettings, DEFAULT_FORECAST_SETTINGS),
    [ledger.forecastSettings],
  )

  const [capitalBase, setCapitalBase] = useState<ForecastCapitalBase>(initialSettings.capitalBase)
  const [monthlyOverrideCents, setMonthlyOverrideCents] = useState<number | undefined>(
    initialSettings.monthlySavingsCents,
  )
  const [annualReturnPct, setAnnualReturnPct] = useState<number>(initialSettings.annualReturnPct)
  const [horizonYears, setHorizonYears] = useState<number>(initialSettings.horizonYears)
  const [inflationPct, setInflationPct] = useState<number>(initialSettings.inflationPct)
  const [showPurchasingPower, setShowPurchasingPower] = useState<boolean>(
    Boolean(initialSettings.showPurchasingPower),
  )

  const [compareImported, setCompareImported] = useState(false)
  const portfolioScenarioKeys = useMemo(
    () => Object.keys(ledger.portfolio?.results ?? {}),
    [ledger.portfolio],
  )
  const [selectedScenarioKey, setSelectedScenarioKey] = useState<string>(() =>
    portfolioScenarioKeys.includes('esempio') ? 'esempio' : (portfolioScenarioKeys[0] ?? ''),
  )

  const [activeIndex, setActiveIndex] = useState<number | null>(null)
  const [saveError, setSaveError] = useState('')
  const [settingsSaveFailed, setSettingsSaveFailed] = useState(false)
  const [settingsSaveAttempt, setSettingsSaveAttempt] = useState(0)
  const [goalFormOpen, setGoalFormOpen] = useState(false)
  const [editingGoalId, setEditingGoalId] = useState<string | null>(null)
  const [goalTitle, setGoalTitle] = useState('')
  const [goalTargetInput, setGoalTargetInput] = useState('')
  const [goalDateInput, setGoalDateInput] = useState(() => defaultGoalDateIso(todayIso))
  const [goalMonthlyInput, setGoalMonthlyInput] = useState('')
  const [goalBusy, setGoalBusy] = useState(false)
  const goalErrors = useFieldErrors()
  const headingRef = useRef<HTMLHeadingElement>(null)
  const copilotTriggerRef = useRef<HTMLButtonElement>(null)
  useFocusHandoff({ targetRef: headingRef, active: focusHeading, onHandled: onFocusHandled })

  const activeScenarioKey = portfolioScenarioKeys.includes(selectedScenarioKey)
    ? selectedScenarioKey
    : (portfolioScenarioKeys[0] ?? '')
  const importedScenario =
    compareImported && activeScenarioKey ? ledger.portfolio?.results[activeScenarioKey] : undefined

  const effectiveMonthlyCents = monthlyOverrideCents ?? derivedSavings.suggestedMonthlyCents
  const effectiveMonthlyEur = effectiveMonthlyCents / 100
  const startingCapitalCents =
    capitalBase === 'cash' ? netWorth.bankCashCents : netWorth.totalNetWorthCents
  const startingCapitalEur = startingCapitalCents / 100

  // Persist forecast settings with a short debounce so sliders update in 1 frame without spamming encryption writes.
  const currentSettings: ForecastSettings = useMemo(
    () => ({
      capitalBase,
      ...(monthlyOverrideCents !== undefined ? { monthlySavingsCents: monthlyOverrideCents } : {}),
      annualReturnPct,
      horizonYears,
      inflationPct,
      showPurchasingPower,
    }),
    [
      capitalBase,
      monthlyOverrideCents,
      annualReturnPct,
      horizonYears,
      inflationPct,
      showPurchasingPower,
    ],
  )

  const lastSavedSettingsJson = useRef(JSON.stringify(initialSettings))
  useEffect(() => {
    const serialized = JSON.stringify(currentSettings)
    if (serialized === lastSavedSettingsJson.current) return
    const timer = setTimeout(() => {
      lastSavedSettingsJson.current = serialized
      void save((latest) => ({ ...latest, forecastSettings: currentSettings }))
        .then(() => {
          // An older save must not hide the failure of a newer one.
          if (lastSavedSettingsJson.current !== serialized) return
          setSettingsSaveFailed(false)
          setSaveError('')
        })
        .catch((err) => {
          // A newer change is already on its way and will save everything.
          if (lastSavedSettingsJson.current !== serialized) return
          lastSavedSettingsJson.current = ''
          setSettingsSaveFailed(true)
          setSaveError(
            err instanceof Error
              ? err.message
              : 'Impossibile salvare le impostazioni di previsione.',
          )
        })
    }, 450)
    return () => clearTimeout(timer)
  }, [currentSettings, save, settingsSaveAttempt])

  const projection = useMemo(
    () =>
      projectSavings({
        startDate: todayIso,
        years: clamp(Math.round(horizonYears), MIN_HORIZON_YEARS, MAX_HORIZON_YEARS),
        initialEur: startingCapitalEur,
        monthlyContributionEur: Math.max(0, effectiveMonthlyEur),
        annualReturnRate: clamp(annualReturnPct, MIN_ANNUAL_RATE_PCT, MAX_ANNUAL_RATE_PCT) / 100,
        inflationRate: clamp(inflationPct, MIN_ANNUAL_RATE_PCT, MAX_ANNUAL_RATE_PCT) / 100,
      }),
    [
      todayIso,
      horizonYears,
      startingCapitalEur,
      effectiveMonthlyEur,
      annualReturnPct,
      inflationPct,
    ],
  )

  const goals = useMemo(() => ledger.goals ?? [], [ledger.goals])
  const evaluatedGoals = useMemo(
    () =>
      goals.map((goal) =>
        evaluateGoal(goal, {
          currentCents: netWorth.bankCashCents,
          projection,
          annualReturnRate: clamp(annualReturnPct, MIN_ANNUAL_RATE_PCT, MAX_ANNUAL_RATE_PCT) / 100,
          inflationRate: clamp(inflationPct, MIN_ANNUAL_RATE_PCT, MAX_ANNUAL_RATE_PCT) / 100,
          monthlyContributionEur: Math.max(0, effectiveMonthlyEur),
          initialEur: startingCapitalEur,
        }),
      ),
    [
      goals,
      netWorth.bankCashCents,
      projection,
      annualReturnPct,
      inflationPct,
      effectiveMonthlyEur,
      startingCapitalEur,
    ],
  )

  // Chart scaling
  const chartData = useMemo(() => {
    const values: number[] = []
    for (const pt of projection.path) {
      values.push(pt.totalEur, pt.capitalWithoutReturnsEur)
      if (showPurchasingPower) values.push(pt.purchasingPowerEur)
    }
    if (importedScenario) {
      for (const pt of importedScenario.path) {
        values.push(pt.total_eur)
      }
    }
    const minVal = Math.min(0, ...values)
    const maxVal = Math.max(1000, ...values)
    const yAxis = niceAxisTicks(minVal, maxVal, 4)
    const spanY = Math.max(1, yAxis.max - yAxis.min)
    const count = Math.max(1, projection.path.length - 1)

    const xForIndex = (index: number) => PAD_LEFT + (index / count) * PLOT_WIDTH
    const yForValue = (value: number) =>
      PAD_TOP + PLOT_HEIGHT - ((value - yAxis.min) / spanY) * PLOT_HEIGHT

    const nominalPoints = projection.path
      .map((pt, i) => `${xForIndex(i).toFixed(1)},${yForValue(pt.totalEur).toFixed(1)}`)
      .join(' ')
    const baselinePoints = projection.path
      .map(
        (pt, i) =>
          `${xForIndex(i).toFixed(1)},${yForValue(pt.capitalWithoutReturnsEur).toFixed(1)}`,
      )
      .join(' ')
    const realPoints = showPurchasingPower
      ? projection.path
          .map(
            (pt, i) => `${xForIndex(i).toFixed(1)},${yForValue(pt.purchasingPowerEur).toFixed(1)}`,
          )
          .join(' ')
      : ''

    const baseLineY = yForValue(Math.max(yAxis.min, 0))
    const areaPath =
      projection.path.length > 0
        ? `M ${xForIndex(0).toFixed(1)} ${yForValue(projection.path[0].totalEur).toFixed(1)} ` +
          projection.path
            .slice(1)
            .map((pt, i) => `L ${xForIndex(i + 1).toFixed(1)} ${yForValue(pt.totalEur).toFixed(1)}`)
            .join(' ') +
          ` L ${xForIndex(projection.path.length - 1).toFixed(1)} ${baseLineY.toFixed(1)} L ${xForIndex(0).toFixed(1)} ${baseLineY.toFixed(1)} Z`
        : ''

    let importedPoints = ''
    if (importedScenario && importedScenario.path.length > 1) {
      const startMs = Date.parse(projection.startDate)
      const endMs = Math.max(startMs + 1, Date.parse(projection.endDate))
      const importedStartMs = Date.parse(importedScenario.path[0].date)
      importedPoints = importedScenario.path
        .map((pt) => {
          const offsetMs = Math.max(0, Date.parse(pt.date) - importedStartMs)
          const ratio = Math.min(1, offsetMs / (endMs - startMs))
          const x = PAD_LEFT + ratio * PLOT_WIDTH
          const y = yForValue(pt.total_eur)
          return `${x.toFixed(1)},${y.toFixed(1)}`
        })
        .join(' ')
    }

    const xTickIndices: number[] = []
    const tickIntervals = Math.min(3, Math.max(1, horizonYears))
    for (let i = 0; i <= tickIntervals; i++) {
      xTickIndices.push(Math.round((i * (projection.path.length - 1)) / tickIntervals))
    }

    const goalMarkers = evaluatedGoals
      .filter(
        (item) => !item.reached && item.estimatedDate && item.estimatedDate <= projection.endDate,
      )
      .map((item) => {
        const idx = projection.path.findIndex((pt) => pt.date >= item.estimatedDate!)
        if (idx < 0) return null
        return {
          id: item.goal.id,
          title: item.goal.title,
          date: item.estimatedDate!,
          x: xForIndex(idx),
          y: yForValue(projection.path[idx].totalEur),
        }
      })
      .filter((marker): marker is NonNullable<typeof marker> => marker !== null)

    return {
      yAxis,
      xForIndex,
      yForValue,
      nominalPoints,
      baselinePoints,
      realPoints,
      areaPath,
      importedPoints,
      xTickIndices: [...new Set(xTickIndices)],
      goalMarkers,
    }
  }, [projection, showPurchasingPower, importedScenario, horizonYears, evaluatedGoals])

  const clampedActiveIndex =
    activeIndex !== null ? clamp(activeIndex, 0, projection.path.length - 1) : null
  const activePoint = clampedActiveIndex !== null ? projection.path[clampedActiveIndex] : null
  const activeX = clampedActiveIndex !== null ? chartData.xForIndex(clampedActiveIndex) : 0
  const activeY = activePoint ? chartData.yForValue(activePoint.totalEur) : 0
  const activeBaseY = activePoint ? chartData.yForValue(activePoint.capitalWithoutReturnsEur) : 0
  const activeRealY = activePoint ? chartData.yForValue(activePoint.purchasingPowerEur) : 0
  const activeRatio = clampedActiveIndex !== null ? activeX / CHART_WIDTH : 0.5
  const tooltipStyle: React.CSSProperties =
    activeRatio > 0.52
      ? {
          left: `${clamp(activeRatio * 100, 12, 96)}%`,
          transform: 'translateX(calc(-100% - 14px))',
        }
      : { left: `${clamp(activeRatio * 100, 4, 88)}%`, transform: 'translateX(14px)' }

  function updateIndexFromPointer(event: React.PointerEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    if (!rect.width) return
    const svgX = ((event.clientX - rect.left) / rect.width) * CHART_WIDTH
    const ratio = clamp((svgX - PAD_LEFT) / PLOT_WIDTH, 0, 1)
    const idx = Math.round(ratio * (projection.path.length - 1))
    setActiveIndex(idx)
  }

  function handleChartKeyDown(event: React.KeyboardEvent<SVGSVGElement>) {
    const lastIdx = projection.path.length - 1
    const step = event.shiftKey ? 1 : Math.max(1, Math.round(projection.path.length / 24))
    const current = clampedActiveIndex ?? Math.round(lastIdx * 0.65)
    if (event.key === 'ArrowRight') {
      event.preventDefault()
      setActiveIndex(Math.min(lastIdx, current + step))
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      setActiveIndex(Math.max(0, current - step))
    } else if (event.key === 'Home') {
      event.preventDefault()
      setActiveIndex(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      setActiveIndex(lastIdx)
    }
  }

  function openNewGoalForm() {
    setEditingGoalId(null)
    setGoalTitle('')
    setGoalTargetInput('')
    setGoalDateInput(defaultGoalDateIso(todayIso))
    setGoalMonthlyInput('')
    goalErrors.clearAll()
    setGoalFormOpen(true)
  }

  function openEditGoalForm(goal: SavingsGoal) {
    setEditingGoalId(goal.id)
    setGoalTitle(goal.title)
    setGoalTargetInput((goal.targetCents / 100).toFixed(2).replace(/\.00$/, ''))
    setGoalDateInput(goal.targetDate)
    setGoalMonthlyInput(
      goal.monthlyTargetCents !== undefined
        ? (goal.monthlyTargetCents / 100).toFixed(2).replace(/\.00$/, '')
        : '',
    )
    goalErrors.clearAll()
    setGoalFormOpen(true)
  }

  async function handleGoalSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (goalBusy) return
    const nextErrors: Record<string, string> = {}
    const trimmedTitle = goalTitle.trim()
    if (!trimmedTitle) {
      nextErrors.title = 'Inserisci un nome per l’obiettivo.'
    } else if (trimmedTitle.length > 120) {
      nextErrors.title = 'Usa al massimo 120 caratteri.'
    }

    const parsedTargetCents = parseEurCents(goalTargetInput.trim())
    if (!Number.isFinite(parsedTargetCents) || parsedTargetCents < 0) {
      nextErrors.target = 'Inserisci un importo obiettivo non negativo (es. 15000).'
    }

    if (!isValidIsoDate(goalDateInput)) {
      nextErrors.targetDate = 'Seleziona una data valida.'
    }

    let parsedMonthlyCents: number | undefined
    const trimmedMonthly = goalMonthlyInput.trim()
    if (trimmedMonthly) {
      const parsed = parseEurCents(trimmedMonthly)
      if (!Number.isFinite(parsed) || parsed < 0) {
        nextErrors.monthlyTarget = 'Inserisci un contributo mensile non negativo.'
      } else {
        parsedMonthlyCents = parsed
      }
    }

    if (Object.keys(nextErrors).length > 0) {
      goalErrors.setErrors(nextErrors)
      return
    }

    goalErrors.clearAll()
    setGoalBusy(true)
    try {
      const nextGoal: SavingsGoal = {
        id: editingGoalId ?? crypto.randomUUID(),
        title: trimmedTitle,
        targetCents: parsedTargetCents,
        targetDate: goalDateInput,
        ...(parsedMonthlyCents !== undefined ? { monthlyTargetCents: parsedMonthlyCents } : {}),
      }
      const label = editingGoalId ? 'Obiettivo aggiornato.' : 'Obiettivo aggiunto.'
      await save((latest) => saveGoal(latest, nextGoal), label)
      onNotify?.(label)
      setGoalFormOpen(false)
      setEditingGoalId(null)
    } catch (err) {
      goalErrors.setOperationalError(
        err instanceof Error ? err.message : 'Impossibile salvare l’obiettivo.',
      )
    } finally {
      setGoalBusy(false)
    }
  }

  async function handleDeleteGoal(goalId: string) {
    if (goalBusy) return
    setGoalBusy(true)
    setSaveError('')
    try {
      await save(
        (latest) => ({
          ...latest,
          goals: (latest.goals ?? []).filter((item) => item.id !== goalId),
        }),
        'Obiettivo eliminato.',
      )
      onNotify?.('Obiettivo eliminato.')
      if (editingGoalId === goalId) {
        setGoalFormOpen(false)
        setEditingGoalId(null)
      }
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Impossibile eliminare l’obiettivo.')
    } finally {
      setGoalBusy(false)
    }
  }

  const endYear = projection.endDate.slice(0, 4)
  const monthlyHint =
    monthlyOverrideCents !== undefined
      ? 'Valore personalizzato'
      : derivedSavings.monthsCount > 0
        ? `Media ultimi ${derivedSavings.monthsCount} ${derivedSavings.monthsCount === 1 ? 'mese' : 'mesi'}`
        : 'Nessun movimento recente'

  const copilotContext = useMemo(
    () =>
      JSON.stringify({
        baseCapitale: capitalBase === 'cash' ? 'solo_liquidita' : 'patrimonio_netto',
        capitaleInizialeEur: startingCapitalEur,
        risparmioMensileEur: effectiveMonthlyEur,
        rendimentoAnnuoPct: annualReturnPct,
        orizzonteAnni: horizonYears,
        inflazionePct: inflationPct,
        risultatoFinale: {
          data: projection.final.date,
          valoreStimatoEur: Math.round(projection.final.totalEur * 100) / 100,
          capitaleSenzaRendimentoEur:
            Math.round(projection.final.capitalWithoutReturnsEur * 100) / 100,
          potereAcquistoEur: Math.round(projection.final.purchasingPowerEur * 100) / 100,
          rendimentoStimatoEur: Math.round(projection.final.growthEur * 100) / 100,
        },
        ...(importedScenario
          ? {
              confrontoRapportoImportato: {
                scenario: activeScenarioKey,
                valoreFinaleEur: importedScenario.final.total_eur,
                dataFinale: importedScenario.final.date,
              },
            }
          : {}),
        obiettivi: evaluatedGoals.map((item) => ({
          titolo: item.goal.title,
          obiettivoEur: item.goal.targetCents / 100,
          dataObiettivo: item.goal.targetDate,
          progressoPct: item.progressPct,
          dataStimata: item.estimatedDate,
          inLinea: item.onTrack,
        })),
      }),
    [
      capitalBase,
      startingCapitalEur,
      effectiveMonthlyEur,
      annualReturnPct,
      horizonYears,
      inflationPct,
      projection.final,
      importedScenario,
      activeScenarioKey,
      evaluatedGoals,
    ],
  )

  return (
    <div className="forecast-studio">
      <header className="topbar">
        <div>
          <h1 ref={headingRef} tabIndex={-1}>
            Previsioni
          </h1>
          <p>
            {isDemo
              ? 'Modalità esempio · dati in memoria non salvati'
              : 'Proiezione interattiva e obiettivi salvati nell’archivio privato'}
          </p>
        </div>
        {onLock && (
          <button
            type="button"
            className="quiet-button lock-archive-button"
            disabled={saving || goalBusy}
            onClick={isDemo && onExitDemo ? onExitDemo : onLock}
          >
            <Icon name="lock" size={14} />
            <span>{isDemo ? 'Esci dall’esempio' : 'Blocca archivio'}</span>
          </button>
        )}
        {copilotAvailable && onToggleCopilot && (
          <div className="topbar-actions">
            <LocalCopilotTrigger
              open={copilotOpen}
              onToggle={onToggleCopilot}
              buttonRef={copilotTriggerRef}
            />
          </div>
        )}
      </header>

      {isDemo && (
        <div className="demo-banner">
          <p>
            <strong>Modalità esempio</strong> · Stai esplorando dati sintetici in memoria. Nessuna
            modifica viene salvata sul dispositivo.
          </p>
          {onExitDemo && (
            <button
              type="button"
              className="demo-banner-cta"
              disabled={saving || goalBusy}
              onClick={onExitDemo}
            >
              Crea il tuo archivio
            </button>
          )}
        </div>
      )}
      <LiveStatus politeness="assertive" message={saveError} className="operational-alert" />
      {settingsSaveFailed && (
        <div className="forecast-save-retry">
          <span>Le impostazioni di questa pagina non sono salvate.</span>
          <button
            type="button"
            className="quiet-button"
            disabled={saving}
            onClick={() => setSettingsSaveAttempt((attempt) => attempt + 1)}
          >
            Riprova a salvare
          </button>
        </div>
      )}

      <section aria-labelledby="projection-heading" className="forecast-card">
        <div className="forecast-card-header">
          <div>
            <h2 id="projection-heading" className="forecast-eyebrow">
              Proiezione dal tuo archivio
            </h2>
            <strong className="forecast-total" data-testid="projected-total">
              {formatCompactEur(projection.final.totalEur)}
            </strong>
            <p className="forecast-subtitle" data-testid="projected-subtitle">
              {endYear} · {formatCompactEur(projection.final.purchasingPowerEur)} potere d’acquisto
              · Base {formatCompactEur(startingCapitalEur)}
            </p>
          </div>

          <div className="forecast-segmented" role="group" aria-label="Base di calcolo">
            <button
              type="button"
              className={
                capitalBase === 'cash' ? 'forecast-segmented-btn active' : 'forecast-segmented-btn'
              }
              aria-pressed={capitalBase === 'cash'}
              onClick={() => setCapitalBase('cash')}
            >
              Solo liquidità
            </button>
            <button
              type="button"
              className={
                capitalBase === 'net-worth'
                  ? 'forecast-segmented-btn active'
                  : 'forecast-segmented-btn'
              }
              aria-pressed={capitalBase === 'net-worth'}
              onClick={() => setCapitalBase('net-worth')}
            >
              Patrimonio netto
            </button>
          </div>
        </div>

        <div className="forecast-toolbar-row">
          {portfolioScenarioKeys.length > 0 && (
            <div className="forecast-compare-bar">
              <label className="forecast-compare-toggle">
                <input
                  type="checkbox"
                  checked={compareImported}
                  onChange={(event) => setCompareImported(event.target.checked)}
                />
                <span>Confronta rapporto importato</span>
              </label>
              {compareImported && (
                <select
                  aria-label="Scenario del rapporto importato"
                  className="forecast-compare-select"
                  value={activeScenarioKey}
                  onChange={(event) => setSelectedScenarioKey(event.target.value)}
                >
                  {portfolioScenarioKeys.map((key) => (
                    <option key={key} value={key}>
                      {SCENARIO_LABELS[key] ?? key}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}

          <div className="forecast-legend">
            <span className="forecast-legend-item">
              <span className="forecast-legend-line nominal" aria-hidden="true" />
              <span>Valore stimato</span>
            </span>
            <span className="forecast-legend-item">
              <span className="forecast-legend-line baseline" aria-hidden="true" />
              <span>Capitale senza rendimento</span>
            </span>
            {importedScenario && (
              <span className="forecast-legend-item">
                <span className="forecast-legend-line imported" aria-hidden="true" />
                <span>Rapporto ({SCENARIO_LABELS[activeScenarioKey] ?? activeScenarioKey})</span>
              </span>
            )}
            <button
              type="button"
              className="forecast-chip-toggle"
              aria-pressed={showPurchasingPower}
              onClick={() => setShowPurchasingPower((current) => !current)}
            >
              <span className="forecast-legend-line real" aria-hidden="true" />
              <span>Potere d’acquisto</span>
            </button>
          </div>
        </div>

        <div className="forecast-chart-wrap">
          <svg
            viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
            className="forecast-chart-svg"
            role="img"
            tabIndex={0}
            aria-label={`Grafico della proiezione patrimoniale dal ${projection.startDate.slice(0, 4)} al ${endYear}. Usa le frecce destra e sinistra per esplorare i valori.`}
            onPointerMove={updateIndexFromPointer}
            onPointerDown={updateIndexFromPointer}
            onPointerLeave={() => setActiveIndex(null)}
            onFocus={() => {
              if (activeIndex === null)
                setActiveIndex(Math.round((projection.path.length - 1) * 0.65))
            }}
            onBlur={() => setActiveIndex(null)}
            onKeyDown={handleChartKeyDown}
          >
            <defs>
              <linearGradient id="orizzontePineArea" x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor="#2d4a3e" stopOpacity="0.13" />
                <stop offset="100%" stopColor="#2d4a3e" stopOpacity="0" />
              </linearGradient>
            </defs>

            <g>
              {chartData.yAxis.ticks.map((tick) => {
                const y = chartData.yForValue(tick)
                return (
                  <g key={tick}>
                    <line
                      x1={PAD_LEFT}
                      x2={CHART_WIDTH - PAD_RIGHT}
                      y1={y}
                      y2={y}
                      stroke="#e5e0d5"
                      strokeWidth="1"
                    />
                    <text
                      x={PAD_LEFT - 10}
                      y={y + 4}
                      textAnchor="end"
                      className="forecast-axis-text"
                    >
                      {formatCompactEur(tick)}
                    </text>
                  </g>
                )
              })}
            </g>

            <g>
              {chartData.xTickIndices.map((idx) => {
                const pt = projection.path[idx]
                if (!pt) return null
                return (
                  <text
                    key={idx}
                    x={chartData.xForIndex(idx)}
                    y={CHART_HEIGHT - 12}
                    textAnchor="middle"
                    className="forecast-axis-text"
                  >
                    {pt.date.slice(0, 4)}
                  </text>
                )
              })}
            </g>

            {chartData.areaPath && <path d={chartData.areaPath} fill="url(#orizzontePineArea)" />}

            {chartData.baselinePoints && (
              <polyline
                points={chartData.baselinePoints}
                fill="none"
                stroke="#8c9690"
                strokeWidth="2"
                strokeDasharray="5 5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}

            {chartData.realPoints && (
              <polyline
                points={chartData.realPoints}
                fill="none"
                stroke="#9b7a3d"
                strokeWidth="2"
                strokeDasharray="2 4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}

            {chartData.importedPoints && (
              <polyline
                points={chartData.importedPoints}
                fill="none"
                stroke="#4a789c"
                strokeWidth="2"
                strokeDasharray="6 3"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}

            {chartData.nominalPoints && (
              <polyline
                points={chartData.nominalPoints}
                fill="none"
                stroke="#2d4a3e"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}

            {chartData.goalMarkers.map((marker) => (
              <g key={marker.id}>
                <line
                  x1={marker.x}
                  x2={marker.x}
                  y1={marker.y}
                  y2={PAD_TOP + PLOT_HEIGHT}
                  stroke="#2d4a3e"
                  strokeOpacity="0.2"
                  strokeDasharray="2 3"
                />
                <circle
                  cx={marker.x}
                  cy={marker.y}
                  r="4.5"
                  fill="#fcfbf7"
                  stroke="#2d4a3e"
                  strokeWidth="2"
                />
                <text
                  x={marker.x}
                  y={Math.max(PAD_TOP + 10, marker.y - 10)}
                  textAnchor="middle"
                  className="forecast-goal-label"
                >
                  {marker.title.slice(0, 18)}
                </text>
              </g>
            ))}

            {activePoint && (
              <g>
                <line
                  x1={activeX}
                  x2={activeX}
                  y1={PAD_TOP}
                  y2={PAD_TOP + PLOT_HEIGHT}
                  stroke="#2d4a3e"
                  strokeOpacity="0.25"
                  strokeDasharray="3 3"
                />
                <circle
                  cx={activeX}
                  cy={activeBaseY}
                  r="4"
                  fill="#ffffff"
                  stroke="#8c9690"
                  strokeWidth="2"
                />
                {showPurchasingPower && (
                  <circle
                    cx={activeX}
                    cy={activeRealY}
                    r="4"
                    fill="#ffffff"
                    stroke="#9b7a3d"
                    strokeWidth="2"
                  />
                )}
                <circle
                  cx={activeX}
                  cy={activeY}
                  r="5"
                  fill="#2d4a3e"
                  stroke="#ffffff"
                  strokeWidth="2"
                />
              </g>
            )}
          </svg>

          {activePoint && (
            <div className="forecast-tooltip" style={tooltipStyle} role="status" aria-live="polite">
              <div className="forecast-tooltip-date">
                {formatMonthYearIt(activePoint.date)} ({formatIsoDateIt(activePoint.date)})
              </div>
              <div className="forecast-tooltip-row primary">
                <span>Valore stimato</span>
                <strong>{formatEur(activePoint.totalEur)}</strong>
              </div>
              <div className="forecast-tooltip-row">
                <span>Capitale senza rendimento</span>
                <strong>{formatEur(activePoint.capitalWithoutReturnsEur)}</strong>
              </div>
              <div className="forecast-tooltip-row real">
                <span>Potere d’acquisto</span>
                <strong>{formatEur(activePoint.purchasingPowerEur)}</strong>
              </div>
            </div>
          )}
        </div>

        <div className="forecast-controls-grid">
          <div className="forecast-control">
            <label htmlFor="forecast-monthly-savings">Risparmio mensile</label>
            <div className="forecast-control-main">
              <div className="forecast-control-value">
                <span className="forecast-control-unit">€</span>
                <input
                  id="forecast-monthly-savings"
                  type="number"
                  className="forecast-control-input"
                  min={0}
                  step={50}
                  value={Math.round(effectiveMonthlyEur)}
                  onChange={(event) => {
                    const parsed = Number(event.target.value)
                    if (Number.isFinite(parsed) && parsed >= 0) {
                      setMonthlyOverrideCents(Math.round(parsed * 100))
                    } else if (event.target.value === '') {
                      setMonthlyOverrideCents(0)
                    }
                  }}
                />
              </div>
              <div className="forecast-steppers">
                <button
                  type="button"
                  className="forecast-stepper-btn"
                  aria-label="Diminuisci risparmio mensile"
                  disabled={effectiveMonthlyCents <= 0}
                  onClick={() => setMonthlyOverrideCents(Math.max(0, effectiveMonthlyCents - 5000))}
                >
                  −
                </button>
                <button
                  type="button"
                  className="forecast-stepper-btn"
                  aria-label="Aumenta risparmio mensile"
                  onClick={() => setMonthlyOverrideCents(effectiveMonthlyCents + 5000)}
                >
                  +
                </button>
              </div>
            </div>
            <div className="forecast-control-hint">
              <span>{monthlyHint}</span>
              {monthlyOverrideCents !== undefined && derivedSavings.monthsCount > 0 && (
                <button
                  type="button"
                  className="forecast-reset-link"
                  onClick={() => setMonthlyOverrideCents(undefined)}
                >
                  Ripristina
                </button>
              )}
            </div>
          </div>

          <div className="forecast-control">
            <label htmlFor="forecast-annual-return">Rendimento annuo</label>
            <div className="forecast-control-main">
              <div className="forecast-control-value">
                <input
                  id="forecast-annual-return"
                  type="number"
                  className="forecast-control-input narrow"
                  min={MIN_ANNUAL_RATE_PCT}
                  max={MAX_ANNUAL_RATE_PCT}
                  step={0.5}
                  value={annualReturnPct}
                  onChange={(event) => {
                    const parsed = Number(event.target.value)
                    if (Number.isFinite(parsed)) {
                      setAnnualReturnPct(
                        clamp(roundToHalf(parsed), MIN_ANNUAL_RATE_PCT, MAX_ANNUAL_RATE_PCT),
                      )
                    }
                  }}
                />
                <span className="forecast-control-unit">%</span>
              </div>
              <div className="forecast-steppers">
                <button
                  type="button"
                  className="forecast-stepper-btn"
                  aria-label="Diminuisci rendimento annuo"
                  disabled={annualReturnPct <= MIN_ANNUAL_RATE_PCT}
                  onClick={() =>
                    setAnnualReturnPct((current) =>
                      clamp(roundToHalf(current - 0.5), MIN_ANNUAL_RATE_PCT, MAX_ANNUAL_RATE_PCT),
                    )
                  }
                >
                  −
                </button>
                <button
                  type="button"
                  className="forecast-stepper-btn"
                  aria-label="Aumenta rendimento annuo"
                  disabled={annualReturnPct >= MAX_ANNUAL_RATE_PCT}
                  onClick={() =>
                    setAnnualReturnPct((current) =>
                      clamp(roundToHalf(current + 0.5), MIN_ANNUAL_RATE_PCT, MAX_ANNUAL_RATE_PCT),
                    )
                  }
                >
                  +
                </button>
              </div>
            </div>
            <div className="forecast-control-hint">
              <span>Stima nominale</span>
            </div>
          </div>

          <div className="forecast-control">
            <label htmlFor="forecast-horizon">Orizzonte</label>
            <div className="forecast-control-main">
              <div className="forecast-control-value">
                <input
                  id="forecast-horizon"
                  type="number"
                  className="forecast-control-input narrow"
                  min={MIN_HORIZON_YEARS}
                  max={MAX_HORIZON_YEARS}
                  step={1}
                  value={horizonYears}
                  onChange={(event) => {
                    const parsed = Number(event.target.value)
                    if (Number.isFinite(parsed)) {
                      setHorizonYears(
                        clamp(Math.round(parsed), MIN_HORIZON_YEARS, MAX_HORIZON_YEARS),
                      )
                    }
                  }}
                />
                <span className="forecast-control-unit">anni</span>
              </div>
              <div className="forecast-steppers">
                <button
                  type="button"
                  className="forecast-stepper-btn"
                  aria-label="Diminuisci orizzonte"
                  disabled={horizonYears <= MIN_HORIZON_YEARS}
                  onClick={() =>
                    setHorizonYears((current) =>
                      clamp(current - 1, MIN_HORIZON_YEARS, MAX_HORIZON_YEARS),
                    )
                  }
                >
                  −
                </button>
                <button
                  type="button"
                  className="forecast-stepper-btn"
                  aria-label="Aumenta orizzonte"
                  disabled={horizonYears >= MAX_HORIZON_YEARS}
                  onClick={() =>
                    setHorizonYears((current) =>
                      clamp(current + 1, MIN_HORIZON_YEARS, MAX_HORIZON_YEARS),
                    )
                  }
                >
                  +
                </button>
              </div>
            </div>
            <div className="forecast-control-hint">
              <span>Fino al {endYear}</span>
            </div>
          </div>

          <div className="forecast-control">
            <label htmlFor="forecast-inflation">Inflazione</label>
            <div className="forecast-control-main">
              <div className="forecast-control-value">
                <input
                  id="forecast-inflation"
                  type="number"
                  className="forecast-control-input narrow"
                  min={MIN_ANNUAL_RATE_PCT}
                  max={MAX_ANNUAL_RATE_PCT}
                  step={0.5}
                  value={inflationPct}
                  onChange={(event) => {
                    const parsed = Number(event.target.value)
                    if (Number.isFinite(parsed)) {
                      setInflationPct(
                        clamp(roundToHalf(parsed), MIN_ANNUAL_RATE_PCT, MAX_ANNUAL_RATE_PCT),
                      )
                    }
                  }}
                />
                <span className="forecast-control-unit">%</span>
              </div>
              <div className="forecast-steppers">
                <button
                  type="button"
                  className="forecast-stepper-btn"
                  aria-label="Diminuisci inflazione"
                  disabled={inflationPct <= MIN_ANNUAL_RATE_PCT}
                  onClick={() =>
                    setInflationPct((current) =>
                      clamp(roundToHalf(current - 0.5), MIN_ANNUAL_RATE_PCT, MAX_ANNUAL_RATE_PCT),
                    )
                  }
                >
                  −
                </button>
                <button
                  type="button"
                  className="forecast-stepper-btn"
                  aria-label="Aumenta inflazione"
                  disabled={inflationPct >= MAX_ANNUAL_RATE_PCT}
                  onClick={() =>
                    setInflationPct((current) =>
                      clamp(roundToHalf(current + 0.5), MIN_ANNUAL_RATE_PCT, MAX_ANNUAL_RATE_PCT),
                    )
                  }
                >
                  +
                </button>
              </div>
            </div>
            <div className="forecast-control-hint">
              <span>Media annua attesa</span>
            </div>
          </div>
        </div>

        <p className="forecast-footnote">
          Calcolo locale deterministico (ACT/365,25, prima delle imposte personali). Nessun dato
          lascia il dispositivo.
          {netWorth.unpricedCurrencies.length > 0 &&
            ` Conti esclusi perché senza cambio in euro: ${netWorth.unpricedCurrencies.join(', ')}.`}
        </p>
      </section>

      <section aria-labelledby="goals-heading" className="forecast-card">
        <div className="goals-header">
          <h2 id="goals-heading">Obiettivi di risparmio</h2>
          <button
            type="button"
            className="forecast-primary-btn"
            onClick={() =>
              goalFormOpen && !editingGoalId ? setGoalFormOpen(false) : openNewGoalForm()
            }
          >
            {goalFormOpen && !editingGoalId ? 'Chiudi modulo' : 'Nuovo obiettivo'}
          </button>
        </div>

        {goalFormOpen && (
          <form className="goal-form" noValidate onSubmit={(event) => void handleGoalSubmit(event)}>
            <FormErrorSummary
              errors={goalErrors.errors}
              fieldLabels={GOAL_FIELD_LABELS}
              fieldId={goalErrors.fieldId}
              submitCount={goalErrors.submitCount}
            />
            <LiveStatus
              politeness="assertive"
              message={goalErrors.operationalError}
              className="operational-alert"
            />
            <div className="goal-form-grid">
              <FormField
                label="Nome obiettivo"
                id={goalErrors.fieldId('title')}
                error={goalErrors.errors.title}
              >
                {(props) => (
                  <input
                    {...props}
                    type="text"
                    value={goalTitle}
                    placeholder="Es. Fondo emergenza"
                    maxLength={120}
                    required
                    onChange={(event) => {
                      setGoalTitle(event.target.value)
                      goalErrors.clearField('title')
                    }}
                  />
                )}
              </FormField>

              <FormField
                label="Importo obiettivo (€)"
                id={goalErrors.fieldId('target')}
                error={goalErrors.errors.target}
              >
                {(props) => (
                  <input
                    {...props}
                    type="text"
                    inputMode="decimal"
                    value={goalTargetInput}
                    placeholder="15000"
                    required
                    onChange={(event) => {
                      setGoalTargetInput(event.target.value)
                      goalErrors.clearField('target')
                    }}
                  />
                )}
              </FormField>

              <FormField
                label="Data obiettivo"
                id={goalErrors.fieldId('targetDate')}
                error={goalErrors.errors.targetDate}
              >
                {(props) => (
                  <input
                    {...props}
                    type="date"
                    value={goalDateInput}
                    required
                    onChange={(event) => {
                      setGoalDateInput(event.target.value)
                      goalErrors.clearField('targetDate')
                    }}
                  />
                )}
              </FormField>

              <FormField
                label="Contributo mensile desiderato (€, opzionale)"
                id={goalErrors.fieldId('monthlyTarget')}
                error={goalErrors.errors.monthlyTarget}
              >
                {(props) => (
                  <input
                    {...props}
                    type="text"
                    inputMode="decimal"
                    value={goalMonthlyInput}
                    placeholder="400"
                    onChange={(event) => {
                      setGoalMonthlyInput(event.target.value)
                      goalErrors.clearField('monthlyTarget')
                    }}
                  />
                )}
              </FormField>
            </div>

            <div className="goal-form-actions">
              <button type="submit" className="forecast-primary-btn" disabled={goalBusy}>
                {goalBusy
                  ? 'Salvataggio…'
                  : editingGoalId
                    ? 'Aggiorna obiettivo'
                    : 'Salva obiettivo'}
              </button>
              <button
                type="button"
                className="quiet-button"
                disabled={goalBusy}
                onClick={() => {
                  setGoalFormOpen(false)
                  setEditingGoalId(null)
                }}
              >
                Annulla
              </button>
            </div>
          </form>
        )}

        {evaluatedGoals.length === 0 ? (
          <p className="goals-empty">
            Nessun obiettivo salvato. Crea un obiettivo di risparmio (come un fondo emergenza o un
            anticipo casa) per monitorare il progresso rispetto alla tua liquidità e stimare la data
            di completamento.
          </p>
        ) : (
          <div className="goals-list">
            {evaluatedGoals.map((item) => {
              const estimateText = item.reached
                ? 'Raggiunto'
                : item.estimatedDate
                  ? `Stimato ${formatMonthYearIt(item.estimatedDate)}`
                  : `Oltre ${MAX_HORIZON_YEARS} anni`
              return (
                <div key={item.goal.id} className="goal-row">
                  <div className="goal-row-top">
                    <div className="goal-row-title-group">
                      <span className="goal-title">{item.goal.title}</span>
                      <span className="goal-amounts">
                        {formatCompactEur(Math.max(0, item.currentCents) / 100)} su{' '}
                        {formatCompactEur(item.goal.targetCents / 100)}
                      </span>
                    </div>
                    <div className="goal-meta-right">
                      <span className={item.onTrack ? 'goal-estimate' : 'goal-estimate warn'}>
                        {estimateText}
                      </span>
                      <div className="goal-actions">
                        <button
                          type="button"
                          className="goal-action-btn"
                          disabled={goalBusy}
                          onClick={() => openEditGoalForm(item.goal)}
                        >
                          Modifica
                        </button>
                        <button
                          type="button"
                          className="goal-action-btn danger"
                          disabled={goalBusy}
                          onClick={() => void handleDeleteGoal(item.goal.id)}
                        >
                          Elimina
                        </button>
                      </div>
                    </div>
                  </div>
                  <div className="goal-progress-track">
                    <div
                      className="goal-progress-fill"
                      role="progressbar"
                      aria-label={`Progresso ${item.goal.title}: ${item.progressPct}%`}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={item.progressPct}
                      style={{ width: `${item.progressPct}%` }}
                    />
                  </div>
                  <div className="goal-submeta">
                    <span>Scadenza target: {formatIsoDateIt(item.goal.targetDate)}</span>
                    {item.goal.monthlyTargetCents !== undefined && (
                      <span>
                        Contributo pianificato: {formatCents(item.goal.monthlyTargetCents)}/mese
                      </span>
                    )}
                    <span>{item.progressPct}% completato</span>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>

      {copilotAvailable && copilotOpen && (
        <LocalCopilotDrawer
          key="forecast"
          context={copilotContext}
          scopeLabel="Contesto: proiezione e obiettivi"
          onClose={() => {
            onCloseCopilot?.()
            copilotTriggerRef.current?.focus()
          }}
        />
      )}
    </div>
  )
}
