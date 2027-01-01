import { nativeStorage } from './vaultStorage'
import { LocalCopilotDrawer, LocalCopilotTrigger } from './LocalCopilot'
import { LiveStatus } from './LiveStatus'
import { formatPortfolioCopilotScope } from './localCopilotModel'
import { PaginatedList } from './PaginatedList'
import { useEffect, useRef, useState } from 'react'
import { formatEur, formatPac } from './formatters'
import { formatItalianDate } from './formatDate'
import { buildForecastChartGeometry } from './forecastChart'
import { parsePortfolioReport, portfolioTotalCents } from './portfolioReport'
import type { Report } from './portfolioReport'
import { todayIsoDate } from './recurringSchedules'
import {
  computeHoldingMetrics,
  parseDecimalInput,
  mergeImportedReport,
  newManualAccountId,
  ownsReportEntry,
  removeImportedAccount,
  updateManualAccounts,
  validateManualAccountInput,
  validateManualHoldingInput,
} from './manualPortfolio'
import type { ManualHolding, ManualPortfolioAccount, PacFrequency } from './manualPortfolio'
import {
  computeCostBasisMetrics,
  formatScenarioYears,
  roundCents,
  scenarioYears,
} from './revolutPricing'
import { DestructiveConfirm } from './DestructiveConfirm'
import { FormErrorSummary, FormField } from './FormField'
import { useAsyncGuard } from './useAsyncGuard'
import { useFieldErrors } from './useFieldErrors'
import { useFocusHandoff } from './useFocusHandoff'
import { RevolutInvestments } from './RevolutInvestments'
import type { RevolutSnapshot } from './RevolutInvestments'
import { RevolutValuation } from './RevolutValuation'
import type { SavedValuation } from './RevolutValuation'
import './Portfolio.css'

const percent = new Intl.NumberFormat('it-IT', { style: 'percent', maximumFractionDigits: 2 })
const signedPercent = new Intl.NumberFormat('it-IT', {
  style: 'percent',
  maximumFractionDigits: 2,
  signDisplay: 'exceptZero',
})
const quantityFormat = new Intl.NumberFormat('it-IT', { maximumFractionDigits: 6 })
const labels: Record<string, string> = {
  directa: 'Directa',
  revolut: 'Revolut',
  esempio: 'Esempio',
  avverso: 'Avverso',
  favorevole: 'Favorevole',
  invariato: 'Rendimento zero',
}

const reportFieldLabels: Record<string, string> = { report: 'Rapporto JSON' }
const directaFieldLabels: Record<string, string> = { directa: 'CSV Directa' }

const accountFieldLabels: Record<string, string> = {
  name: 'Nome conto',
  as_of: 'Data valutazione',
  cash_eur: 'Liquidità (€)',
  pac_frequency: 'Frequenza PAC',
  pac_amount_eur: 'Importo PAC (€)',
}
const holdingFieldLabels: Record<string, string> = {
  symbol: 'Simbolo / Ticker',
  name: 'Nome titolo',
  quantity: 'Quantità',
  average_cost_eur: 'Prezzo medio (€)',
  current_price_eur: 'Prezzo attuale (€)',
}

type AccountFormDraft = {
  mode: 'create' | 'edit'
  accountId?: string
  name: string
  as_of: string
  cash_eur: string
  pac_frequency: PacFrequency
  pac_amount_eur: string
}

type HoldingFormDraft = {
  mode: 'create' | 'edit'
  accountId: string
  holdingId?: string
  symbol: string
  name: string
  quantity: string
  average_cost_eur: string
  current_price_eur: string
}

type PendingDelete =
  | { kind: 'account'; accountId: string; label: string }
  | { kind: 'holding'; accountId: string; holdingId: string; label: string }

type PendingReplace = {
  next: Report
  source: 'file' | 'monitor'
  fileName?: string
  requestId: number
}

function newAccountDraft(): AccountFormDraft {
  return {
    mode: 'create',
    name: '',
    as_of: todayIsoDate(),
    cash_eur: '0',
    pac_frequency: 'none',
    pac_amount_eur: '0',
  }
}

function editAccountDraft(account: ManualPortfolioAccount): AccountFormDraft {
  return {
    mode: 'edit',
    accountId: account.id,
    name: account.name,
    as_of: account.as_of,
    cash_eur: String(account.cash_eur),
    pac_frequency: account.pac_frequency,
    pac_amount_eur: String(account.pac_amount_eur),
  }
}

function newHoldingDraft(accountId: string): HoldingFormDraft {
  return {
    mode: 'create',
    accountId,
    symbol: '',
    name: '',
    quantity: '',
    average_cost_eur: '',
    current_price_eur: '',
  }
}

function editHoldingDraft(accountId: string, holding: ManualHolding): HoldingFormDraft {
  return {
    mode: 'edit',
    accountId,
    holdingId: holding.id,
    symbol: holding.symbol,
    name: holding.name,
    quantity: String(holding.quantity),
    average_cost_eur: String(holding.average_cost_eur),
    current_price_eur: String(holding.current_price_eur),
  }
}

function pnlClassName(value: number | undefined): string {
  if (value === undefined || value === 0) return ''
  return value > 0 ? 'positive' : 'negative'
}

function formatSignedEur(value: number): string {
  const formatted = formatEur(Math.abs(value))
  if (value > 0) return `+${formatted}`
  if (value < 0) return `-${formatted}`
  return formatEur(0)
}

export function Portfolio({
  showForecast,
  report,
  manualAccounts = [],
  save,
  saveManualPortfolio,
  onNavigate,
  focusHeading = false,
  onFocusHandled,
  isDemo = false,
  onExitDemo,
  onLock,
  onNotify,
  copilotAvailable = false,
  copilotOpen = false,
  onToggleCopilot,
  onCloseCopilot,
  revolutSnapshot,
  revolutValuation,
  saveRevolutSnapshot,
  saveRevolutValuation,
}: {
  showForecast: boolean
  report?: Report
  manualAccounts?: ManualPortfolioAccount[]
  save: (report: Report, manualAccounts?: ManualPortfolioAccount[]) => Promise<void>
  saveManualPortfolio?: (
    manualAccounts: ManualPortfolioAccount[],
    report: Report | undefined,
  ) => Promise<void>
  onNavigate?: (page: string) => void
  isDemo?: boolean
  onExitDemo?: () => void
  focusHeading?: boolean
  onFocusHandled?: () => void
  onLock?: () => void
  onNotify?: (message: string) => void
  copilotAvailable?: boolean
  copilotOpen?: boolean
  onToggleCopilot?: () => void
  onCloseCopilot?: () => void
  revolutSnapshot?: RevolutSnapshot
  revolutValuation?: SavedValuation
  saveRevolutSnapshot?: (snapshot: RevolutSnapshot) => Promise<void>
  saveRevolutValuation?: (
    report: Report,
    saved: SavedValuation,
    manualAccounts?: ManualPortfolioAccount[],
  ) => Promise<void>
}) {
  const [preview, setPreview] = useState<Report>()
  const [pendingReplace, setPendingReplace] = useState<PendingReplace>()
  const { busy, error, errorSeq, clearError, run } = useAsyncGuard('Importazione non riuscita.')
  const headingRef = useRef<HTMLHeadingElement>(null)
  const directaHeadingRef = useRef<HTMLHeadingElement>(null)
  const directaAnalyzeRef = useRef<HTMLButtonElement>(null)
  const requestCounter = useRef(0)
  const fileFormRef = useRef<HTMLFormElement>(null)
  const fileSubmitButtonRef = useRef<HTMLButtonElement>(null)
  const monitorButtonRef = useRef<HTMLButtonElement>(null)
  const [notice, setNotice] = useState({ text: '', seq: 0 })
  const [previewStatus, setPreviewStatus] = useState({ text: '', seq: 0 })
  const copilotTriggerRef = useRef<HTMLButtonElement>(null)
  const [selected, setSelected] = useState('esempio')
  const [directaOpen, setDirectaOpen] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [directaJsonOpen, setDirectaJsonOpen] = useState(false)
  const [drawerNotice, setDrawerNotice] = useState('')
  const [accountDraft, setAccountDraft] = useState<AccountFormDraft | null>(null)
  const [holdingDraft, setHoldingDraft] = useState<HoldingFormDraft | null>(null)
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null)
  const headerTriggerRef = useRef<HTMLButtonElement>(null)
  const lastTriggerRef = useRef<HTMLButtonElement | null>(null)
  const closeDrawerBtnRef = useRef<HTMLButtonElement>(null)
  const [prevShowForecast, setPrevShowForecast] = useState(showForecast)
  const showNotice = (text: string) =>
    setNotice((prev) => ({ text, seq: text ? prev.seq + 1 : prev.seq }))
  // Un solo annuncio per salvataggio: la notifica dell'app, oppure l'avviso nella pagina se manca.
  // La conferma resta visibile anche nel pannello, che copre la notifica della pagina.
  const announceSaved = (text: string) => {
    setDrawerNotice(text)
    if (onNotify) onNotify(text)
    else showNotice(text)
  }
  const announceManual = (text: string) => {
    if (onNotify) onNotify(text)
    else showNotice(text)
  }
  const showPreviewStatus = (text: string) =>
    setPreviewStatus((prev) => ({ text, seq: text ? prev.seq + 1 : prev.seq }))
  if (prevShowForecast !== showForecast) {
    setPrevShowForecast(showForecast)
    clearError()
    setNotice((prev) => ({ text: '', seq: prev.seq }))
    setPreviewStatus((prev) => ({ text: '', seq: prev.seq }))
    setPendingReplace(undefined)
    setDirectaOpen(false)
    setDrawerOpen(false)
    setAccountDraft(null)
    setHoldingDraft(null)
    setPendingDelete(null)
  }
  const reportErrors = useFieldErrors()
  const directaErrors = useFieldErrors()
  const accountErrors = useFieldErrors()
  const holdingErrors = useFieldErrors()
  useFocusHandoff({
    targetRef: headingRef,
    active: focusHeading,
    onHandled: onFocusHandled,
  })
  const directaFocusHandoff = useFocusHandoff({
    targetRef: directaAnalyzeRef,
    fallbackRef: directaHeadingRef,
    ready: !preview && !busy,
  })
  const fileFocusHandoff = useFocusHandoff({
    targetRef: fileSubmitButtonRef,
    ready: !pendingReplace && !busy,
  })
  const monitorFocusHandoff = useFocusHandoff({
    targetRef: monitorButtonRef,
    ready: !pendingReplace && !busy,
  })
  function openDrawer(trigger: HTMLButtonElement) {
    lastTriggerRef.current = trigger
    onCloseCopilot?.()
    setDirectaJsonOpen(!report)
    setDrawerNotice('')
    setPendingReplace(undefined)
    setDrawerOpen(true)
  }

  function closeDrawer() {
    setDrawerOpen(false)
    const target = lastTriggerRef.current
    if (target?.isConnected) target.focus()
    else headerTriggerRef.current?.focus()
  }

  useEffect(() => {
    if (!drawerOpen) return
    closeDrawerBtnRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setDrawerOpen(false)
      const target = lastTriggerRef.current
      if (target?.isConnected) target.focus()
      else headerTriggerRef.current?.focus()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [drawerOpen])

  function saveImported(imported: Report) {
    const merged = mergeImportedReport(imported, report, manualAccounts)
    return save(merged.report, merged.manualAccounts.length ? merged.manualAccounts : undefined)
  }

  function importReport(
    read: () => Promise<string>,
    previewOnly = false,
    restoreDirectaFocus = false,
    successMessage = 'Rapporto investimenti salvato nell’archivio privato.',
    confirmIfExists = false,
  ) {
    return run(async () => {
      showNotice('')
      setDrawerNotice('')
      const next = parsePortfolioReport(await read())
      setPendingReplace(undefined)
      if (previewOnly) {
        setPreview(next)
        if (next.directa_history) {
          showPreviewStatus(
            `Anteprima Directa pronta: ${formatEur(next.config.accounts.directa.initial_eur)} al ${formatItalianDate(next.directa_history.through)}, ${next.directa_history.valuations} valorizzazioni, ${next.directa_history.movements.length} movimenti.`,
          )
        }
      } else if (confirmIfExists && report) {
        askReplace({ next, source: 'monitor' })
      } else {
        await saveImported(next)
        if (restoreDirectaFocus) directaFocusHandoff.arm()
        setPreview(undefined)
        showPreviewStatus('')
        announceSaved(successMessage)
      }
    })
  }
  function askReplace(request: Omit<PendingReplace, 'requestId'>) {
    requestCounter.current += 1
    setPreview(undefined)
    showPreviewStatus('')
    setPendingReplace({ ...request, requestId: requestCounter.current })
  }
  function finishPendingReplace(source: PendingReplace['source']) {
    const handoff = source === 'monitor' ? monitorFocusHandoff : fileFocusHandoff
    handoff.arm()
    setPendingReplace(undefined)
  }
  function confirmPendingReplace() {
    if (!pendingReplace) return
    const target = pendingReplace
    void run(async () => {
      showNotice('')
      setDrawerNotice('')
      await saveImported(target.next)
      finishPendingReplace(target.source)
      reportErrors.clearErrors()
      if (target.source === 'file') fileFormRef.current?.reset()
      announceSaved('Rapporto investimenti aggiornato nell’archivio privato.')
    })
  }
  function persistManual(
    nextManualAccounts: ManualPortfolioAccount[],
    message: string,
    onSuccess: () => void,
  ) {
    if (!saveManualPortfolio) return
    void run(
      async () => {
        showNotice('')
        const next = updateManualAccounts(manualAccounts, nextManualAccounts, report)
        await saveManualPortfolio(next.manualAccounts, next.report)
        onSuccess()
        announceManual(message)
      },
      { fallbackError: 'Salvataggio del portafoglio manuale non riuscito.' },
    )
  }

  function submitAccountForm(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!accountDraft) return
    const parsedCash = parseDecimalInput(accountDraft.cash_eur)
    const parsedPac =
      accountDraft.pac_frequency === 'none' ? 0 : parseDecimalInput(accountDraft.pac_amount_eur)
    const input = {
      name: accountDraft.name.trim(),
      as_of: accountDraft.as_of.trim(),
      cash_eur: parsedCash,
      pac_frequency: accountDraft.pac_frequency,
      pac_amount_eur: parsedPac,
    }
    const validationErrors = validateManualAccountInput(input)
    if (Object.keys(validationErrors).length > 0) {
      clearError()
      accountErrors.setErrors(validationErrors)
      return
    }
    accountErrors.clearErrors()
    const nextManualAccounts =
      accountDraft.mode === 'create'
        ? [
            ...manualAccounts,
            {
              id: newManualAccountId(),
              name: input.name,
              as_of: input.as_of,
              cash_eur: roundCents(input.cash_eur),
              pac_frequency: input.pac_frequency,
              pac_amount_eur: input.pac_frequency === 'none' ? 0 : roundCents(input.pac_amount_eur),
              holdings: [],
            },
          ]
        : manualAccounts.map((account) =>
            account.id === accountDraft.accountId
              ? {
                  ...account,
                  name: input.name,
                  as_of: input.as_of,
                  cash_eur: roundCents(input.cash_eur),
                  pac_frequency: input.pac_frequency,
                  pac_amount_eur:
                    input.pac_frequency === 'none' ? 0 : roundCents(input.pac_amount_eur),
                }
              : account,
          )
    persistManual(
      nextManualAccounts,
      accountDraft.mode === 'create' ? 'Conto manuale creato.' : 'Conto manuale aggiornato.',
      () => {
        setAccountDraft(null)
        accountErrors.clearAll()
      },
    )
  }

  function submitHoldingForm(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!holdingDraft) return
    const input = {
      symbol: holdingDraft.symbol.trim().toUpperCase(),
      name: holdingDraft.name.trim(),
      quantity: parseDecimalInput(holdingDraft.quantity),
      average_cost_eur: parseDecimalInput(holdingDraft.average_cost_eur),
      current_price_eur: parseDecimalInput(holdingDraft.current_price_eur),
    }
    const validationErrors = validateManualHoldingInput(input)
    if (Object.keys(validationErrors).length > 0) {
      clearError()
      holdingErrors.setErrors(validationErrors)
      return
    }
    holdingErrors.clearErrors()
    const nextHolding: ManualHolding = {
      id:
        holdingDraft.mode === 'edit' && holdingDraft.holdingId
          ? holdingDraft.holdingId
          : crypto.randomUUID(),
      symbol: input.symbol,
      name: input.name,
      quantity: input.quantity,
      average_cost_eur: input.average_cost_eur,
      current_price_eur: input.current_price_eur,
    }
    const nextManualAccounts = manualAccounts.map((account) => {
      if (account.id !== holdingDraft.accountId) return account
      const holdings =
        holdingDraft.mode === 'create'
          ? [...account.holdings, nextHolding]
          : account.holdings.map((h) => (h.id === nextHolding.id ? nextHolding : h))
      return { ...account, holdings }
    })
    persistManual(
      nextManualAccounts,
      holdingDraft.mode === 'create' ? 'Titolo aggiunto.' : 'Titolo aggiornato.',
      () => {
        setHoldingDraft(null)
        holdingErrors.clearAll()
      },
    )
  }

  function confirmDelete() {
    if (!pendingDelete) return
    const target = pendingDelete
    if (report && target.kind === 'account' && !manualById.has(target.accountId)) {
      if (!saveManualPortfolio) return
      void run(
        async () => {
          const next = removeImportedAccount(target.accountId, report, manualAccounts)
          await saveManualPortfolio(next.manualAccounts, next.report)
          setPendingDelete(null)
          announceManual('Conto eliminato.')
        },
        { fallbackError: 'Eliminazione del conto non riuscita.' },
      )
      return
    }
    const nextManualAccounts =
      target.kind === 'account'
        ? manualAccounts.filter((account) => account.id !== target.accountId)
        : manualAccounts.map((account) =>
            account.id === target.accountId
              ? { ...account, holdings: account.holdings.filter((h) => h.id !== target.holdingId) }
              : account,
          )
    persistManual(
      nextManualAccounts,
      target.kind === 'account' ? 'Conto eliminato.' : 'Titolo eliminato.',
      () => {
        setPendingDelete(null)
        if (target.kind === 'account' && accountDraft?.accountId === target.accountId)
          setAccountDraft(null)
        if (
          holdingDraft?.accountId === target.accountId &&
          (target.kind === 'account' || holdingDraft.holdingId === target.holdingId)
        ) {
          setHoldingDraft(null)
        }
      },
    )
  }

  const manualById = new Map(
    manualAccounts
      .filter((account) => ownsReportEntry(report, account))
      .map((account) => [account.id, account]),
  )
  const accounts = Object.entries(report?.config.accounts ?? {})
  const scenarioKey =
    report && Object.hasOwn(report.results, selected)
      ? selected
      : Object.keys(report?.results ?? {})[0]
  const scenario = report?.results[scenarioKey]
  const initialCents = report ? portfolioTotalCents(report) : 0
  const initial = initialCents / 100
  // The total to review includes the accounts that the import keeps.
  const pendingTotalCents = pendingReplace
    ? portfolioTotalCents(mergeImportedReport(pendingReplace.next, report, manualAccounts).report)
    : 0
  const directaUpdate: Report | undefined = preview?.directa_history && {
    ...preview,
    config: { ...preview.config, currency: 'EUR' },
  }
  const directaTotalCents = directaUpdate
    ? portfolioTotalCents(mergeImportedReport(directaUpdate, report, manualAccounts).report)
    : 0
  const accountsWithCostBasis = accounts.filter(
    ([, account]) => account.cost_basis_eur !== undefined,
  )
  const hasAnyCostBasis = accountsWithCostBasis.length > 0
  const hasPartialCostBasis = hasAnyCostBasis && accountsWithCostBasis.length < accounts.length
  const totalCostBasis = hasAnyCostBasis
    ? roundCents(
        accountsWithCostBasis.reduce((sum, [, account]) => sum + (account.cost_basis_eur ?? 0), 0),
      )
    : undefined
  const totalMarketForCostBasis = hasAnyCostBasis
    ? roundCents(accountsWithCostBasis.reduce((sum, [, account]) => sum + account.initial_eur, 0))
    : undefined
  const totalPerformance =
    totalCostBasis !== undefined && totalMarketForCostBasis !== undefined
      ? computeCostBasisMetrics(totalMarketForCostBasis, totalCostBasis)
      : undefined

  const path = scenario?.path ?? []
  const chart = buildForecastChartGeometry(path)

  function handleCloseCopilot() {
    onCloseCopilot?.()
    copilotTriggerRef.current?.focus()
  }

  return (
    <>
      <header className="topbar">
        <div>
          <h1 ref={headingRef} tabIndex={-1}>
            {showForecast ? 'Previsioni' : 'Portafoglio'}
          </h1>
          <p>
            {isDemo
              ? 'Modalità esempio · dati in memoria non salvati'
              : 'Rapporto salvato nell’archivio privato'}
          </p>
        </div>
        {onLock && (
          <button
            type="button"
            className="quiet-button lock-archive-button"
            disabled={busy}
            onClick={onLock}
          >
            <svg
              aria-hidden="true"
              className="button-icon"
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="4" y="10" width="16" height="11" rx="2" />
              <path d="M8 10V7a4 4 0 0 1 8 0v3M12 15v2" />
            </svg>
            <span>Blocca archivio</span>
          </button>
        )}
        {(!showForecast || (copilotAvailable && onToggleCopilot)) && (
          <div className="topbar-actions">
            {!showForecast && (
              <button
                ref={headerTriggerRef}
                type="button"
                className="connect"
                aria-haspopup="dialog"
                aria-expanded={drawerOpen}
                aria-controls={drawerOpen ? 'portfolio-import-drawer' : undefined}
                onClick={(event) => openDrawer(event.currentTarget)}
              >
                Aggiorna dati
              </button>
            )}
            {copilotAvailable && onToggleCopilot && (
              <LocalCopilotTrigger
                open={copilotOpen}
                onToggle={onToggleCopilot}
                buttonRef={copilotTriggerRef}
              />
            )}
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
            <button type="button" className="demo-banner-cta" disabled={busy} onClick={onExitDemo}>
              Crea il tuo archivio
            </button>
          )}
        </div>
      )}
      <LiveStatus
        politeness="assertive"
        message={error}
        announcementKey={errorSeq}
        visuallyHidden
      />
      <LiveStatus
        politeness="polite"
        visuallyHidden
        message={notice.text}
        announcementKey={notice.seq}
      />
      <LiveStatus
        politeness="polite"
        visuallyHidden
        message={previewStatus.text}
        announcementKey={previewStatus.seq}
      />
      {error && !drawerOpen && <p className="operational-alert">{error}</p>}
      {!showForecast && saveManualPortfolio && (
        <article className="panel investment-panel">
          <div className="panel-heading">
            <div>
              <h2>Portafoglio manuale</h2>
              <p>
                Gestisci conti, titoli, costo di carico, liquidità e PAC direttamente nell’archivio
                cifrato, senza script esterni.
              </p>
            </div>
            {accountDraft?.mode !== 'create' && (
              <button
                type="button"
                className="connect"
                disabled={busy}
                onClick={() => {
                  accountErrors.clearAll()
                  setHoldingDraft(null)
                  setPendingDelete(null)
                  setAccountDraft(newAccountDraft())
                }}
              >
                Nuovo conto manuale
              </button>
            )}
          </div>

          {accountDraft?.mode === 'create' && (
            <form noValidate className="manual-form" onSubmit={submitAccountForm}>
              <h3>Nuovo conto manuale</h3>
              <FormErrorSummary
                errors={accountErrors.errors}
                fieldLabels={accountFieldLabels}
                fieldId={accountErrors.fieldId}
                submitCount={accountErrors.submitCount}
              />
              <div className="manual-form-grid">
                <FormField
                  label="Nome conto"
                  id={accountErrors.fieldId('name')}
                  error={accountErrors.errors.name}
                >
                  {(props) => (
                    <input
                      {...props}
                      type="text"
                      name="name"
                      placeholder="es. Directa ETF"
                      value={accountDraft.name}
                      disabled={busy}
                      onChange={(e) => {
                        setAccountDraft((d) => (d ? { ...d, name: e.target.value } : d))
                        accountErrors.clearField('name')
                      }}
                    />
                  )}
                </FormField>
                <FormField
                  label="Data valutazione"
                  id={accountErrors.fieldId('as_of')}
                  error={accountErrors.errors.as_of}
                >
                  {(props) => (
                    <input
                      {...props}
                      type="date"
                      name="as_of"
                      value={accountDraft.as_of}
                      disabled={busy}
                      onChange={(e) => {
                        setAccountDraft((d) => (d ? { ...d, as_of: e.target.value } : d))
                        accountErrors.clearField('as_of')
                      }}
                    />
                  )}
                </FormField>
                <FormField
                  label="Liquidità (€)"
                  id={accountErrors.fieldId('cash_eur')}
                  error={accountErrors.errors.cash_eur}
                >
                  {(props) => (
                    <input
                      {...props}
                      type="number"
                      inputMode="decimal"
                      step="0.01"
                      min="0"
                      name="cash_eur"
                      value={accountDraft.cash_eur}
                      disabled={busy}
                      onChange={(e) => {
                        setAccountDraft((d) => (d ? { ...d, cash_eur: e.target.value } : d))
                        accountErrors.clearField('cash_eur')
                      }}
                    />
                  )}
                </FormField>
                <FormField
                  label="Frequenza PAC"
                  id={accountErrors.fieldId('pac_frequency')}
                  error={accountErrors.errors.pac_frequency}
                >
                  {(props) => (
                    <select
                      {...props}
                      name="pac_frequency"
                      value={accountDraft.pac_frequency}
                      disabled={busy}
                      onChange={(e) => {
                        const freq = e.target.value as PacFrequency
                        setAccountDraft((d) =>
                          d
                            ? {
                                ...d,
                                pac_frequency: freq,
                                pac_amount_eur: freq === 'none' ? '0' : d.pac_amount_eur,
                              }
                            : d,
                        )
                        accountErrors.clearField('pac_frequency')
                        accountErrors.clearField('pac_amount_eur')
                      }}
                    >
                      <option value="none">Nessun PAC</option>
                      <option value="monthly">Mensile</option>
                      <option value="weekly">Settimanale</option>
                    </select>
                  )}
                </FormField>
                {accountDraft.pac_frequency !== 'none' && (
                  <FormField
                    label="Importo PAC (€)"
                    id={accountErrors.fieldId('pac_amount_eur')}
                    error={accountErrors.errors.pac_amount_eur}
                  >
                    {(props) => (
                      <input
                        {...props}
                        type="number"
                        inputMode="decimal"
                        step="0.01"
                        min="0"
                        name="pac_amount_eur"
                        value={accountDraft.pac_amount_eur}
                        disabled={busy}
                        onChange={(e) => {
                          setAccountDraft((d) => (d ? { ...d, pac_amount_eur: e.target.value } : d))
                          accountErrors.clearField('pac_amount_eur')
                        }}
                      />
                    )}
                  </FormField>
                )}
              </div>
              <div className="manual-actions">
                <button type="submit" className="connect" disabled={busy}>
                  Salva conto
                </button>
                <button
                  type="button"
                  className="quiet-button"
                  disabled={busy}
                  onClick={() => {
                    setAccountDraft(null)
                    accountErrors.clearAll()
                  }}
                >
                  Annulla
                </button>
              </div>
            </form>
          )}
        </article>
      )}

      {!report &&
        (showForecast ? (
          <article className="panel investment-panel guided-empty-state">
            <h2>Nessun rapporto per le previsioni</h2>
            <p>
              Le previsioni a cinque anni richiedono un rapporto investimenti. Crea un conto manuale
              oppure carica un file JSON o un CSV Directa
              {onNavigate ? ' dalla sezione Portafoglio.' : ' in Portafoglio.'}
            </p>
            {onNavigate && (
              <button type="button" className="connect" onClick={() => onNavigate('Portafoglio')}>
                Vai a Portafoglio
              </button>
            )}
          </article>
        ) : (
          <article className="panel investment-panel portfolio-empty-state">
            <h2>Nessun rapporto salvato</h2>
            <p>
              Crea un conto manuale oppure importa il rapporto JSON, il CSV patrimoniale Directa o
              gli estratti Revolut per visualizzare saldi e scenari a cinque anni.
            </p>
            <div className="drawer-inline-actions">
              <button
                type="button"
                className="connect"
                onClick={(event) => openDrawer(event.currentTarget)}
              >
                Aggiorna dati
              </button>
            </div>
          </article>
        ))}
      {report && (
        <>
          {!showForecast && (
            <>
              <article className="panel investment-panel">
                <h2>Totale investimenti</h2>
                <strong className="investment-total">{formatEur(initial)}</strong>
                <div className="portfolio-metrics">
                  <div className="portfolio-metric">
                    <span>Costo di carico</span>
                    <strong>
                      {totalCostBasis !== undefined ? formatEur(totalCostBasis) : 'Non disponibile'}
                    </strong>
                  </div>
                  <div className="portfolio-metric">
                    <span>Plus/minusvalenza non realizzata</span>
                    <strong className={pnlClassName(totalPerformance?.unrealized_gain_eur)}>
                      {totalPerformance !== undefined
                        ? formatSignedEur(totalPerformance.unrealized_gain_eur)
                        : 'Non disponibile'}
                    </strong>
                  </div>
                  <div className="portfolio-metric">
                    <span>Rendimento</span>
                    <strong className={pnlClassName(totalPerformance?.return_pct)}>
                      {totalPerformance?.return_pct !== undefined
                        ? signedPercent.format(totalPerformance.return_pct)
                        : 'Non disponibile'}
                    </strong>
                  </div>
                </div>
                {hasPartialCostBasis && (
                  <p className="portfolio-note">
                    Costo di carico e P&amp;L calcolati sui soli conti con dati di acquisto
                    disponibili.
                  </p>
                )}
                <p>
                  Somma delle ultime valorizzazioni dei soli conti di investimento. Conti bancari e
                  spazi condivisi sono riepilogati in{' '}
                  {onNavigate ? (
                    <button
                      type="button"
                      className="inline-nav-link"
                      onClick={() => onNavigate('Panoramica')}
                    >
                      Panoramica
                    </button>
                  ) : (
                    'Panoramica'
                  )}
                  .
                </p>
              </article>
              <div className="investment-accounts">
                {accounts.map(([key, account]) => {
                  const manual = manualById.get(key)
                  const accountTitle = account.label ?? labels[key] ?? key
                  const pacText = formatPac(account)
                  const isEditingThisAccount =
                    accountDraft?.mode === 'edit' && accountDraft.accountId === key
                  const isEditingHoldingHere = holdingDraft?.accountId === key
                  const deleteTargetHere =
                    pendingDelete && pendingDelete.accountId === key ? pendingDelete : null

                  return (
                    <article
                      className={`panel investment-panel${manual ? ' manual-account-card' : ''}`}
                      key={key}
                    >
                      <div className="account-card-head">
                        <div>
                          <h2>{accountTitle}</h2>
                          <strong className="investment-total">
                            {formatEur(account.initial_eur)}
                          </strong>
                        </div>
                        {manual && saveManualPortfolio && (
                          <div className="manual-actions">
                            <button
                              type="button"
                              className="quiet-button"
                              disabled={busy}
                              onClick={() => {
                                holdingErrors.clearAll()
                                setAccountDraft(null)
                                setPendingDelete(null)
                                setHoldingDraft(newHoldingDraft(manual.id))
                              }}
                            >
                              Aggiungi titolo
                            </button>
                            <button
                              type="button"
                              className="quiet-button"
                              disabled={busy}
                              onClick={() => {
                                accountErrors.clearAll()
                                setHoldingDraft(null)
                                setPendingDelete(null)
                                setAccountDraft(editAccountDraft(manual))
                              }}
                            >
                              Modifica conto
                            </button>
                            <button
                              type="button"
                              className="quiet-button danger-button"
                              disabled={busy}
                              onClick={() => {
                                setAccountDraft(null)
                                setHoldingDraft(null)
                                setPendingDelete({
                                  kind: 'account',
                                  accountId: manual.id,
                                  label: manual.name,
                                })
                              }}
                            >
                              Elimina
                            </button>
                          </div>
                        )}
                        {!manual && saveManualPortfolio && (
                          <div className="manual-actions">
                            <button
                              type="button"
                              className="quiet-button danger-button"
                              disabled={busy}
                              onClick={() => {
                                setAccountDraft(null)
                                setHoldingDraft(null)
                                setPendingDelete({
                                  kind: 'account',
                                  accountId: key,
                                  label: accountTitle,
                                })
                              }}
                            >
                              Elimina
                            </button>
                          </div>
                        )}
                      </div>

                      <p>
                        {key === 'revolut' ? 'Stima' : 'Valorizzazione'} al{' '}
                        {formatItalianDate(account.as_of)} · {pacText}
                      </p>
                      {manual && (
                        <p>
                          Liquidità: <strong>{formatEur(manual.cash_eur)}</strong>
                        </p>
                      )}

                      <div className="account-metrics">
                        <span>
                          Costo di carico:{' '}
                          <strong>
                            {account.cost_basis_eur !== undefined
                              ? formatEur(account.cost_basis_eur)
                              : 'Non disponibile'}
                          </strong>
                        </span>
                        <span>
                          P&amp;L:{' '}
                          <strong className={pnlClassName(account.unrealized_gain_eur)}>
                            {account.unrealized_gain_eur !== undefined
                              ? formatSignedEur(account.unrealized_gain_eur)
                              : 'Non disponibile'}
                          </strong>
                        </span>
                        <span>
                          Rendimento:{' '}
                          <strong className={pnlClassName(account.return_pct)}>
                            {account.return_pct !== undefined
                              ? signedPercent.format(account.return_pct)
                              : 'Non disponibile'}
                          </strong>
                        </span>
                      </div>

                      {deleteTargetHere && (
                        <div
                          className="delete-confirm-box"
                          role="group"
                          aria-label="Conferma eliminazione"
                        >
                          <p>
                            {deleteTargetHere.kind === 'account' && !manual
                              ? `Confermi l’eliminazione del conto «${deleteTargetHere.label}» dal portafoglio? Tornerà se importi un rapporto che lo contiene.`
                              : deleteTargetHere.kind === 'account'
                                ? `Confermi l’eliminazione del conto «${deleteTargetHere.label}» e di tutti i suoi titoli?`
                                : `Confermi l’eliminazione del titolo «${deleteTargetHere.label}»?`}
                          </p>
                          <div className="manual-actions">
                            <button
                              type="button"
                              className="connect danger-solid"
                              disabled={busy}
                              onClick={confirmDelete}
                            >
                              Conferma eliminazione
                            </button>
                            <button
                              type="button"
                              className="quiet-button"
                              disabled={busy}
                              onClick={() => setPendingDelete(null)}
                            >
                              Annulla
                            </button>
                          </div>
                        </div>
                      )}

                      {isEditingThisAccount && accountDraft && (
                        <form noValidate className="manual-form" onSubmit={submitAccountForm}>
                          <h3>Modifica conto</h3>
                          <FormErrorSummary
                            errors={accountErrors.errors}
                            fieldLabels={accountFieldLabels}
                            fieldId={accountErrors.fieldId}
                            submitCount={accountErrors.submitCount}
                          />
                          <div className="manual-form-grid">
                            <FormField
                              label="Nome conto"
                              id={accountErrors.fieldId('name')}
                              error={accountErrors.errors.name}
                            >
                              {(props) => (
                                <input
                                  {...props}
                                  type="text"
                                  name="name"
                                  value={accountDraft.name}
                                  disabled={busy}
                                  onChange={(e) => {
                                    setAccountDraft((d) => (d ? { ...d, name: e.target.value } : d))
                                    accountErrors.clearField('name')
                                  }}
                                />
                              )}
                            </FormField>
                            <FormField
                              label="Data valutazione"
                              id={accountErrors.fieldId('as_of')}
                              error={accountErrors.errors.as_of}
                            >
                              {(props) => (
                                <input
                                  {...props}
                                  type="date"
                                  name="as_of"
                                  value={accountDraft.as_of}
                                  disabled={busy}
                                  onChange={(e) => {
                                    setAccountDraft((d) =>
                                      d ? { ...d, as_of: e.target.value } : d,
                                    )
                                    accountErrors.clearField('as_of')
                                  }}
                                />
                              )}
                            </FormField>
                            <FormField
                              label="Liquidità (€)"
                              id={accountErrors.fieldId('cash_eur')}
                              error={accountErrors.errors.cash_eur}
                            >
                              {(props) => (
                                <input
                                  {...props}
                                  type="number"
                                  inputMode="decimal"
                                  step="0.01"
                                  min="0"
                                  name="cash_eur"
                                  value={accountDraft.cash_eur}
                                  disabled={busy}
                                  onChange={(e) => {
                                    setAccountDraft((d) =>
                                      d ? { ...d, cash_eur: e.target.value } : d,
                                    )
                                    accountErrors.clearField('cash_eur')
                                  }}
                                />
                              )}
                            </FormField>
                            <FormField
                              label="Frequenza PAC"
                              id={accountErrors.fieldId('pac_frequency')}
                              error={accountErrors.errors.pac_frequency}
                            >
                              {(props) => (
                                <select
                                  {...props}
                                  name="pac_frequency"
                                  value={accountDraft.pac_frequency}
                                  disabled={busy}
                                  onChange={(e) => {
                                    const freq = e.target.value as PacFrequency
                                    setAccountDraft((d) =>
                                      d
                                        ? {
                                            ...d,
                                            pac_frequency: freq,
                                            pac_amount_eur:
                                              freq === 'none' ? '0' : d.pac_amount_eur,
                                          }
                                        : d,
                                    )
                                    accountErrors.clearField('pac_frequency')
                                    accountErrors.clearField('pac_amount_eur')
                                  }}
                                >
                                  <option value="none">Nessun PAC</option>
                                  <option value="monthly">Mensile</option>
                                  <option value="weekly">Settimanale</option>
                                </select>
                              )}
                            </FormField>
                            {accountDraft.pac_frequency !== 'none' && (
                              <FormField
                                label="Importo PAC (€)"
                                id={accountErrors.fieldId('pac_amount_eur')}
                                error={accountErrors.errors.pac_amount_eur}
                              >
                                {(props) => (
                                  <input
                                    {...props}
                                    type="number"
                                    inputMode="decimal"
                                    step="0.01"
                                    min="0"
                                    name="pac_amount_eur"
                                    value={accountDraft.pac_amount_eur}
                                    disabled={busy}
                                    onChange={(e) => {
                                      setAccountDraft((d) =>
                                        d ? { ...d, pac_amount_eur: e.target.value } : d,
                                      )
                                      accountErrors.clearField('pac_amount_eur')
                                    }}
                                  />
                                )}
                              </FormField>
                            )}
                          </div>
                          <div className="manual-actions">
                            <button type="submit" className="connect" disabled={busy}>
                              Salva modifiche
                            </button>
                            <button
                              type="button"
                              className="quiet-button"
                              disabled={busy}
                              onClick={() => {
                                setAccountDraft(null)
                                accountErrors.clearAll()
                              }}
                            >
                              Annulla
                            </button>
                          </div>
                        </form>
                      )}

                      {isEditingHoldingHere && holdingDraft && (
                        <form noValidate className="manual-form" onSubmit={submitHoldingForm}>
                          <h3>
                            {holdingDraft.mode === 'create' ? 'Aggiungi titolo' : 'Modifica titolo'}
                          </h3>
                          <FormErrorSummary
                            errors={holdingErrors.errors}
                            fieldLabels={holdingFieldLabels}
                            fieldId={holdingErrors.fieldId}
                            submitCount={holdingErrors.submitCount}
                          />
                          <div className="manual-form-grid">
                            <FormField
                              label="Simbolo / Ticker"
                              id={holdingErrors.fieldId('symbol')}
                              error={holdingErrors.errors.symbol}
                            >
                              {(props) => (
                                <input
                                  {...props}
                                  type="text"
                                  name="symbol"
                                  placeholder="es. VWCE"
                                  value={holdingDraft.symbol}
                                  disabled={busy}
                                  onChange={(e) => {
                                    setHoldingDraft((d) =>
                                      d ? { ...d, symbol: e.target.value } : d,
                                    )
                                    holdingErrors.clearField('symbol')
                                  }}
                                />
                              )}
                            </FormField>
                            <FormField
                              label="Nome titolo (opzionale)"
                              id={holdingErrors.fieldId('name')}
                              error={holdingErrors.errors.name}
                            >
                              {(props) => (
                                <input
                                  {...props}
                                  type="text"
                                  name="name"
                                  placeholder="es. Vanguard FTSE All-World"
                                  value={holdingDraft.name}
                                  disabled={busy}
                                  onChange={(e) => {
                                    setHoldingDraft((d) => (d ? { ...d, name: e.target.value } : d))
                                    holdingErrors.clearField('name')
                                  }}
                                />
                              )}
                            </FormField>
                            <FormField
                              label="Quantità"
                              id={holdingErrors.fieldId('quantity')}
                              error={holdingErrors.errors.quantity}
                            >
                              {(props) => (
                                <input
                                  {...props}
                                  type="number"
                                  inputMode="decimal"
                                  step="any"
                                  min="0"
                                  name="quantity"
                                  value={holdingDraft.quantity}
                                  disabled={busy}
                                  onChange={(e) => {
                                    setHoldingDraft((d) =>
                                      d ? { ...d, quantity: e.target.value } : d,
                                    )
                                    holdingErrors.clearField('quantity')
                                  }}
                                />
                              )}
                            </FormField>
                            <FormField
                              label="Prezzo medio (€)"
                              id={holdingErrors.fieldId('average_cost_eur')}
                              error={holdingErrors.errors.average_cost_eur}
                            >
                              {(props) => (
                                <input
                                  {...props}
                                  type="number"
                                  inputMode="decimal"
                                  step="any"
                                  min="0"
                                  name="average_cost_eur"
                                  value={holdingDraft.average_cost_eur}
                                  disabled={busy}
                                  onChange={(e) => {
                                    setHoldingDraft((d) =>
                                      d ? { ...d, average_cost_eur: e.target.value } : d,
                                    )
                                    holdingErrors.clearField('average_cost_eur')
                                  }}
                                />
                              )}
                            </FormField>
                            <FormField
                              label="Prezzo attuale (€)"
                              id={holdingErrors.fieldId('current_price_eur')}
                              error={holdingErrors.errors.current_price_eur}
                            >
                              {(props) => (
                                <input
                                  {...props}
                                  type="number"
                                  inputMode="decimal"
                                  step="any"
                                  min="0"
                                  name="current_price_eur"
                                  value={holdingDraft.current_price_eur}
                                  disabled={busy}
                                  onChange={(e) => {
                                    setHoldingDraft((d) =>
                                      d ? { ...d, current_price_eur: e.target.value } : d,
                                    )
                                    holdingErrors.clearField('current_price_eur')
                                  }}
                                />
                              )}
                            </FormField>
                          </div>
                          <div className="manual-actions">
                            <button type="submit" className="connect" disabled={busy}>
                              Salva titolo
                            </button>
                            <button
                              type="button"
                              className="quiet-button"
                              disabled={busy}
                              onClick={() => {
                                setHoldingDraft(null)
                                holdingErrors.clearAll()
                              }}
                            >
                              Annulla
                            </button>
                          </div>
                        </form>
                      )}

                      {manual &&
                        (manual.holdings.length > 0 ? (
                          <div className="holdings-table-wrap">
                            <table className="holdings-table">
                              <thead>
                                <tr>
                                  <th>Titolo</th>
                                  <th>Quantità</th>
                                  <th>Prezzo medio</th>
                                  <th>Prezzo attuale</th>
                                  <th>Valore</th>
                                  <th>Costo</th>
                                  <th>P&amp;L</th>
                                  <th>Rendimento</th>
                                  <th>Azioni</th>
                                </tr>
                              </thead>
                              <tbody>
                                {manual.holdings.map((holding) => {
                                  const metrics = computeHoldingMetrics(holding)
                                  return (
                                    <tr key={holding.id}>
                                      <td>
                                        <strong>{holding.symbol}</strong>
                                        {holding.name && (
                                          <small className="holding-name">{holding.name}</small>
                                        )}
                                      </td>
                                      <td>{quantityFormat.format(holding.quantity)}</td>
                                      <td>{formatEur(holding.average_cost_eur)}</td>
                                      <td>{formatEur(holding.current_price_eur)}</td>
                                      <td>{formatEur(metrics.market_value_eur)}</td>
                                      <td>{formatEur(metrics.cost_basis_eur)}</td>
                                      <td className={pnlClassName(metrics.unrealized_gain_eur)}>
                                        {formatSignedEur(metrics.unrealized_gain_eur)}
                                      </td>
                                      <td className={pnlClassName(metrics.return_pct)}>
                                        {metrics.return_pct !== undefined
                                          ? signedPercent.format(metrics.return_pct)
                                          : 'Non disponibile'}
                                      </td>
                                      <td>
                                        <div className="holding-row-actions">
                                          <button
                                            type="button"
                                            className="quiet-button"
                                            disabled={busy}
                                            onClick={() => {
                                              holdingErrors.clearAll()
                                              setAccountDraft(null)
                                              setPendingDelete(null)
                                              setHoldingDraft(editHoldingDraft(manual.id, holding))
                                            }}
                                          >
                                            Modifica
                                          </button>
                                          <button
                                            type="button"
                                            className="quiet-button danger-button"
                                            disabled={busy}
                                            onClick={() => {
                                              setAccountDraft(null)
                                              setHoldingDraft(null)
                                              setPendingDelete({
                                                kind: 'holding',
                                                accountId: manual.id,
                                                holdingId: holding.id,
                                                label: holding.symbol,
                                              })
                                            }}
                                          >
                                            Elimina
                                          </button>
                                        </div>
                                      </td>
                                    </tr>
                                  )
                                })}
                              </tbody>
                            </table>
                          </div>
                        ) : (
                          <p className="portfolio-note">
                            Nessun titolo registrato in questo conto. Usa «Aggiungi titolo» per
                            inserirne uno.
                          </p>
                        ))}
                    </article>
                  )
                })}
              </div>
              {report.directa_history && (
                <details
                  className="panel investment-panel"
                  onToggle={(event) => setDirectaOpen(event.currentTarget.open)}
                >
                  <summary>
                    Storico Directa · {report.directa_history.movements.length} movimenti
                  </summary>
                  <p>
                    Valorizzazioni dal {formatItalianDate(report.directa_history.from)} al{' '}
                    {formatItalianDate(report.directa_history.through)}.
                  </p>
                  {directaOpen && (
                    <PaginatedList
                      items={report.directa_history.movements}
                      resetKey={report.directa_history}
                      getKey={(_, index) => index}
                      renderItem={(m) => (
                        <>
                          {formatItalianDate(m.date)} · {m.description} · {formatEur(m.amount)}
                        </>
                      )}
                    />
                  )}
                </details>
              )}
              {report.audit.snapshot_cash_difference_eur !== null &&
                report.audit.snapshot_cash_difference_eur !== 0 && (
                  <p>
                    Da riconciliare: {formatEur(report.audit.snapshot_cash_difference_eur)} di
                    differenza di liquidità tra PDF e CSV Directa.
                  </p>
                )}
            </>
          )}
          {scenario && (
            <article className="panel investment-panel forecast-card">
              <div className="panel-heading forecast-card-header">
                <div>
                  <h2>
                    Scenari a {formatScenarioYears(scenarioYears({ [scenarioKey]: scenario }))}
                  </h2>
                  <p>Ipotesi di rendimento con i PAC configurati</p>
                </div>
                <label className="forecast-scenario-select">
                  <span>Scenario</span>
                  <select
                    aria-label="Scenario"
                    value={scenarioKey}
                    onChange={(event) => setSelected(event.target.value)}
                  >
                    {Object.keys(report.results).map((key) => (
                      <option key={key} value={key}>
                        {labels[key] ?? key}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="forecast-summary">
                <strong className="investment-total">{formatEur(scenario.final.total_eur)}</strong>
                <p className="forecast-subtitle">
                  Valore ipotetico al {formatItalianDate(scenario.final.date)} ·{' '}
                  {Object.entries(scenario.rates)
                    .map(
                      ([key, rate]) =>
                        `${report.config.accounts[key]?.label ?? labels[key] ?? key} ${percent.format(rate)} annuo`,
                    )
                    .join(' · ')}
                </p>
              </div>
              <div className="forecast-chart-wrap">
                <svg
                  className="forecast-svg"
                  viewBox={`0 0 ${chart.width} ${chart.height}`}
                  role="img"
                  aria-label={`Andamento dello scenario ${labels[scenarioKey] ?? scenarioKey} e del capitale senza rendimento`}
                >
                  <g className="forecast-axis-group">
                    {chart.yTicks.map((tick) => (
                      <g key={tick.value}>
                        <line
                          x1={chart.plotLeft}
                          x2={chart.plotRight}
                          y1={tick.y}
                          y2={tick.y}
                          stroke={tick.value === 0 ? '#d9ddd7' : '#eceee9'}
                          strokeWidth="1"
                        />
                        <text
                          x={chart.plotLeft - 10}
                          y={tick.y + 4}
                          textAnchor="end"
                          className="forecast-axis-label"
                        >
                          {tick.label}
                        </text>
                      </g>
                    ))}
                  </g>
                  <g className="forecast-axis-group">
                    {chart.xTicks.map((tick, idx) => (
                      <text
                        key={`${tick.date}-${idx}`}
                        x={tick.x}
                        y={chart.plotBottom + 24}
                        textAnchor={
                          idx === chart.xTicks.length - 1 && chart.xTicks.length > 1
                            ? 'end'
                            : idx === 0
                              ? 'start'
                              : 'middle'
                        }
                        className="forecast-axis-label"
                      >
                        {tick.label}
                      </text>
                    ))}
                  </g>
                  {chart.capitalPoints && (
                    <polyline
                      points={chart.capitalPoints}
                      fill="none"
                      stroke="#64748b"
                      strokeWidth="2"
                      strokeDasharray="6 5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  )}
                  {chart.totalPoints && (
                    <polyline
                      points={chart.totalPoints}
                      fill="none"
                      stroke="#0f766e"
                      strokeWidth="2.75"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  )}
                  {chart.capitalEnd && (
                    <circle
                      cx={chart.capitalEnd.x}
                      cy={chart.capitalEnd.y}
                      r="3.5"
                      fill="#64748b"
                    />
                  )}
                  {chart.totalEnd && (
                    <circle
                      cx={chart.totalEnd.x}
                      cy={chart.totalEnd.y}
                      r="4"
                      fill="#0f766e"
                      stroke="#ffffff"
                      strokeWidth="1.5"
                    />
                  )}
                </svg>
              </div>
              <div className="forecast-footer">
                <div className="forecast-legend">
                  <div className="forecast-legend-item forecast-legend-primary">
                    <span className="forecast-swatch forecast-swatch-solid" aria-hidden="true" />
                    <span>
                      Scenario {labels[scenarioKey] ?? scenarioKey} (
                      {formatEur(scenario.final.total_eur)})
                    </span>
                  </div>
                  <div className="forecast-legend-item">
                    <span className="forecast-swatch forecast-swatch-dashed" aria-hidden="true" />
                    <span>
                      Capitale senza rendimento (
                      {formatEur(scenario.final.capital_without_returns_eur)})
                    </span>
                  </div>
                </div>
                <p className="forecast-note">
                  Scenari deterministici prima delle imposte personali. Il modello AI rimane in
                  sperimentazione.
                </p>
              </div>
            </article>
          )}
        </>
      )}
      {!showForecast && drawerOpen && (
        <>
          <div className="portfolio-drawer-backdrop" aria-hidden="true" onClick={closeDrawer} />
          <aside
            id="portfolio-import-drawer"
            className="portfolio-drawer"
            role="dialog"
            aria-modal="true"
            aria-labelledby="portfolio-drawer-title"
          >
            <div className="portfolio-drawer-header">
              <h2 id="portfolio-drawer-title">Aggiorna dati</h2>
              <button
                ref={closeDrawerBtnRef}
                type="button"
                className="portfolio-drawer-close"
                aria-label="Chiudi pannello"
                onClick={closeDrawer}
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M6 18 18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            {drawerNotice && <p className="portfolio-drawer-notice">{drawerNotice}</p>}
            <div className="portfolio-drawer-body">
              <div className="drawer-accordion">
                <button
                  type="button"
                  className="drawer-accordion-trigger"
                  aria-expanded={directaJsonOpen}
                  aria-controls="directa-json-section"
                  onClick={() => setDirectaJsonOpen((open) => !open)}
                >
                  <span>Rapporto JSON e CSV Directa</span>
                  <svg
                    className={directaJsonOpen ? 'drawer-chevron is-open' : 'drawer-chevron'}
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                </button>
                {directaJsonOpen && (
                  <div id="directa-json-section" className="drawer-accordion-content">
                    <section className="drawer-subsection">
                      <h3>Importa rapporto investimenti</h3>
                      <p className="drawer-muted-note">
                        Carica il file JSON esportato dal programma desktop Directa e Revolut. Il
                        nuovo file aggiorna i conti che contiene; i conti manuali e gli altri conti
                        restano. Se esiste già un rapporto salvato, potrai verificare il nuovo
                        totale prima di sostituirlo.
                      </p>
                      <form
                        ref={fileFormRef}
                        noValidate
                        onSubmit={(event) => {
                          event.preventDefault()
                          setPendingReplace(undefined)
                          const file = new FormData(event.currentTarget).get('report')
                          if (!(file instanceof File) || !file.size) {
                            clearError()
                            reportErrors.setFieldError('report', 'Seleziona un file JSON.')
                            return
                          }
                          if (file.size > 3_000_000) {
                            clearError()
                            reportErrors.setFieldError(
                              'report',
                              'Seleziona un rapporto JSON fino a 3 MB.',
                            )
                            return
                          }
                          reportErrors.clearErrors()
                          void run(async () => {
                            showNotice('')
                            setDrawerNotice('')
                            let next: Report
                            try {
                              next = parsePortfolioReport(await file.text())
                            } catch (err) {
                              reportErrors.setFieldError(
                                'report',
                                err instanceof Error ? err.message : 'Rapporto JSON non valido.',
                              )
                              return
                            }
                            if (report) {
                              askReplace({ next, source: 'file', fileName: file.name })
                              return
                            }
                            await saveImported(next)
                            setPreview(undefined)
                            showPreviewStatus('')
                            reportErrors.clearErrors()
                            announceSaved('Rapporto investimenti salvato nell’archivio privato.')
                          })
                        }}
                      >
                        <FormErrorSummary
                          errors={reportErrors.errors}
                          fieldLabels={reportFieldLabels}
                          fieldId={reportErrors.fieldId}
                          submitCount={reportErrors.submitCount}
                        />
                        <FormField
                          label="Rapporto JSON"
                          id={reportErrors.fieldId('report')}
                          error={reportErrors.errors.report}
                        >
                          {(props) => (
                            <input
                              {...props}
                              name="report"
                              type="file"
                              accept=".json,application/json"
                              required
                              disabled={busy}
                              onChange={() => {
                                reportErrors.clearField('report')
                                setPendingReplace(undefined)
                              }}
                            />
                          )}
                        </FormField>
                        <div className="drawer-inline-actions">
                          <button
                            ref={fileSubmitButtonRef}
                            type="submit"
                            className="connect"
                            disabled={busy}
                          >
                            Salva rapporto
                          </button>
                          <button
                            ref={monitorButtonRef}
                            type="button"
                            className="quiet-button"
                            disabled={busy || nativeStorage}
                            onClick={() =>
                              void importReport(
                                async () => {
                                  const response = await fetch('/api/portfolio')
                                  if (!response.ok)
                                    throw new Error(
                                      'Sincronizzazione dal computer non disponibile. Verifica che il programma desktop sia avviato.',
                                    )
                                  return response.text()
                                },
                                false,
                                false,
                                'Rapporto investimenti importato e salvato nell’archivio privato.',
                                true,
                              )
                            }
                          >
                            Sincronizza dal computer
                          </button>
                        </div>
                      </form>
                      {pendingReplace && report && (
                        <DestructiveConfirm
                          focusKey={pendingReplace.requestId}
                          title="Aggiornare il rapporto investimenti salvato?"
                          description={
                            <>
                              <p>
                                Origine:{' '}
                                {pendingReplace.source === 'file' && pendingReplace.fileName
                                  ? pendingReplace.fileName
                                  : 'sincronizzazione dal computer'}
                                .
                              </p>
                              <p>
                                Totale investimenti attuale: <strong>{formatEur(initial)}</strong> ·
                                Nuovo totale: <strong>{formatEur(pendingTotalCents / 100)}</strong>{' '}
                                (variazione{' '}
                                {formatSignedEur((pendingTotalCents - initialCents) / 100)}).
                              </p>
                              <p>
                                Confermando, i conti contenuti nel nuovo rapporto sostituiranno
                                quelli salvati; i conti manuali e gli altri conti restano.
                              </p>
                            </>
                          }
                          confirmLabel="Conferma aggiornamento rapporto"
                          cancelLabel="Annulla"
                          busy={busy}
                          onConfirm={confirmPendingReplace}
                          onCancel={() => finishPendingReplace(pendingReplace.source)}
                        />
                      )}
                    </section>
                    <section className="drawer-subsection">
                      <h3 ref={directaHeadingRef} tabIndex={-1}>
                        Importa CSV patrimoniale Directa
                      </h3>
                      {nativeStorage && (
                        <p className="drawer-muted-note">
                          L’analisi diretta del CSV Directa è disponibile solo nella versione
                          browser collegata al computer. Da qui puoi importare il rapporto JSON o un
                          backup cifrato.
                        </p>
                      )}
                      <p className="drawer-muted-note">
                        Usa il file PatrimonioTotale esportato da Directa. L’anteprima aggiorna
                        Directa mantenendo la stima Revolut e i piani di accumulo salvati.
                      </p>
                      <form
                        noValidate
                        onSubmit={(event) => {
                          event.preventDefault()
                          const file = new FormData(event.currentTarget).get('directa')
                          setPreview(undefined)
                          showPreviewStatus('')
                          if (!(file instanceof File) || !file.size) {
                            clearError()
                            directaErrors.setFieldError('directa', 'Seleziona un file CSV Directa.')
                            return
                          }
                          if (file.size > 2_000_000) {
                            clearError()
                            directaErrors.setFieldError('directa', 'Seleziona un CSV fino a 2 MB.')
                            return
                          }
                          directaErrors.clearErrors()
                          void importReport(async () => {
                            const response = await fetch('/api/directa-preview', {
                              method: 'POST',
                              headers: { 'Content-Type': 'text/csv' },
                              body: await file.arrayBuffer(),
                            })
                            if (!response.ok)
                              throw new Error(
                                'Verifica il formato del file PatrimonioTotale e che il servizio sul computer sia attivo.',
                              )
                            return response.text()
                          }, true)
                        }}
                      >
                        <FormErrorSummary
                          errors={directaErrors.errors}
                          fieldLabels={directaFieldLabels}
                          fieldId={directaErrors.fieldId}
                          submitCount={directaErrors.submitCount}
                          actionLabel="continuare"
                        />
                        <FormField
                          label="CSV Directa"
                          id={directaErrors.fieldId('directa')}
                          error={directaErrors.errors.directa}
                        >
                          {(props) => (
                            <input
                              {...props}
                              type="file"
                              name="directa"
                              accept=".csv,text/csv"
                              required
                              disabled={busy || nativeStorage}
                              onChange={() => directaErrors.clearField('directa')}
                            />
                          )}
                        </FormField>
                        <div className="form-submit-slot">
                          <button
                            ref={directaAnalyzeRef}
                            className="connect"
                            disabled={busy || nativeStorage}
                          >
                            Analizza CSV Directa
                          </button>
                        </div>
                      </form>
                      {preview?.directa_history && (
                        <div className="drawer-preview-block">
                          <p>
                            Anteprima · Directa{' '}
                            {formatEur(preview.config.accounts.directa.initial_eur)} al{' '}
                            {formatItalianDate(preview.directa_history.through)} ·{' '}
                            {preview.directa_history.valuations} valorizzazioni ·{' '}
                            {preview.directa_history.movements.length} movimenti
                          </p>
                          <p>
                            {report && (
                              <>
                                Totale investimenti attuale: <strong>{formatEur(initial)}</strong>{' '}
                                ·{' '}
                              </>
                            )}
                            Nuovo totale: <strong>{formatEur(directaTotalCents / 100)}</strong>
                            {report && (
                              <>
                                {' '}
                                (variazione{' '}
                                {formatSignedEur((directaTotalCents - initialCents) / 100)})
                              </>
                            )}
                            . I conti manuali e gli altri conti restano.
                          </p>
                          <div className="drawer-inline-actions">
                            <button
                              type="button"
                              className="connect"
                              disabled={busy}
                              onClick={() => {
                                void importReport(
                                  async () => JSON.stringify(directaUpdate),
                                  false,
                                  true,
                                  'Aggiornamento Directa confermato e salvato nell’archivio privato.',
                                )
                              }}
                            >
                              Conferma aggiornamento Directa
                            </button>
                            <button
                              type="button"
                              className="quiet-button"
                              disabled={busy}
                              onClick={() => {
                                directaFocusHandoff.arm()
                                setPreview(undefined)
                                showPreviewStatus('')
                              }}
                            >
                              Scarta anteprima
                            </button>
                          </div>
                        </div>
                      )}
                    </section>
                    {error && <p className="operational-alert">{error}</p>}
                  </div>
                )}
              </div>
              {(saveRevolutSnapshot || saveRevolutValuation) && (
                <section
                  className="drawer-revolut-section"
                  aria-label="Revolut Investimenti e Valorizzazione"
                >
                  <h3 className="drawer-section-title">Revolut Investimenti e Valorizzazione</h3>
                  {saveRevolutSnapshot && (
                    <RevolutInvestments
                      embedded
                      snapshot={revolutSnapshot}
                      save={saveRevolutSnapshot}
                      onNotify={onNotify && announceSaved}
                    />
                  )}
                  {saveRevolutValuation && (
                    <RevolutValuation
                      embedded
                      snapshot={revolutSnapshot}
                      report={report}
                      manualAccounts={manualAccounts}
                      saved={revolutValuation}
                      save={saveRevolutValuation}
                      onNotify={onNotify && announceSaved}
                    />
                  )}
                </section>
              )}
            </div>
          </aside>
        </>
      )}
      {copilotAvailable && copilotOpen && (
        <LocalCopilotDrawer
          key={showForecast ? 'forecast' : 'portfolio'}
          onClose={handleCloseCopilot}
          scopeLabel={formatPortfolioCopilotScope({
            showForecast,
            accountCount: accounts.length,
            scenarioLabel: scenarioKey ? (labels[scenarioKey] ?? scenarioKey) : undefined,
            hasReport: Boolean(report),
          })}
          context={() =>
            JSON.stringify(
              report
                ? {
                    ...(!showForecast && {
                      conti: accounts,
                      totale: initial,
                      costoDiCarico: totalCostBasis,
                      plusMinusvalenza: totalPerformance?.unrealized_gain_eur,
                      rendimento: totalPerformance?.return_pct,
                    }),
                    scenario: scenarioKey,
                    ipotesi: scenario?.rates,
                    risultatoIpotetico: scenario?.final,
                  }
                : {
                    schermata: showForecast ? 'Previsioni' : 'Portafoglio',
                    rapportoPresente: false,
                  },
            )
          }
        />
      )}
    </>
  )
}
