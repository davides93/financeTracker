import type { FormEvent } from 'react'
import { useMemo, useRef, useState } from 'react'
import { CsvImportWizard } from './CsvImportWizard'
import { FormErrorSummary, FormField } from './FormField'
import { LocalCopilot } from './LocalCopilot'
import { formatCents } from './formatters'
import { applyImportBatch, rollbackImportBatch } from './historyImport'
import {
  addAccount,
  addMovement,
  addSharedExpense,
  addSpace,
  bulkDeleteMovements,
  bulkUpdateMovements,
  canLinkAsTransfer,
  deleteAccount,
  deleteMovement,
  deleteSharedExpense,
  deleteSpace,
  findTransferPair,
  formatCentsInput,
  linkMovementsAsTransfer,
  parseCents,
  unlinkTransfer,
  updateAccount,
  updateMovement,
  updateSharedExpense,
  updateSpace,
} from './ledgerOperations'
import { encryptedBackup } from './ledgerVault'
import type { Ledger, Movement, Space, unlockVault } from './ledgerVault'
import { computeNetWorth, formatIsoDateIt, spaceNetBalanceCents } from './netWorth'
import type { InvestmentAccountSummary } from './netWorth'
import { DEFAULT_PAGE_SIZE, paginateItems, useIncrementalPagination } from './pagination'
import { buildAccountMovementTotals, buildAccountNames, buildPrivateLedgerCopilotContext, derivePeriodMovements } from './privateLedgerDerivations'
import { useFieldErrors } from './useFieldErrors'
import type { FieldErrors } from './useFieldErrors'
import { nativeStorage } from './vaultStorage'
import './PrivateLedger.css'

type Vault = Awaited<ReturnType<typeof unlockVault>>
const money = formatCents
const signedMoney = (cents: number) => (cents > 0 ? `+${money(cents)}` : money(cents))
const formatTimestamp = (iso: string) => {
  const date = new Date(iso)
  return Number.isFinite(+date)
    ? new Intl.DateTimeFormat('it-IT', { dateStyle: 'short', timeStyle: 'short' }).format(date)
    : iso
}
const field = (data: FormData, key: string) => String(data.get(key) ?? '').trim()
const PROVIDERS = ['ING', 'Revolut', 'American Express', 'Altro']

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

function parseCentsField(value: string): { ok: true; value: number } | { ok: false; error: string } {
  try {
    return { ok: true, value: parseCents(value) }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Inserisci un importo con al massimo due decimali.' }
  }
}

const movementKindLabels: Record<Movement['kind'], string> = {
  expense: 'Spesa',
  income: 'Entrata',
  transfer: 'Trasferimento',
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
  onSave: (form: HTMLFormElement, label: string, update: (current: Ledger) => Ledger, onSuccess: () => void) => void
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
        const parsedAmount = parseCentsField(field(d, 'amount'))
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
          'Spesa condivisa aggiunta.',
          current => addSharedExpense(current, space.id, { label, cents: amount, payer }),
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

export function PrivateLedger({
  page,
  vault,
  saving,
  onLock,
  onNavigate,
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
  vault: Vault
  saving: boolean
  onLock: () => void
  onNavigate?: (page: string) => void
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
  const [from, setFrom] = useState('')
  const [through, setThrough] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [accountFilter, setAccountFilter] = useState('')
  const [kindFilter, setKindFilter] = useState<Movement['kind'] | ''>('')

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
  const [prevPage, setPrevPage] = useState(page)
  const accountErrors = useFieldErrors()
  const movementErrors = useFieldErrors()
  const spaceErrors = useFieldErrors()
  if (prevPage !== page) {
    setPrevPage(page)
    setError('')
    accountErrors.clearAll()
    movementErrors.clearAll()
    spaceErrors.clearAll()
    setEditingAccountId(null)
    setDeletingAccountId(null)
    setEditingMovementId(null)
    setEditingSpaceId(null)
    setEditingExpenseKey(null)
  }
  function resetFilters() {
    setSearchQuery('')
    setAccountFilter('')
    setKindFilter('')
    setFrom('')
    setThrough('')
  }
  function handleLock() {
    setError('')
    resetFilters()
    accountErrors.clearAll()
    movementErrors.clearAll()
    spaceErrors.clearAll()
    setEditingAccountId(null)
    setDeletingAccountId(null)
    setEditingMovementId(null)
    setSelectedMovementIds([])
    setBulkAccount('')
    setBulkDate('')
    setEditingSpaceId(null)
    setEditingExpenseKey(null)
    onLock()
  }
  const hasActiveFilters = Boolean(searchQuery || accountFilter || kindFilter || from || through)
  const busy = localBusy || saving
  const ledger = vault.ledger
  const accountNames = useMemo(() => buildAccountNames(ledger.accounts), [ledger.accounts])
  const accountMovementTotals = useMemo(() => buildAccountMovementTotals(ledger.movements), [ledger.movements])
  const { period, periodExpenses, sortedPeriod } = useMemo(
    () => derivePeriodMovements(ledger.movements, from, through, {
      query: searchQuery,
      accountId: accountFilter,
      kind: kindFilter,
      accountNames,
    }),
    [ledger.movements, from, through, searchQuery, accountFilter, kindFilter, accountNames],
  )
  const movementResetKey = `${page}|${from}|${through}|${searchQuery}|${accountFilter}|${kindFilter}`
  const { visibleCount: visibleMovements, showMore: showMoreMovements } = useIncrementalPagination(movementResetKey, DEFAULT_PAGE_SIZE)
  const movementsPage = paginateItems(sortedPeriod, visibleMovements)
  const accountName = (id: string) => accountNames.get(id) ?? 'Conto'
  const balance = (id: string, opening: number) => opening + (accountMovementTotals.get(id) ?? 0)
  const netWorth = useMemo(() => computeNetWorth(ledger), [ledger])

  const visibleSelectedIds = selectedMovementIds.filter(id => period.some(m => m.id === id))
  const allVisibleSelected = sortedPeriod.length > 0 && visibleSelectedIds.length === sortedPeriod.length
  const canLinkSelected = canLinkAsTransfer(ledger.movements, visibleSelectedIds)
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
  function saveLedger(
    form: HTMLFormElement,
    label: string,
    update: (current: Ledger) => Ledger,
    onSuccess?: () => void,
  ) {
    void run(async () => {
      const next = update(vault.ledger)
      await onCommit(next, label)
      form.reset()
      onSuccess?.()
    })
  }

  function submitInline(
    event: FormEvent<HTMLFormElement>,
    label: string,
    update: (data: FormData, current: Ledger) => Ledger,
    onSuccess?: () => void,
  ) {
    event.preventDefault()
    if (!vault) return
    const data = new FormData(event.currentTarget)
    void run(async () => {
      const next = update(data, vault.ledger)
      await onCommit(next, label)
      onSuccess?.()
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
      <div className="ledger-header-actions">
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
        <button type="button" className="quiet-button" disabled={busy} onClick={handleLock}>Blocca archivio</button>
      </div>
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

    {page === 'Panoramica' && <section className="panel investment-panel net-worth-card" aria-label="Patrimonio netto totale">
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
          const movementCount = ledger.movements.filter(m => m.account === a.id).length
          const otherAccounts = ledger.accounts.filter(other => other.id !== a.id)
          const isEditing = editingAccountId === a.id
          const isDeleting = deletingAccountId === a.id
          const providerOptions = PROVIDERS.includes(a.provider) ? PROVIDERS : [a.provider, ...PROVIDERS]
          return <article className="panel investment-panel account-card" key={a.id}>
            {isEditing ? <form className="inline-edit-form" onSubmit={e => submitInline(
              e,
              `Conto "${a.name}" aggiornato.`,
              (d, current) => updateAccount(current, a.id, {
                name: field(d, 'name'),
                provider: field(d, 'provider'),
                opening: parseCents(field(d, 'opening')),
              }),
              () => setEditingAccountId(null),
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
              <strong className="investment-total">{money(balance(a.id, a.opening))}</strong>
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
        <form noValidate onSubmit={event => {
          event.preventDefault()
          const form = event.currentTarget
          const d = new FormData(form)
          const name = field(d, 'name')
          const parsedOpening = parseCentsField(field(d, 'opening'))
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
            'Conto aggiunto.',
            current => addAccount(current, { name, provider: field(d, 'provider'), opening }),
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
                {PROVIDERS.map(p => <option key={p} value={p}>{p}</option>)}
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
        </form>
        <p>Registrazione manuale. Il collegamento agli istituti richiede un provider Open Banking configurato.</p>
      </article>}

      {page === 'Conti' && ledger.accounts.length > 0 && <CsvImportWizard
        accounts={ledger.accounts}
        existingMovements={ledger.movements}
        savedMappings={ledger.importMappings}
        busy={busy}
        onConfirmImport={params => run(async () => {
          if (!vault) return
          const next = applyImportBatch(vault.ledger, params)
          await onCommit(next, `Importati ${params.movements.length} movimenti da ${params.fileName}.`)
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
                onClick={() => mutate(
                  `Importazione "${batch.fileName}" annullata (${batch.rowCount} movimenti rimossi).`,
                  current => rollbackImportBatch(current, batch.id),
                )}
              >
                Annulla importazione
              </button>
            </li>
          ))}
        </ul>
      </article>}
      {(page === 'Spese' || page === 'Panoramica') && <article className="panel investment-panel">
        <h2>Movimenti personali</h2>
        <p className="movements-summary">
          Uscite nel periodo {money(periodExpenses)} · {movementsPage.hasMore
            ? `Mostrati ${movementsPage.shown} di ${movementsPage.total} movimenti`
            : `${movementsPage.total} movimenti`}
        </p>
        <div className="history-filters" role="search" aria-label="Filtra movimenti personali">
          <label className="history-filter-search">
            <span>Cerca</span>
            <input
              type="search"
              placeholder="Cerca descrizione..."
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
            />
          </label>
          <label className="history-filter-select">
            <span>Conto</span>
            <select value={accountFilter} onChange={e => setAccountFilter(e.target.value)}>
              <option value="">Tutti i conti</option>
              {ledger.accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>
          <label className="history-filter-select">
            <span>Tipo</span>
            <select value={kindFilter} onChange={e => setKindFilter(e.target.value as Movement['kind'] | '')}>
              <option value="">Tutti i tipi</option>
              <option value="expense">Spesa</option>
              <option value="income">Entrata</option>
              <option value="transfer">Trasferimento</option>
            </select>
          </label>
          <label className="history-filter-date">
            <span>Dal</span>
            <input type="date" value={from} onChange={e => setFrom(e.target.value)} />
          </label>
          <label className="history-filter-date">
            <span>Al</span>
            <input type="date" value={through} onChange={e => setThrough(e.target.value)} />
          </label>
          {hasActiveFilters && (
            <button type="button" className="quiet-button history-filter-reset" onClick={resetFilters}>
              Azzera filtri
            </button>
          )}
        </div>
        {page === 'Spese' && ledger.accounts.length > 0 && <form noValidate onSubmit={event => {
          event.preventDefault()
          const form = event.currentTarget
          const d = new FormData(form)
          const parsedAmount = parseCentsField(field(d, 'amount'))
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
            'Movimento registrato.',
            current => addMovement(current, {
              account,
              date,
              label,
              amount,
              kind,
              targetAccount: target || undefined,
            }),
            () => movementErrors.clearAll(),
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
              <select {...props} name="kind" onChange={() => movementErrors.clearField('target')}>
                <option value="expense">Spesa</option>
                <option value="income">Entrata</option>
                <option value="transfer">Trasferimento</option>
              </select>
            )}
          </FormField>
          <FormField label="Destinazione per trasferimenti" id={movementErrors.fieldId('target')} error={movementErrors.errors.target}>
            {props => (
              <select {...props} name="target" onChange={() => movementErrors.clearField('target')}>
                <option value="">Scegli conto</option>
                {ledger.accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            )}
          </FormField>
          <FormField label="Data" id={movementErrors.fieldId('date')} error={movementErrors.errors.date}>
            {props => (
              <input
                {...props}
                name="date"
                type="date"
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
        {ledger.movements.length === 0 ? (
          <p>Nessun movimento registrato.</p>
        ) : movementsPage.total === 0 ? (
          <div className="movements-empty" role="status">
            <p>Nessun movimento corrisponde ai filtri attivi.</p>
            <button type="button" className="quiet-button" onClick={resetFilters}>Azzera filtri</button>
          </div>
        ) : (
          <>
            <div className="bulk-toolbar">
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
            </div>
            <div className="csv-table-scroll movements-table-scroll">
              <table className="csv-table movements-table">
                <thead>
                  <tr>
                    <th scope="col" className="movement-select-col" aria-label="Selezione" />
                    <th scope="col">Data</th>
                    <th scope="col">Descrizione</th>
                    <th scope="col">Conto</th>
                    <th scope="col">Tipo</th>
                    <th scope="col" className="num">Importo</th>
                    <th scope="col">Azioni</th>
                  </tr>
                </thead>
                <tbody>
                  {movementsPage.items.map(m => {
                    const pair = findTransferPair(ledger.movements, m)
                    const isEditing = editingMovementId === m.id
                    const isSelected = visibleSelectedIds.includes(m.id)
                    const sourceAccount = pair ? (m.cents < 0 ? m.account : pair.account) : m.account
                    const targetAccount = pair ? (m.cents < 0 ? pair.account : m.account) : ''
                    if (isEditing) {
                      return (
                        <tr key={m.id} className="movement-row-editing">
                          <td colSpan={7}>
                            <form className="inline-edit-form" onSubmit={e => submitInline(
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
                              () => setEditingMovementId(null),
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
                            </form>
                          </td>
                        </tr>
                      )
                    }
                    return (
                      <tr key={m.id} className={isSelected ? 'movement-row-selected' : undefined}>
                        <td className="movement-select-col">
                          <input
                            type="checkbox"
                            aria-label={`Seleziona ${m.label}`}
                            checked={isSelected}
                            onChange={() => toggleMovementSelection(m.id)}
                          />
                        </td>
                        <td className="movement-date">{m.date}</td>
                        <td className="movement-label">
                          <span>{m.label}</span>
                          {(pair || m.importBatchId) && (
                            <span className="movement-meta-badges">
                              {pair && <span className="ledger-badge">Trasferimento ↔ {accountName(pair.account)}</span>}
                              {m.importBatchId && <span className="ledger-badge ledger-badge-muted">CSV</span>}
                            </span>
                          )}
                        </td>
                        <td className="movement-account">{accountName(m.account)}</td>
                        <td>
                          <span className={`movement-badge movement-badge-${m.kind}`}>
                            {movementKindLabels[m.kind]}
                          </span>
                        </td>
                        <td className={`num movement-amount${m.kind === 'expense' ? ' negative' : m.kind === 'income' ? ' positive' : ''}`}>
                          {signedMoney(m.cents)}
                        </td>
                        <td className="movement-actions">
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
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            {movementsPage.hasMore && (
              <div className="movements-pagination-actions">
                <button type="button" className="quiet-button" onClick={() => showMoreMovements(movementsPage.total)}>
                  Mostra altri
                </button>
              </div>
            )}
          </>
        )}
      </article>}

      {page === 'Condivisi' && <>
        <article className="panel investment-panel">
          <h2>Spazi condivisi locali</h2>
          <p>Divisione a metà tra due persone. I partecipanti e le spese sono registrati su questo dispositivo.</p>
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
              'Spazio condiviso creato.',
              current => addSpace(current, { name, member }),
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
          const net = spaceNetBalanceCents(space)
          const isEditingSpace = editingSpaceId === space.id
          return <article key={space.id} className="panel investment-panel">
            {isEditingSpace ? <form className="inline-edit-form" onSubmit={e => submitInline(
              e,
              `Spazio "${space.name}" aggiornato.`,
              (d, current) => updateSpace(current, space.id, { name: field(d, 'name'), member: field(d, 'member') }),
              () => setEditingSpaceId(null),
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

            <SpaceExpenseForm space={space} busy={busy} onSave={saveLedger} />

            <ul className="ledger-list">
              {space.expenses.map(item => {
                const key = `${space.id}:${item.id}`
                const isEditingExpense = editingExpenseKey === key
                return <li key={item.id} className="ledger-row">
                  {isEditingExpense ? <form className="inline-edit-form" onSubmit={e => submitInline(
                    e,
                    'Spesa condivisa aggiornata.',
                    (d, current) => updateSharedExpense(current, space.id, item.id, {
                      label: field(d, 'label'),
                      cents: parseCents(field(d, 'amount')),
                      payer: field(d, 'payer') === 'me' ? 'me' : 'other',
                    }),
                    () => setEditingExpenseKey(null),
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
  </div>
}
