import { nativeStorage } from './vaultStorage'
import { LocalCopilot } from './LocalCopilot'
import { PaginatedList } from './PaginatedList'
import { useRef, useState } from 'react'
import { formatEur } from './formatters'
import { buildForecastChartGeometry } from './forecastChart'
import { parsePortfolioReport } from './portfolioReport'
import type { Report } from './portfolioReport'
import { FormErrorSummary, FormField } from './FormField'
import { useFieldErrors } from './useFieldErrors'
import './Portfolio.css'

const percent = new Intl.NumberFormat('it-IT', { style: 'percent', maximumFractionDigits: 2 })
const date = (iso: string) => iso.split('-').reverse().join('/')
const labels: Record<string, string> = { directa: 'Directa', revolut: 'Revolut', esempio: 'Esempio', avverso: 'Avverso', favorevole: 'Favorevole', invariato: 'Rendimento zero' }

const reportFieldLabels: Record<string, string> = { report: 'Rapporto JSON' }
const directaFieldLabels: Record<string, string> = { directa: 'CSV Directa' }

export function Portfolio({ showForecast, report, save, onNavigate, onLock, onNotify }: {
  showForecast: boolean
  report?: Report
  save: (report: Report) => Promise<void>
  onNavigate?: (page: string) => void
  onLock?: () => void
  onNotify?: (message: string) => void
}) {
  const [preview, setPreview] = useState<Report>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  const [selected, setSelected] = useState('esempio')
  const [directaOpen, setDirectaOpen] = useState(false)
  const [prevShowForecast, setPrevShowForecast] = useState(showForecast)
  if (prevShowForecast !== showForecast) {
    setPrevShowForecast(showForecast)
    setError('')
    setDirectaOpen(false)
  }
  const reportErrors = useFieldErrors()
  const directaErrors = useFieldErrors()
  async function importReport(read: () => Promise<string>, previewOnly = false, successMessage?: string) {
    if (saving.current) return
    saving.current = true
    setBusy(true)
    setError('')
    try {
      const next = parsePortfolioReport(await read())
      if (previewOnly) setPreview(next)
      else {
        await save(next)
        setPreview(undefined)
        if (successMessage) onNotify?.(successMessage)
      }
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
  const chart = buildForecastChartGeometry(path)

  return <div className="investment">
    <header className="topbar">
      <div>
        <h1>{showForecast ? 'Previsioni' : 'Portafoglio'}</h1>
        <p>Rapporto salvato nell’archivio privato</p>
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
    </header>
    {!showForecast && <article className="panel investment-panel">
      <h2>Importa rapporto investimenti</h2>
      <p>Carica il rapporto JSON generato dal monitor Directa e Revolut. L’importazione sostituisce il rapporto precedente nell’archivio.</p>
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
            onNotify?.('Rapporto investimenti salvato nell’archivio privato.')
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
      }, false, 'Rapporto investimenti importato e salvato nell’archivio privato.')}>Importa dal monitor locale</button>
    </article>}
    {!showForecast && <article className="panel investment-panel">
      <h2>Importa CSV patrimoniale Directa</h2>{nativeStorage && <p>Motore CSV non ancora incluso nel pacchetto. Puoi importare il rapporto JSON e il backup cifrato dal browser.</p>}
      <p>Usa l’export PatrimonioTotale. L’anteprima aggiorna Directa e usa la stima Revolut e i PAC del monitor locale.</p>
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
              onChange={() => directaErrors.clearField('directa')}
            />
          )}
        </FormField>
        <div className="form-submit-slot">
          <button className="connect" disabled={busy || nativeStorage}>Analizza CSV Directa</button>
        </div>
      </form>
      {preview?.directa_history && <div>
        <p>Anteprima · Directa {formatEur(preview.config.accounts.directa.initial_eur)} al {date(preview.directa_history.through)} · {preview.directa_history.valuations} valorizzazioni · {preview.directa_history.movements.length} movimenti</p>
        <button type="button" className="connect" disabled={busy} onClick={() => {
          const payload = { ...preview, config: { ...preview.config, currency: 'EUR' } }
          void importReport(async () => JSON.stringify(payload), false, 'Aggiornamento Directa salvato nell’archivio privato.')
        }}>Conferma aggiornamento Directa</button>
        <button className="quiet-button" disabled={busy} onClick={() => setPreview(undefined)}>Scarta anteprima</button>
      </div>}
    </article>}
    {error && <p role="alert" className="operational-alert">{error}</p>}
    {!report && (
      <article className="panel investment-panel empty-state-panel">
        <h2>Nessun rapporto investimenti nell’archivio</h2>
        <p>
          {showForecast
            ? 'Per visualizzare gli scenari a cinque anni importa prima un rapporto JSON o un CSV patrimoniale Directa nella sezione Portafoglio.'
            : 'Carica un rapporto JSON o un CSV patrimoniale Directa dai moduli qui sopra per visualizzare i conti di investimento e gli scenari.'}
        </p>
        {showForecast && onNavigate && (
          <div className="empty-state-actions">
            <button type="button" className="connect" onClick={() => onNavigate('Portafoglio')}>
              Vai a Portafoglio
            </button>
          </div>
        )}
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
            Valore ipotetico al {date(scenario.final.date)} · {Object.entries(scenario.rates).map(([key, rate]) => `${labels[key] ?? key} ${percent.format(rate)} annuo`).join(' · ')}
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
      <LocalCopilot key={showForecast ? 'forecast' : 'portfolio'} context={JSON.stringify({
        ...(!showForecast && { conti: accounts, totale: initial }),
        scenario: scenarioKey,
        ipotesi: scenario?.rates,
        risultatoIpotetico: scenario?.final,
      })} />
    </>}
  </div>
}
