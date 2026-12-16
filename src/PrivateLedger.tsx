import { nativeStorage } from './vaultStorage'
import { applyImportBatch, rollbackImportBatch } from './historyImport'
import { CsvImportWizard } from './CsvImportWizard'
import { LocalCopilot } from './LocalCopilot'
import { PaginatedList } from './PaginatedList'
import { useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { formatCents } from './formatters'
import { encryptedBackup, hasVault, unlockVault } from './ledgerVault'
import type { Ledger, Movement, Space } from './ledgerVault'
import { buildAccountMovementTotals, buildAccountNames, buildPrivateLedgerCopilotContext, derivePeriodMovements } from './privateLedgerDerivations'
import { computeNetWorth, formatIsoDateIt } from './netWorth'
import type { InvestmentAccountSummary } from './netWorth'
import { FormErrorSummary, FormField } from './FormField'
import { useFieldErrors } from './useFieldErrors'
import type { FieldErrors } from './useFieldErrors'
import {
  addManualMovement,
  deleteAccount,
  deleteMovement,
  deleteSharedExpense,
  deleteSpace,
  findTransferPair,
  formatAmountInput,
  latestImportBatchId,
  localToday,
  parseCents as parseCentsStrict,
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
const money = formatCents
const signedMoney = (cents: number) => (cents > 0 ? `+${money(cents)}` : money(cents))
const formatTimestamp = (iso: string) => {
  const date = new Date(iso)
  return Number.isFinite(+date)
    ? new Intl.DateTimeFormat('it-IT', { dateStyle: 'short', timeStyle: 'short' }).format(date)
    : iso
}
const field = (data: FormData, key: string) => String(data.get(key) ?? '').trim()
function formatInvestmentDetails(accounts: InvestmentAccountSummary[]): string {
  if (accounts.length === 0) return ''
  const uniqueDates = new Set(accounts.map(a => a.asOf))
  if (uniqueDates.size === 1) {
    const names = accounts.length === 1
      ? accounts[0].label
      : `${accounts.slice(0, -1).map(a => a.label).join(', ')} e ${accounts[accounts.length - 1].label}`
    return `${names} · al ${formatIsoDateIt(accounts[0].asOf)}`
  }
  return accounts.map(a => `${a.label} al ${formatIsoDateIt(a.asOf)}`).join(' · ')
}
function parseCents(value: string): { ok: true; value: number } | { ok: false; error: string } {
  const normalized = value.replace(',', '.')
  if (!/^-?\d{1,9}(\.\d{1,2})?$/.test(normalized)) {
    return { ok: false, error: 'Inserisci un importo con al massimo due decimali.' }
  }
  return { ok: true, value: Math.round(Number(normalized) * 100) }
}

const unlockFieldLabels: Record<string, string> = {
  password: 'Passphrase',
  backup: 'Ripristina da copia cifrata (facoltativo)',
}

const accountFieldLabels: Record<string, string> = {
  name: 'Nome',
  opening: 'Saldo iniziale in EUR',
}

const movementFieldLabels: Record<string, string> = {
  target: 'Destinazione per trasferimenti',
  date: 'Data',
  label: 'Descrizione',
  amount: 'Importo in EUR',
}

const spaceFieldLabels: Record<string, string> = {
  name: 'Spazio',
  member: 'Partecipante',
}

const expenseFieldLabels: Record<string, string> = {
  label: 'Spesa',
  amount: 'Importo in EUR',
}

function SpaceExpenseForm({
  space,
  busy,
  onSave,
}: {
  space: Space
  busy: boolean
  onSave: (form: HTMLFormElement, update: (current: Ledger) => Ledger, onSuccess: () => void) => void
}) {
  const expenseErrors = useFieldErrors()

  return (
    <form
      noValidate
      onSubmit={event => {
        event.preventDefault()
        const form = event.currentTarget
        const d = new FormData(form)
        const label = field(d, 'label')
        const parsedAmount = parseCents(field(d, 'amount'))
        const nextErrors: FieldErrors = {}
        if (!label) nextErrors.label = 'Inserisci una descrizione per la spesa.'
        if (!parsedAmount.ok) nextErrors.amount = parsedAmount.error
        else if (parsedAmount.value <= 0) nextErrors.amount = 'Inserisci un importo maggiore di zero.'
        if (Object.keys(nextErrors).length > 0) {
          expenseErrors.setErrors(nextErrors)
          return
        }
        const amount = parsedAmount.ok ? parsedAmount.value : 0
        const payer = field(d, 'payer') === 'me' ? 'me' : 'other'
        expenseErrors.clearAll()
        onSave(
          form,
          current => ({
            ...current,
            spaces: current.spaces.map(s =>
              s.id === space.id
                ? { ...s, expenses: [...s.expenses, { id: crypto.randomUUID(), label, cents: amount, payer }] }
                : s,
            ),
          }),
          () => expenseErrors.clearAll(),
        )
      }}
    >
      <FormErrorSummary
        errors={expenseErrors.errors}
        fieldLabels={expenseFieldLabels}
        fieldId={expenseErrors.fieldId}
        submitCount={expenseErrors.submitCount}
      />
      <FormField label="Spesa" id={expenseErrors.fieldId('label')} error={expenseErrors.errors.label}>
        {props => (
          <input
            {...props}
            name="label"
            maxLength={120}
            required
            onChange={() => expenseErrors.clearField('label')}
          />
        )}
      </FormField>
      <FormField label="Importo in EUR" id={expenseErrors.fieldId('amount')} error={expenseErrors.errors.amount}>
        {props => (
          <input
            {...props}
            name="amount"
            required
            inputMode="decimal"
            onChange={() => expenseErrors.clearField('amount')}
          />
        )}
      </FormField>
      <FormField label="Pagato da" id={expenseErrors.fieldId('payer')}>
        {props => (
          <select {...props} name="payer">
            <option value="me">Io</option>
            <option value="other">{space.member}</option>
          </select>
        )}
      </FormField>
      <div className="form-submit-slot">
        <button className="connect" disabled={busy}>Aggiungi spesa</button>
      </div>
    </form>
  )
}

export function PrivateLedger({ page, vault, onUnlock, onLock, onNavigate }: {
  page: string; vault?: Vault; onUnlock: (vault: Vault) => void; onLock: () => void; onNavigate?: (page: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const locked = useRef(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [showImportUndoInStatus, setShowImportUndoInStatus] = useState(false)
  const [from, setFrom] = useState('')
  const [through, setThrough] = useState('')
  const [movementKind, setMovementKind] = useState<Movement['kind']>('expense')
  const [editingAccountId, setEditingAccountId] = useState<string>()
  const [confirmDeleteAccountId, setConfirmDeleteAccountId] = useState<string>()
  const [editingMovementId, setEditingMovementId] = useState<string>()
  const [editMovementKind, setEditMovementKind] = useState<Movement['kind']>('expense')
  const [editingSpaceId, setEditingSpaceId] = useState<string>()
  const [editingExpenseId, setEditingExpenseId] = useState<string>()
  const [prevPage, setPrevPage] = useState(page)
  const [hasSession, setHasSession] = useState(Boolean(vault))
  if (prevPage !== page) {
    setPrevPage(page)
    setError('')
    setNotice('')
    setShowImportUndoInStatus(false)
  }
  if (hasSession !== Boolean(vault)) {
    setHasSession(Boolean(vault))
    if (!vault) {
      setError('')
      setNotice('')
      setShowImportUndoInStatus(false)
      setFrom('')
      setThrough('')
    }
  }
  function handleLock() {
    setError('')
    setNotice('')
    setShowImportUndoInStatus(false)
    setFrom('')
    setThrough('')
    onLock()
  }
  const unlockErrors = useFieldErrors()
  const accountErrors = useFieldErrors()
  const movementErrors = useFieldErrors()
  const spaceErrors = useFieldErrors()
  const ledger = vault?.ledger
  const today = localToday()
  const lastImportBatch = ledger ? latestImportBatchId(ledger) : undefined
  const accountNames = useMemo(() => buildAccountNames(ledger?.accounts), [ledger?.accounts])
  const accountMovementTotals = useMemo(() => buildAccountMovementTotals(ledger?.movements), [ledger?.movements])
  const { period, periodExpenses, sortedPeriod } = useMemo(
    () => derivePeriodMovements(ledger?.movements, from, through),
    [ledger?.movements, from, through],
  )
  const accountName = (id: string) => accountNames.get(id) ?? 'Conto'
  const balance = (id: string, opening: number) => opening + (accountMovementTotals.get(id) ?? 0)
  const netWorth = ledger ? computeNetWorth(ledger) : undefined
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

  function saveLedger(form: HTMLFormElement, update: (current: Ledger) => Ledger, onSuccess?: () => void) {
    if (!vault) return
    void run(async () => {
      const next = update(vault.ledger)
      await vault.save(next, vault.ledger)
      onUnlock({ ...vault, ledger: next })
      form.reset()
      onSuccess?.()
      setNotice('Salvato nell’archivio privato.')
    })
  }

  function handleUndoImport() {
    if (!vault) return
    void run(async () => {
      const latestBatch = vault.ledger.importBatches?.[0]
      if (latestBatch) {
        const next = rollbackImportBatch(vault.ledger, latestBatch.id)
        await vault.save(next, vault.ledger)
        onUnlock({ ...vault, ledger: next })
        setNotice(`Importazione "${latestBatch.fileName}" annullata (${latestBatch.rowCount} movimenti rimossi).`)
        return
      }
      const { ledger: next, removedCount } = undoLastImportBatch(vault.ledger)
      if (removedCount === 0) return
      await vault.save(next, vault.ledger)
      onUnlock({ ...vault, ledger: next })
      setNotice('Ultima importazione annullata.')
    })
  }

  return <div className="investment private-ledger">
    <header className="topbar"><div><h1>{page}</h1><p>{nativeStorage ? 'Archivio cifrato nel database locale del dispositivo' : 'Archivio personale cifrato su questo browser'}</p></div>{vault && <button className="quiet-button" disabled={busy} onClick={handleLock}>Blocca archivio</button>}</header>
    {error && <p role="alert" className="operational-alert">{error}</p>}
    {notice && <div className="ledger-status" role="status">
      <span>{notice}</span>
      {page === 'Conti' && showImportUndoInStatus && (lastImportBatch || (ledger?.importBatches?.length ?? 0) > 0) && (
        <button type="button" className="quiet-button" disabled={busy} onClick={handleUndoImport}>Annulla ultima importazione</button>
      )}
    </div>}
    {!ledger ? <article className="panel investment-panel">
      <h2>{hasVault() ? 'Sblocca archivio' : 'Crea archivio privato'}</h2>
      <p>Conserva la passphrase. Puoi esportare una copia cifrata dal Profilo. La sincronizzazione automatica è in preparazione.</p>
      <form noValidate onSubmit={event => {
        event.preventDefault()
        const form = event.currentTarget
        const data = new FormData(form)
        const password = String(data.get('password') ?? '')
        const backup = data.get('backup')
        const file = backup instanceof File && backup.size ? backup : undefined
        const nextErrors: FieldErrors = {}
        if (!password || password.length < 12) {
          nextErrors.password = 'Inserisci una passphrase di almeno 12 caratteri.'
        }
        if (file && file.size > 10_000_000) {
          nextErrors.backup = 'Seleziona un backup JSON fino a 10 MB.'
        }
        if (Object.keys(nextErrors).length > 0) {
          setError('')
          unlockErrors.setErrors(nextErrors)
          return
        }
        unlockErrors.clearErrors()
        void run(async () => {
          let backupText: string | undefined
          if (file) {
            try {
              backupText = await file.text()
              JSON.parse(backupText)
            } catch {
              unlockErrors.setFieldError('backup', 'File di backup non valido o danneggiato.')
              return
            }
          }
          try {
            const opened = await unlockVault(password, backupText)
            form.reset()
            unlockErrors.clearAll()
            onUnlock(opened)
          } catch (err) {
            if (err instanceof DOMException && err.name === 'OperationError') {
              unlockErrors.setFieldError('password', 'Passphrase non corretta.')
              return
            }
            if (file && err instanceof Error && (err.message.includes('Formato archivio') || err.message.includes('Ripristino'))) {
              unlockErrors.setFieldError('backup', err.message)
              return
            }
            throw new Error('Impossibile aprire l’archivio. Controlla la disponibilità dello spazio del browser.')
          }
        })
      }}>
        <FormErrorSummary
          errors={unlockErrors.errors}
          fieldLabels={unlockFieldLabels}
          fieldId={unlockErrors.fieldId}
          submitCount={unlockErrors.submitCount}
          actionLabel="continuare"
        />
        <FormField label="Passphrase" id={unlockErrors.fieldId('password')} error={unlockErrors.errors.password}>
          {props => (
            <input
              {...props}
              type="password"
              name="password"
              minLength={12}
              required
              autoComplete={hasVault() ? 'current-password' : 'new-password'}
              onChange={() => unlockErrors.clearField('password')}
            />
          )}
        </FormField>
        {!hasVault() && (
          <FormField label="Ripristina da copia cifrata (facoltativo)" id={unlockErrors.fieldId('backup')} error={unlockErrors.errors.backup}>
            {props => (
              <input
                {...props}
                type="file"
                name="backup"
                accept=".json,application/json"
                onChange={() => unlockErrors.clearField('backup')}
              />
            )}
          </FormField>
        )}
        <div className="form-submit-slot">
          <button className="connect" disabled={busy}>{hasVault() ? 'Sblocca' : 'Apri o crea archivio'}</button>
        </div>
      </form>
    </article> : <>
      {page === 'Panoramica' && netWorth && <section className="panel investment-panel net-worth-card" aria-label="Patrimonio netto totale">
        <div className="net-worth-header">
          <h2 className="net-worth-label">Patrimonio netto totale</h2>
          <strong className="net-worth-total">{money(netWorth.totalNetWorthCents)}</strong>
          <p className="net-worth-subtitle">Aggiornato da conti, investimenti e spazi condivisi</p>
        </div>
        <div
          className="net-worth-bar"
          role="img"
          aria-label="Ripartizione patrimonio: Liquidità conti, Investimenti, Spazi condivisi"
        >
          {netWorth.allocation.bankPct > 0 && <div
            className="net-worth-segment net-worth-segment-bank"
            style={{ width: `${netWorth.allocation.bankPct}%` }}
            title={`Liquidità conti: ${money(netWorth.bankCashCents)}`}
          />}
          {netWorth.allocation.investmentsPct > 0 && <div
            className="net-worth-segment net-worth-segment-investments"
            style={{ width: `${netWorth.allocation.investmentsPct}%` }}
            title={`Investimenti: ${money(netWorth.investmentsCents)}`}
          />}
          {netWorth.allocation.sharedPct > 0 && <div
            className="net-worth-segment net-worth-segment-shared"
            style={{ width: `${netWorth.allocation.sharedPct}%` }}
            title={`Spazi condivisi: ${signedMoney(netWorth.sharedNetCents)}`}
          />}
        </div>
        <div className="net-worth-pillars">
          <div className="net-worth-pillar">
            <h3>Liquidità conti</h3>
            <strong className="net-worth-pillar-value">{money(netWorth.bankCashCents)}</strong>
            <p className="net-worth-pillar-detail">
              {netWorth.bankAccountCount > 0
                ? `${netWorth.bankAccountCount} ${netWorth.bankAccountCount === 1 ? 'conto registrato' : 'conti registrati'}`
                : <>Nessun conto registrato · {onNavigate ? <button type="button" className="inline-nav-link" onClick={() => onNavigate('Conti')}>Aggiungi in Conti</button> : 'aggiungi in Conti'}</>}
            </p>
          </div>
          <div className="net-worth-pillar">
            <h3>Investimenti</h3>
            <strong className="net-worth-pillar-value">{money(netWorth.investmentsCents)}</strong>
            <p className="net-worth-pillar-detail">
              {netWorth.hasPortfolio
                ? formatInvestmentDetails(netWorth.investmentAccounts)
                : <>Nessun rapporto importato · {onNavigate ? <button type="button" className="inline-nav-link" onClick={() => onNavigate('Portafoglio')}>Importa in Portafoglio</button> : 'importa in Portafoglio'}</>}
            </p>
          </div>
          <div className="net-worth-pillar">
            <h3>Spazi condivisi</h3>
            <strong className={`net-worth-pillar-value${netWorth.sharedNetCents > 0 ? ' positive' : netWorth.sharedNetCents < 0 ? ' negative' : ''}`}>
              {signedMoney(netWorth.sharedNetCents)}
            </strong>
            <p className="net-worth-pillar-detail">
              {netWorth.sharedSpaceCount > 0
                ? `${netWorth.sharedSpaceCount} ${netWorth.sharedSpaceCount === 1 ? 'spazio attivo' : 'spazi attivi'}${netWorth.sharedNetCents < 0 ? ' · saldo da saldare' : ''}`
                : <>Nessuno spazio attivo · {onNavigate ? <button type="button" className="inline-nav-link" onClick={() => onNavigate('Condivisi')}>Crea in Condivisi</button> : 'crea in Condivisi'}</>}
            </p>
          </div>
        </div>
      </section>}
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
              opening: parseCentsStrict(field(d, 'opening')),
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
              <strong className="investment-total">{formatCents(balance(a.id, a.opening))}</strong>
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
      {page === 'Conti' && <article className="panel investment-panel"><h2>Aggiungi conto o carta</h2><form noValidate onSubmit={event => {
        event.preventDefault()
        const form = event.currentTarget
        const d = new FormData(form)
        const name = field(d, 'name')
        const parsedOpening = parseCents(field(d, 'opening'))
        const nextErrors: FieldErrors = {}
        if (!name) nextErrors.name = 'Inserisci un nome per il conto.'
        if (!parsedOpening.ok) nextErrors.opening = parsedOpening.error
        if (Object.keys(nextErrors).length > 0) {
          setError('')
          accountErrors.setErrors(nextErrors)
          return
        }
        const opening = parsedOpening.ok ? parsedOpening.value : 0
        accountErrors.clearAll()
        saveLedger(
          form,
          current => ({ ...current, accounts: [...current.accounts, { id: crypto.randomUUID(), name, provider: field(d, 'provider'), opening }] }),
          () => accountErrors.clearAll(),
        )
      }}>
        <FormErrorSummary
          errors={accountErrors.errors}
          fieldLabels={accountFieldLabels}
          fieldId={accountErrors.fieldId}
          submitCount={accountErrors.submitCount}
        />
        <FormField label="Istituto" id={accountErrors.fieldId('provider')}>
          {props => (
            <select {...props} name="provider">
              {PROVIDERS.map(option => <option key={option}>{option}</option>)}
            </select>
          )}
        </FormField>
        <FormField label="Nome" id={accountErrors.fieldId('name')} error={accountErrors.errors.name}>
          {props => (
            <input
              {...props}
              name="name"
              required
              maxLength={80}
              onChange={() => accountErrors.clearField('name')}
            />
          )}
        </FormField>
        <FormField label="Saldo iniziale in EUR" id={accountErrors.fieldId('opening')} error={accountErrors.errors.opening}>
          {props => (
            <input
              {...props}
              name="opening"
              defaultValue="0"
              required
              inputMode="decimal"
              onChange={() => accountErrors.clearField('opening')}
            />
          )}
        </FormField>
        <div className="form-submit-slot">
          <button className="connect" disabled={busy}>Salva conto</button>
        </div>
      </form><p>Registrazione manuale. Il collegamento agli istituti richiede un provider Open Banking configurato.</p></article>}
      {page === 'Conti' && ledger.accounts.length > 0 && <CsvImportWizard
        accounts={ledger.accounts}
        existingMovements={ledger.movements}
        savedMappings={ledger.importMappings}
        busy={busy}
        onConfirmImport={params => run(async () => {
          if (!vault) return
          const next = applyImportBatch(vault.ledger, params)
          await vault.save(next, vault.ledger)
          onUnlock({ ...vault, ledger: next })
          setShowImportUndoInStatus(true)
          setNotice(`Importati ${params.movements.length} movimenti da ${params.fileName} nell’archivio privato.`)
        })}
      />}
      {page === 'Conti' && (ledger.importBatches?.length ?? 0) > 0 && <article className="panel investment-panel">
        <h2>Importazioni recenti</h2>
        <p>Ogni importazione CSV è tracciata come batch cifrato. Puoi annullare un batch in un clic per rimuovere tutti i suoi movimenti e ripristinare il saldo precedente.</p>
        <ul className="batch-list">
          {(ledger.importBatches ?? []).map(batch => (
            <li key={batch.id} className="batch-item">
              <div className="batch-meta">
                <strong>{batch.fileName}</strong>
                <span>
                  {accountName(batch.account)} · {formatTimestamp(batch.importedAt)} · {batch.rowCount} movimenti · variazione {money(batch.netCents)}
                </span>
              </div>
              <button
                type="button"
                className="rollback-button"
                disabled={busy}
                onClick={() => void run(async () => {
                  if (!vault) return
                  const next = rollbackImportBatch(vault.ledger, batch.id)
                  await vault.save(next, vault.ledger)
                  onUnlock({ ...vault, ledger: next })
                  setNotice(`Importazione "${batch.fileName}" annullata (${batch.rowCount} movimenti rimossi).`)
                })}
              >
                Annulla importazione
              </button>
            </li>
          ))}
        </ul>
      </article>}
      {(page === 'Spese' || page === 'Panoramica') && <article className="panel investment-panel"><h2>Movimenti personali</h2>
        <p>Uscite nel periodo {formatCents(periodExpenses)} · {period.length} movimenti</p>
        <div className="history-filters"><label>Dal <input type="date" value={from} onChange={e => setFrom(e.target.value)} /></label><label>Al <input type="date" value={through} onChange={e => setThrough(e.target.value)} /></label></div>
        {page === 'Spese' && ledger.accounts.length > 0 && <form noValidate onSubmit={event => {
          event.preventDefault()
          const form = event.currentTarget
          const d = new FormData(form)
          const parsedAmount = parseCents(field(d, 'amount'))
          const label = field(d, 'label')
          const kind = field(d, 'kind') as Movement['kind']
          const account = field(d, 'account')
          const date = field(d, 'date')
          const target = field(d, 'target')
          const nextErrors: FieldErrors = {}
          if (kind === 'transfer' && (!target || target === account)) {
            nextErrors.target = 'Scegli un conto di destinazione diverso.'
          }
          if (!date) nextErrors.date = 'Seleziona una data.'
          if (!label) nextErrors.label = 'Inserisci una descrizione per il movimento.'
          if (!parsedAmount.ok) nextErrors.amount = parsedAmount.error
          else if (parsedAmount.value <= 0) nextErrors.amount = 'Inserisci un importo maggiore di zero.'
          if (Object.keys(nextErrors).length > 0) {
            setError('')
            movementErrors.setErrors(nextErrors)
            return
          }
          const amount = parsedAmount.ok ? parsedAmount.value : 0
          movementErrors.clearAll()
          saveLedger(
            form,
            current => addManualMovement(current, { account, target, date, label, kind, amount }),
            () => {
              movementErrors.clearAll()
              setMovementKind('expense')
            },
          )
        }}>
          <FormErrorSummary
            errors={movementErrors.errors}
            fieldLabels={movementFieldLabels}
            fieldId={movementErrors.fieldId}
            submitCount={movementErrors.submitCount}
          />
          <FormField label="Conto" id={movementErrors.fieldId('account')}>
            {props => (
              <select {...props} name="account" onChange={() => movementErrors.clearField('target')}>
                {ledger.accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            )}
          </FormField>
          <FormField label="Tipo" id={movementErrors.fieldId('kind')}>
            {props => (
              <select
                {...props}
                name="kind"
                value={movementKind}
                onChange={e => {
                  setMovementKind(e.target.value as Movement['kind'])
                  movementErrors.clearField('target')
                }}
              >
                <option value="expense">Spesa</option>
                <option value="income">Entrata</option>
                <option value="transfer">Trasferimento</option>
              </select>
            )}
          </FormField>
          {movementKind === 'transfer' && (
            <FormField label="Destinazione per trasferimenti" id={movementErrors.fieldId('target')} error={movementErrors.errors.target}>
              {props => (
                <select {...props} name="target" required onChange={() => movementErrors.clearField('target')}>
                  <option value="">Scegli conto</option>
                  {ledger.accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              )}
            </FormField>
          )}
          <FormField label="Data" id={movementErrors.fieldId('date')} error={movementErrors.errors.date}>
            {props => (
              <input
                {...props}
                name="date"
                type="date"
                defaultValue={today}
                required
                onChange={() => movementErrors.clearField('date')}
              />
            )}
          </FormField>
          <FormField label="Descrizione" id={movementErrors.fieldId('label')} error={movementErrors.errors.label}>
            {props => (
              <input
                {...props}
                name="label"
                required
                maxLength={120}
                onChange={() => movementErrors.clearField('label')}
              />
            )}
          </FormField>
          <FormField label="Importo in EUR" id={movementErrors.fieldId('amount')} error={movementErrors.errors.amount}>
            {props => (
              <input
                {...props}
                name="amount"
                required
                inputMode="decimal"
                onChange={() => movementErrors.clearField('amount')}
              />
            )}
          </FormField>
          <div className="form-submit-slot">
            <button className="connect" disabled={busy}>Registra movimento</button>
          </div>
        </form>}
        {ledger.movements.length === 0 && <p>Nessun movimento registrato.</p>}
        <div className="ledger-paginated">
          <PaginatedList
            items={sortedPeriod}
            resetKey={`${page}|${from}|${through}`}
            getKey={m => m.id}
            renderItem={m => {
              const isEditing = editingMovementId === m.id
              if (isEditing) {
                const pair = findTransferPair(ledger.movements, m)
                const sourceAccount = pair.debit?.account ?? m.account
                const targetAccount = pair.credit?.account ?? ''
                return <div className="ledger-row ledger-row-editing">
                  <form className="ledger-inline-form" onSubmit={e => submit(e, (d, current) => updateMovement(current, m.id, {
                    account: field(d, 'account'),
                    target: field(d, 'target'),
                    date: field(d, 'date'),
                    label: field(d, 'label'),
                    kind: field(d, 'kind') as Movement['kind'],
                    amount: parseCentsStrict(field(d, 'amount')),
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
                </div>
              }
              return <div className="ledger-row">
                <span>{m.date} · {m.label} · {accountName(m.account)} · {formatCents(m.cents)}</span>
                <div className="ledger-row-actions">
                  <button type="button" className="ledger-inline-action" disabled={busy} onClick={() => { setEditingMovementId(m.id); setEditMovementKind(m.kind) }}>Modifica</button>
                  <button type="button" className="ledger-inline-action" disabled={busy} onClick={() => mutate(current => deleteMovement(current, m.id), 'Movimento eliminato.')}>Elimina</button>
                </div>
              </div>
            }}
          />
        </div>
      </article>}
      {page === 'Condivisi' && <>
        <article className="panel investment-panel"><h2>Spazi condivisi locali</h2><p>Divisione a metà tra due persone. I partecipanti e le spese sono registrati su questo dispositivo.</p>
          <form noValidate onSubmit={event => {
            event.preventDefault()
            const form = event.currentTarget
            const d = new FormData(form)
            const name = field(d, 'name')
            const member = field(d, 'member')
            const nextErrors: FieldErrors = {}
            if (!name) nextErrors.name = 'Inserisci il nome dello spazio.'
            if (!member) nextErrors.member = 'Inserisci il nome del partecipante.'
            if (Object.keys(nextErrors).length > 0) {
              setError('')
              spaceErrors.setErrors(nextErrors)
              return
            }
            spaceErrors.clearAll()
            saveLedger(
              form,
              current => ({ ...current, spaces: [...current.spaces, { id: crypto.randomUUID(), name, member, expenses: [] }] }),
              () => spaceErrors.clearAll(),
            )
          }}>
            <FormErrorSummary
              errors={spaceErrors.errors}
              fieldLabels={spaceFieldLabels}
              fieldId={spaceErrors.fieldId}
              submitCount={spaceErrors.submitCount}
            />
            <FormField label="Spazio" id={spaceErrors.fieldId('name')} error={spaceErrors.errors.name}>
              {props => (
                <input
                  {...props}
                  name="name"
                  maxLength={80}
                  required
                  onChange={() => spaceErrors.clearField('name')}
                />
              )}
            </FormField>
            <FormField label="Partecipante" id={spaceErrors.fieldId('member')} error={spaceErrors.errors.member}>
              {props => (
                <input
                  {...props}
                  name="member"
                  maxLength={80}
                  required
                  onChange={() => spaceErrors.clearField('member')}
                />
              )}
            </FormField>
            <div className="form-submit-slot">
              <button className="connect" disabled={busy}>Crea spazio</button>
            </div>
          </form>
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
            <SpaceExpenseForm space={space} busy={busy} onSave={saveLedger} />
            <ul className="ledger-list">{space.expenses.map(item => {
              const isEditingExpense = editingExpenseId === item.id
              if (isEditingExpense) {
                return <li key={item.id} className="ledger-row ledger-row-editing">
                  <form className="ledger-inline-form" onSubmit={e => submit(e, (d, current) => updateSharedExpense(current, space.id, item.id, {
                    label: field(d, 'label'),
                    cents: parseCentsStrict(field(d, 'amount')),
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
      {page !== 'Profilo' && <LocalCopilot key={page} context={() => buildPrivateLedgerCopilotContext({
        page,
        ledger,
        from,
        through,
        periodCount: period.length,
        periodExpenses,
        sortedPeriod,
        accountName,
        balance,
        money,
        netWorth,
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
