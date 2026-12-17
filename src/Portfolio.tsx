import { nativeStorage } from './vaultStorage'
import { LocalCopilot } from './LocalCopilot'
import { PaginatedList } from './PaginatedList'
import { useEffect, useRef, useState } from 'react'
import { formatEur } from './formatters'
import { parsePortfolioReport } from './portfolioReport'
import type { Report } from './portfolioReport'
import { FormErrorSummary, FormField } from './FormField'
import { useFieldErrors } from './useFieldErrors'
import { RevolutInvestments } from './RevolutInvestments'
import type { RevolutSnapshot } from './RevolutInvestments'
import { RevolutValuation } from './RevolutValuation'
import type { SavedValuation } from './RevolutValuation'
import './Portfolio.css'

const percent = new Intl.NumberFormat('it-IT', { style: 'percent', maximumFractionDigits: 2 })
const date = (iso: string) => iso.split('-').reverse().join('/')
const labels: Record<string, string> = { directa: 'Directa', revolut: 'Revolut', esempio: 'Esempio', avverso: 'Avverso', favorevole: 'Favorevole', invariato: 'Rendimento zero' }

const reportFieldLabels: Record<string, string> = { report: 'Rapporto JSON' }
const directaFieldLabels: Record<string, string> = { directa: 'CSV Directa' }

export function Portfolio({
  showForecast,
  report,
  save,
  onNavigate,
  revolutSnapshot,
  revolutValuation,
  saveRevolutSnapshot,
  saveRevolutValuation,
}: {
  showForecast: boolean
  report?: Report
  save: (report: Report) => Promise<void>
  onNavigate?: (page: string) => void
  revolutSnapshot?: RevolutSnapshot
  revolutValuation?: SavedValuation
  saveRevolutSnapshot?: (snapshot: RevolutSnapshot) => Promise<void>
  saveRevolutValuation?: (report: Report, saved: SavedValuation) => Promise<void>
}) {
  const [preview, setPreview] = useState<Report>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  const [selected, setSelected] = useState('esempio')
  const [directaOpen, setDirectaOpen] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [directaJsonOpen, setDirectaJsonOpen] = useState(false)
  const headerTriggerRef = useRef<HTMLButtonElement>(null)
  const lastTriggerRef = useRef<HTMLButtonElement | null>(null)
  const closeDrawerBtnRef = useRef<HTMLButtonElement>(null)
  const [prevShowForecast, setPrevShowForecast] = useState(showForecast)
  if (prevShowForecast !== showForecast) {
    setPrevShowForecast(showForecast)
    setError('')
    setDirectaOpen(false)
    setDrawerOpen(false)
  }
  const reportErrors = useFieldErrors()
  const directaErrors = useFieldErrors()

  function openDrawer(trigger?: HTMLButtonElement | null) {
    lastTriggerRef.current = trigger ?? headerTriggerRef.current
    setDirectaJsonOpen(!report)
    setDrawerOpen(true)
  }

  function closeDrawer() {
    setDrawerOpen(false)
    const target = lastTriggerRef.current
    if (target && target.isConnected) target.focus()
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
      if (target && target.isConnected) target.focus()
      else headerTriggerRef.current?.focus()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [drawerOpen])

  async function importReport(read: () => Promise<string>, previewOnly = false) {
    if (saving.current) return
    saving.current = true
    setBusy(true)
    setError('')
    try {
      const next = parsePortfolioReport(await read())
      if (previewOnly) setPreview(next)
      else { await save(next); setPreview(undefined) }
    }
    catch (err) { setError(err instanceof Error ? err.message : 'Importazione non riuscita.') }
    finally { saving.current = false; setBusy(false) }
  }
  const accounts = Object.entries(report?.config.accounts ?? {})
  const scenarioKey = report && Object.hasOwn(report.results, selected) ? selected : Object.keys(report?.results ?? {})[0]
  const scenario = report?.results[scenarioKey]
  const initialCents = accounts.reduce((sum, [, account]) => sum + Math.round(account.initial_eur * 100), 0)
  const initial = initialCents / 100
  const path = scenario?.path ?? []
  const max = Math.max(1, ...path.map(p => Math.max(p.total_eur, p.capital_without_returns_eur)))
  const line = (key: 'total_eur' | 'capital_without_returns_eur') => path.map((p, i) =>
    `${16 + i * 568 / Math.max(1, path.length - 1)},${186 - p[key] * 166 / max}`
  ).join(' ')

  return <div className="investment">
    <header className="topbar">
      <div>
        <h1>{showForecast ? 'Previsioni' : 'Portafoglio'}</h1>
        <p>Rapporto salvato nell’archivio privato</p>
      </div>
      {!showForecast && (
        <div className="header-actions">
          <button
            ref={headerTriggerRef}
            type="button"
            className="connect"
            aria-haspopup="dialog"
            aria-expanded={drawerOpen}
            aria-controls="portfolio-import-drawer"
            onClick={event => openDrawer(event.currentTarget)}
          >
            Aggiorna dati
          </button>
        </div>
      )}
    </header>
    {!report && !showForecast && (
      <article className="panel investment-panel portfolio-empty-state">
        <h2>Nessun rapporto salvato</h2>
        <p>Importa il rapporto JSON, il CSV patrimoniale Directa o gli estratti Revolut per visualizzare saldi e scenari a cinque anni.</p>
        <div className="drawer-inline-actions">
          <button type="button" className="connect" onClick={event => openDrawer(event.currentTarget)}>Aggiorna dati</button>
        </div>
      </article>
    )}
    {!report && showForecast && (
      <article className="panel investment-panel portfolio-empty-state">
        <h2>Nessun rapporto salvato</h2>
        <p>Nessun rapporto nell’archivio. Caricalo da {onNavigate ? <button type="button" className="inline-nav-link" onClick={() => onNavigate('Portafoglio')}>Portafoglio</button> : 'Portafoglio'}.</p>
      </article>
    )}
    {report && <>
      {!showForecast && <>
        <article className="panel investment-panel">
          <h2>Totale investimenti</h2>
          <strong className="investment-total">{formatEur(initial)}</strong>
          <p>Somma delle ultime valorizzazioni dei soli conti di investimento. Conti bancari e spazi condivisi sono riepilogati in {onNavigate ? <button type="button" className="inline-nav-link" onClick={() => onNavigate('Panoramica')}>Panoramica</button> : 'Panoramica'}.</p>
        </article>
        <div className="investment-accounts">{accounts.map(([key, account]) => <article className="panel investment-panel" key={key}>
          <h2>{labels[key] ?? key}</h2><strong className="investment-total">{formatEur(account.initial_eur)}</strong>
          <p>{key === 'revolut' ? 'Stima' : 'Valorizzazione'} al {date(account.as_of)}</p>
          <p>PAC di {formatEur(account.monthly_eur ?? account.weekly_eur ?? 0)} {account.monthly_eur !== undefined ? 'al mese' : 'alla settimana'}</p>
        </article>)}</div>
        {report.directa_history && <details className="panel investment-panel" onToggle={event => setDirectaOpen(event.currentTarget.open)}>
          <summary>Storico Directa · {report.directa_history.movements.length} movimenti</summary>
          <p>Valorizzazioni dal {date(report.directa_history.from)} al {date(report.directa_history.through)}.</p>
          {directaOpen && <PaginatedList
            items={report.directa_history.movements}
            resetKey={report.directa_history}
            getKey={(_, index) => index}
            renderItem={m => <>{date(m.date)} · {m.description} · {formatEur(m.amount)}</>}
          />}
        </details>}
        {report.audit.snapshot_cash_difference_eur !== null && report.audit.snapshot_cash_difference_eur !== 0 && <p>Da riconciliare: {formatEur(report.audit.snapshot_cash_difference_eur)} di differenza di liquidità tra PDF e CSV Directa.</p>}
    </>}
      {scenario && <article className="panel investment-panel">
        <div className="panel-heading"><div><h2>Scenari a cinque anni</h2><p>Ipotesi di rendimento con i PAC configurati</p></div>
          <label>Scenario <select aria-label="Scenario" value={scenarioKey} onChange={event => setSelected(event.target.value)}>{Object.keys(report.results).map(key => <option key={key} value={key}>{labels[key] ?? key}</option>)}</select></label>
        </div>
        <strong className="investment-total">{formatEur(scenario.final.total_eur)}</strong><p>Valore ipotetico al {date(scenario.final.date)} · {Object.entries(scenario.rates).map(([key, rate]) => `${labels[key] ?? key} ${percent.format(rate)} annuo`).join(' · ')}</p>
        <svg viewBox="0 0 600 200" role="img" aria-label="Andamento dello scenario e del capitale con rendimento zero">
          <polyline points={line('capital_without_returns_eur')} fill="none" stroke="#737b89" strokeWidth="2" strokeDasharray="6 4" />
          <polyline points={line('total_eur')} fill="none" stroke="#157463" strokeWidth="3" />
        </svg>
        <p>Linea tratteggiata · Capitale iniziale e versamenti senza rendimento ({formatEur(scenario.final.capital_without_returns_eur)})</p>
        <p>Scenari deterministici prima delle imposte personali. Il modello AI rimane in sperimentazione.</p>
      </article>}
      <LocalCopilot key={showForecast ? 'forecast' : 'portfolio'} context={JSON.stringify({
        ...(!showForecast && { conti: accounts, totale: initial }),
        scenario: scenarioKey,
        ipotesi: scenario?.rates,
        risultatoIpotetico: scenario?.final,
      })} />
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
                  <p className="drawer-muted-note">Carica il rapporto JSON generato dal monitor Directa e Revolut. L’importazione sostituisce il rapporto precedente nell’archivio.</p>
                  <form noValidate onSubmit={event => {
                    event.preventDefault()
                    const file = new FormData(event.currentTarget).get('report')
                    if (!(file instanceof File) || !file.size) {
                      setError('')
                      reportErrors.setFieldError('report', 'Seleziona un file JSON.')
                      return
                    }
                    if (file.size > 3_000_000) {
                      setError('')
                      reportErrors.setFieldError('report', 'Seleziona un rapporto JSON fino a 3 MB.')
                      return
                    }
                    reportErrors.clearErrors()
                    if (saving.current) return
                    saving.current = true
                    setBusy(true)
                    setError('')
                    void (async () => {
                      let next: Report
                      try {
                        next = parsePortfolioReport(await file.text())
                      } catch (err) {
                        reportErrors.setFieldError('report', err instanceof Error ? err.message : 'Rapporto JSON non valido.')
                        saving.current = false
                        setBusy(false)
                        return
                      }
                      try {
                        await save(next)
                        setPreview(undefined)
                        reportErrors.clearAll()
                      } catch (err) {
                        setError(err instanceof Error ? err.message : 'Importazione non riuscita.')
                      } finally {
                        saving.current = false
                        setBusy(false)
                      }
                    })()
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
                    <div className="form-submit-slot">
                      <button className="connect" disabled={busy}>Salva rapporto</button>
                    </div>
                  </form>
                  <button type="button" className="quiet-button" disabled={busy || nativeStorage} onClick={() => void importReport(async () => {
                    const response = await fetch('/api/portfolio')
                    if (!response.ok) throw new Error('Rapporto sul server locale indisponibile.')
                    return response.text()
                  })}>Importa dal monitor locale</button>
                </section>
                <section className="drawer-subsection">
                  <h3>Importa CSV patrimoniale Directa</h3>
                  {nativeStorage && <p className="drawer-muted-note">Motore CSV non ancora incluso nel pacchetto. Puoi importare il rapporto JSON e il backup cifrato dal browser.</p>}
                  <p className="drawer-muted-note">Usa l’export PatrimonioTotale. L’anteprima aggiorna Directa e usa la stima Revolut e i PAC del monitor locale.</p>
                  <form noValidate onSubmit={event => {
                    event.preventDefault()
                    const file = new FormData(event.currentTarget).get('directa')
                    setPreview(undefined)
                    if (!(file instanceof File) || !file.size) {
                      setError('')
                      directaErrors.setFieldError('directa', 'Seleziona un file CSV Directa.')
                      return
                    }
                    if (file.size > 2_000_000) {
                      setError('')
                      directaErrors.setFieldError('directa', 'Seleziona un CSV fino a 2 MB.')
                      return
                    }
                    directaErrors.clearErrors()
                    void importReport(async () => {
                      const response = await fetch('/api/directa-preview', {
                        method: 'POST', headers: { 'Content-Type': 'text/csv' }, body: await file.arrayBuffer(),
                      })
                      if (!response.ok) throw new Error('Verifica il formato PatrimonioTotale e la disponibilità del monitor locale.')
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
                      <button className="connect" disabled={busy || nativeStorage}>Analizza CSV Directa</button>
                    </div>
                  </form>
                  {preview?.directa_history && <div className="drawer-preview-block">
                    <p>Anteprima · Directa {formatEur(preview.config.accounts.directa.initial_eur)} al {date(preview.directa_history.through)} · {preview.directa_history.valuations} valorizzazioni · {preview.directa_history.movements.length} movimenti</p>
                    <div className="drawer-inline-actions">
                      <button type="button" className="connect" disabled={busy} onClick={() => {
                        const payload = { ...preview, config: { ...preview.config, currency: 'EUR' } }
                        void importReport(async () => JSON.stringify(payload))
                      }}>Conferma aggiornamento Directa</button>
                      <button type="button" className="quiet-button" disabled={busy} onClick={() => setPreview(undefined)}>Scarta anteprima</button>
                    </div>
                  </div>}
                </section>
                {error && <p role="alert" className="operational-alert">{error}</p>}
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
                />
              )}
              {saveRevolutValuation && (
                <RevolutValuation
                  embedded
                  snapshot={revolutSnapshot}
                  report={report}
                  saved={revolutValuation}
                  save={saveRevolutValuation}
                />
              )}
            </section>
          )}
        </div>
      </aside>
    </>}
  </div>
}
