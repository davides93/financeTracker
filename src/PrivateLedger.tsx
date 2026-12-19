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
import {
  EMPTY_MOVEMENT_FILTERS,
  applyBulkKindChange,
  buildAccountMovementTotals,
  buildAccountNames,
  buildPrivateLedgerCopilotContext,
  derivePeriodMovements,
  hasActiveMovementFilters,
  pruneSelectedMovementIds,
} from './privateLedgerDerivations'
import type { MovementFilters, MovementKindFilter } from './privateLedgerDerivations'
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
  filters: controlledFilters,
  onFiltersChange,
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
  filters?: MovementFilters
  onFiltersChange?: (next: MovementFilters) => void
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
  const [internalFilters, setInternalFilters] = useState<MovementFilters>(EMPTY_MOVEMENT_FILTERS)
  const filters = controlledFilters ?? internalFilters
  const setFilters = onFiltersChange ?? setInternalFilters

  // Inline editing & confirmation states
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null)
  const [deletingAccountId, setDeletingAccountId] = useState<string | null>(null)
  const [reassignTargetId, setReassignTargetId] = useState<string>('')

  const [editingMovementId, setEditingMovementId] = useState<string | null>(null)
  const [editMovementKind, setEditMovementKind] = useState<Movement['kind']>('expense')
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [bulkAccount, setBulkAccount] = useState('')
  const [bulkDate, setBulkDate] = useState('')
  const [bulkKind, setBulkKind] = useState<'' | 'expense' | 'income'>('')
  const [confirmingBulkDelete, setConfirmingBulkDelete] = useState(false)

  const [editingSpaceId, setEditingSpaceId] = useState<string | null>(null)
  const [editingExpenseKey, setEditingExpenseKey] = useState<string | null>(null)

  const [prevPage, setPrevPage] = useState(page)
  if (prevPage !== page) {
    setPrevPage(page)
    setError('')
    setConfirmingBulkDelete(false)
    setEditingAccountId(null)
    setDeletingAccountId(null)
    setEditingMovementId(null)
    setEditingSpaceId(null)
    setEditingExpenseKey(null)
  }
  function updateFilter<K extends keyof MovementFilters>(key: K, value: MovementFilters[K]) {
    setConfirmingBulkDelete(false)
    setFilters({ ...filters, [key]: value })
  }
  function resetFilters() {
    setConfirmingBulkDelete(false)
    setFilters(EMPTY_MOVEMENT_FILTERS)
  }
  function clearBulkSelection() {
    setSelectedIds(new Set())
    setBulkAccount('')
    setBulkDate('')
    setBulkKind('')
    setConfirmingBulkDelete(false)
  }
  function handleLock() {
    setError('')
    setFilters(EMPTY_MOVEMENT_FILTERS)
    setEditingAccountId(null)
    setDeletingAccountId(null)
    setEditingMovementId(null)
    clearBulkSelection()
    setEditingSpaceId(null)
    setEditingExpenseKey(null)
    onLock()
  }
  const accountErrors = useFieldErrors()
  const movementErrors = useFieldErrors()
  const spaceErrors = useFieldErrors()

  const busy = localBusy || saving
  const ledger = vault.ledger
  const accountNames = useMemo(() => buildAccountNames(ledger.accounts), [ledger.accounts])
  const accountMovementTotals = useMemo(() => buildAccountMovementTotals(ledger.movements), [ledger.movements])
  const { period, periodIncome, periodExpenses, periodNet, sortedPeriod } = useMemo(
    () => derivePeriodMovements(ledger.movements, filters),
    [ledger.movements, filters],
  )
  const effectiveSelectedIds = useMemo(
    () => pruneSelectedMovementIds(selectedIds, period),
    [selectedIds, period],
  )
  if (effectiveSelectedIds.size !== selectedIds.size) {
    setSelectedIds(effectiveSelectedIds)
    if (effectiveSelectedIds.size === 0) setConfirmingBulkDelete(false)
  }
  const filtersActive = hasActiveMovementFilters(filters)
  const selectedCount = effectiveSelectedIds.size
  const accountName = (id: string) => accountNames.get(id) ?? 'Conto'
  const balance = (id: string, opening: number) => opening + (accountMovementTotals.get(id) ?? 0)
  const netWorth = useMemo(() => computeNetWorth(ledger), [ledger])

  const { visibleCount, showMore } = useIncrementalPagination(
    `${page}|${filters.query}|${filters.account}|${filters.kind}|${filters.from}|${filters.through}`,
    DEFAULT_PAGE_SIZE,
  )
  const movementPage = paginateItems(sortedPeriod, visibleCount)

  const visibleSelectedIds = useMemo(() => Array.from(effectiveSelectedIds), [effectiveSelectedIds])
  const visibleSelectedCount = movementPage.items.reduce(
    (count, item) => count + (effectiveSelectedIds.has(item.id) ? 1 : 0),
    0,
  )
  const allVisibleSelected = movementPage.items.length > 0 && visibleSelectedCount === movementPage.items.length
  const someVisibleSelected = visibleSelectedCount > 0 && !allVisibleSelected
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
    setConfirmingBulkDelete(false)
    setSelectedIds(current => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleSelectAll() {
    setConfirmingBulkDelete(false)
    setSelectedIds(current => {
      const next = new Set(current)
      if (allVisibleSelected) {
        for (const item of movementPage.items) next.delete(item.id)
      } else {
        for (const item of movementPage.items) next.add(item.id)
      }
      return next
    })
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
        <div className="period-summary" aria-label="Riepilogo del periodo filtrato">
          <div className="period-stat">
            <span>Entrate</span>
            <strong className={periodIncome > 0 ? 'positive' : undefined}>{formatCents(periodIncome)}</strong>
          </div>
          <div className="period-stat">
            <span>Uscite</span>
            <strong className={periodExpenses > 0 ? 'negative' : undefined}>{formatCents(periodExpenses)}</strong>
          </div>
          <div className="period-stat">
            <span>Flusso netto</span>
            <strong className={periodNet > 0 ? 'positive' : periodNet < 0 ? 'negative' : undefined}>{signedMoney(periodNet)}</strong>
          </div>
          <div className="period-stat">
            <span>Movimenti</span>
            <strong>{period.length} {period.length === 1 ? 'movimento' : 'movimenti'}</strong>
          </div>
        </div>
        <div className="history-filters" role="search" aria-label="Filtra movimenti personali">
          <label className="filter-search">
            Cerca
            <input
              type="search"
              placeholder="Descrizione movimento…"
              value={filters.query}
              onChange={e => updateFilter('query', e.target.value)}
            />
          </label>
          <label>
            Conto
            <select value={filters.account} onChange={e => updateFilter('account', e.target.value)}>
              <option value="">Tutti i conti</option>
              {ledger.accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>
          <label>
            Tipo
            <select value={filters.kind} onChange={e => updateFilter('kind', e.target.value as MovementKindFilter)}>
              <option value="">Tutti i tipi</option>
              <option value="expense">Spesa</option>
              <option value="income">Entrata</option>
              <option value="transfer">Trasferimento</option>
            </select>
          </label>
          <label>
            Dal
            <input type="date" value={filters.from} onChange={e => updateFilter('from', e.target.value)} />
          </label>
          <label>
            Al
            <input type="date" value={filters.through} onChange={e => updateFilter('through', e.target.value)} />
          </label>
          <button type="button" className="quiet-button filter-reset" disabled={!filtersActive} onClick={resetFilters}>
            Azzera filtri
          </button>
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
        {selectedCount > 0 && (
          <div className="bulk-action-bar" role="region" aria-label="Azioni di gruppo sui movimenti selezionati">
            <strong className="bulk-count">
              {selectedCount} {selectedCount === 1 ? 'movimento selezionato' : 'movimenti selezionati'}
            </strong>
            {!confirmingBulkDelete ? (
              <div className="bulk-controls">
                <div className="bulk-control-group">
                  {ledger.accounts.length > 0 && (
                    <select
                      aria-label="Sposta nel conto"
                      value={bulkAccount}
                      disabled={busy}
                      onChange={e => setBulkAccount(e.target.value)}
                    >
                      <option value="">Sposta nel conto…</option>
                      {ledger.accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </select>
                  )}
                  <input
                    aria-label="Aggiorna data selezionati"
                    type="date"
                    value={bulkDate}
                    disabled={busy}
                    onChange={e => setBulkDate(e.target.value)}
                  />
                  <button
                    type="button"
                    className="quiet-button"
                    disabled={busy || (!bulkAccount && !bulkDate)}
                    onClick={() => {
                      const targetAccount = bulkAccount || undefined
                      const targetDate = bulkDate || undefined
                      const count = selectedCount
                      mutate(
                        targetAccount && !targetDate
                          ? `Conto aggiornato per ${count} ${count === 1 ? 'movimento' : 'movimenti'}.`
                          : `Aggiornati ${count} ${count === 1 ? 'movimento' : 'movimenti'}.`,
                        current => bulkUpdateMovements(current, visibleSelectedIds, { account: targetAccount, date: targetDate }),
                        clearBulkSelection,
                      )
                    }}
                  >
                    Applica modifiche
                  </button>
                </div>
                <div className="bulk-control-group">
                  <select
                    aria-label="Cambia tipo"
                    value={bulkKind}
                    disabled={busy}
                    onChange={e => setBulkKind(e.target.value as '' | 'expense' | 'income')}
                  >
                    <option value="">Cambia tipo…</option>
                    <option value="expense">Spesa</option>
                    <option value="income">Entrata</option>
                  </select>
                  <button
                    type="button"
                    className="quiet-button"
                    disabled={busy || !bulkKind}
                    onClick={() => {
                      if (!bulkKind) return
                      const targetKind = bulkKind
                      const count = selectedCount
                      mutate(
                        `Tipo aggiornato a ${targetKind === 'income' ? 'Entrata' : 'Spesa'} per ${count} ${count === 1 ? 'movimento' : 'movimenti'}.`,
                        current => applyBulkKindChange(current, effectiveSelectedIds, targetKind),
                        clearBulkSelection,
                      )
                    }}
                  >
                    Applica tipo
                  </button>
                </div>
                {canLinkSelected && (
                  <button
                    type="button"
                    className="quiet-button"
                    disabled={busy}
                    onClick={() => mutate(
                      'Movimenti collegati come trasferimento.',
                      current => linkMovementsAsTransfer(current, visibleSelectedIds[0], visibleSelectedIds[1]),
                      clearBulkSelection,
                    )}
                  >
                    Collega come trasferimento
                  </button>
                )}
                <button
                  type="button"
                  className="rollback-button"
                  disabled={busy}
                  onClick={() => setConfirmingBulkDelete(true)}
                >
                  Elimina selezionati
                </button>
                <button
                  type="button"
                  className="quiet-button"
                  disabled={busy}
                  onClick={clearBulkSelection}
                >
                  Deseleziona
                </button>
              </div>
            ) : (
              <div className="bulk-confirm-row" role="alert">
                <span>
                  Eliminare definitivamente {selectedCount} {selectedCount === 1 ? 'movimento' : 'movimenti'}?
                </span>
                <button
                  type="button"
                  className="rollback-button"
                  disabled={busy}
                  onClick={() => {
                    const count = selectedCount
                    mutate(
                      count === 1
                        ? 'Eliminato 1 movimento dall’archivio privato.'
                        : `Eliminati ${count} movimenti dall’archivio privato.`,
                      current => bulkDeleteMovements(current, visibleSelectedIds),
                      clearBulkSelection,
                    )
                  }}
                >
                  Conferma eliminazione
                </button>
                <button
                  type="button"
                  className="quiet-button"
                  disabled={busy}
                  onClick={() => setConfirmingBulkDelete(false)}
                >
                  Annulla
                </button>
              </div>
            )}
          </div>
        )}

        {ledger.movements.length === 0
          ? <p>Nessun movimento registrato.</p>
          : sortedPeriod.length === 0 && <p className="empty-filter-state">Nessun movimento corrisponde ai filtri attivi.</p>}

        {movementPage.total > 0 && <>
          <div className="movement-list-header">
            <label className="movement-select-all">
              <input
                type="checkbox"
                checked={allVisibleSelected}
                ref={el => {
                  if (el) el.indeterminate = someVisibleSelected
                }}
                onChange={toggleSelectAll}
              />
              <span>Seleziona tutti i visibili ({movementPage.items.length})</span>
            </label>
          </div>
          <p>Mostrati {movementPage.shown} di {movementPage.total} movimenti</p>
          <ul className="ledger-list">
            {movementPage.items.map(m => {
              const pair = findTransferPair(ledger.movements, m)
              const isEditing = editingMovementId === m.id
              const isSelected = effectiveSelectedIds.has(m.id)
              const sourceAccount = pair ? (m.cents < 0 ? m.account : pair.account) : m.account
              const targetAccount = pair ? (m.cents < 0 ? pair.account : m.account) : ''
              return <li key={m.id} className={isSelected ? 'ledger-row ledger-row-selected' : 'ledger-row'}>
                {isEditing ? <form className="inline-edit-form" onSubmit={e => submitInline(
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
                </form> : <>
                  <div className="ledger-row-main">
                    <input
                      type="checkbox"
                      aria-label={`Seleziona ${m.label} del ${m.date}`}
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
                        () => setSelectedIds(prev => {
                          const next = new Set(prev)
                          next.delete(m.id)
                          if (pair) next.delete(pair.id)
                          return next
                        }),
                      )}
                    >Elimina</button>
                  </div>
                </>}
              </li>
            })}
          </ul>
          {movementPage.hasMore && <button type="button" className="quiet-button" onClick={() => showMore(movementPage.total)}>Mostra altri</button>}
        </>}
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
        from: filters.from,
        through: filters.through,
        filters,
        periodCount: period.length,
        periodIncome,
        periodExpenses,
        periodNet,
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
