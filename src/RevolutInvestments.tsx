import { nativeStorage } from './vaultStorage'
import { useRef, useState } from 'react'
import { PaginatedList } from './PaginatedList'
import { FormErrorSummary, FormField } from './FormField'
import { useFieldErrors } from './useFieldErrors'
import type { FieldErrors } from './useFieldErrors'

export type RevolutSnapshot = {
  first_transaction: string
  last_transaction: string
  transaction_count: number
  realized_pnl_lots: number
  positions: { broker_ticker: string; quantity: string; currency: string; open: boolean }[]
  cash: Record<string, string>
  warnings: { kind: string }[]
  movements: { date: string; type: string; ticker: string; amount: string; currency: string }[]
}

const revolutFieldLabels: Record<string, string> = {
  account: 'Estratto Trading CSV',
  pnl: 'Profitti e perdite CSV',
}

export function RevolutInvestments({ snapshot, save, embedded = false }: {
  snapshot?: RevolutSnapshot; save: (snapshot: RevolutSnapshot) => Promise<void>; embedded?: boolean
}) {
  const [preview, setPreview] = useState<RevolutSnapshot>()
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [error, setError] = useState('')
  const [positionsOpen, setPositionsOpen] = useState(false)
  const [movementsOpen, setMovementsOpen] = useState(false)
  const [editingCsv, setEditingCsv] = useState(false)
  const revolutErrors = useFieldErrors()
  async function run(action: () => Promise<void>) {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    try { await action() }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Operazione non riuscita.') }
    finally { pending.current = false; setBusy(false) }
  }
  const visible = preview ?? snapshot
  const openPositions = visible ? visible.positions.filter(p => p.open) : []
  const [hasVisible, setHasVisible] = useState(Boolean(visible))
  if (hasVisible !== Boolean(visible)) {
    setHasVisible(Boolean(visible))
    if (!visible) {
      setPositionsOpen(false)
      setMovementsOpen(false)
    }
  }
  const showUploadForm = !embedded || !snapshot || editingCsv || Boolean(preview)
  const Wrapper = embedded ? 'div' : 'article'
  const wrapperClass = embedded ? 'drawer-step-card' : 'panel investment-panel'

  return <Wrapper className={wrapperClass}>
    {embedded ? <h4 className="drawer-step-title">1. Estratti Revolut</h4> : <h2>Importa Revolut Investimenti</h2>}
    {nativeStorage && <p className="drawer-muted-note">Motore Trading non ancora incluso nel pacchetto. Ripristina un backup cifrato con lo storico già importato per valorizzarlo offline.</p>}
    {visible && <>
      <p className="drawer-step-summary">{preview ? 'Anteprima' : 'Storico salvato'} · {visible.transaction_count} movimenti · {openPositions.length} posizioni aperte{!embedded && ` · ${visible.realized_pnl_lots} lotti venduti riconciliati`}</p>
      {(!embedded || editingCsv || Boolean(preview)) && <>
        <p className="drawer-muted-note">Dal {visible.first_transaction.slice(0, 10)} al {visible.last_transaction.slice(0, 10)} · cassa ricostruita {Object.entries(visible.cash).map(([currency, amount]) => `${amount} ${currency}`).join(', ') || '—'}</p>
        {visible.warnings.length > 0 && <p className="drawer-muted-note">{visible.warnings.length} variazioni di prezzo anomale da verificare, ad esempio per frazionamenti.</p>}
      </>}
      {embedded && snapshot && !editingCsv && !preview && (
        <div className="drawer-inline-actions">
          <button type="button" className="quiet-button" onClick={() => setEditingCsv(true)}>Aggiorna CSV</button>
        </div>
      )}
      <details className="drawer-details" onToggle={event => setPositionsOpen(event.currentTarget.open)}><summary>Posizioni aperte ({openPositions.length})</summary>{positionsOpen && <ul>{openPositions.map(p => <li key={`${p.broker_ticker}-${p.currency}`}>{p.broker_ticker} · {p.quantity} quote · {p.currency}</li>)}</ul>}</details>
      <details className="drawer-details" onToggle={event => setMovementsOpen(event.currentTarget.open)}><summary>Movimenti Revolut Investimenti</summary>{movementsOpen && <PaginatedList
        items={visible.movements}
        resetKey={visible}
        getKey={(_, index) => index}
        renderItem={m => <>{m.date.slice(0, 10)} · {m.type} {m.ticker} · {m.amount} {m.currency}</>}
      />}</details>
      {!embedded && <p>Questo import salva lo storico Trading separatamente. Per aggiornare il rapporto e gli scenari usa “Valorizza le posizioni Revolut” e conferma l’anteprima delle quotazioni.</p>}
    </>}
    {showUploadForm && <>
      <p className="drawer-muted-note">Carica l’estratto del conto Trading e il prospetto profitti e perdite dello stesso periodo. Il motore riconcilia le vendite e ricostruisce quantità e cassa assumendo un saldo iniziale a zero.</p>
      <form noValidate onSubmit={event => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        setPreview(undefined)
        const account = form.get('account')
        const pnl = form.get('pnl')
        const nextErrors: FieldErrors = {}
        const accountFile = account instanceof File && account.size > 0 ? account : undefined
        const pnlFile = pnl instanceof File && pnl.size > 0 ? pnl : undefined
        if (!accountFile) nextErrors.account = 'Seleziona il file CSV dell’estratto Trading.'
        else if (accountFile.size > 2_000_000) nextErrors.account = 'Il file Estratto Trading supera il limite di 2 MB.'
        if (!pnlFile) nextErrors.pnl = 'Seleziona il file CSV Profitti e perdite.'
        else if (pnlFile.size > 2_000_000) nextErrors.pnl = 'Il file Profitti e perdite supera il limite di 2 MB.'
        if (accountFile && pnlFile && !nextErrors.account && !nextErrors.pnl && accountFile.size + pnlFile.size > 2_000_000) {
          nextErrors.account = 'La dimensione combinata dei due CSV supera 2 MB.'
          nextErrors.pnl = 'La dimensione combinata dei due CSV supera 2 MB.'
        }
        if (Object.keys(nextErrors).length > 0) {
          setError('')
          revolutErrors.setErrors(nextErrors)
          return
        }
        if (!accountFile || !pnlFile) return
        revolutErrors.clearErrors()
        void run(async () => {
          const response = await fetch('/api/revolut-preview', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ account: await accountFile.text(), pnl: await pnlFile.text() }),
          })
          if (!response.ok) throw new Error('Verifica il formato degli estratti, la riconciliazione delle vendite e il motore locale.')
          setPreview(await response.json() as RevolutSnapshot)
        })
      }}>
        <FormErrorSummary
          errors={revolutErrors.errors}
          fieldLabels={revolutFieldLabels}
          fieldId={revolutErrors.fieldId}
          submitCount={revolutErrors.submitCount}
          actionLabel="continuare"
        />
        <FormField label="Estratto Trading CSV" id={revolutErrors.fieldId('account')} error={revolutErrors.errors.account}>
          {props => (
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
        <FormField label="Profitti e perdite CSV" id={revolutErrors.fieldId('pnl')} error={revolutErrors.errors.pnl}>
          {props => (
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
          <button className="connect" disabled={busy || nativeStorage}>Analizza estratti Revolut</button>
          {embedded && snapshot && editingCsv && !preview && (
            <button type="button" className="quiet-button" disabled={busy} onClick={() => { setEditingCsv(false); revolutErrors.clearAll(); setError('') }}>Annulla</button>
          )}
        </div>
      </form>
    </>}
    {error && <p role="alert" className="operational-alert">{error}</p>}
    {preview && <div className="drawer-inline-actions">
      <button className="connect" disabled={busy} onClick={() => void run(async () => { await save(preview); setPreview(undefined); setEditingCsv(false) })}>Salva storico Revolut</button>
      <button className="quiet-button" disabled={busy} onClick={() => setPreview(undefined)}>Scarta anteprima</button>
    </div>}
  </Wrapper>
}
