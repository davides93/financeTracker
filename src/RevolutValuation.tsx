import { useState } from 'react'
import type { RevolutSnapshot } from './RevolutInvestments'
import type { Report } from './portfolioReport'
import { formatEur } from './formatters'
import { applyValuation, buildQuoteTemplate, parseQuotes, valueRevolut } from './revolutPricing'
import type { Valuation } from './revolutPricing'
import { FormErrorSummary, FormField } from './FormField'
import { useFieldErrors } from './useFieldErrors'
export type SavedValuation = { value: Valuation; previousReport: Report; snapshot: RevolutSnapshot; confirmedAt: string }
const valuationFieldLabels: Record<string, string> = { quotes: 'Quotazioni JSON' }
export function RevolutValuation({ snapshot, report, saved, save, embedded = false }: {
  snapshot?: RevolutSnapshot; report?: Report; saved?: SavedValuation
  save: (report: Report, saved: SavedValuation) => Promise<void>; embedded?: boolean
}) {
  const [preview, setPreview] = useState<{ value: Valuation; snapshot: RevolutSnapshot; report: Report }>()
  const [checked, setChecked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const valuationErrors = useFieldErrors()
  const stale = preview && (preview.snapshot !== snapshot || preview.report !== report)
  const canValue = Boolean(snapshot && report)
  const Wrapper = embedded ? 'div' : 'article'
  const wrapperClass = embedded ? `drawer-step-card${canValue ? ' is-active' : ''}` : 'panel investment-panel'

  function downloadTemplate() {
    if (!snapshot) return
    const template = buildQuoteTemplate(snapshot)
    const blob = new Blob([`${JSON.stringify(template, null, 2)}\n`], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `revolut-quotazioni-modello-${template.as_of}.json`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return <Wrapper className={wrapperClass}>
    {embedded ? <h4 className="drawer-step-title">2. Valorizza posizioni</h4> : <h2>Valorizza le posizioni Revolut</h2>}
    {!embedded && <p>Import offline di quotazioni JSON in EUR. Ogni prezzo deve avere data, ISIN, ticker, mercato MIC e fonte HTTPS. Nessuna richiesta di mercato automatica. Prezzi di oltre sette giorni e anomalie nello storico bloccano la conferma.</p>}
    {!snapshot || !report ? <p className="drawer-muted-note">{!snapshot && !report ? 'Salva prima lo storico Revolut e un rapporto investimenti.' : !snapshot ? 'Completa il passo 1 salvando gli estratti Revolut.' : 'Importa un rapporto investimenti nella sezione sopra per valorizzare Revolut.'}</p> : <>
      <div className="drawer-inline-actions">
        <button type="button" className="quiet-button" disabled={busy} onClick={downloadTemplate}>Scarica modello JSON</button>
      </div>
      {embedded && <p className="drawer-muted-note">Import offline in EUR senza richieste automatiche: compila ISIN, ticker, MIC, prezzo positivo e fonte HTTPS.</p>}
      <form noValidate onSubmit={event => {
        event.preventDefault()
        const file = new FormData(event.currentTarget).get('quotes')
        setPreview(undefined); setChecked(false); setError('')
        if (!(file instanceof File) || !file.size) {
          valuationErrors.setFieldError('quotes', 'Seleziona un file JSON di quotazioni.')
          return
        }
        if (file.size > 500000) {
          valuationErrors.setFieldError('quotes', 'Seleziona un JSON fino a 500 KB.')
          return
        }
        valuationErrors.clearErrors()
        setBusy(true)
        void (async () => {
          try {
            const value = valueRevolut(snapshot, parseQuotes(await file.text()))
            setPreview({ value, snapshot, report })
          } catch (e) {
            valuationErrors.setFieldError('quotes', e instanceof Error ? e.message : 'File non valido.')
          }
          finally { setBusy(false) }
        })()
      }}>
        <FormErrorSummary
          errors={valuationErrors.errors}
          fieldLabels={valuationFieldLabels}
          fieldId={valuationErrors.fieldId}
          submitCount={valuationErrors.submitCount}
          actionLabel="continuare"
        />
        <FormField label="Quotazioni JSON" id={valuationErrors.fieldId('quotes')} error={valuationErrors.errors.quotes}>
          {props => (
            <input
              {...props}
              name="quotes"
              type="file"
              accept=".json,application/json"
              required
              disabled={busy}
              onChange={() => valuationErrors.clearField('quotes')}
            />
          )}
        </FormField>
        <div className="form-submit-slot">
          <button className="connect" disabled={busy}>Anteprima valorizzazione</button>
        </div>
      </form>
    </>}
    {error && <p role="alert" className="operational-alert">{error}</p>}
    {preview && <div className="drawer-preview-block">
      <h3>Anteprima · {preview.value.as_of}</h3>
      <p>Copertura {preview.value.rows.length}/{preview.snapshot.positions.filter(p => p.open).length} posizioni · cassa {formatEur(preview.value.cash_eur)} · {preview.value.blockers.length ? 'Subtotale coperto' : 'Totale'} {formatEur(preview.value.total_eur)}</p>
      <p>Stima attuale: {formatEur(preview.report.config.accounts.revolut?.initial_eur ?? 0)}. Confermando, gli scenari ripartono dalla data delle quotazioni per cinque anni, con i PAC e tassi del rapporto. Gli altri conti mantengono le ultime valorizzazioni disponibili.</p>
      <ul>{preview.value.rows.map(row => <li key={`${row.broker_ticker}:${row.currency}`}>{row.broker_ticker} → {row.isin} · {row.ticker} / {row.market} · {row.quantity} × {formatEur(row.price)} = {formatEur(row.value_eur)} · <a href={row.source} target="_blank" rel="noreferrer">Fonte dichiarata</a></li>)}</ul>
      {preview.value.missing.length > 0 && <p>Mancanti: {preview.value.missing.join(', ')}</p>}
      {preview.value.blockers.length > 0 && <ul>{preview.value.blockers.map((b, i) => <li key={i}>{b}</li>)}</ul>}
      {stale && <p role="alert">Storico o rapporto cambiato: genera una nuova anteprima.</p>}
      <label className="drawer-confirm-checkbox"><input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)} /> <span>Ho verificato fonti, ISIN, mercato, quantità, cassa e corporate action. Lo storico è completo fino alla data delle quotazioni, con posizioni e cassa iniziali a zero.</span></label>
      <div className="drawer-inline-actions">
        <button className="connect" disabled={busy || !checked || !!stale || !!preview.value.blockers.length} onClick={() => {
          setBusy(true); setError('')
          void (async () => {
            try {
              // Compute only after explicit confirmation; persist report and evidence atomically.
              const next = applyValuation(preview.report, preview.value)
              await save(next, { value: preview.value, previousReport: preview.report, snapshot: preview.snapshot, confirmedAt: new Date().toISOString() })
              setPreview(undefined); setChecked(false)
            } catch (e) { setError(e instanceof Error ? e.message : 'Salvataggio non riuscito.') }
            finally { setBusy(false) }
          })()
        }}>Conferma valorizzazione e ricalcola scenari</button>
        <button className="quiet-button" disabled={busy} onClick={() => setPreview(undefined)}>Scarta valorizzazione</button>
      </div>
    </div>}
    {saved && <details className="drawer-details"><summary>Ultima valorizzazione confermata · {saved.value.as_of} · {formatEur(saved.value.total_eur)}</summary>
      <p>Confermata il {saved.confirmedAt}. Stima precedente conservata: {formatEur(saved.previousReport.config.accounts.revolut.initial_eur)}. L’evidenza si riferisce allo storico presente alla conferma; import successivi richiedono una nuova valorizzazione.</p>
      <ul>{saved.value.rows.map(r => <li key={`${r.broker_ticker}:${r.currency}`}>{r.isin} · {r.market} · {r.quantity} quote · {formatEur(r.price)} · <a href={r.source} target="_blank" rel="noreferrer">Fonte dichiarata</a></li>)}</ul>
    </details>}
  </Wrapper>
}
