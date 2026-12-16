import { nativeStorage } from './vaultStorage'
import { prepareHistory } from './historyImport'
import { LocalCopilot } from './LocalCopilot'
import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { encryptedBackup, hasVault, unlockVault } from './ledgerVault'
import type { Ledger, Movement } from './ledgerVault'
import {
  accountBalance,
  addAccount,
  addMovement,
  addSharedExpense,
  addSpace,
  bulkDeleteMovements,
  bulkUpdateMovements,
  canLinkAsTransfer,
  deleteAccount,
  deleteImportBatch,
  deleteMovement,
  deleteSharedExpense,
  deleteSpace,
  findTransferPair,
  formatCentsInput,
  linkMovementsAsTransfer,
  listImportBatches,
  parseCents,
  sharedSpaceNet,
  tagImportBatch,
  unlinkTransfer,
  updateAccount,
  updateMovement,
  updateSharedExpense,
  updateSpace,
} from './ledgerOperations'
import './PrivateLedger.css'

type Vault = Awaited<ReturnType<typeof unlockVault>>
const money = (cents: number) => new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format(cents / 100)
const field = (data: FormData, key: string) => String(data.get(key) ?? '').trim()
const PROVIDERS = ['ING', 'Revolut', 'American Express', 'Altro']

export function PrivateLedger({
  page,
  vault,
  saving,
  onUnlock,
  onLock,
  onCommit,
  canUndo,
  canRedo,
  undoLabel,
  redoLabel,
  onUndo,
  onRedo,
  statusNotice,
  statusError,
  onDismissStatus,
}: {
  page: string
  vault?: Vault
  saving: boolean
  onUnlock: (vault: Vault) => void
  onLock: () => void
  onCommit: (next: Ledger, label: string) => Promise<void>
  canUndo: boolean
  canRedo: boolean
  undoLabel?: string
  redoLabel?: string
  onUndo: () => Promise<void>
  onRedo: () => Promise<void>
  statusNotice: string
  statusError: string
  onDismissStatus: () => void
}) {
  const [localBusy, setLocalBusy] = useState(false)
  const locked = useRef(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof prepareHistory>>>()
  const [from, setFrom] = useState('')
  const [through, setThrough] = useState('')

  // Inline editing & confirmation states
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null)
  const [deletingAccountId, setDeletingAccountId] = useState<string | null>(null)
  const [reassignTargetId, setReassignTargetId] = useState<string>('')

  const [editingMovementId, setEditingMovementId] = useState<string | null>(null)
  const [editMovementKind, setEditMovementKind] = useState<Movement['kind']>('expense')
  const [selectedMovementIds, setSelectedMovementIds] = useState<string[]>([])
  const [bulkAccount, setBulkAccount] = useState('')
  const [bulkDate, setBulkDate] = useState('')

  const [editingSpaceId, setEditingSpaceId] = useState<string | null>(null)
  const [editingExpenseKey, setEditingExpenseKey] = useState<string | null>(null)

  const busy = localBusy || saving
  const ledger = vault?.ledger
  const accountName = (id: string) => ledger?.accounts.find(a => a.id === id)?.name ?? 'Conto'
  const period = (ledger?.movements ?? []).filter(m => (!from || m.date >= from) && (!through || m.date <= through))
  const sortedPeriod = [...period].sort((a, b) => b.date.localeCompare(a.date))
  const periodExpenses = period.filter(m => m.kind === 'expense').reduce((sum, m) => sum - m.cents, 0)
  const visibleSelectedIds = selectedMovementIds.filter(id => period.some(m => m.id === id))
  const allVisibleSelected = sortedPeriod.length > 0 && visibleSelectedIds.length === sortedPeriod.length
  const canLinkSelected = ledger ? canLinkAsTransfer(ledger.movements, visibleSelectedIds) : false
  const importBatches = ledger ? listImportBatches(ledger.movements) : []

  async function run(action: () => Promise<void>) {
    if (locked.current || saving) return
    locked.current = true
    setLocalBusy(true)
    setError('')
    try {
      await action()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Operazione non riuscita')
    } finally {
      locked.current = false
      setLocalBusy(false)
    }
  }

  function submit(
    event: FormEvent<HTMLFormElement>,
    label: string,
    update: (data: FormData, current: Ledger) => Ledger,
    options?: { reset?: boolean; onSuccess?: () => void },
  ) {
    event.preventDefault()
    if (!vault) return
    const form = event.currentTarget
    const data = new FormData(form)
    void run(async () => {
      const next = update(data, vault.ledger)
      await onCommit(next, label)
      if (options?.reset !== false) form.reset()
      options?.onSuccess?.()
    })
  }

  function mutate(label: string, update: (current: Ledger) => Ledger, onSuccess?: () => void) {
    if (!vault) return
    void run(async () => {
      const next = update(vault.ledger)
      await onCommit(next, label)
      onSuccess?.()
    })
  }

  function toggleMovementSelection(id: string) {
    setSelectedMovementIds(prev => (prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]))
  }

  function toggleSelectAll() {
    if (allVisibleSelected) setSelectedMovementIds([])
    else setSelectedMovementIds(sortedPeriod.map(m => m.id))
  }

  const displayError = error || statusError

  return <div className="investment private-ledger">
    <header className="topbar">
      <div>
        <h1>{page}</h1>
        <p>{nativeStorage ? 'Archivio cifrato nel database locale del dispositivo' : 'Archivio personale cifrato su questo browser'}</p>
      </div>
      {vault && <div className="ledger-header-actions">
        <button
          type="button"
          className="quiet-button"
          disabled={busy || !canUndo}
          onClick={() => void onUndo()}
          title={undoLabel ? `Annulla: ${undoLabel} (Ctrl/Cmd+Z)` : 'Annulla (Ctrl/Cmd+Z)'}
        >Annulla</button>
        <button
          type="button"
          className="quiet-button"
          disabled={busy || !canRedo}
          onClick={() => void onRedo()}
          title={redoLabel ? `Ripristina: ${redoLabel} (Ctrl/Cmd+Shift+Z)` : 'Ripristina (Ctrl/Cmd+Shift+Z)'}
        >Ripristina</button>
        <button type="button" className="quiet-button" disabled={busy} onClick={onLock}>Blocca archivio</button>
      </div>}
    </header>

    {displayError && <div className="status-banner status-error" role="alert">
      <span>{displayError}</span>
      <button type="button" className="quiet-button" onClick={() => { setError(''); onDismissStatus() }}>Chiudi</button>
    </div>}

    {statusNotice && <div className="status-banner status-notice" role="status">
      <span>{statusNotice}</span>
      <div className="status-banner-actions">
        {canUndo && <button type="button" className="quiet-button" disabled={busy} onClick={() => void onUndo()}>Annulla</button>}
        {canRedo && <button type="button" className="quiet-button" disabled={busy} onClick={() => void onRedo()}>Ripristina</button>}
        <button type="button" className="quiet-button" onClick={onDismissStatus}>Chiudi</button>
      </div>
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
          } catch {
            throw new Error('Impossibile aprire l’archivio. Controlla passphrase e disponibilità dello spazio del browser.')
          }
        })
      }}>
        <label>Passphrase<input type="password" name="password" minLength={12} required autoComplete={hasVault() ? 'current-password' : 'new-password'} /></label>
        {!hasVault() && <label>Ripristina da copia cifrata (facoltativo)<input type="file" name="backup" accept=".json,application/json" /></label>}
        <button className="connect" disabled={busy}>{hasVault() ? 'Sblocca' : 'Apri o crea archivio'}</button>
      </form>
    </article> : <>
      {(page === 'Conti' || page === 'Panoramica') && <div className="investment-accounts">
        {ledger.accounts.map(a => {
          const movementCount = ledger.movements.filter(m => m.account === a.id).length
          const otherAccounts = ledger.accounts.filter(other => other.id !== a.id)
          const isEditing = editingAccountId === a.id
          const isDeleting = deletingAccountId === a.id
          const providerOptions = PROVIDERS.includes(a.provider) ? PROVIDERS : [a.provider, ...PROVIDERS]
          return <article className="panel investment-panel account-card" key={a.id}>
            {isEditing ? <form className="inline-edit-form" onSubmit={e => submit(
              e,
              `Conto "${a.name}" aggiornato.`,
              (d, current) => updateAccount(current, a.id, {
                name: field(d, 'name'),
                provider: field(d, 'provider'),
                opening: parseCents(field(d, 'opening')),
              }),
              { reset: false, onSuccess: () => setEditingAccountId(null) },
            )}>
              <label>Istituto<select name="provider" defaultValue={a.provider}>{providerOptions.map(p => <option key={p} value={p}>{p}</option>)}</select></label>
              <label>Nome<input name="name" defaultValue={a.name} required maxLength={80} /></label>
              <label>Saldo iniziale in EUR<input name="opening" defaultValue={formatCentsInput(a.opening)} required inputMode="decimal" /></label>
              <div className="inline-actions">
                <button className="connect" disabled={busy}>Salva</button>
                <button type="button" className="quiet-button" disabled={busy} onClick={() => setEditingAccountId(null)}>Annulla</button>
              </div>
            </form> : <>
              <div className="card-header">
                <h2>{a.name}</h2>
                <div className="inline-actions">
                  <button type="button" className="quiet-button" disabled={busy} onClick={() => { setDeletingAccountId(null); setEditingAccountId(a.id) }}>Modifica</button>
                  <button
                    type="button"
                    className="quiet-button danger-button"
                    disabled={busy}
                    onClick={() => {
                      if (movementCount === 0) {
                        mutate(`Conto "${a.name}" eliminato.`, current => deleteAccount(current, a.id, { mode: 'empty' }))
                      } else {
                        setEditingAccountId(null)
                        setDeletingAccountId(a.id)
                        setReassignTargetId(otherAccounts[0]?.id ?? '')
                      }
                    }}
                  >Elimina</button>
                </div>
              </div>
              <strong className="investment-total">{money(accountBalance(ledger, a.id))}</strong>
              <p>{a.provider} · {movementCount} {movementCount === 1 ? 'movimento' : 'movimenti'} · saldo iniziale {money(a.opening)}</p>
              {isDeleting && <div className="danger-box">
                <p>Questo conto ha {movementCount} {movementCount === 1 ? 'movimento collegato' : 'movimenti collegati'}. Scegli come procedere:</p>
                {otherAccounts.length > 0 && <div className="danger-row">
                  <label>Sposta su
                    <select value={reassignTargetId} onChange={e => setReassignTargetId(e.target.value)}>
                      {otherAccounts.map(other => <option key={other.id} value={other.id}>{other.name}</option>)}
                    </select>
                  </label>
                  <button
                    type="button"
                    className="quiet-button"
                    disabled={busy || !reassignTargetId}
                    onClick={() => mutate(
                      `Conto "${a.name}" eliminato e movimenti spostati.`,
                      current => deleteAccount(current, a.id, { mode: 'reassign', targetAccountId: reassignTargetId }),
                      () => setDeletingAccountId(null),
                    )}
                  >Sposta ed elimina</button>
                </div>}
                <div className="inline-actions">
                  <button
                    type="button"
                    className="quiet-button danger-button"
                    disabled={busy}
                    onClick={() => mutate(
                      `Conto "${a.name}" e ${movementCount} movimenti eliminati.`,
                      current => deleteAccount(current, a.id, { mode: 'cascade' }),
                      () => setDeletingAccountId(null),
                    )}
                  >Elimina conto e {movementCount} {movementCount === 1 ? 'movimento' : 'movimenti'}</button>
                  <button type="button" className="quiet-button" disabled={busy} onClick={() => setDeletingAccountId(null)}>Annulla</button>
                </div>
              </div>}
            </>}
          </article>
        })}
        {ledger.accounts.length === 0 && <article className="panel investment-panel"><p>Nessun conto registrato.</p></article>}
      </div>}

      {page === 'Conti' && <article className="panel investment-panel">
        <h2>Aggiungi conto o carta</h2>
        <form onSubmit={e => submit(e, 'Conto aggiunto.', (d, current) => addAccount(current, {
          name: field(d, 'name'),
          provider: field(d, 'provider'),
          opening: parseCents(field(d, 'opening')),
        }))}>
          <label>Istituto<select name="provider">{PROVIDERS.map(p => <option key={p} value={p}>{p}</option>)}</select></label>
          <label>Nome<input name="name" required maxLength={80} /></label>
          <label>Saldo iniziale in EUR<input name="opening" defaultValue="0" required inputMode="decimal" /></label>
          <button className="connect" disabled={busy}>Salva conto</button>
        </form>
        <p>Registrazione manuale. Il collegamento agli istituti richiede un provider Open Banking configurato.</p>
      </article>}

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
        {preview && <div className="import-preview">
          <p>{preview.rows} righe · {preview.movements.length} nuovi movimenti · {preview.duplicates} già presenti · {preview.skipped} non contabilizzati</p>
          {preview.movements.length > 0 && <>
            <p>Destinazione {accountName(preview.movements[0].account)} · dal {preview.movements[0].date} al {preview.movements.at(-1)?.date} · variazione {money(preview.movements.reduce((sum, m) => sum + m.cents, 0))}</p>
            <ul>{preview.movements.slice(0, 8).map(m => <li key={m.id}>{m.date} · {m.label} · {money(m.cents)}</li>)}</ul>
            <div className="inline-actions">
              <button type="button" className="connect" disabled={busy} onClick={() => {
                const tagged = tagImportBatch(preview.movements)
                mutate(
                  `Importati ${tagged.length} movimenti CSV.`,
                  current => ({ ...current, movements: [...current.movements, ...tagged] }),
                  () => setPreview(undefined),
                )
              }}>Conferma importazione</button>
              <button type="button" className="quiet-button" disabled={busy} onClick={() => setPreview(undefined)}>Chiudi anteprima</button>
            </div>
          </>}
          {preview.movements.length === 0 && <button type="button" className="quiet-button" disabled={busy} onClick={() => setPreview(undefined)}>Chiudi anteprima</button>}
        </div>}
        {importBatches.length > 0 && <div className="import-batches">
          <h3>Importazioni CSV salvate</h3>
          <ul className="ledger-list">
            {importBatches.map(batch => <li key={batch.batchId} className="ledger-row">
              <span>{accountName(batch.account)} · {batch.count} {batch.count === 1 ? 'movimento' : 'movimenti'} · {batch.fromDate} → {batch.toDate} · {money(batch.totalCents)}</span>
              <button
                type="button"
                className="quiet-button danger-button"
                disabled={busy}
                onClick={() => mutate(`Importazione CSV rimossa (${batch.count} movimenti).`, current => deleteImportBatch(current, batch.batchId))}
              >Rimuovi importazione</button>
            </li>)}
          </ul>
        </div>}
        <p>Verifica la copertura e i saldi con l’estratto originale. Puoi collegare due movimenti opposti in Spese come trasferimento interno.</p>
      </article>}

      {(page === 'Spese' || page === 'Panoramica') && <article className="panel investment-panel">
        <h2>Movimenti personali</h2>
        <p>Uscite nel periodo {money(periodExpenses)} · {period.length} movimenti</p>
        <div className="history-filters">
          <label>Dal <input type="date" value={from} onChange={e => setFrom(e.target.value)} /></label>
          <label>Al <input type="date" value={through} onChange={e => setThrough(e.target.value)} /></label>
        </div>

        {page === 'Spese' && ledger.accounts.length > 0 && <form onSubmit={e => submit(e, 'Movimento registrato.', (d, current) => addMovement(current, {
          account: field(d, 'account'),
          date: field(d, 'date'),
          label: field(d, 'label'),
          amount: parseCents(field(d, 'amount')),
          kind: field(d, 'kind') as Movement['kind'],
          targetAccount: field(d, 'target') || undefined,
        }))}>
          <label>Conto<select name="account">{ledger.accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
          <label>Tipo<select name="kind"><option value="expense">Spesa</option><option value="income">Entrata</option><option value="transfer">Trasferimento</option></select></label>
          <label>Destinazione per trasferimenti<select name="target"><option value="">Scegli conto</option>{ledger.accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
          <label>Data<input name="date" type="date" required /></label>
          <label>Descrizione<input name="label" required maxLength={120} /></label>
          <label>Importo in EUR<input name="amount" required inputMode="decimal" /></label>
          <button className="connect" disabled={busy}>Registra movimento</button>
        </form>}

        {sortedPeriod.length > 0 && <div className="bulk-toolbar">
          <label className="select-all-label">
            <input type="checkbox" checked={allVisibleSelected} onChange={toggleSelectAll} />
            <span>{visibleSelectedIds.length > 0 ? `${visibleSelectedIds.length} selezionati` : 'Seleziona tutti'}</span>
          </label>
          {visibleSelectedIds.length > 0 && <div className="bulk-controls">
            <select aria-label="Aggiorna conto selezionati" value={bulkAccount} onChange={e => setBulkAccount(e.target.value)}>
              <option value="">Conto (invariato)</option>
              {ledger.accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
            <input aria-label="Aggiorna data selezionati" type="date" value={bulkDate} onChange={e => setBulkDate(e.target.value)} />
            <button
              type="button"
              className="quiet-button"
              disabled={busy || (!bulkAccount && !bulkDate)}
              onClick={() => mutate(
                `Aggiornati ${visibleSelectedIds.length} movimenti.`,
                current => bulkUpdateMovements(current, visibleSelectedIds, { account: bulkAccount || undefined, date: bulkDate || undefined }),
                () => { setBulkAccount(''); setBulkDate(''); setSelectedMovementIds([]) },
              )}
            >Applica modifiche</button>
            {canLinkSelected && <button
              type="button"
              className="quiet-button"
              disabled={busy}
              onClick={() => mutate(
                'Movimenti collegati come trasferimento.',
                current => linkMovementsAsTransfer(current, visibleSelectedIds[0], visibleSelectedIds[1]),
                () => setSelectedMovementIds([]),
              )}
            >Collega come trasferimento</button>}
            <button
              type="button"
              className="quiet-button danger-button"
              disabled={busy}
              onClick={() => mutate(
                `Eliminati ${visibleSelectedIds.length} movimenti.`,
                current => bulkDeleteMovements(current, visibleSelectedIds),
                () => setSelectedMovementIds([]),
              )}
            >Elimina selezionati</button>
            <button type="button" className="quiet-button" disabled={busy} onClick={() => setSelectedMovementIds([])}>Deseleziona</button>
          </div>}
        </div>}

        {ledger.movements.length === 0 && <p>Nessun movimento registrato.</p>}

        <ul className="ledger-list">
          {sortedPeriod.map(m => {
            const pair = findTransferPair(ledger.movements, m)
            const isEditing = editingMovementId === m.id
            const isSelected = visibleSelectedIds.includes(m.id)
            const sourceAccount = pair ? (m.cents < 0 ? m.account : pair.account) : m.account
            const targetAccount = pair ? (m.cents < 0 ? pair.account : m.account) : ''
            return <li key={m.id} className={isSelected ? 'ledger-row ledger-row-selected' : 'ledger-row'}>
              {isEditing ? <form className="inline-edit-form" onSubmit={e => submit(
                e,
                pair ? 'Trasferimento collegato aggiornato.' : 'Movimento aggiornato.',
                (d, current) => updateMovement(current, m.id, {
                  account: field(d, 'account'),
                  date: field(d, 'date'),
                  label: field(d, 'label'),
                  amount: parseCents(field(d, 'amount')),
                  kind: pair ? 'transfer' : (field(d, 'kind') as Movement['kind']),
                  targetAccount: field(d, 'target') || undefined,
                }),
                { reset: false, onSuccess: () => setEditingMovementId(null) },
              )}>
                <label>Data<input name="date" type="date" defaultValue={m.date} required /></label>
                <label>Descrizione<input name="label" defaultValue={m.label} required maxLength={120} /></label>
                <label>{pair ? 'Conto origine' : 'Conto'}
                  <select name="account" defaultValue={sourceAccount}>
                    {ledger.accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                </label>
                {pair ? <label>Conto destinazione
                  <select name="target" defaultValue={targetAccount}>
                    {ledger.accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                </label> : <>
                  <label>Tipo
                    <select name="kind" value={editMovementKind} onChange={e => setEditMovementKind(e.target.value as Movement['kind'])}>
                      <option value="expense">Spesa</option>
                      <option value="income">Entrata</option>
                      <option value="transfer">Trasferimento</option>
                    </select>
                  </label>
                  {editMovementKind === 'transfer' && <label>Destinazione
                    <select name="target" defaultValue="">
                      <option value="">Scegli conto</option>
                      {ledger.accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </select>
                  </label>}
                </>}
                <label>Importo in EUR<input name="amount" defaultValue={formatCentsInput(Math.abs(m.cents))} required inputMode="decimal" /></label>
                <div className="inline-actions">
                  <button className="connect" disabled={busy}>Salva</button>
                  <button type="button" className="quiet-button" disabled={busy} onClick={() => setEditingMovementId(null)}>Annulla</button>
                </div>
              </form> : <>
                <div className="ledger-row-main">
                  <input
                    type="checkbox"
                    aria-label={`Seleziona ${m.label}`}
                    checked={isSelected}
                    onChange={() => toggleMovementSelection(m.id)}
                  />
                  <span className="ledger-row-text">
                    {m.date} · <strong>{m.label}</strong> · {accountName(m.account)} · <span className={m.cents < 0 ? 'negative' : 'positive'}>{money(m.cents)}</span>
                    {pair && <span className="ledger-badge">Trasferimento ↔ {accountName(pair.account)}</span>}
                    {m.importBatchId && <span className="ledger-badge ledger-badge-muted">CSV</span>}
                  </span>
                </div>
                <div className="inline-actions">
                  <button
                    type="button"
                    className="quiet-button"
                    disabled={busy}
                    onClick={() => { setEditingMovementId(m.id); setEditMovementKind(m.kind) }}
                  >Modifica</button>
                  {pair && m.transferGroup && <button
                    type="button"
                    className="quiet-button"
                    disabled={busy}
                    onClick={() => mutate('Trasferimento scollegato.', current => unlinkTransfer(current, m.transferGroup!))}
                  >Scollega</button>}
                  <button
                    type="button"
                    className="quiet-button danger-button"
                    disabled={busy}
                    onClick={() => mutate(
                      pair ? 'Trasferimento collegato eliminato.' : 'Movimento eliminato.',
                      current => deleteMovement(current, m.id),
                      () => setSelectedMovementIds(prev => prev.filter(id => id !== m.id && id !== pair?.id)),
                    )}
                  >Elimina</button>
                </div>
              </>}
            </li>
          })}
        </ul>
      </article>}

      {page === 'Condivisi' && <>
        <article className="panel investment-panel">
          <h2>Spazi condivisi locali</h2>
          <p>Divisione a metà tra due persone. I partecipanti e le spese sono registrati su questo dispositivo.</p>
          <form onSubmit={e => submit(e, 'Spazio condiviso creato.', (d, current) => addSpace(current, {
            name: field(d, 'name'),
            member: field(d, 'member'),
          }))}>
            <label>Spazio<input name="name" maxLength={80} required /></label>
            <label>Partecipante<input name="member" maxLength={80} required /></label>
            <button className="connect" disabled={busy}>Crea spazio</button>
          </form>
        </article>

        {ledger.spaces.map(space => {
          const net = sharedSpaceNet(space)
          const isEditingSpace = editingSpaceId === space.id
          return <article key={space.id} className="panel investment-panel">
            {isEditingSpace ? <form className="inline-edit-form" onSubmit={e => submit(
              e,
              `Spazio "${space.name}" aggiornato.`,
              (d, current) => updateSpace(current, space.id, { name: field(d, 'name'), member: field(d, 'member') }),
              { reset: false, onSuccess: () => setEditingSpaceId(null) },
            )}>
              <label>Spazio<input name="name" defaultValue={space.name} maxLength={80} required /></label>
              <label>Partecipante<input name="member" defaultValue={space.member} maxLength={80} required /></label>
              <div className="inline-actions">
                <button className="connect" disabled={busy}>Salva</button>
                <button type="button" className="quiet-button" disabled={busy} onClick={() => setEditingSpaceId(null)}>Annulla</button>
              </div>
            </form> : <div className="card-header">
              <div>
                <h2>{space.name}</h2>
                <p>{net === 0 ? 'Saldo in pari' : net > 0 ? `${space.member} ti deve ${money(net)}` : `Devi ${money(-net)} a ${space.member}`}</p>
              </div>
              <div className="inline-actions">
                <button type="button" className="quiet-button" disabled={busy} onClick={() => setEditingSpaceId(space.id)}>Modifica spazio</button>
                <button
                  type="button"
                  className="quiet-button danger-button"
                  disabled={busy}
                  onClick={() => mutate(`Spazio "${space.name}" eliminato.`, current => deleteSpace(current, space.id))}
                >Elimina spazio</button>
              </div>
            </div>}

            <form onSubmit={e => submit(e, 'Spesa condivisa aggiunta.', (d, current) => addSharedExpense(current, space.id, {
              label: field(d, 'label'),
              cents: parseCents(field(d, 'amount')),
              payer: field(d, 'payer') === 'me' ? 'me' : 'other',
            }))}>
              <label>Spesa<input name="label" maxLength={120} required /></label>
              <label>Importo in EUR<input name="amount" required inputMode="decimal" /></label>
              <label>Pagato da<select name="payer"><option value="me">Io</option><option value="other">{space.member}</option></select></label>
              <button className="connect" disabled={busy}>Aggiungi spesa</button>
            </form>

            <ul className="ledger-list">
              {space.expenses.map(item => {
                const key = `${space.id}:${item.id}`
                const isEditingExpense = editingExpenseKey === key
                return <li key={item.id} className="ledger-row">
                  {isEditingExpense ? <form className="inline-edit-form" onSubmit={e => submit(
                    e,
                    'Spesa condivisa aggiornata.',
                    (d, current) => updateSharedExpense(current, space.id, item.id, {
                      label: field(d, 'label'),
                      cents: parseCents(field(d, 'amount')),
                      payer: field(d, 'payer') === 'me' ? 'me' : 'other',
                    }),
                    { reset: false, onSuccess: () => setEditingExpenseKey(null) },
                  )}>
                    <label>Spesa<input name="label" defaultValue={item.label} maxLength={120} required /></label>
                    <label>Importo in EUR<input name="amount" defaultValue={formatCentsInput(item.cents)} required inputMode="decimal" /></label>
                    <label>Pagato da
                      <select name="payer" defaultValue={item.payer}>
                        <option value="me">Io</option>
                        <option value="other">{space.member}</option>
                      </select>
                    </label>
                    <div className="inline-actions">
                      <button className="connect" disabled={busy}>Salva</button>
                      <button type="button" className="quiet-button" disabled={busy} onClick={() => setEditingExpenseKey(null)}>Annulla</button>
                    </div>
                  </form> : <>
                    <span>{item.label} · {money(item.cents)} · {item.payer === 'me' ? 'Io' : space.member}</span>
                    <div className="inline-actions">
                      <button type="button" className="quiet-button" disabled={busy} onClick={() => setEditingExpenseKey(key)}>Modifica</button>
                      <button
                        type="button"
                        className="quiet-button danger-button"
                        disabled={busy}
                        onClick={() => mutate('Spesa condivisa eliminata.', current => deleteSharedExpense(current, space.id, item.id))}
                      >Elimina</button>
                    </div>
                  </>}
                </li>
              })}
            </ul>
          </article>
        })}
      </>}

      {page !== 'Profilo' && <LocalCopilot context={JSON.stringify(page === 'Condivisi'
        ? { spazi: ledger.spaces }
        : {
          conti: ledger.accounts.map(a => ({ nome: a.name, saldo: money(accountBalance(ledger, a.id)) })),
          ...(page !== 'Conti' && {
            periodo: { dal: from || null, al: through || null, numeroMovimenti: period.length, uscite: money(periodExpenses) },
            movimentiRecenti: sortedPeriod.slice(0, 12).map(m => ({ data: m.date, descrizione: m.label, conto: accountName(m.account), importo: money(m.cents), tipo: m.kind })),
          }),
        })} />}

      {page === 'Profilo' && <article className="panel investment-panel">
        <h2>Accesso e sincronizzazione</h2>
        <p>Archivio locale sbloccato. Accesso Google, Drive e inviti remoti sono in preparazione.</p>
        <p>Per ripristinare la copia servono il file e la stessa passphrase.</p>
        <button type="button" className="quiet-button" disabled={busy} onClick={() => {
          const backup = encryptedBackup()
          if (!backup) return
          const url = URL.createObjectURL(new Blob([backup], { type: 'application/json' }))
          const link = document.createElement('a')
          link.href = url
          link.download = 'finance-tracker-cifrato.json'
          link.click()
          setTimeout(() => URL.revokeObjectURL(url), 1000)
        }}>Esporta copia cifrata</button>
      </article>}
    </>}
  </div>
}
