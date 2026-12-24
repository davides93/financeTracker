import { nativeStorage } from './vaultStorage'
import { useRef, useState } from 'react'
import { PaginatedList } from './PaginatedList'
import { formatItalianDate } from './formatDate'
import { LiveStatus } from './LiveStatus'
import { FormErrorSummary, FormField } from './FormField'
import { useAsyncGuard } from './useAsyncGuard'
import { useFieldErrors } from './useFieldErrors'
import type { FieldErrors } from './useFieldErrors'
import { useFocusHandoff } from './useFocusHandoff'

export type RevolutWarning = {
  kind: string
  ticker?: string
  date?: string
  quantity_held_before?: string
  previous_price?: string
  new_price?: string
}

export type RevolutSnapshot = {
  first_transaction: string
  last_transaction: string
  transaction_count: number
  realized_pnl_lots: number
  positions: {
    broker_ticker: string
    quantity: string
    currency: string
    open: boolean
    isin?: string
    name?: string
    cost_basis_eur?: number
  }[]
  cash: Record<string, string>
  warnings: RevolutWarning[]
  movements: { date: string; type: string; ticker: string; amount: string; currency: string }[]
}

const warningKindLabels: Record<string, string> = {
  large_trade_price_change: 'variazione di prezzo anomala',
}

function formatWarningItem(warning: RevolutWarning): string {
  const parts: string[] = []
  if (warning.date) parts.push(warning.date.slice(0, 10))
  if (warning.ticker) parts.push(warning.ticker)
  const label = warningKindLabels[warning.kind]
  parts.push(label ? `${label} (${warning.kind})` : warning.kind)
  if (warning.previous_price !== undefined && warning.new_price !== undefined) {
    parts.push(`${warning.previous_price} → ${warning.new_price}`)
  } else if (warning.previous_price !== undefined) {
    parts.push(`prezzo prec. ${warning.previous_price}`)
  } else if (warning.new_price !== undefined) {
    parts.push(`nuovo prezzo ${warning.new_price}`)
  }
  return parts.join(' · ')
}

const revolutFieldLabels: Record<string, string> = {
  account: 'Estratto Trading CSV',
  pnl: 'Profitti e perdite CSV',
}

export function RevolutInvestments({
  snapshot,
  save,
  onNotify,
  embedded = false,
}: {
  snapshot?: RevolutSnapshot
  save: (snapshot: RevolutSnapshot) => Promise<void>
  onNotify?: (message: string) => void
  embedded?: boolean
}) {
  const [preview, setPreview] = useState<RevolutSnapshot>()
  const { busy, error, errorSeq, clearError, run } = useAsyncGuard('Operazione non riuscita.')
  const headingRef = useRef<HTMLHeadingElement>(null)
  const analyzeButtonRef = useRef<HTMLButtonElement>(null)
  const [statusAnnouncement, setStatusAnnouncement] = useState({ text: '', seq: 0 })
  const [warningAnnouncement, setWarningAnnouncement] = useState({ text: '', seq: 0 })
  const [positionsOpen, setPositionsOpen] = useState(false)
  const [movementsOpen, setMovementsOpen] = useState(false)
  const [warningsOpen, setWarningsOpen] = useState(false)
  const [editingCsv, setEditingCsv] = useState(false)
  const revolutErrors = useFieldErrors()
  const focusHandoff = useFocusHandoff({
    targetRef: analyzeButtonRef,
    fallbackRef: headingRef,
    ready: !preview && !busy,
  })
  const headingHandoff = useFocusHandoff({ targetRef: headingRef })
  const showStatus = (text: string) =>
    setStatusAnnouncement((prev) => ({ text, seq: text ? prev.seq + 1 : prev.seq }))
  const showWarning = (text: string) =>
    setWarningAnnouncement((prev) => ({ text, seq: text ? prev.seq + 1 : prev.seq }))
  const visible = preview ?? snapshot
  const openPositions = visible ? visible.positions.filter((p) => p.open) : []
  const [hasVisible, setHasVisible] = useState(Boolean(visible))
  if (hasVisible !== Boolean(visible)) {
    setHasVisible(Boolean(visible))
    if (!visible) {
      setPositionsOpen(false)
      setMovementsOpen(false)
      setWarningsOpen(false)
    }
  }
  const showUploadForm = !embedded || !snapshot || editingCsv || Boolean(preview)
  const showDetails = !embedded || editingCsv || Boolean(preview)
  const Wrapper = embedded ? 'div' : 'article'

  return (
    <Wrapper className={embedded ? 'drawer-step-card' : 'panel investment-panel'}>
      {embedded ? (
        <h4 ref={headingRef} tabIndex={-1} className="drawer-step-title">
          1. Estratti Revolut
        </h4>
      ) : (
        <h2 ref={headingRef} tabIndex={-1}>
          Importa Revolut Investimenti
        </h2>
      )}
      {nativeStorage && (
        <p className="drawer-muted-note">
          L’analisi diretta degli estratti Revolut è disponibile solo nella versione browser
          collegata al computer. Da qui puoi ripristinare un backup cifrato con lo storico già
          importato per valorizzarlo offline.
        </p>
      )}
      {visible && (
        <>
          <p className="drawer-step-summary">
            {preview ? 'Anteprima' : 'Storico salvato'} · {visible.transaction_count} movimenti ·{' '}
            {openPositions.length} posizioni aperte
            {showDetails && ` · ${visible.realized_pnl_lots} lotti venduti riconciliati`}
          </p>
          {showDetails && (
            <p className="drawer-muted-note">
              Dal {formatItalianDate(visible.first_transaction)} al{' '}
              {formatItalianDate(visible.last_transaction)} · cassa ricostruita{' '}
              {Object.entries(visible.cash)
                .map(([currency, amount]) => `${amount} ${currency}`)
                .join(', ') || '—'}
            </p>
          )}
          {visible.warnings.length > 0 && (
            <details
              className="drawer-details"
              onToggle={(event) => setWarningsOpen(event.currentTarget.open)}
            >
              <summary>
                {visible.warnings.length}{' '}
                {visible.warnings.length === 1
                  ? 'variazione di prezzo anomala'
                  : 'variazioni di prezzo anomale'}{' '}
                da verificare
              </summary>
              {warningsOpen && (
                <ul>
                  {visible.warnings.map((w, index) => (
                    <li key={`${w.ticker ?? 'warning'}-${w.date ?? index}-${index}`}>
                      {formatWarningItem(w)}
                    </li>
                  ))}
                </ul>
              )}
            </details>
          )}
          {embedded && snapshot && !editingCsv && !preview && (
            <div className="drawer-inline-actions">
              <button
                type="button"
                className="quiet-button"
                onClick={() => {
                  headingHandoff.arm()
                  setEditingCsv(true)
                }}
              >
                Aggiorna CSV
              </button>
            </div>
          )}
          <details
            className="drawer-details"
            onToggle={(event) => setPositionsOpen(event.currentTarget.open)}
          >
            <summary>Posizioni aperte ({openPositions.length})</summary>
            {positionsOpen && (
              <ul>
                {openPositions.map((p) => (
                  <li key={`${p.broker_ticker}-${p.currency}`}>
                    {p.broker_ticker} · {p.quantity} quote · {p.currency}
                  </li>
                ))}
              </ul>
            )}
          </details>
          <details
            className="drawer-details"
            onToggle={(event) => setMovementsOpen(event.currentTarget.open)}
          >
            <summary>Movimenti Revolut Investimenti</summary>
            {movementsOpen && (
              <PaginatedList
                items={visible.movements}
                resetKey={visible}
                getKey={(_, index) => index}
                renderItem={(m) => (
                  <>
                    {formatItalianDate(m.date)} · {m.type} {m.ticker} · {m.amount} {m.currency}
                  </>
                )}
              />
            )}
          </details>
          {!embedded && (
            <p>
              Questo import salva lo storico Trading separatamente. Per aggiornare il rapporto e gli
              scenari usa “Valorizza le posizioni Revolut” e conferma l’anteprima delle quotazioni.
            </p>
          )}
        </>
      )}
      {showUploadForm && (
        <>
          <p className="drawer-muted-note">
            Carica l’estratto del conto Trading e il prospetto profitti e perdite dello stesso
            periodo. Il motore riconcilia le vendite e ricostruisce quantità e cassa assumendo un
            saldo iniziale a zero.
          </p>
          <form
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              const form = new FormData(event.currentTarget)
              setPreview(undefined)
              const account = form.get('account')
              const pnl = form.get('pnl')
              const nextErrors: FieldErrors = {}
              const accountFile = account instanceof File && account.size > 0 ? account : undefined
              const pnlFile = pnl instanceof File && pnl.size > 0 ? pnl : undefined
              if (!accountFile) nextErrors.account = 'Seleziona il file CSV dell’estratto Trading.'
              else if (accountFile.size > 2_000_000)
                nextErrors.account = 'Il file Estratto Trading supera il limite di 2 MB.'
              if (!pnlFile) nextErrors.pnl = 'Seleziona il file CSV Profitti e perdite.'
              else if (pnlFile.size > 2_000_000)
                nextErrors.pnl = 'Il file Profitti e perdite supera il limite di 2 MB.'
              if (
                accountFile &&
                pnlFile &&
                !nextErrors.account &&
                !nextErrors.pnl &&
                accountFile.size + pnlFile.size > 2_000_000
              ) {
                nextErrors.account = 'La dimensione combinata dei due CSV supera 2 MB.'
                nextErrors.pnl = 'La dimensione combinata dei due CSV supera 2 MB.'
              }
              if (Object.keys(nextErrors).length > 0) {
                clearError()
                revolutErrors.setErrors(nextErrors)
                return
              }
              if (!accountFile || !pnlFile) return
              revolutErrors.clearErrors()
              showStatus('')
              showWarning('')
              void run(async () => {
                const response = await fetch('/api/revolut-preview', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    account: await accountFile.text(),
                    pnl: await pnlFile.text(),
                  }),
                })
                if (!response.ok)
                  throw new Error(
                    'Verifica il formato degli estratti, la riconciliazione delle vendite e che il servizio sul computer sia attivo.',
                  )
                const next = (await response.json()) as RevolutSnapshot
                setPreview(next)
                const openCount = next.positions.filter((p) => p.open).length
                showStatus(
                  `Anteprima Revolut pronta: ${next.transaction_count} movimenti, ${openCount} posizioni aperte, ${next.realized_pnl_lots} lotti venduti riconciliati.`,
                )
                if (next.warnings.length > 0) {
                  showWarning(
                    `${next.warnings.length} variazioni di prezzo anomale da verificare, ad esempio per frazionamenti.`,
                  )
                }
              })
            }}
          >
            <FormErrorSummary
              errors={revolutErrors.errors}
              fieldLabels={revolutFieldLabels}
              fieldId={revolutErrors.fieldId}
              submitCount={revolutErrors.submitCount}
              actionLabel="continuare"
            />
            <FormField
              label="Estratto Trading CSV"
              id={revolutErrors.fieldId('account')}
              error={revolutErrors.errors.account}
            >
              {(props) => (
                <input
                  {...props}
                  type="file"
                  name="account"
                  accept=".csv,text/csv"
                  required
                  disabled={busy || nativeStorage}
                  onChange={() => revolutErrors.clearField('account')}
                />
              )}
            </FormField>
            <FormField
              label="Profitti e perdite CSV"
              id={revolutErrors.fieldId('pnl')}
              error={revolutErrors.errors.pnl}
            >
              {(props) => (
                <input
                  {...props}
                  type="file"
                  name="pnl"
                  accept=".csv,text/csv"
                  required
                  disabled={busy || nativeStorage}
                  onChange={() => revolutErrors.clearField('pnl')}
                />
              )}
            </FormField>
            <div className="form-submit-slot">
              <button ref={analyzeButtonRef} className="connect" disabled={busy || nativeStorage}>
                Analizza estratti Revolut
              </button>
              {embedded && snapshot && editingCsv && !preview && (
                <button
                  type="button"
                  className="quiet-button"
                  disabled={busy}
                  onClick={() => {
                    headingHandoff.arm()
                    setEditingCsv(false)
                    revolutErrors.clearAll()
                    clearError()
                  }}
                >
                  Annulla
                </button>
              )}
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
        message={warningAnnouncement.text}
        announcementKey={warningAnnouncement.seq}
      />
      <LiveStatus
        politeness="polite"
        visuallyHidden
        message={statusAnnouncement.text}
        announcementKey={statusAnnouncement.seq}
      />
      {preview && (
        <div className={embedded ? 'drawer-inline-actions' : 'button-group'}>
          <button
            type="button"
            className="connect"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const savedPreview = preview
                await save(savedPreview)
                focusHandoff.arm()
                setPreview(undefined)
                setEditingCsv(false)
                showWarning('')
                const openCount = savedPreview.positions.filter((p) => p.open).length
                const message = `Storico Revolut salvato nell’archivio privato · ${savedPreview.transaction_count} movimenti · ${openCount} posizioni aperte · ${savedPreview.realized_pnl_lots} lotti venduti riconciliati.`
                if (onNotify) {
                  showStatus('')
                  onNotify(message)
                } else showStatus(message)
              })
            }
          >
            Salva storico Revolut
          </button>
          <button
            type="button"
            className="quiet-button"
            disabled={busy}
            onClick={() => {
              focusHandoff.arm()
              setPreview(undefined)
              showStatus('')
              showWarning('')
            }}
          >
            Scarta anteprima
          </button>
        </div>
      )}
    </Wrapper>
  )
}
