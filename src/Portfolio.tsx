import { nativeStorage } from './vaultStorage'
import { LocalCopilot } from './LocalCopilot'
import { LiveStatus } from './LiveStatus'
import { PaginatedList } from './PaginatedList'
import { useRef, useState } from 'react'
import { formatEur } from './formatters'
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

export function Portfolio({ showForecast, report, save, onNavigate }: {
  showForecast: boolean; report?: Report; save: (report: Report) => Promise<void>; onNavigate?: (page: string) => void
}) {
  const [preview, setPreview] = useState<Report>()
  const [error, setError] = useState({ text: '', seq: 0 })
  const [notice, setNotice] = useState({ text: '', seq: 0 })
  const [previewStatus, setPreviewStatus] = useState({ text: '', seq: 0 })
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  const [selected, setSelected] = useState('esempio')
  const [directaOpen, setDirectaOpen] = useState(false)
  const [prevShowForecast, setPrevShowForecast] = useState(showForecast)
  const showError = (text: string) => setError(prev => ({ text, seq: text ? prev.seq + 1 : prev.seq }))
  const showNotice = (text: string) => setNotice(prev => ({ text, seq: text ? prev.seq + 1 : prev.seq }))
  const showPreviewStatus = (text: string) => setPreviewStatus(prev => ({ text, seq: text ? prev.seq + 1 : prev.seq }))
  if (prevShowForecast !== showForecast) {
    setPrevShowForecast(showForecast)
    setError(prev => ({ text: '', seq: prev.seq }))
    setNotice(prev => ({ text: '', seq: prev.seq }))
    setPreviewStatus(prev => ({ text: '', seq: prev.seq }))
    setDirectaOpen(false)
  }
  const reportErrors = useFieldErrors()
  const directaErrors = useFieldErrors()
  async function importReport(
    read: () => Promise<string>,
    previewOnly = false,
    successMessage = 'Rapporto investimenti salvato nell’archivio privato.',
  ) {
    if (saving.current) return
    saving.current = true
    setBusy(true)
    showError('')
    showNotice('')
    try {
      const next = parsePortfolioReport(await read())
      if (previewOnly) {
        setPreview(next)
        if (next.directa_history) {
          showPreviewStatus(
            `Anteprima Directa pronta: ${formatEur(next.config.accounts.directa.initial_eur)} al ${date(next.directa_history.through)}, ${next.directa_history.valuations} valorizzazioni, ${next.directa_history.movements.length} movimenti.`,
          )
        }
      } else {
        await save(next)
        setPreview(undefined)
        showPreviewStatus('')
        showNotice(successMessage)
      }
    }
    catch (err) { showError(err instanceof Error ? err.message : 'Importazione non riuscita.') }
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
    <header className="topbar"><div><h1>{showForecast ? 'Previsioni' : 'Portafoglio'}</h1><p>Rapporto salvato nell’archivio privato</p></div></header>
    {!showForecast && <article className="panel investment-panel">
      <h2>Importa rapporto investimenti</h2>
      <p>Carica il rapporto JSON generato dal monitor Directa e Revolut. L’importazione sostituisce il rapporto precedente nell’archivio.</p>
      <form noValidate onSubmit={event => {
        event.preventDefault()
        const file = new FormData(event.currentTarget).get('report')
        if (!(file instanceof File) || !file.size) {
          showError('')
          reportErrors.setFieldError('report', 'Seleziona un file JSON.')
          return
        }
        if (file.size > 3_000_000) {
          showError('')
          reportErrors.setFieldError('report', 'Seleziona un rapporto JSON fino a 3 MB.')
          return
        }
        reportErrors.clearErrors()
        if (saving.current) return
        saving.current = true
        setBusy(true)
        showError('')
        showNotice('')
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
            showPreviewStatus('')
            reportErrors.clearAll()
            showNotice('Rapporto investimenti salvato nell’archivio privato.')
          } catch (err) {
            showError(err instanceof Error ? err.message : 'Importazione non riuscita.')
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
      <button className="quiet-button" disabled={busy || nativeStorage} onClick={() => void importReport(async () => {
        const response = await fetch('/api/portfolio')
        if (!response.ok) throw new Error('Rapporto sul server locale indisponibile.')
        return response.text()
      })}>Importa dal monitor locale</button>
    </article>}
    {!showForecast && <article className="panel investment-panel">
      <h2>Importa CSV patrimoniale Directa</h2>{nativeStorage && <p>Motore CSV non ancora incluso nel pacchetto. Puoi importare il rapporto JSON e il backup cifrato dal browser.</p>}
      <p>Usa l’export PatrimonioTotale. L’anteprima aggiorna Directa e usa la stima Revolut e i PAC del monitor locale.</p>
      <form noValidate onSubmit={event => {
        event.preventDefault()
        const file = new FormData(event.currentTarget).get('directa')
        setPreview(undefined)
        showPreviewStatus('')
        if (!(file instanceof File) || !file.size) {
          showError('')
          directaErrors.setFieldError('directa', 'Seleziona un file CSV Directa.')
          return
        }
        if (file.size > 2_000_000) {
          showError('')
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
        <button className="connect" disabled={busy} onClick={() => {
          const payload = { ...preview, config: { ...preview.config, currency: 'EUR' } }
          void importReport(
            async () => JSON.stringify(payload),
            false,
            'Aggiornamento Directa confermato e salvato nell’archivio privato.',
          )
        }}>Conferma aggiornamento Directa</button>
        <button className="quiet-button" disabled={busy} onClick={() => { setPreview(undefined); showPreviewStatus('') }}>Scarta anteprima</button>
      </div>}
    </article>}
    <LiveStatus politeness="assertive" message={error.text} announcementKey={error.seq} className="operational-alert" />
    <LiveStatus politeness="polite" message={notice.text} announcementKey={notice.seq} />
    <LiveStatus politeness="polite" visuallyHidden message={previewStatus.text} announcementKey={previewStatus.seq} />
    {!report && <p>Nessun rapporto nell’archivio. Caricalo da Portafoglio.</p>}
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
  </div>
}
