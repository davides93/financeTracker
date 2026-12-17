import { nativeStorage } from './vaultStorage'
import { useRef, useState } from 'react'
import { PaginatedList } from './PaginatedList'
import { LiveStatus } from './LiveStatus'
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

export function RevolutInvestments({ snapshot, save }: {
  snapshot?: RevolutSnapshot; save: (snapshot: RevolutSnapshot) => Promise<void>
}) {
  const [preview, setPreview] = useState<RevolutSnapshot>()
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [error, setError] = useState({ text: '', seq: 0 })
  const [statusAnnouncement, setStatusAnnouncement] = useState({ text: '', seq: 0 })
  const [warningAnnouncement, setWarningAnnouncement] = useState({ text: '', seq: 0 })
  const [positionsOpen, setPositionsOpen] = useState(false)
  const [movementsOpen, setMovementsOpen] = useState(false)
  const revolutErrors = useFieldErrors()
  const showError = (text: string) => setError(prev => ({ text, seq: text ? prev.seq + 1 : prev.seq }))
  const showStatus = (text: string) => setStatusAnnouncement(prev => ({ text, seq: text ? prev.seq + 1 : prev.seq }))
  const showWarning = (text: string) => setWarningAnnouncement(prev => ({ text, seq: text ? prev.seq + 1 : prev.seq }))
  async function run(action: () => Promise<void>) {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    showError('')
    try { await action() }
    catch (failure) { showError(failure instanceof Error ? failure.message : 'Operazione non riuscita.') }
    finally { pending.current = false; setBusy(false) }
  }
  const visible = preview ?? snapshot
  const [hasVisible, setHasVisible] = useState(Boolean(visible))
  if (hasVisible !== Boolean(visible)) {
    setHasVisible(Boolean(visible))
    if (!visible) {
      setPositionsOpen(false)
      setMovementsOpen(false)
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
        showError('')
        revolutErrors.setErrors(nextErrors)
        return
      }
      if (!accountFile || !pnlFile) return
      revolutErrors.clearErrors()
      showStatus('')
      showWarning('')
      void run(async () => {
        const response = await fetch('/api/revolut-preview', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ account: await accountFile.text(), pnl: await pnlFile.text() }),
        })
        if (!response.ok) throw new Error('Verifica il formato degli estratti, la riconciliazione delle vendite e il motore locale.')
        const next = await response.json() as RevolutSnapshot
        setPreview(next)
        const openCount = next.positions.filter(p => p.open).length
        showStatus(
          `Anteprima Revolut pronta: ${next.transaction_count} movimenti, ${openCount} posizioni aperte, ${next.realized_pnl_lots} lotti venduti riconciliati.`,
        )
        if (next.warnings.length > 0) {
          showWarning(`${next.warnings.length} variazioni di prezzo anomale da verificare, ad esempio per frazionamenti.`)
        }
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
    <LiveStatus politeness="assertive" message={error.text} announcementKey={error.seq} className="operational-alert" />
    <LiveStatus politeness="assertive" visuallyHidden message={warningAnnouncement.text} announcementKey={warningAnnouncement.seq} />
    <LiveStatus politeness="polite" visuallyHidden message={statusAnnouncement.text} announcementKey={statusAnnouncement.seq} />
    {visible && <>
      <p>{preview ? 'Anteprima' : 'Storico salvato'} · {visible.transaction_count} movimenti · {visible.positions.filter(p => p.open).length} posizioni aperte · {visible.realized_pnl_lots} lotti venduti riconciliati</p>
      <p>Dal {visible.first_transaction.slice(0, 10)} al {visible.last_transaction.slice(0, 10)} · cassa ricostruita {Object.entries(visible.cash).map(([currency, amount]) => `${amount} ${currency}`).join(', ') || '—'}</p>
      {visible.warnings.length > 0 && <p>{visible.warnings.length} variazioni di prezzo anomale da verificare, ad esempio per frazionamenti.</p>}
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
      <button className="connect" disabled={busy} onClick={() => void run(async () => {
        const savedPreview = preview
        await save(savedPreview)
        setPreview(undefined)
        showWarning('')
        const openCount = savedPreview.positions.filter(p => p.open).length
        showStatus(
          `Storico salvato · ${savedPreview.transaction_count} movimenti · ${openCount} posizioni aperte · ${savedPreview.realized_pnl_lots} lotti venduti riconciliati.`,
        )
      })}>Salva storico Revolut</button>
      <button className="quiet-button" disabled={busy} onClick={() => { setPreview(undefined); showStatus(''); showWarning('') }}>Scarta anteprima</button>
    </>}
  </article>
}
