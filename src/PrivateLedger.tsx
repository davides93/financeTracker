import { nativeStorage } from './vaultStorage'
import { prepareHistory } from './historyImport'
import { LocalCopilot } from './LocalCopilot'
import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { encryptedBackup, hasVault, unlockVault } from './ledgerVault'
import type { Ledger, Movement } from './ledgerVault'
import {
  addManualMovement,
  commitImportBatch,
  deleteAccount,
  deleteMovement,
  deleteSharedExpense,
  deleteSpace,
  findTransferPair,
  formatAmountInput,
  latestImportBatchId,
  localToday,
  parseCents,
  settleSpace,
  spaceNetCents,
  undoLastImportBatch,
  updateAccount,
  updateMovement,
  updateSharedExpense,
  updateSpace,
} from './ledgerActions'
import './PrivateLedger.css'

type Vault = Awaited<ReturnType<typeof unlockVault>>
const PROVIDERS = ['ING', 'Revolut', 'American Express', 'Altro']
const money = (cents: number) => new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format(cents / 100)
const field = (data: FormData, key: string) => String(data.get(key) ?? '').trim()

export function PrivateLedger({ page, vault, onUnlock, onLock }: {
  page: string; vault?: Vault; onUnlock: (vault: Vault) => void; onLock: () => void
}) {
  const [busy, setBusy] = useState(false)
  const locked = useRef(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [showImportUndoInStatus, setShowImportUndoInStatus] = useState(false)
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof prepareHistory>>>()
  const [from, setFrom] = useState('')
  const [through, setThrough] = useState('')
  const [movementKind, setMovementKind] = useState<Movement['kind']>('expense')
  const [editingAccountId, setEditingAccountId] = useState<string>()
  const [confirmDeleteAccountId, setConfirmDeleteAccountId] = useState<string>()
  const [editingMovementId, setEditingMovementId] = useState<string>()
  const [editMovementKind, setEditMovementKind] = useState<Movement['kind']>('expense')
  const [editingSpaceId, setEditingSpaceId] = useState<string>()
  const [editingExpenseId, setEditingExpenseId] = useState<string>()

  const ledger = vault?.ledger
  const today = localToday()
  const lastImportBatch = ledger ? latestImportBatchId(ledger) : undefined
  const accountName = (id: string) => ledger?.accounts.find(a => a.id === id)?.name ?? 'Conto'
  const balance = (id: string, opening: number) => opening + (ledger?.movements ?? []).filter(m => m.account === id).reduce((sum, m) => sum + m.cents, 0)
  const period = (ledger?.movements ?? []).filter(m => (!from || m.date >= from) && (!through || m.date <= through))
  const periodExpenses = period.filter(m => m.kind === 'expense').reduce((sum, m) => sum - m.cents, 0)

  async function run(action: () => Promise<void>) {
    if (locked.current) return
    locked.current = true
    setBusy(true); setError(''); setNotice(''); setShowImportUndoInStatus(false)
    try { await action() } catch (err) { setError(err instanceof Error ? err.message : 'Operazione non riuscita') }
    finally { locked.current = false; setBusy(false) }
  }

  function mutate(update: (current: Ledger) => Ledger, message = 'Salvato nell’archivio privato.', onSuccess?: () => void) {
    if (!vault) return
    void run(async () => {
      const next = update(vault.ledger)
      await vault.save(next, vault.ledger)
      onUnlock({ ...vault, ledger: next })
      onSuccess?.()
      setNotice(message)
    })
  }

  function submit(
    event: FormEvent<HTMLFormElement>,
    update: (data: FormData, current: Ledger) => Ledger,
    options?: { message?: string; reset?: boolean; onSuccess?: () => void },
  ) {
    event.preventDefault()
    if (!vault) return
    const form = event.currentTarget
    const data = new FormData(form)
    void run(async () => {
      const next = update(data, vault.ledger)
      await vault.save(next, vault.ledger)
      onUnlock({ ...vault, ledger: next })
      if (options?.reset !== false) form.reset()
      options?.onSuccess?.()
      setNotice(options?.message ?? 'Salvato nell’archivio privato.')
    })
  }

  function handleUndoImport() {
    if (!vault) return
    void run(async () => {
      const { ledger: next, removedCount } = undoLastImportBatch(vault.ledger)
      if (removedCount === 0) return
      await vault.save(next, vault.ledger)
      onUnlock({ ...vault, ledger: next })
      setNotice('Ultima importazione annullata.')
    })
  }

  return <div className="investment private-ledger">
    <header className="topbar"><div><h1>{page}</h1><p>{nativeStorage ? 'Archivio cifrato nel database locale del dispositivo' : 'Archivio personale cifrato su questo browser'}</p></div>{vault && <button className="quiet-button" disabled={busy} onClick={onLock}>Blocca archivio</button>}</header>
    {error && <p role="alert">{error}</p>}
    {notice && <div className="ledger-status" role="status">
      <span>{notice}</span>
      {page === 'Conti' && showImportUndoInStatus && lastImportBatch && (
        <button type="button" className="quiet-button" disabled={busy} onClick={handleUndoImport}>Annulla ultima importazione</button>
      )}
    </div>}
    {!ledger ? <article className="panel investment-panel">
      <h2>{hasVault() ? 'Sblocca archivio' : 'Crea archivio privato'}</h2>
      <p>Conserva la passphrase. Puoi esportare una copia cifrata dal Profilo. La sincronizzazione automatica è in preparazione.</p>
      <form onSubmit={event => {
        event.preventDefault()
        const form = event.currentTarget
        const data = new FormData(form)
        const password = String(data.get('password') ?? '')
        const backup = data.get('backup')
        form.reset()
        void run(async () => {
          try {
            const file = backup instanceof File && backup.size ? backup : undefined
            if (file && file.size > 10_000_000) throw new Error('Backup troppo grande.')
            onUnlock(await unlockVault(password, file ? await file.text() : undefined))
          }
          catch { throw new Error('Impossibile aprire l’archivio. Controlla passphrase e disponibilità dello spazio del browser.') }
        })
      }}><label>Passphrase<input type="password" name="password" minLength={12} required autoComplete={hasVault() ? 'current-password' : 'new-password'} /></label>{!hasVault() && <label>Ripristina da copia cifrata (facoltativo)<input type="file" name="backup" accept=".json,application/json" /></label>}<button className="connect" disabled={busy}>{hasVault() ? 'Sblocca' : 'Apri o crea archivio'}</button></form>
    </article> : <>
      {(page === 'Conti' || page === 'Panoramica') && <div className="investment-accounts">
        {ledger.accounts.map(a => {
          const linkedCount = ledger.movements.filter(m => m.account === a.id).length
          const isEditing = editingAccountId === a.id
          const isConfirmingDelete = confirmDeleteAccountId === a.id
          const providerOptions = PROVIDERS.includes(a.provider) ? PROVIDERS : [...PROVIDERS, a.provider]
          return <article className="panel investment-panel" key={a.id}>
            {isEditing ? <form className="ledger-edit-form" onSubmit={e => submit(e, (d, current) => updateAccount(current, a.id, {
              name: field(d, 'name'),
              provider: field(d, 'provider'),
              opening: parseCents(field(d, 'opening')),
            }), { reset: false, onSuccess: () => setEditingAccountId(undefined) })}>
              <label>Istituto<select name="provider" defaultValue={a.provider}>{providerOptions.map(option => <option key={option} value={option}>{option}</option>)}</select></label>
              <label>Nome<input name="name" defaultValue={a.name} required maxLength={80} /></label>
              <label>Saldo iniziale in EUR<input name="opening" defaultValue={formatAmountInput(a.opening)} required inputMode="decimal" /></label>
              <div className="ledger-actions">
                <button className="connect ledger-compact-btn" disabled={busy}>Salva</button>
                <button type="button" className="quiet-button" disabled={busy} onClick={() => setEditingAccountId(undefined)}>Annulla</button>
              </div>
            </form> : <>
              <div className="ledger-card-header">
                <h2>{a.name}</h2>
                <div className="ledger-actions">
                  <button type="button" className="quiet-button" disabled={busy} onClick={() => { setConfirmDeleteAccountId(undefined); setEditingAccountId(a.id) }}>Modifica</button>
                  <button type="button" className="quiet-button" disabled={busy} onClick={() => {
                    if (linkedCount > 0) {
                      setConfirmDeleteAccountId(a.id)
                    } else {
                      mutate(current => deleteAccount(current, a.id), 'Conto eliminato.')
                    }
                  }}>Elimina</button>
                </div>
              </div>
              <strong className="investment-total">{money(balance(a.id, a.opening))}</strong>
              <p>{a.provider} · saldo da movimenti registrati</p>
              {isConfirmingDelete && <div className="ledger-confirm" role="region" aria-label={`Conferma eliminazione ${a.name}`}>
                <p>Questo conto ha {linkedCount} {linkedCount === 1 ? 'movimento collegato' : 'movimenti collegati'}. Eliminandolo verranno rimossi anche i movimenti associati.</p>
                <div className="ledger-actions">
                  <button type="button" className="connect ledger-compact-btn" disabled={busy} onClick={() => mutate(
                    current => deleteAccount(current, a.id),
                    'Conto e movimenti collegati eliminati.',
                    () => setConfirmDeleteAccountId(undefined),
                  )}>Elimina conto</button>
                  <button type="button" className="quiet-button" disabled={busy} onClick={() => setConfirmDeleteAccountId(undefined)}>Annulla</button>
                </div>
              </div>}
            </>}
          </article>
        })}
        {ledger.accounts.length === 0 && <article className="panel investment-panel"><p>Nessun conto registrato.</p></article>}
      </div>}
      {page === 'Conti' && <article className="panel investment-panel"><h2>Aggiungi conto o carta</h2><form onSubmit={e => submit(e, (d, current) => {
        const name = field(d, 'name')
        if (!name) throw new Error('Inserisci un nome.')
        return { ...current, accounts: [...current.accounts, { id: crypto.randomUUID(), name, provider: field(d, 'provider'), opening: parseCents(field(d, 'opening')) }] }
      })}>
        <label>Istituto<select name="provider">{PROVIDERS.map(option => <option key={option}>{option}</option>)}</select></label>
        <label>Nome<input name="name" required maxLength={80} /></label><label>Saldo iniziale in EUR<input name="opening" defaultValue="0" required inputMode="decimal" /></label>
        <button className="connect" disabled={busy}>Salva conto</button></form><p>Registrazione manuale. Il collegamento agli istituti richiede un provider Open Banking configurato.</p></article>}
      {page === 'Conti' && ledger.accounts.length > 0 && <article className="panel investment-panel">
        <h2>Importa storico movimenti</h2>
        <p>CSV in EUR. Usa Data, Descrizione, Importo con segno e Valuta, oppure un estratto Revolut con intestazioni inglesi. Il saldo iniziale deve precedere i movimenti importati.</p>
        <form onSubmit={event => {
          event.preventDefault()
          const data = new FormData(event.currentTarget)
          const file = data.get('history')
          setPreview(undefined)
          void run(async () => {
            if (!(file instanceof File) || !file.size || file.size > 5_000_000) throw new Error('Seleziona un CSV fino a 5 MB.')
            setPreview(await prepareHistory(await file.text(), field(data, 'account'), ledger.movements))
          })
        }}>
          <label>Conto di importazione<select name="account">{ledger.accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
          <label>Estratto CSV<input type="file" name="history" accept=".csv,text/csv" required /></label>
          <button className="connect" disabled={busy}>Analizza estratto</button>
        </form>
        {preview && <div>
          <p>{preview.rows} righe · {preview.movements.length} nuovi movimenti · {preview.duplicates} già presenti · {preview.skipped} non contabilizzati</p>
          {preview.movements.length > 0 && <>
            <p>Destinazione {accountName(preview.movements[0].account)} · dal {preview.movements[0].date} al {preview.movements.at(-1)?.date} · variazione {money(preview.movements.reduce((sum, m) => sum + m.cents, 0))}</p>
            <ul>{preview.movements.slice(0, 8).map(m => <li key={m.id}>{m.date} · {m.label} · {money(m.cents)}</li>)}</ul>
            <div className="ledger-actions">
              <button type="button" className="connect" disabled={busy} onClick={() => void run(async () => {
                if (!vault) return
                const next = commitImportBatch(vault.ledger, preview.movements)
                await vault.save(next, vault.ledger)
                onUnlock({ ...vault, ledger: next })
                setPreview(undefined)
                setShowImportUndoInStatus(true)
                setNotice('Storico salvato nell’archivio privato.')
              })}>Conferma importazione</button>
              <button type="button" className="quiet-button" disabled={busy} onClick={() => setPreview(undefined)}>Chiudi anteprima</button>
            </div>
          </>}
          {preview.movements.length === 0 && <button type="button" className="quiet-button" disabled={busy} onClick={() => setPreview(undefined)}>Chiudi anteprima</button>}
        </div>}
        {lastImportBatch && !showImportUndoInStatus && <div className="ledger-import-undo">
          <button type="button" className="quiet-button" disabled={busy} onClick={handleUndoImport}>Annulla ultima importazione</button>
        </div>}
        <p>Verifica la copertura e i saldi con l’estratto originale. I trasferimenti importati richiedono riconciliazione.</p>
      </article>}
      {(page === 'Spese' || page === 'Panoramica') && <article className="panel investment-panel"><h2>Movimenti personali</h2>
        <p>Uscite nel periodo {money(periodExpenses)} · {period.length} movimenti</p>
        <div className="history-filters"><label>Dal <input type="date" value={from} onChange={e => setFrom(e.target.value)} /></label><label>Al <input type="date" value={through} onChange={e => setThrough(e.target.value)} /></label></div>
        {page === 'Spese' && ledger.accounts.length > 0 && <form onSubmit={e => submit(e, (d, current) => addManualMovement(current, {
          account: field(d, 'account'),
          target: field(d, 'target'),
          date: field(d, 'date'),
          label: field(d, 'label'),
          kind: field(d, 'kind') as Movement['kind'],
          amount: parseCents(field(d, 'amount')),
        }), { onSuccess: () => setMovementKind('expense') })}>
          <label>Conto<select name="account">{ledger.accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
          <label>Tipo<select name="kind" value={movementKind} onChange={e => setMovementKind(e.target.value as Movement['kind'])}><option value="expense">Spesa</option><option value="income">Entrata</option><option value="transfer">Trasferimento</option></select></label>
          {movementKind === 'transfer' && <label>Destinazione per trasferimenti<select name="target" required><option value="">Scegli conto</option>{ledger.accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>}
          <label>Data<input name="date" type="date" defaultValue={today} required /></label>
          <label>Descrizione<input name="label" required maxLength={120} /></label>
          <label>Importo in EUR<input name="amount" required inputMode="decimal" /></label>
          <button className="connect" disabled={busy}>Registra movimento</button>
        </form>}
        {ledger.movements.length === 0 && <p>Nessun movimento registrato.</p>}
        <ul className="ledger-list">{[...period].sort((a, b) => b.date.localeCompare(a.date)).map(m => {
          const isEditing = editingMovementId === m.id
          if (isEditing) {
            const pair = findTransferPair(ledger.movements, m)
            const sourceAccount = pair.debit?.account ?? m.account
            const targetAccount = pair.credit?.account ?? ''
            return <li key={m.id} className="ledger-row ledger-row-editing">
              <form className="ledger-inline-form" onSubmit={e => submit(e, (d, current) => updateMovement(current, m.id, {
                account: field(d, 'account'),
                target: field(d, 'target'),
                date: field(d, 'date'),
                label: field(d, 'label'),
                kind: field(d, 'kind') as Movement['kind'],
                amount: parseCents(field(d, 'amount')),
              }), { reset: false, onSuccess: () => setEditingMovementId(undefined) })}>
                <select aria-label="Modifica conto" name="account" defaultValue={sourceAccount}>{ledger.accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
                <select aria-label="Modifica tipo" name="kind" value={editMovementKind} onChange={e => setEditMovementKind(e.target.value as Movement['kind'])}><option value="expense">Spesa</option><option value="income">Entrata</option><option value="transfer">Trasferimento</option></select>
                {editMovementKind === 'transfer' && <select aria-label="Modifica destinazione" name="target" defaultValue={targetAccount} required><option value="">Scegli conto</option>{ledger.accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select>}
                <input aria-label="Modifica data" name="date" type="date" defaultValue={m.date} required />
                <input aria-label="Modifica descrizione" name="label" defaultValue={m.label} required maxLength={120} />
                <input aria-label="Modifica importo" name="amount" defaultValue={formatAmountInput(Math.abs(m.cents))} required inputMode="decimal" />
                <div className="ledger-actions">
                  <button className="connect ledger-compact-btn" disabled={busy}>Salva</button>
                  <button type="button" className="quiet-button" disabled={busy} onClick={() => setEditingMovementId(undefined)}>Annulla</button>
                </div>
              </form>
            </li>
          }
          return <li key={m.id} className="ledger-row">
            <span>{m.date} · {m.label} · {accountName(m.account)} · {money(m.cents)}</span>
            <div className="ledger-row-actions">
              <button type="button" className="ledger-inline-action" disabled={busy} onClick={() => { setEditingMovementId(m.id); setEditMovementKind(m.kind) }}>Modifica</button>
              <button type="button" className="ledger-inline-action" disabled={busy} onClick={() => mutate(current => deleteMovement(current, m.id), 'Movimento eliminato.')}>Elimina</button>
            </div>
          </li>
        })}</ul>
      </article>}
      {page === 'Condivisi' && <>
        <article className="panel investment-panel"><h2>Spazi condivisi locali</h2><p>Divisione a metà tra due persone. I partecipanti e le spese sono registrati su questo dispositivo.</p>
          <form onSubmit={e => submit(e, (d, current) => {
            const name = field(d, 'name'), member = field(d, 'member')
            if (!name || !member) throw new Error('Inserisci nome dello spazio e partecipante.')
            return { ...current, spaces: [...current.spaces, { id: crypto.randomUUID(), name, member, expenses: [] }] }
          })}><label>Spazio<input name="name" maxLength={80} required /></label><label>Partecipante<input name="member" maxLength={80} required /></label><button className="connect" disabled={busy}>Crea spazio</button></form>
        </article>
        {ledger.spaces.map(space => {
          const net = spaceNetCents(space.expenses)
          const isEditingSpace = editingSpaceId === space.id
          return <article key={space.id} className="panel investment-panel">
            {isEditingSpace ? <form className="ledger-edit-form" onSubmit={e => submit(e, (d, current) => updateSpace(current, space.id, {
              name: field(d, 'name'),
              member: field(d, 'member'),
            }), { reset: false, onSuccess: () => setEditingSpaceId(undefined) })}>
              <label>Spazio<input name="name" defaultValue={space.name} maxLength={80} required /></label>
              <label>Partecipante<input name="member" defaultValue={space.member} maxLength={80} required /></label>
              <div className="ledger-actions">
                <button className="connect ledger-compact-btn" disabled={busy}>Salva</button>
                <button type="button" className="quiet-button" disabled={busy} onClick={() => setEditingSpaceId(undefined)}>Annulla</button>
              </div>
            </form> : <div className="ledger-card-header">
              <div>
                <h2>{space.name}</h2>
                <p className="ledger-subtitle">Condiviso con {space.member}</p>
              </div>
              <div className="ledger-actions">
                <button type="button" className="quiet-button" disabled={busy} onClick={() => setEditingSpaceId(space.id)}>Modifica</button>
                <button type="button" className="quiet-button" disabled={busy} onClick={() => mutate(current => deleteSpace(current, space.id), 'Spazio eliminato.')}>Elimina</button>
              </div>
            </div>}
            {net !== 0 ? <div className="settle-amount">
              <div>
                <span>Saldo aperto</span>
                <strong>{net > 0 ? `${space.member} ti deve ${money(net)}` : `Devi ${money(-net)} a ${space.member}`}</strong>
              </div>
              <button type="button" className="connect" disabled={busy} onClick={() => mutate(
                current => settleSpace(current, space.id),
                'Saldo registrato come saldato.',
              )}>Segna come saldato</button>
            </div> : <div className="settled-state">
              <strong>Saldo in pari</strong>
              <p>Nessun saldo aperto con {space.member}.</p>
            </div>}
            <form onSubmit={e => submit(e, (d, current) => {
              const amount = parseCents(field(d, 'amount')), label = field(d, 'label')
              if (!label || amount <= 0) throw new Error('Inserisci descrizione e importo positivo.')
              const payer = field(d, 'payer') === 'me' ? 'me' : 'other'
              return { ...current, spaces: current.spaces.map(s => s.id === space.id ? { ...s, expenses: [...s.expenses, { id: crypto.randomUUID(), label, cents: amount, payer }] } : s) }
            })}><label>Spesa<input name="label" maxLength={120} required /></label><label>Importo in EUR<input name="amount" required inputMode="decimal" /></label><label>Pagato da<select name="payer"><option value="me">Io</option><option value="other">{space.member}</option></select></label><button className="connect" disabled={busy}>Aggiungi spesa</button></form>
            <ul className="ledger-list">{space.expenses.map(item => {
              const isEditingExpense = editingExpenseId === item.id
              if (isEditingExpense) {
                return <li key={item.id} className="ledger-row ledger-row-editing">
                  <form className="ledger-inline-form" onSubmit={e => submit(e, (d, current) => updateSharedExpense(current, space.id, item.id, {
                    label: field(d, 'label'),
                    cents: parseCents(field(d, 'amount')),
                    payer: field(d, 'payer') === 'me' ? 'me' : 'other',
                  }), { reset: false, onSuccess: () => setEditingExpenseId(undefined) })}>
                    <input aria-label="Modifica nome spesa" name="label" defaultValue={item.label} maxLength={120} required />
                    <input aria-label="Modifica importo" name="amount" defaultValue={formatAmountInput(item.cents)} required inputMode="decimal" />
                    <select aria-label="Modifica chi ha pagato" name="payer" defaultValue={item.payer}><option value="me">Io</option><option value="other">{space.member}</option></select>
                    <div className="ledger-actions">
                      <button className="connect ledger-compact-btn" disabled={busy}>Salva</button>
                      <button type="button" className="quiet-button" disabled={busy} onClick={() => setEditingExpenseId(undefined)}>Annulla</button>
                    </div>
                  </form>
                </li>
              }
              return <li key={item.id} className="ledger-row">
                <span>
                  {item.label} · {money(item.cents)} · {item.payer === 'me' ? 'Io' : space.member}
                  {item.kind === 'settlement' ? <span className="ledger-badge">Saldo</span> : item.settledAt ? <span className="ledger-badge">Saldato</span> : null}
                </span>
                <div className="ledger-row-actions">
                  {item.kind !== 'settlement' && <button type="button" className="ledger-inline-action" disabled={busy} onClick={() => setEditingExpenseId(item.id)}>Modifica</button>}
                  <button type="button" className="ledger-inline-action" disabled={busy} onClick={() => mutate(current => deleteSharedExpense(current, space.id, item.id), 'Voce eliminata.')}>Elimina</button>
                </div>
              </li>
            })}</ul>
          </article>
        })}
      </>}
      {page !== 'Profilo' && <LocalCopilot context={JSON.stringify(page === 'Condivisi'
        ? { spazi: ledger.spaces }
        : {
          conti: ledger.accounts.map(a => ({ nome: a.name, saldo: money(balance(a.id, a.opening)) })),
          ...(page !== 'Conti' && { periodo: { dal: from || null, al: through || null, numeroMovimenti: period.length, uscite: money(periodExpenses) }, movimentiRecenti: [...period].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 12).map(m => ({ data: m.date, descrizione: m.label, conto: accountName(m.account), importo: money(m.cents), tipo: m.kind })) }),
        })} />}
      {page === 'Profilo' && <article className="panel investment-panel"><h2>Accesso e sincronizzazione</h2><p>Archivio locale sbloccato. Accesso Google, Drive e inviti remoti sono in preparazione.</p>
        <p>Per ripristinare la copia servono il file e la stessa passphrase.</p>
        <button className="quiet-button" disabled={busy} onClick={() => {
          const backup = encryptedBackup()
          if (!backup) return
          const url = URL.createObjectURL(new Blob([backup], { type: 'application/json' }))
          const link = document.createElement('a')
          link.href = url
          link.download = 'finance-tracker-cifrato.json'
          link.click()
          setTimeout(() => URL.revokeObjectURL(url), 1000)
        }}>Esporta copia cifrata</button></article>}
    </>}
  </div>
}
