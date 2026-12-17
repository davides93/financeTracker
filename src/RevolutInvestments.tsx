import { nativeStorage } from './vaultStorage'
import { useRef, useState } from 'react'
import { PaginatedList } from './PaginatedList'
import { FormErrorSummary, FormField } from './FormField'
import { useFieldErrors } from './useFieldErrors'
import type { FieldErrors } from './useFieldErrors'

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
  positions: { broker_ticker: string; quantity: string; currency: string; open: boolean; isin?: string; name?: string }[]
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

export function RevolutInvestments({ snapshot, save }: {
  snapshot?: RevolutSnapshot; save: (snapshot: RevolutSnapshot) => Promise<void>
}) {
  const [preview, setPreview] = useState<RevolutSnapshot>()
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [error, setError] = useState('')
  const [positionsOpen, setPositionsOpen] = useState(false)
  const [movementsOpen, setMovementsOpen] = useState(false)
  const [warningsOpen, setWarningsOpen] = useState(false)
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
  const [hasVisible, setHasVisible] = useState(Boolean(visible))
  if (hasVisible !== Boolean(visible)) {
    setHasVisible(Boolean(visible))
    if (!visible) {
      setPositionsOpen(false)
      setMovementsOpen(false)
      setWarningsOpen(false)
    }
  }
  return <article className="panel investment-panel">
    <h2>Importa Revolut Investimenti</h2>{nativeStorage && <p>Motore Trading non ancora incluso nel pacchetto. Ripristina un backup cifrato con lo storico già importato per valorizzarlo offline.</p>}
    <p>Carica l’estratto del conto Trading e il prospetto profitti e perdite dello stesso periodo. Il motore riconcilia le vendite e ricostruisce quantità e cassa assumendo un saldo iniziale a zero.</p>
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
            onChange={() => revolutErrors.clearField('pnl')}
          />
        )}
      </FormField>
      <div className="form-submit-slot">
        <button className="connect" disabled={busy || nativeStorage}>Analizza estratti Revolut</button>
      </div>
    </form>
    {error && <p role="alert" className="operational-alert">{error}</p>}
    {visible && <>
      <p>{preview ? 'Anteprima' : 'Storico salvato'} · {visible.transaction_count} movimenti · {visible.positions.filter(p => p.open).length} posizioni aperte · {visible.realized_pnl_lots} lotti venduti riconciliati</p>
      <p>Dal {visible.first_transaction.slice(0, 10)} al {visible.last_transaction.slice(0, 10)} · cassa ricostruita {Object.entries(visible.cash).map(([currency, amount]) => `${amount} ${currency}`).join(', ') || '—'}</p>
      {visible.warnings.length > 0 && (
        <details onToggle={event => setWarningsOpen(event.currentTarget.open)}>
          <summary>
            {visible.warnings.length} {visible.warnings.length === 1 ? 'variazione di prezzo anomala' : 'variazioni di prezzo anomale'} da verificare
          </summary>
          {warningsOpen && (
            <ul>
              {visible.warnings.map((w, index) => (
                <li key={`${w.ticker ?? 'warning'}-${w.date ?? index}-${index}`}>{formatWarningItem(w)}</li>
              ))}
            </ul>
          )}
        </details>
      )}
      <details onToggle={event => setPositionsOpen(event.currentTarget.open)}><summary>Posizioni aperte</summary>{positionsOpen && <ul>{visible.positions.filter(p => p.open).map(p => <li key={`${p.broker_ticker}-${p.currency}`}>{p.broker_ticker} · {p.quantity} quote · {p.currency}</li>)}</ul>}</details>
      <details onToggle={event => setMovementsOpen(event.currentTarget.open)}><summary>Movimenti Revolut Investimenti</summary>{movementsOpen && <PaginatedList
        items={visible.movements}
        resetKey={visible}
        getKey={(_, index) => index}
        renderItem={m => <>{m.date.slice(0, 10)} · {m.type} {m.ticker} · {m.amount} {m.currency}</>}
      />}</details>
      <p>Questo import salva lo storico Trading separatamente. Per aggiornare il rapporto e gli scenari usa “Valorizza le posizioni Revolut” e conferma l’anteprima delle quotazioni.</p>
    </>}
    {preview && <>
      <button className="connect" disabled={busy} onClick={() => void run(async () => { await save(preview); setPreview(undefined) })}>Salva storico Revolut</button>
      <button className="quiet-button" disabled={busy} onClick={() => setPreview(undefined)}>Scarta anteprima</button>
    </>}
  </article>
}
