import { useState } from 'react'
import type { RevolutSnapshot } from './RevolutInvestments'
import type { Report } from './portfolioReport'
import { formatEur } from './formatters'
import { parseQuotes, valueRevolut } from './revolutPricing'
import { applyRevolutValuation } from './manualPortfolio'
import type { ManualPortfolioAccount } from './manualPortfolio'
import type { Valuation } from './revolutPricing'
import { FormErrorSummary, FormField } from './FormField'
import { useAsyncGuard } from './useAsyncGuard'
import { useFieldErrors } from './useFieldErrors'
export type SavedValuation = { value: Valuation; previousReport?: Report; snapshot: RevolutSnapshot; confirmedAt: string }
const valuationFieldLabels: Record<string, string> = { quotes: 'Quotazioni JSON' }
const returnPercent = new Intl.NumberFormat('it-IT', { style: 'percent', maximumFractionDigits: 2, signDisplay: 'exceptZero' })
export function RevolutValuation({ snapshot, report, manualAccounts, saved, save }: {
  snapshot?: RevolutSnapshot; report?: Report; manualAccounts?: ManualPortfolioAccount[]; saved?: SavedValuation
  save: (report: Report, saved: SavedValuation, manualAccounts?: ManualPortfolioAccount[]) => Promise<void>
}) {
  const [preview, setPreview] = useState<{ value: Valuation; snapshot: RevolutSnapshot; report?: Report }>()
  const [checked, setChecked] = useState(false)
  const { busy, error, clearError, run } = useAsyncGuard('Salvataggio non riuscito.')
  const valuationErrors = useFieldErrors()
  const stale = preview && (preview.snapshot !== snapshot || preview.report !== report)
  return <article className="panel investment-panel">
    <h2>Valorizza le posizioni Revolut</h2>
    <p>Carica le quotazioni JSON in EUR offline. Ogni riga richiede data, codice ISIN, ticker, codice di borsa (es. XMIL) e fonte HTTPS. Nessuna richiesta di mercato automatica; prezzi di oltre sette giorni o anomalie nello storico bloccano la conferma.</p>
    {!snapshot ? <p>Salva prima lo storico Revolut per valorizzare le posizioni.</p> : <form noValidate onSubmit={event => {
      event.preventDefault()
      const file = new FormData(event.currentTarget).get('quotes')
      setPreview(undefined); setChecked(false); clearError()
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
        <button className="connect" disabled={busy}>Anteprima valorizzazione</button>
      </div>
    </form>}
    {error && <p role="alert" className="operational-alert">{error}</p>}
    {preview && <>
      <h3>Anteprima · {preview.value.as_of}</h3>
      <p>Copertura {preview.value.rows.length}/{preview.snapshot.positions.filter(p => p.open).length} posizioni · cassa {formatEur(preview.value.cash_eur)} · {preview.value.blockers.length ? 'Subtotale coperto' : 'Totale'} {formatEur(preview.value.total_eur)}</p>
      <p>
        {preview.value.cost_basis_eur !== undefined
          ? <>Costo di carico {formatEur(preview.value.cost_basis_eur)} · Plus/minusvalenza {formatEur(preview.value.unrealized_gain_eur ?? 0)} · Rendimento {preview.value.return_pct !== undefined ? returnPercent.format(preview.value.return_pct) : 'Non disponibile'}</>
          : 'Costo di carico e plus/minusvalenza: Non disponibile.'}
      </p>
      {preview.report
        ? <p>Stima attuale: {formatEur(preview.report.config.accounts.revolut?.initial_eur ?? 0)}. Confermando, gli scenari ripartono dalla data delle quotazioni per cinque anni, con i PAC e tassi del rapporto. Gli altri conti mantengono le ultime valorizzazioni disponibili.</p>
        : <p>Nessun rapporto investimenti precedente. Confermando verrà creato un nuovo rapporto autonomo con gli scenari standard a cinque anni a partire dalla data delle quotazioni.</p>}
      <ul>{preview.value.rows.map(row => <li key={`${row.broker_ticker}:${row.currency}`}>{row.broker_ticker} → {row.isin} · {row.ticker} / {row.market} · {row.quantity} × {formatEur(row.price)} = {formatEur(row.value_eur)}{row.cost_basis_eur !== undefined ? ` · Costo ${formatEur(row.cost_basis_eur)} · P&L ${formatEur(row.unrealized_gain_eur ?? 0)} (${row.return_pct !== undefined ? returnPercent.format(row.return_pct) : 'Non disponibile'})` : ''} · <a href={row.source} target="_blank" rel="noreferrer">Fonte dichiarata</a></li>)}</ul>
      {preview.value.missing.length > 0 && <p>Mancanti: {preview.value.missing.join(', ')}</p>}
      <ul>{preview.value.blockers.map((b, i) => <li key={i}>{b}</li>)}</ul>
      {stale && <p role="alert">Storico o rapporto cambiato: genera una nuova anteprima.</p>}
      <label><input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)} /> Ho verificato fonti, codice ISIN, codice di borsa, quantità, cassa ed eventi societari (come frazionamenti o dividendi). Lo storico è completo fino alla data delle quotazioni, con posizioni e cassa iniziali a zero.</label>
      <button className="connect" disabled={busy || !checked || !!stale || !!preview.value.blockers.length} onClick={() => {
        void run(async () => {
          // Compute only after explicit confirmation; persist report and evidence atomically.
          const next = applyRevolutValuation(preview.report, manualAccounts ?? [], preview.value)
          await save(next.report, { value: preview.value, previousReport: next.previousReport, snapshot: preview.snapshot, confirmedAt: new Date().toISOString() }, manualAccounts && next.manualAccounts)
          setPreview(undefined); setChecked(false)
        })
      }}>Conferma valorizzazione e ricalcola scenari</button>
      <button className="quiet-button" disabled={busy} onClick={() => setPreview(undefined)}>Scarta valorizzazione</button>
    </>}
    {saved && <details><summary>Ultima valorizzazione confermata · {saved.value.as_of} · {formatEur(saved.value.total_eur)}</summary>
      <p>Confermata il {saved.confirmedAt}. Stima precedente conservata: {saved.previousReport?.config.accounts.revolut ? formatEur(saved.previousReport.config.accounts.revolut.initial_eur) : 'Nessuna (primo rapporto)'}. L’evidenza si riferisce allo storico presente alla conferma; import successivi richiedono una nuova valorizzazione.</p>
      <ul>{saved.value.rows.map(r => <li key={`${r.broker_ticker}:${r.currency}`}>{r.isin} · {r.market} · {r.quantity} quote · {formatEur(r.price)} · <a href={r.source} target="_blank" rel="noreferrer">Fonte dichiarata</a></li>)}</ul>
    </details>}
  </article>
}
