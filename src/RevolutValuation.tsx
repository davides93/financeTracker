import { useRef, useState } from 'react'
import type { RevolutSnapshot } from './RevolutInvestments'
import type { Report } from './portfolioReport'
import { formatCurrency, formatEur } from './formatters'
import { formatItalianDate, formatItalianDateTime } from './formatDate'
import {
  buildQuoteTemplate,
  createSavedValuation,
  formatScenarioYears,
  getPreviousInitialEur,
  parsePositiveNumber,
  parseQuotes,
  scenarioYears,
  validateQuote,
  valueRevolut,
} from './revolutPricing'
import type {
  SavedValuation,
  SnapshotSummary,
  MissingPosition,
  Quote,
  QuoteFile,
  Valuation,
} from './revolutPricing'
import { applyRevolutValuation } from './manualPortfolio'
import type { ManualPortfolioAccount } from './manualPortfolio'
import { FormErrorSummary, FormField } from './FormField'
import { LiveStatus } from './LiveStatus'
import { useAsyncGuard } from './useAsyncGuard'
import { useFieldErrors } from './useFieldErrors'
import { useFocusHandoff } from './useFocusHandoff'

export type { SavedValuation, SnapshotSummary }

type InlineQuoteDraft = {
  isin: string
  ticker: string
  market: string
  price: string
  source: string
}

const returnPercent = new Intl.NumberFormat('it-IT', {
  style: 'percent',
  maximumFractionDigits: 2,
  signDisplay: 'exceptZero',
})
const valuationFieldLabels: Record<string, string> = { quotes: 'Quotazioni JSON' }

function positionKey(p: { broker_ticker: string; currency: string }) {
  return `${p.broker_ticker}:${p.currency}`
}

function defaultInlineDraft(p: MissingPosition): InlineQuoteDraft {
  return {
    isin: p.isin ?? '',
    ticker: p.broker_ticker,
    market: '',
    price: '',
    source: '',
  }
}

function hasAnyDraftInput(draft: InlineQuoteDraft | undefined, position: MissingPosition): boolean {
  if (!draft) return false
  return Boolean(
    draft.isin.trim() !== (position.isin ?? '') ||
    draft.ticker.trim() !== position.broker_ticker ||
    draft.market.trim() ||
    draft.price.trim() ||
    draft.source.trim(),
  )
}

function parseInlineQuote(
  position: MissingPosition,
  draft: InlineQuoteDraft,
): { quote?: Quote; error?: string } {
  const price = parsePositiveNumber(draft.price)
  if (!Number.isFinite(price)) {
    return { error: 'Inserisci un prezzo positivo e finito.' }
  }
  const candidate: Quote = {
    broker_ticker: position.broker_ticker,
    currency: position.currency,
    isin: draft.isin.trim().toUpperCase(),
    ticker: draft.ticker.trim(),
    market: draft.market.trim().toUpperCase(),
    price,
    source: draft.source.trim(),
  }
  const validationError = validateQuote(candidate)
  if (validationError) return { error: validationError }
  return { quote: candidate }
}

export function RevolutValuation({
  snapshot,
  report,
  manualAccounts,
  saved,
  save,
  onNotify,
  embedded = false,
}: {
  snapshot?: RevolutSnapshot
  report?: Report
  manualAccounts?: ManualPortfolioAccount[]
  saved?: SavedValuation
  save: (
    report: Report,
    saved: SavedValuation,
    manualAccounts?: ManualPortfolioAccount[],
  ) => Promise<void>
  onNotify?: (message: string) => void
  embedded?: boolean
}) {
  const [preview, setPreview] = useState<{
    baseQuotes: QuoteFile
    baseValue: Valuation
    snapshot: RevolutSnapshot
    report?: Report
  }>()
  const [inlineQuotes, setInlineQuotes] = useState<Record<string, InlineQuoteDraft>>({})
  const [inlineFx, setInlineFx] = useState<Record<string, string>>({})
  const [checked, setChecked] = useState(false)
  const [ackStaleQuotes, setAckStaleQuotes] = useState(false)
  const [ackSnapshotWarnings, setAckSnapshotWarnings] = useState(false)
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
  const showStatus = (text: string) =>
    setStatusAnnouncement((prev) => ({ text, seq: text ? prev.seq + 1 : prev.seq }))
  const showBlockers = (text: string) =>
    setBlockersAnnouncement((prev) => ({ text, seq: text ? prev.seq + 1 : prev.seq }))

  const [prevSnapshot, setPrevSnapshot] = useState(snapshot)
  const [prevReport, setPrevReport] = useState(report)
  if (prevSnapshot !== snapshot || prevReport !== report) {
    setPrevSnapshot(snapshot)
    setPrevReport(report)
    setInlineQuotes({})
    setInlineFx({})
    setChecked(false)
    setAckStaleQuotes(false)
    setAckSnapshotWarnings(false)
  }

  function resetOverrides() {
    setInlineQuotes({})
    setInlineFx({})
    setChecked(false)
    setAckStaleQuotes(false)
    setAckSnapshotWarnings(false)
  }

  const stale = preview && (preview.snapshot !== snapshot || preview.report !== report)

  const inlineFxErrors: Record<string, string> = {}
  const inlineQuoteErrors: Record<string, string> = {}
  let computedValue: Valuation | undefined

  if (preview) {
    const mergedFxRates: Record<string, number> = { ...(preview.baseQuotes.fx_rates ?? {}) }
    for (const currency of preview.baseValue.missing_fx) {
      const raw = inlineFx[currency] ?? ''
      if (!raw.trim()) continue
      const parsed = parsePositiveNumber(raw)
      if (!Number.isFinite(parsed)) {
        inlineFxErrors[currency] = `Inserisci un tasso ${currency}/EUR positivo e finito.`
      } else {
        mergedFxRates[currency] = parsed
      }
    }

    const mergedQuotes: Quote[] = [...preview.baseQuotes.quotes]
    for (const position of preview.baseValue.missing_positions) {
      const key = positionKey(position)
      const draft = inlineQuotes[key]
      if (!draft || !hasAnyDraftInput(draft, position)) continue
      const parsed = parseInlineQuote(position, draft)
      if (parsed.error) {
        inlineQuoteErrors[key] = parsed.error
      } else if (parsed.quote) {
        mergedQuotes.push(parsed.quote)
      }
    }

    const effectiveQuotes: QuoteFile = {
      as_of: preview.baseQuotes.as_of,
      quotes: mergedQuotes,
      ...(Object.keys(mergedFxRates).length > 0 ? { fx_rates: mergedFxRates } : {}),
    }
    computedValue = valueRevolut(preview.snapshot, effectiveQuotes)
  }

  const hasInlineErrors =
    Object.keys(inlineFxErrors).length > 0 || Object.keys(inlineQuoteErrors).length > 0
  const needsStaleAck = Boolean(computedValue?.stale_quotes && !ackStaleQuotes)
  const needsWarningsAck = Boolean(computedValue?.snapshot_warnings && !ackSnapshotWarnings)
  const confirmDisabled =
    busy ||
    !checked ||
    Boolean(stale) ||
    !computedValue ||
    computedValue.blockers.length > 0 ||
    hasInlineErrors ||
    needsStaleAck ||
    needsWarningsAck

  const Wrapper = embedded ? 'div' : 'article'
  const wrapperClass = embedded
    ? `drawer-step-card${snapshot ? ' is-active' : ''}`
    : 'panel investment-panel'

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

  return (
    <Wrapper className={wrapperClass}>
      {embedded ? (
        <h4 ref={headingRef} tabIndex={-1} className="drawer-step-title">
          2. Valorizza posizioni
        </h4>
      ) : (
        <h2 ref={headingRef} tabIndex={-1}>
          Valorizza le posizioni Revolut
        </h2>
      )}
      <p className="drawer-muted-note">
        Carica le quotazioni JSON multi-valuta offline con tassi <code>fx_rates</code> verso EUR
        opzionali. Ogni riga richiede data, codice ISIN, ticker, codice di borsa (es. XMIL) e fonte
        HTTPS. Nessuna richiesta di mercato automatica; puoi completare inline eventuali prezzi o
        cambi mancanti e confermare esplicitamente quotazioni datate o eventi societari nello
        storico.
      </p>
      {!snapshot ? (
        <p className="drawer-muted-note">
          {embedded
            ? 'Completa il passo 1 salvando gli estratti Revolut.'
            : 'Salva prima lo storico Revolut per valorizzare le posizioni.'}
        </p>
      ) : (
        <>
          <div className="drawer-inline-actions">
            <button
              type="button"
              className="quiet-button"
              disabled={busy}
              onClick={downloadTemplate}
            >
              Scarica modello JSON
            </button>
          </div>
          <form
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              const file = new FormData(event.currentTarget).get('quotes')
              setPreview(undefined)
              resetOverrides()
              clearError()
              showStatus('')
              showBlockers('')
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
                  const baseQuotes = parseQuotes(await file.text())
                  const baseValue = valueRevolut(snapshot, baseQuotes)
                  setPreview({ baseQuotes, baseValue, snapshot, report })
                  const openCount = snapshot.positions.filter((p) => p.open).length
                  const totalLabel = baseValue.blockers.length ? 'Subtotale coperto' : 'Totale'
                  const missingPart =
                    baseValue.missing.length > 0
                      ? ` · Mancanti: ${baseValue.missing.join(', ')}`
                      : ''
                  showStatus(
                    `Anteprima valorizzazione al ${baseValue.as_of}: copertura ${baseValue.rows.length}/${openCount} posizioni · ${totalLabel} ${formatEur(baseValue.total_eur)}${missingPart}.`,
                  )
                  if (baseValue.blockers.length > 0) {
                    showBlockers(
                      `Blocchi alla valorizzazione (${baseValue.blockers.length}): ${baseValue.blockers.join(' ')}`,
                    )
                  }
                } catch (e) {
                  valuationErrors.setFieldError(
                    'quotes',
                    e instanceof Error ? e.message : 'File non valido.',
                  )
                }
              })
            }}
          >
            <FormErrorSummary
              errors={valuationErrors.errors}
              fieldLabels={valuationFieldLabels}
              fieldId={valuationErrors.fieldId}
              submitCount={valuationErrors.submitCount}
              actionLabel="continuare"
            />
            <FormField
              label="Quotazioni JSON"
              id={valuationErrors.fieldId('quotes')}
              error={valuationErrors.errors.quotes}
            >
              {(props) => (
                <input
                  {...props}
                  name="quotes"
                  type="file"
                  accept=".json,application/json"
                  required
                  disabled={busy}
                  onChange={() => {
                    valuationErrors.clearField('quotes')
                    resetOverrides()
                  }}
                />
              )}
            </FormField>
            <div className="form-submit-slot">
              <button ref={analyzeButtonRef} className="connect" disabled={busy}>
                Anteprima valorizzazione
              </button>
            </div>
          </form>
        </>
      )}
      <LiveStatus
        politeness="assertive"
        message={error}
        announcementKey={errorSeq}
        className="operational-alert"
      />
      <LiveStatus
        politeness="assertive"
        visuallyHidden
        message={blockersAnnouncement.text}
        announcementKey={blockersAnnouncement.seq}
      />
      <LiveStatus
        politeness="assertive"
        visuallyHidden
        message={stale ? 'Storico o rapporto cambiato: genera una nuova anteprima.' : ''}
      />
      <LiveStatus
        politeness="polite"
        visuallyHidden
        message={statusAnnouncement.text}
        announcementKey={statusAnnouncement.seq}
      />
      {preview && computedValue && (
        <div className="drawer-preview-block">
          <h3>Anteprima · {formatItalianDate(computedValue.as_of)}</h3>
          <p>
            Copertura {computedValue.rows.length}/
            {preview.snapshot.positions.filter((p) => p.open).length} posizioni · cassa{' '}
            {formatEur(computedValue.cash_eur)} ·{' '}
            {computedValue.blockers.length ? 'Subtotale coperto' : 'Totale'}{' '}
            {formatEur(computedValue.total_eur)}
          </p>
          {computedValue.cash_breakdown.some((c) => c.currency !== 'EUR') && (
            <p className="valuation-cash-detail">
              Dettaglio cassa:{' '}
              {computedValue.cash_breakdown
                .map((c) =>
                  c.currency === 'EUR'
                    ? formatEur(c.amount)
                    : c.value_eur !== null && c.fx_rate !== null
                      ? `${formatCurrency(c.amount, c.currency)} × ${c.fx_rate} = ${formatEur(c.value_eur)}`
                      : `${formatCurrency(c.amount, c.currency)} (cambio ${c.currency}/EUR mancante)`,
                )
                .join(' · ')}
            </p>
          )}
          <p>
            {computedValue.cost_basis_eur !== undefined ? (
              <>
                Costo di carico {formatEur(computedValue.cost_basis_eur)} · Plus/minusvalenza{' '}
                {formatEur(computedValue.unrealized_gain_eur ?? 0)} · Rendimento{' '}
                {computedValue.return_pct !== undefined
                  ? returnPercent.format(computedValue.return_pct)
                  : 'Non disponibile'}
              </>
            ) : (
              'Costo di carico e plus/minusvalenza: Non disponibile.'
            )}
          </p>
          {preview.report ? (
            <p>
              Stima attuale: {formatEur(preview.report.config.accounts.revolut?.initial_eur ?? 0)}.
              Confermando, gli scenari ripartono dalla data delle quotazioni per{' '}
              {formatScenarioYears(scenarioYears(preview.report.results))}, con i PAC e tassi del
              rapporto. Gli altri conti mantengono le ultime valorizzazioni disponibili.
            </p>
          ) : (
            <p>
              Nessun rapporto investimenti precedente. Confermando verrà creato un nuovo rapporto
              autonomo con gli scenari standard a cinque anni a partire dalla data delle quotazioni.
            </p>
          )}
          <ul>
            {computedValue.rows.map((row) => (
              <li key={`${row.broker_ticker}:${row.currency}`}>
                {row.broker_ticker} → {row.isin} · {row.ticker} / {row.market} ·{' '}
                {row.currency === 'EUR'
                  ? `${row.quantity} × ${formatEur(row.price)} = ${formatEur(row.value_eur ?? row.value_native)}`
                  : row.value_eur !== null && row.fx_rate !== null
                    ? `${row.quantity} × ${formatCurrency(row.price, row.currency)} = ${formatCurrency(row.value_native, row.currency)} (× ${row.fx_rate} = ${formatEur(row.value_eur)})`
                    : `${row.quantity} × ${formatCurrency(row.price, row.currency)} = ${formatCurrency(row.value_native, row.currency)} (cambio ${row.currency}/EUR mancante)`}
                {row.cost_basis_eur !== undefined && ` · Costo ${formatEur(row.cost_basis_eur)}`}
                {row.unrealized_gain_eur !== undefined &&
                  ` · P&L ${formatEur(row.unrealized_gain_eur)} (${row.return_pct !== undefined ? returnPercent.format(row.return_pct) : 'Non disponibile'})`}{' '}
                ·{' '}
                <a href={row.source} target="_blank" rel="noreferrer">
                  Fonte dichiarata
                </a>
              </li>
            ))}
          </ul>

          {preview.baseValue.missing_fx.length > 0 && (
            <section className="valuation-inline-section" aria-label="Tassi di cambio mancanti">
              <h4>Tassi di cambio verso EUR</h4>
              <p>
                Inserisci il tasso di cambio (EUR per 1 unità di valuta estera) alla data{' '}
                {preview.baseQuotes.as_of}.
              </p>
              <div className="valuation-inline-fx-grid">
                {preview.baseValue.missing_fx.map((currency) => (
                  <label key={currency} className="valuation-inline-field">
                    <span>1 {currency} in EUR</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      placeholder="es. 0.92"
                      value={inlineFx[currency] ?? ''}
                      disabled={busy}
                      aria-invalid={Boolean(inlineFxErrors[currency]) || undefined}
                      onChange={(e) =>
                        setInlineFx((current) => ({ ...current, [currency]: e.target.value }))
                      }
                    />
                    <LiveStatus
                      politeness="assertive"
                      className="valuation-inline-error"
                      message={inlineFxErrors[currency] ?? ''}
                    />
                  </label>
                ))}
              </div>
            </section>
          )}

          {preview.baseValue.missing_positions.length > 0 && (
            <section className="valuation-inline-section" aria-label="Quotazioni mancanti">
              <h4>Completa quotazioni mancanti inline</h4>
              {preview.baseValue.missing_positions.map((position) => {
                const key = positionKey(position)
                const draft = inlineQuotes[key] ?? defaultInlineDraft(position)
                const updateDraft = (patch: Partial<InlineQuoteDraft>) => {
                  setInlineQuotes((current) => ({
                    ...current,
                    [key]: { ...(current[key] ?? defaultInlineDraft(position)), ...patch },
                  }))
                }
                return (
                  <fieldset key={key} className="valuation-inline-quote">
                    <legend>
                      {position.broker_ticker} ({position.currency}) · {position.quantity} quote
                    </legend>
                    <div className="valuation-inline-quote-grid">
                      <label className="valuation-inline-field">
                        <span>ISIN</span>
                        <input
                          type="text"
                          placeholder="es. US0378331005"
                          value={draft.isin}
                          disabled={busy}
                          onChange={(e) => updateDraft({ isin: e.target.value })}
                        />
                      </label>
                      <label className="valuation-inline-field">
                        <span>Ticker</span>
                        <input
                          type="text"
                          placeholder={position.broker_ticker}
                          value={draft.ticker}
                          disabled={busy}
                          onChange={(e) => updateDraft({ ticker: e.target.value })}
                        />
                      </label>
                      <label className="valuation-inline-field">
                        <span>Mercato MIC</span>
                        <input
                          type="text"
                          placeholder="es. XNAS"
                          value={draft.market}
                          disabled={busy}
                          onChange={(e) => updateDraft({ market: e.target.value })}
                        />
                      </label>
                      <label className="valuation-inline-field">
                        <span>Prezzo ({position.currency})</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          placeholder="es. 185.50"
                          value={draft.price}
                          disabled={busy}
                          onChange={(e) => updateDraft({ price: e.target.value })}
                        />
                      </label>
                      <label className="valuation-inline-field valuation-inline-source">
                        <span>Fonte HTTPS</span>
                        <input
                          type="url"
                          placeholder="https://example.com/quote"
                          value={draft.source}
                          disabled={busy}
                          onChange={(e) => updateDraft({ source: e.target.value })}
                        />
                      </label>
                    </div>
                    <LiveStatus
                      politeness="assertive"
                      className="valuation-inline-error"
                      message={inlineQuoteErrors[key] ?? ''}
                    />
                  </fieldset>
                )
              })}
            </section>
          )}

          {computedValue.missing.length > 0 && <p>Mancanti: {computedValue.missing.join(', ')}</p>}
          {computedValue.blockers.length > 0 && (
            <ul>
              {computedValue.blockers.map((b, i) => (
                <li key={i}>{b}</li>
              ))}
            </ul>
          )}
          {stale && <p>Storico o rapporto cambiato: genera una nuova anteprima.</p>}
          <div className="valuation-acknowledgments">
            {computedValue.stale_quotes && (
              <label className="valuation-ack-label">
                <input
                  type="checkbox"
                  checked={ackStaleQuotes}
                  disabled={busy}
                  onChange={(e) => setAckStaleQuotes(e.target.checked)}
                />
                <span>
                  Le quotazioni sono più vecchie di sette giorni ({computedValue.as_of}). Confermo
                  di volerle usare comunque.
                </span>
              </label>
            )}
            {computedValue.snapshot_warnings && (
              <label className="valuation-ack-label">
                <input
                  type="checkbox"
                  checked={ackSnapshotWarnings}
                  disabled={busy}
                  onChange={(e) => setAckSnapshotWarnings(e.target.checked)}
                />
                <span>
                  Lo storico Revolut contiene {preview.snapshot.warnings.length}{' '}
                  {preview.snapshot.warnings.length === 1 ? 'anomalia' : 'anomalie'} di prezzo o
                  eventi societari (come frazionamenti o dividendi). Confermo di averli verificati.
                </span>
              </label>
            )}
            <label className="valuation-ack-label">
              <input
                type="checkbox"
                checked={checked}
                disabled={busy}
                onChange={(e) => setChecked(e.target.checked)}
              />
              <span>
                Ho verificato fonti, codice ISIN, codice di borsa, quantità, cassa, tassi di cambio
                ed eventi societari (come frazionamenti o dividendi). Lo storico è completo fino
                alla data delle quotazioni, con posizioni e cassa iniziali a zero.
              </span>
            </label>
          </div>

          <div className="valuation-actions">
            <button
              type="button"
              className="connect"
              disabled={confirmDisabled}
              onClick={() => {
                void run(async () => {
                  // Compute only after explicit confirmation; persist report and evidence atomically.
                  const confirmedValue = computedValue
                  const next = applyRevolutValuation(
                    preview.report,
                    manualAccounts ?? [],
                    confirmedValue,
                    {
                      stale_quotes: ackStaleQuotes,
                      snapshot_warnings: ackSnapshotWarnings,
                    },
                  )
                  await save(
                    next.report,
                    createSavedValuation(confirmedValue, next.previousReport, preview.snapshot),
                    manualAccounts && next.manualAccounts,
                  )
                  focusHandoff.arm()
                  setPreview(undefined)
                  resetOverrides()
                  showBlockers('')
                  const message = `Valorizzazione Revolut confermata e scenari aggiornati · ${confirmedValue.as_of} · ${formatEur(confirmedValue.total_eur)}.`
                  if (onNotify) {
                    showStatus('')
                    onNotify(message)
                  } else showStatus(message)
                })
              }}
            >
              Conferma valorizzazione e ricalcola scenari
            </button>
            <button
              type="button"
              className="quiet-button"
              disabled={busy}
              onClick={() => {
                focusHandoff.arm()
                setPreview(undefined)
                resetOverrides()
                showStatus('')
                showBlockers('')
              }}
            >
              Scarta valorizzazione
            </button>
          </div>
        </div>
      )}
      {saved && (
        <details className="drawer-details">
          <summary>
            Ultima valorizzazione confermata · {formatItalianDate(saved.value.as_of)} ·{' '}
            {formatEur(saved.value.total_eur)}
          </summary>
          <p>
            Confermata il {formatItalianDateTime(saved.confirmedAt)}. Stima precedente conservata:{' '}
            {saved.noPreviousEstimate
              ? 'Nessuna (primo rapporto)'
              : formatEur(getPreviousInitialEur(saved))}
            . L’evidenza si riferisce allo storico presente alla conferma; import successivi
            richiedono una nuova valorizzazione.
          </p>
          <ul>
            {saved.value.rows.map((r) => {
              const currency = r.currency || 'EUR'
              const valueNative = r.value_native ?? r.quantity * r.price
              return (
                <li key={`${r.broker_ticker}:${currency}`}>
                  {r.isin} · {r.market} · {r.quantity} quote ·{' '}
                  {currency === 'EUR'
                    ? formatEur(r.price)
                    : `${formatCurrency(r.price, currency)} (${formatCurrency(valueNative, currency)} → ${formatEur(r.value_eur ?? valueNative)})`}{' '}
                  ·{' '}
                  <a href={r.source} target="_blank" rel="noreferrer">
                    Fonte dichiarata
                  </a>
                </li>
              )
            })}
          </ul>
        </details>
      )}
    </Wrapper>
  )
}
