import { useRef, useState } from 'react'
import type { RevolutSnapshot } from './RevolutInvestments'
import type { Report } from './portfolioReport'
import { formatEur } from './formatters'
import { formatItalianDate, formatItalianDateTime } from './formatDate'
import { applyValuation, createSavedValuation, getPreviousInitialEur, parseQuotes, valueRevolut } from './revolutPricing'
import type { SavedValuation, SnapshotSummary, Valuation } from './revolutPricing'
import { FormErrorSummary, FormField } from './FormField'
import { LiveStatus } from './LiveStatus'
import { useAsyncGuard } from './useAsyncGuard'
import { useFieldErrors } from './useFieldErrors'
import { useFocusHandoff } from './useFocusHandoff'
export type { SavedValuation, SnapshotSummary }
const valuationFieldLabels: Record<string, string> = { quotes: 'Quotazioni JSON' }
export function RevolutValuation({ snapshot, report, saved, save }: {
  snapshot?: RevolutSnapshot; report?: Report; saved?: SavedValuation
  save: (report: Report, saved: SavedValuation) => Promise<void>
}) {
  const [preview, setPreview] = useState<{ value: Valuation; snapshot: RevolutSnapshot; report: Report }>()
  const [checked, setChecked] = useState(false)
  const { busy, error, errorSeq, clearError, run } = useAsyncGuard('Salvataggio non riuscito.')
  const headingRef = useRef<HTMLHeadingElement>(null)
  const analyzeButtonRef = useRef<HTMLButtonElement>(null)
  const [statusAnnouncement, setStatusAnnouncement] = useState({ text: '', seq: 0 })
  const [blockersAnnouncement, setBlockersAnnouncement] = useState({ text: '', seq: 0 })
  const valuationErrors = useFieldErrors()
  const focusHandoff = useFocusHandoff({
    targetRef: analyzeButtonRef,
    fallbackRef: headingRef,
    ready: !preview && !busy,
  })
  const showStatus = (text: string) => setStatusAnnouncement(prev => ({ text, seq: text ? prev.seq + 1 : prev.seq }))
  const showBlockers = (text: string) => setBlockersAnnouncement(prev => ({ text, seq: text ? prev.seq + 1 : prev.seq }))
  const stale = preview && (preview.snapshot !== snapshot || preview.report !== report)
  return <article className="panel investment-panel">
    <h2 ref={headingRef} tabIndex={-1}>Valorizza le posizioni Revolut</h2>
    <p>Carica le quotazioni JSON in EUR offline. Ogni riga richiede data, codice ISIN, ticker, codice di borsa (es. XMIL) e fonte HTTPS. Nessuna richiesta di mercato automatica; prezzi di oltre sette giorni o anomalie nello storico bloccano la conferma.</p>
    {!snapshot || !report ? <p>Salva prima lo storico Revolut e un rapporto investimenti.</p> : <form noValidate onSubmit={event => {
      event.preventDefault()
      const file = new FormData(event.currentTarget).get('quotes')
      setPreview(undefined); setChecked(false); clearError(); showStatus(''); showBlockers('')
      if (!(file instanceof File) || !file.size) {
        valuationErrors.setFieldError('quotes', 'Seleziona un file JSON di quotazioni.')
        return
      }
      if (file.size > 500000) {
        valuationErrors.setFieldError('quotes', 'Seleziona un JSON fino a 500 KB.')
        return
      }
      valuationErrors.clearErrors()
      void run(async () => {
        try {
          const value = valueRevolut(snapshot, parseQuotes(await file.text()))
          setPreview({ value, snapshot, report })
          const openCount = snapshot.positions.filter(p => p.open).length
          const totalLabel = value.blockers.length ? 'Subtotale coperto' : 'Totale'
          const missingPart = value.missing.length > 0 ? ` · Mancanti: ${value.missing.join(', ')}` : ''
          showStatus(
            `Anteprima valorizzazione al ${value.as_of}: copertura ${value.rows.length}/${openCount} posizioni · ${totalLabel} ${formatEur(value.total_eur)}${missingPart}.`,
          )
          if (value.blockers.length > 0) {
            showBlockers(`Blocchi alla valorizzazione (${value.blockers.length}): ${value.blockers.join(' ')}`)
          }
        } catch (e) {
          valuationErrors.setFieldError('quotes', e instanceof Error ? e.message : 'File non valido.')
        }
      })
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
        <button ref={analyzeButtonRef} className="connect" disabled={busy}>Anteprima valorizzazione</button>
      </div>
    </form>}
    <LiveStatus politeness="assertive" message={error} announcementKey={errorSeq} className="operational-alert" />
    <LiveStatus politeness="assertive" visuallyHidden message={blockersAnnouncement.text} announcementKey={blockersAnnouncement.seq} />
    <LiveStatus politeness="assertive" visuallyHidden message={stale ? 'Storico o rapporto cambiato: genera una nuova anteprima.' : ''} />
    <LiveStatus politeness="polite" visuallyHidden message={statusAnnouncement.text} announcementKey={statusAnnouncement.seq} />
    {preview && <>
      <h3>Anteprima · {formatItalianDate(preview.value.as_of)}</h3>
      <p>Copertura {preview.value.rows.length}/{preview.snapshot.positions.filter(p => p.open).length} posizioni · cassa {formatEur(preview.value.cash_eur)} · {preview.value.blockers.length ? 'Subtotale coperto' : 'Totale'} {formatEur(preview.value.total_eur)}</p>
      <p>Stima attuale: {formatEur(preview.report.config.accounts.revolut?.initial_eur ?? 0)}. Confermando, gli scenari ripartono dalla data delle quotazioni per cinque anni, con i PAC e tassi del rapporto. Gli altri conti mantengono le ultime valorizzazioni disponibili.</p>
      <ul>{preview.value.rows.map(row => <li key={`${row.broker_ticker}:${row.currency}`}>{row.broker_ticker} → {row.isin} · {row.ticker} / {row.market} · {row.quantity} × {formatEur(row.price)} = {formatEur(row.value_eur)} · <a href={row.source} target="_blank" rel="noreferrer">Fonte dichiarata</a></li>)}</ul>
      {preview.value.missing.length > 0 && <p>Mancanti: {preview.value.missing.join(', ')}</p>}
      <ul>{preview.value.blockers.map((b, i) => <li key={i}>{b}</li>)}</ul>
      {stale && <p>Storico o rapporto cambiato: genera una nuova anteprima.</p>}
      <label><input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)} /> Ho verificato fonti, codice ISIN, codice di borsa, quantità, cassa ed eventi societari (come frazionamenti o dividendi). Lo storico è completo fino alla data delle quotazioni, con posizioni e cassa iniziali a zero.</label>
      <div className="button-group">
        <button type="button" className="connect" disabled={busy || !checked || !!stale || !!preview.value.blockers.length} onClick={() => {
          void run(async () => {
            // Compute only after explicit confirmation; persist report and evidence atomically.
            const confirmedValue = preview.value
            const next = applyValuation(preview.report, confirmedValue)
            await save(next, createSavedValuation(confirmedValue, preview.report, preview.snapshot))
            focusHandoff.arm()
            setPreview(undefined); setChecked(false)
            showBlockers('')
            showStatus(`Ultima valorizzazione confermata · ${confirmedValue.as_of} · ${formatEur(confirmedValue.total_eur)}.`)
          })
        }}>Conferma valorizzazione e ricalcola scenari</button>
        <button type="button" className="quiet-button" disabled={busy} onClick={() => { focusHandoff.arm(); setPreview(undefined); showStatus(''); showBlockers('') }}>Scarta valorizzazione</button>
      </div>
    </>}
    {saved && <details><summary>Ultima valorizzazione confermata · {formatItalianDate(saved.value.as_of)} · {formatEur(saved.value.total_eur)}</summary>
      <p>Confermata il {formatItalianDateTime(saved.confirmedAt)}. Stima precedente conservata: {formatEur(getPreviousInitialEur(saved))}. L’evidenza si riferisce allo storico presente alla conferma; import successivi richiedono una nuova valorizzazione.</p>
      <ul>{saved.value.rows.map(r => <li key={`${r.broker_ticker}:${r.currency}`}>{r.isin} · {r.market} · {r.quantity} quote · {formatEur(r.price)} · <a href={r.source} target="_blank" rel="noreferrer">Fonte dichiarata</a></li>)}</ul>
    </details>}
  </article>
}
