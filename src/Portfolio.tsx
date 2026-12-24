import { nativeStorage } from './vaultStorage'
import { LocalCopilotDrawer, LocalCopilotTrigger } from './LocalCopilot'
import { LiveStatus } from './LiveStatus'
import { formatPortfolioCopilotScope } from './localCopilotModel'
import { PaginatedList } from './PaginatedList'
import { useEffect, useRef, useState } from 'react'
import { formatEur, formatPac } from './formatters'
import { formatItalianDate } from './formatDate'
import { buildForecastChartGeometry } from './forecastChart'
import { parsePortfolioReport } from './portfolioReport'
import type { Report } from './portfolioReport'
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
const labels: Record<string, string> = { directa: 'Directa', revolut: 'Revolut', esempio: 'Esempio', avverso: 'Avverso', favorevole: 'Favorevole', invariato: 'Rendimento zero' }

const reportFieldLabels: Record<string, string> = { report: 'Rapporto JSON' }
const directaFieldLabels: Record<string, string> = { directa: 'CSV Directa' }

export function Portfolio({
  showForecast,
  report,
  save,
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
  save: (report: Report) => Promise<void>
  onNavigate?: (page: string) => void; isDemo?: boolean; onExitDemo?: () => void
  focusHeading?: boolean; onFocusHandled?: () => void
  onLock?: () => void
  onNotify?: (message: string) => void
  copilotAvailable?: boolean
  copilotOpen?: boolean
  onToggleCopilot?: () => void
  onCloseCopilot?: () => void
  revolutSnapshot?: RevolutSnapshot
  revolutValuation?: SavedValuation
  saveRevolutSnapshot?: (snapshot: RevolutSnapshot) => Promise<void>
  saveRevolutValuation?: (report: Report, saved: SavedValuation) => Promise<void>
}) {
  const [preview, setPreview] = useState<Report>()
  const { busy, error, errorSeq, clearError, run } = useAsyncGuard('Importazione non riuscita.')
  const headingRef = useRef<HTMLHeadingElement>(null)
  const directaHeadingRef = useRef<HTMLHeadingElement>(null)
  const directaAnalyzeRef = useRef<HTMLButtonElement>(null)
  const [notice, setNotice] = useState({ text: '', seq: 0 })
  const [previewStatus, setPreviewStatus] = useState({ text: '', seq: 0 })
  const copilotTriggerRef = useRef<HTMLButtonElement>(null)
  const [selected, setSelected] = useState('esempio')
  const [directaOpen, setDirectaOpen] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [directaJsonOpen, setDirectaJsonOpen] = useState(false)
  const [drawerNotice, setDrawerNotice] = useState('')
  const headerTriggerRef = useRef<HTMLButtonElement>(null)
  const lastTriggerRef = useRef<HTMLButtonElement | null>(null)
  const closeDrawerBtnRef = useRef<HTMLButtonElement>(null)
  const [prevShowForecast, setPrevShowForecast] = useState(showForecast)
  const showNotice = (text: string) => setNotice(prev => ({ text, seq: text ? prev.seq + 1 : prev.seq }))
  // Un solo annuncio per salvataggio: la notifica dell'app, oppure l'avviso nella pagina se manca.
  // La conferma resta visibile anche nel pannello, che copre la notifica della pagina.
  const announceSaved = (text: string) => { setDrawerNotice(text); if (onNotify) onNotify(text); else showNotice(text) }
  const showPreviewStatus = (text: string) => setPreviewStatus(prev => ({ text, seq: text ? prev.seq + 1 : prev.seq }))
  if (prevShowForecast !== showForecast) {
    setPrevShowForecast(showForecast)
    clearError()
    setNotice(prev => ({ text: '', seq: prev.seq }))
    setPreviewStatus(prev => ({ text: '', seq: prev.seq }))
    setDirectaOpen(false)
    setDrawerOpen(false)
  }
  const reportErrors = useFieldErrors()
  const directaErrors = useFieldErrors()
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
  function openDrawer(trigger: HTMLButtonElement) {
    lastTriggerRef.current = trigger
    onCloseCopilot?.()
    setDirectaJsonOpen(!report)
    setDrawerNotice('')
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

  function importReport(
    read: () => Promise<string>,
    previewOnly = false,
    restoreDirectaFocus = false,
    successMessage = 'Rapporto investimenti salvato nell’archivio privato.',
  ) {
    return run(async () => {
      showNotice('')
      setDrawerNotice('')
      const next = parsePortfolioReport(await read())
      if (previewOnly) {
        setPreview(next)
        if (next.directa_history) {
          showPreviewStatus(
            `Anteprima Directa pronta: ${formatEur(next.config.accounts.directa.initial_eur)} al ${formatItalianDate(next.directa_history.through)}, ${next.directa_history.valuations} valorizzazioni, ${next.directa_history.movements.length} movimenti.`,
          )
        }
      } else {
        await save(next)
        if (restoreDirectaFocus) directaFocusHandoff.arm()
        setPreview(undefined)
        showPreviewStatus('')
        announceSaved(successMessage)
      }
    })
  }
  const accounts = Object.entries(report?.config.accounts ?? {})
  const scenarioKey = report && Object.hasOwn(report.results, selected) ? selected : Object.keys(report?.results ?? {})[0]
  const scenario = report?.results[scenarioKey]
  const initialCents = accounts.reduce((sum, [, account]) => sum + Math.round(account.initial_eur * 100), 0)
  const initial = initialCents / 100
  const path = scenario?.path ?? []
  const chart = buildForecastChartGeometry(path)

  function handleCloseCopilot() {
    onCloseCopilot?.()
    copilotTriggerRef.current?.focus()
  }

  return <>
    <header className="topbar">
      <div>
        <h1 ref={headingRef} tabIndex={-1}>{showForecast ? 'Previsioni' : 'Portafoglio'}</h1>
        <p>{isDemo ? 'Modalità esempio · dati in memoria non salvati' : 'Rapporto salvato nell’archivio privato'}</p>
      </div>
      {onLock && (
        <button type="button" className="quiet-button lock-archive-button" disabled={busy} onClick={onLock}>
          <svg aria-hidden="true" className="button-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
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
              onClick={event => openDrawer(event.currentTarget)}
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
        <p><strong>Modalità esempio</strong> · Stai esplorando dati sintetici in memoria. Nessuna modifica viene salvata sul dispositivo.</p>
        {onExitDemo && (
          <button type="button" className="demo-banner-cta" disabled={busy} onClick={onExitDemo}>
            Crea il tuo archivio
          </button>
        )}
      </div>
    )}
    <LiveStatus politeness="assertive" message={error} announcementKey={errorSeq} visuallyHidden />
    <LiveStatus politeness="polite" visuallyHidden message={notice.text} announcementKey={notice.seq} />
    <LiveStatus politeness="polite" visuallyHidden message={previewStatus.text} announcementKey={previewStatus.seq} />
    {!report && (showForecast ? (
      <article className="panel investment-panel guided-empty-state">
        <h2>Nessun rapporto per le previsioni</h2>
        <p>Le previsioni a cinque anni richiedono un rapporto investimenti importato. Carica un file JSON o un CSV Directa{onNavigate ? ' dalla sezione Portafoglio.' : ' in Portafoglio.'}</p>
        {onNavigate && (
          <button type="button" className="connect" onClick={() => onNavigate('Portafoglio')}>
            Vai a Portafoglio
          </button>
        )}
      </article>
    ) : (
      <article className="panel investment-panel portfolio-empty-state">
        <h2>Nessun rapporto salvato</h2>
        <p>Importa il rapporto JSON, il CSV patrimoniale Directa o gli estratti Revolut per visualizzare saldi e scenari a cinque anni.</p>
        <div className="drawer-inline-actions">
          <button type="button" className="connect" onClick={event => openDrawer(event.currentTarget)}>Aggiorna dati</button>
        </div>
      </article>
    ))}
    {report && <>
      {!showForecast && <>
        <article className="panel investment-panel">
          <h2>Totale investimenti</h2>
          <strong className="investment-total">{formatEur(initial)}</strong>
          <p>Somma delle ultime valorizzazioni dei soli conti di investimento. Conti bancari e spazi condivisi sono riepilogati in {onNavigate ? <button type="button" className="inline-nav-link" onClick={() => onNavigate('Panoramica')}>Panoramica</button> : 'Panoramica'}.</p>
        </article>
        <div className="investment-accounts">{accounts.map(([key, account]) => <article className="panel investment-panel" key={key}>
          <h2>{labels[key] ?? key}</h2><strong className="investment-total">{formatEur(account.initial_eur)}</strong>
          <p>{key === 'revolut' ? 'Stima' : 'Valorizzazione'} al {formatItalianDate(account.as_of)}</p>
          <p>{formatPac(account)}</p>
        </article>)}</div>
        {report.directa_history && <details className="panel investment-panel" onToggle={event => setDirectaOpen(event.currentTarget.open)}>
          <summary>Storico Directa · {report.directa_history.movements.length} movimenti</summary>
          <p>Valorizzazioni dal {formatItalianDate(report.directa_history.from)} al {formatItalianDate(report.directa_history.through)}.</p>
          {directaOpen && <PaginatedList
            items={report.directa_history.movements}
            resetKey={report.directa_history}
            getKey={(_, index) => index}
            renderItem={m => <>{formatItalianDate(m.date)} · {m.description} · {formatEur(m.amount)}</>}
          />}
        </details>}
        {report.audit.snapshot_cash_difference_eur !== null && report.audit.snapshot_cash_difference_eur !== 0 && <p>Da riconciliare: {formatEur(report.audit.snapshot_cash_difference_eur)} di differenza di liquidità tra PDF e CSV Directa.</p>}
    </>}
      {scenario && <article className="panel investment-panel forecast-card">
        <div className="panel-heading forecast-card-header">
          <div>
            <h2>Scenari a cinque anni</h2>
            <p>Ipotesi di rendimento con i PAC configurati</p>
          </div>
          <label className="forecast-scenario-select">
            <span>Scenario</span>
            <select aria-label="Scenario" value={scenarioKey} onChange={event => setSelected(event.target.value)}>
              {Object.keys(report.results).map(key => <option key={key} value={key}>{labels[key] ?? key}</option>)}
            </select>
          </label>
        </div>
        <div className="forecast-summary">
          <strong className="investment-total">{formatEur(scenario.final.total_eur)}</strong>
          <p className="forecast-subtitle">
            Valore ipotetico al {formatItalianDate(scenario.final.date)} · {Object.entries(scenario.rates).map(([key, rate]) => `${labels[key] ?? key} ${percent.format(rate)} annuo`).join(' · ')}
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
              {chart.yTicks.map(tick => (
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
                  textAnchor={idx === chart.xTicks.length - 1 && chart.xTicks.length > 1 ? 'end' : idx === 0 ? 'start' : 'middle'}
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
              <circle cx={chart.capitalEnd.x} cy={chart.capitalEnd.y} r="3.5" fill="#64748b" />
            )}
            {chart.totalEnd && (
              <circle cx={chart.totalEnd.x} cy={chart.totalEnd.y} r="4" fill="#0f766e" stroke="#ffffff" strokeWidth="1.5" />
            )}
          </svg>
        </div>
        <div className="forecast-footer">
          <div className="forecast-legend">
            <div className="forecast-legend-item forecast-legend-primary">
              <span className="forecast-swatch forecast-swatch-solid" aria-hidden="true" />
              <span>Scenario {labels[scenarioKey] ?? scenarioKey} ({formatEur(scenario.final.total_eur)})</span>
            </div>
            <div className="forecast-legend-item">
              <span className="forecast-swatch forecast-swatch-dashed" aria-hidden="true" />
              <span>Capitale senza rendimento ({formatEur(scenario.final.capital_without_returns_eur)})</span>
            </div>
          </div>
          <p className="forecast-note">Scenari deterministici prima delle imposte personali. Il modello AI rimane in sperimentazione.</p>
        </div>
      </article>}
    </>}
    {!showForecast && drawerOpen && <>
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
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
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
              onClick={() => setDirectaJsonOpen(open => !open)}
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
                  <p className="drawer-muted-note">Carica il file JSON esportato dal programma desktop Directa e Revolut. Il nuovo file sostituisce il rapporto precedente.</p>
                  <form noValidate onSubmit={event => {
                    event.preventDefault()
                    const file = new FormData(event.currentTarget).get('report')
                    if (!(file instanceof File) || !file.size) {
                      clearError()
                      reportErrors.setFieldError('report', 'Seleziona un file JSON.')
                      return
                    }
                    if (file.size > 3_000_000) {
                      clearError()
                      reportErrors.setFieldError('report', 'Seleziona un rapporto JSON fino a 3 MB.')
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
                        reportErrors.setFieldError('report', err instanceof Error ? err.message : 'Rapporto JSON non valido.')
                        return
                      }
                      await save(next)
                      setPreview(undefined)
                      showPreviewStatus('')
                      reportErrors.clearErrors()
                      announceSaved('Rapporto investimenti salvato nell’archivio privato.')
                    })
                  }}>
                    <FormErrorSummary
                      errors={reportErrors.errors}
                      fieldLabels={reportFieldLabels}
                      fieldId={reportErrors.fieldId}
                      submitCount={reportErrors.submitCount}
                    />
                    <FormField label="Rapporto JSON" id={reportErrors.fieldId('report')} error={reportErrors.errors.report}>
                      {props => (
                        <input
                          {...props}
                          name="report"
                          type="file"
                          accept=".json,application/json"
                          required
                          disabled={busy}
                          onChange={() => reportErrors.clearField('report')}
                        />
                      )}
                    </FormField>
                    <div className="drawer-inline-actions">
                      <button type="submit" className="connect" disabled={busy}>Salva rapporto</button>
                      <button type="button" className="quiet-button" disabled={busy || nativeStorage} onClick={() => void importReport(async () => {
                        const response = await fetch('/api/portfolio')
                        if (!response.ok) throw new Error('Sincronizzazione dal computer non disponibile. Verifica che il programma desktop sia avviato.')
                        return response.text()
                      }, false, false, 'Rapporto investimenti importato e salvato nell’archivio privato.')}>Sincronizza dal computer</button>
                    </div>
                  </form>
                </section>
                <section className="drawer-subsection">
                  <h3 ref={directaHeadingRef} tabIndex={-1}>Importa CSV patrimoniale Directa</h3>
                  {nativeStorage && <p className="drawer-muted-note">L’analisi diretta del CSV Directa è disponibile solo nella versione browser collegata al computer. Da qui puoi importare il rapporto JSON o un backup cifrato.</p>}
                  <p className="drawer-muted-note">Usa il file PatrimonioTotale esportato da Directa. L’anteprima aggiorna Directa mantenendo la stima Revolut e i piani di accumulo salvati.</p>
                  <form noValidate onSubmit={event => {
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
                        method: 'POST', headers: { 'Content-Type': 'text/csv' }, body: await file.arrayBuffer(),
                      })
                      if (!response.ok) throw new Error('Verifica il formato del file PatrimonioTotale e che il servizio sul computer sia attivo.')
                      return response.text()
                    }, true)
                  }}>
                    <FormErrorSummary
                      errors={directaErrors.errors}
                      fieldLabels={directaFieldLabels}
                      fieldId={directaErrors.fieldId}
                      submitCount={directaErrors.submitCount}
                      actionLabel="continuare"
                    />
                    <FormField label="CSV Directa" id={directaErrors.fieldId('directa')} error={directaErrors.errors.directa}>
                      {props => (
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
                      <button ref={directaAnalyzeRef} className="connect" disabled={busy || nativeStorage}>Analizza CSV Directa</button>
                    </div>
                  </form>
                  {preview?.directa_history && <div className="drawer-preview-block">
                    <p>Anteprima · Directa {formatEur(preview.config.accounts.directa.initial_eur)} al {formatItalianDate(preview.directa_history.through)} · {preview.directa_history.valuations} valorizzazioni · {preview.directa_history.movements.length} movimenti</p>
                    <div className="drawer-inline-actions">
                      <button type="button" className="connect" disabled={busy} onClick={() => {
                        const payload = { ...preview, config: { ...preview.config, currency: 'EUR' } }
                        void importReport(
                          async () => JSON.stringify(payload),
                          false,
                          true,
                          'Aggiornamento Directa confermato e salvato nell’archivio privato.',
                        )
                      }}>Conferma aggiornamento Directa</button>
                      <button type="button" className="quiet-button" disabled={busy} onClick={() => { directaFocusHandoff.arm(); setPreview(undefined); showPreviewStatus('') }}>Scarta anteprima</button>
                    </div>
                  </div>}
                </section>
                {error && <p className="operational-alert">{error}</p>}
              </div>
            )}
          </div>
          {(saveRevolutSnapshot || saveRevolutValuation) && (
            <section className="drawer-revolut-section" aria-label="Revolut Investimenti e Valorizzazione">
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
                  saved={revolutValuation}
                  save={saveRevolutValuation}
                  onNotify={onNotify && announceSaved}
                />
              )}
            </section>
          )}
        </div>
      </aside>
    </>}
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
        context={() => JSON.stringify(report ? {
          ...(!showForecast && { conti: accounts, totale: initial }),
          scenario: scenarioKey,
          ipotesi: scenario?.rates,
          risultatoIpotetico: scenario?.final,
        } : {
          schermata: showForecast ? 'Previsioni' : 'Portafoglio',
          rapportoPresente: false,
        })}
      />
    )}
  </>
}
