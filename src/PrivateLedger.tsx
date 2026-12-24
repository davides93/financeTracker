import { useMemo, useState } from 'react'
import {
  assignMovementCategory,
  buildCategoryMap,
  computeMonthlyCategoryBreakdown,
  getDefaultBudgetMonth,
  UNCATEGORIZED_FILTER,
} from './categoriesBudgets'
import { CategoryBadge, CategoryManagementPanel, MonthlyBudgetPanel } from './CategoriesBudgetsSection'
import { CsvImportWizard } from './CsvImportWizard'
import { FormErrorSummary, FormField } from './FormField'
import { Icon } from './Icon'
import { LocalCopilot } from './LocalCopilot'
import { formatCents, formatIsoDateIt, isValidIsoDate } from './formatters'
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
import type { Account, Category, Ledger, Movement, RecurringFrequency, RecurringSchedule, SharedExpense, Space, WeekendShift, unlockVault } from './ledgerVault'
import { computeNetWorth, spaceNetBalanceCents } from './netWorth'
import type { InvestmentAccountSummary } from './netWorth'
import { DEFAULT_PAGE_SIZE, paginateItems, useIncrementalPagination } from './pagination'
import { buildAccountMovementStats, buildAccountNames, buildPrivateLedgerCopilotContext, derivePeriodMovements } from './privateLedgerDerivations'
import { useAsyncGuard } from './useAsyncGuard'
import {
  addRecurringSchedule,
  createPersonalSchedule,
  createSharedSchedule,
  deleteSchedule,
  deriveDueSchedules,
  getRecurringSchedules,
  postDueSchedule,
  skipDueSchedule,
  todayIsoDate,
  togglePauseSchedule,
  updateSchedule,
} from './recurringSchedules'
import type { UpcomingWindowDays, UpdateScheduleInput } from './recurringSchedules'
import { RecurringFields, RecurringScheduleRow, UpcomingSchedulesPanel } from './RecurringQueue'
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
  today,
  onSave,
}: {
  space: Space
  busy: boolean
  today: string
  onSave: (form: HTMLFormElement, label: string, update: (current: Ledger) => Ledger, onSuccess: () => void) => void
}) {
  const expenseErrors = useFieldErrors()
  const [isRecurring, setIsRecurring] = useState(false)
  const [startDate, setStartDate] = useState(today)
  const [frequency, setFrequency] = useState<RecurringFrequency>('monthly')
  const [dayOfMonth, setDayOfMonth] = useState(() => Number(today.slice(8, 10)) || 1)
  const [weekendShift, setWeekendShift] = useState<WeekendShift>('none')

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
        if (isRecurring && !isValidIsoDate(startDate)) {
          nextErrors.startDate = 'Seleziona una data valida per la prima scadenza.'
        }
        if (Object.keys(nextErrors).length > 0) {
          expenseErrors.setErrors(nextErrors)
          return
        }
        const amount = parsedAmount.ok ? parsedAmount.value : 0
        const payer = field(d, 'payer') === 'me' ? 'me' : 'other'
        expenseErrors.clearErrors()
        if (isRecurring) {
          const schedule = createSharedSchedule({
            spaceId: space.id,
            label,
            cents: amount,
            payer,
            startDate,
            frequency,
            dayOfMonth,
            weekendShift,
          })
          onSave(
            form,
            `Spesa ricorrente «${label}» salvata (prossima scadenza: ${formatIsoDateIt(schedule.nextDueDate)}).`,
            current => addRecurringSchedule(current, schedule),
            () => {
              expenseErrors.clearErrors()
              setIsRecurring(false)
            },
          )
          return
        }
        onSave(
          form,
          'Spesa condivisa aggiunta.',
          current => addSharedExpense(current, space.id, { label, cents: amount, payer }),
          () => expenseErrors.clearErrors(),
        )
      }}
    >
      <FormErrorSummary
        errors={expenseErrors.errors}
        fieldLabels={{ ...expenseFieldLabels, startDate: 'Prima scadenza' }}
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
        <button className="connect" disabled={busy}>
          {isRecurring ? 'Salva spesa ricorrente' : 'Aggiungi spesa'}
        </button>
      </div>
      <RecurringFields
        enabled={isRecurring}
        onToggle={setIsRecurring}
        frequency={frequency}
        onFrequencyChange={setFrequency}
        dayOfMonth={dayOfMonth}
        onDayOfMonthChange={setDayOfMonth}
        weekendShift={weekendShift}
        onWeekendShiftChange={setWeekendShift}
        showStartDate
        startDate={startDate}
        onStartDateChange={next => {
          setStartDate(next)
          if (isValidIsoDate(next)) setDayOfMonth(Number(next.slice(8, 10)) || 1)
          expenseErrors.clearField('startDate')
        }}
        idPrefix={`space-${space.id}`}
      />
    </form>
  )
}

type InlineCommitHandler = (
  label: string,
  update: (current: Ledger) => Ledger,
  onSuccess: () => void,
  onError: (message: string) => void,
) => void

function AccountInlineEditForm({
  account,
  providerOptions,
  busy,
  onSubmit,
  onCancel,
}: {
  account: Account
  providerOptions: string[]
  busy: boolean
  onSubmit: InlineCommitHandler
  onCancel: () => void
}) {
  const fieldErrors = useFieldErrors()
  const [operationalError, setOperationalError] = useState('')

  return (
    <form
      noValidate
      className="inline-edit-form"
      onSubmit={event => {
        event.preventDefault()
        const d = new FormData(event.currentTarget)
        const name = field(d, 'name')
        const parsedOpening = parseCentsField(field(d, 'opening'))
        const nextErrors: FieldErrors = {}
        if (!name) nextErrors.name = 'Inserisci un nome per il conto.'
        if (!parsedOpening.ok) nextErrors.opening = parsedOpening.error
        if (Object.keys(nextErrors).length > 0) {
          setOperationalError('')
          fieldErrors.setErrors(nextErrors)
          return
        }
        const opening = parsedOpening.ok ? parsedOpening.value : 0
        fieldErrors.clearErrors()
        setOperationalError('')
        onSubmit(
          `Conto "${account.name}" aggiornato.`,
          current => updateAccount(current, account.id, {
            name,
            provider: field(d, 'provider'),
            opening,
          }),
          onCancel,
          setOperationalError,
        )
      }}
    >
      <FormErrorSummary
        errors={fieldErrors.errors}
        fieldLabels={accountFieldLabels}
        fieldId={fieldErrors.fieldId}
        submitCount={fieldErrors.submitCount}
      />
      {operationalError && (
        <div className="operational-alert" role="alert">
          {operationalError}
        </div>
      )}
      <FormField label="Istituto" id={fieldErrors.fieldId('provider')}>
        {props => (
          <select
            {...props}
            name="provider"
            defaultValue={account.provider}
            onChange={() => setOperationalError('')}
          >
            {providerOptions.map(p => <option key={p} value={p}>{p}</option>)}
          </select>
        )}
      </FormField>
      <FormField label="Nome" id={fieldErrors.fieldId('name')} error={fieldErrors.errors.name}>
        {props => (
          <input
            {...props}
            name="name"
            defaultValue={account.name}
            required
            maxLength={80}
            onChange={() => {
              fieldErrors.clearField('name')
              setOperationalError('')
            }}
          />
        )}
      </FormField>
      <FormField label="Saldo iniziale in EUR" id={fieldErrors.fieldId('opening')} error={fieldErrors.errors.opening}>
        {props => (
          <input
            {...props}
            name="opening"
            defaultValue={formatCentsInput(account.opening)}
            required
            inputMode="decimal"
            onChange={() => {
              fieldErrors.clearField('opening')
              setOperationalError('')
            }}
          />
        )}
      </FormField>
      <div className="form-submit-slot">
        <div className="inline-actions">
          <button className="connect" disabled={busy}>Salva</button>
          <button type="button" className="quiet-button" disabled={busy} onClick={onCancel}>Annulla</button>
        </div>
      </div>
    </form>
  )
}

function MovementInlineEditForm({
  movement,
  pair,
  accounts,
  categories,
  validCategoryIds,
  accountName,
  busy,
  onSubmit,
  onCancel,
}: {
  movement: Movement
  pair?: Movement
  accounts: Account[]
  categories: Category[]
  validCategoryIds: Set<string>
  accountName: (id: string) => string
  busy: boolean
  onSubmit: InlineCommitHandler
  onCancel: () => void
}) {
  const fieldErrors = useFieldErrors()
  const [operationalError, setOperationalError] = useState('')
  const isLinkedTransfer = Boolean(pair && movement.transferGroup)
  const isLegacyUnlinkedTransfer = !isLinkedTransfer && movement.kind === 'transfer'
  const initialSourceAccount = pair ? (movement.cents < 0 ? movement.account : pair.account) : movement.account
  const initialTargetAccount = pair ? (movement.cents < 0 ? pair.account : movement.account) : ''
  const [kind, setKind] = useState<Movement['kind']>(movement.kind)
  const [account, setAccount] = useState(initialSourceAccount)
  const [target, setTarget] = useState(initialTargetAccount)

  return (
    <form
      noValidate
      className="inline-edit-form"
      onSubmit={event => {
        event.preventDefault()
        const d = new FormData(event.currentTarget)
        const date = field(d, 'date')
        const label = field(d, 'label')
        const parsedAmount = parseCentsField(field(d, 'amount'))
        const nextErrors: FieldErrors = {}
        if (kind === 'transfer') {
          if (!isLegacyUnlinkedTransfer && (!target || target === account)) {
            nextErrors.target = 'Scegli un conto di destinazione diverso.'
          } else if (isLegacyUnlinkedTransfer && target && target === account) {
            nextErrors.target = 'Scegli un conto di destinazione diverso.'
          }
        }
        if (!date || !isValidIsoDate(date)) nextErrors.date = 'Seleziona una data.'
        if (!label) nextErrors.label = 'Inserisci una descrizione per il movimento.'
        if (!parsedAmount.ok) nextErrors.amount = parsedAmount.error
        else if (parsedAmount.value <= 0) nextErrors.amount = 'Inserisci un importo maggiore di zero.'
        if (Object.keys(nextErrors).length > 0) {
          setOperationalError('')
          fieldErrors.setErrors(nextErrors)
          return
        }
        const amount = parsedAmount.ok ? parsedAmount.value : 0
        const rawCat = field(d, 'categoryId')
        const nextCategoryId = kind !== 'transfer' && rawCat && validCategoryIds.has(rawCat) ? rawCat : undefined
        fieldErrors.clearErrors()
        setOperationalError('')
        const noticeLabel = isLinkedTransfer && kind !== 'transfer'
          ? 'Trasferimento scollegato e movimento aggiornato.'
          : isLinkedTransfer || (kind === 'transfer' && target)
            ? 'Trasferimento collegato aggiornato.'
            : 'Movimento aggiornato.'
        onSubmit(
          noticeLabel,
          current => updateMovement(current, movement.id, {
            account,
            date,
            label,
            amount,
            kind,
            targetAccount: kind === 'transfer' ? (target || undefined) : undefined,
            categoryId: nextCategoryId,
          }),
          onCancel,
          setOperationalError,
        )
      }}
    >
      <FormErrorSummary
        errors={fieldErrors.errors}
        fieldLabels={movementFieldLabels}
        fieldId={fieldErrors.fieldId}
        submitCount={fieldErrors.submitCount}
      />
      {operationalError && (
        <div className="operational-alert" role="alert">
          {operationalError}
        </div>
      )}
      <FormField label="Data" id={fieldErrors.fieldId('date')} error={fieldErrors.errors.date}>
        {props => (
          <input
            {...props}
            name="date"
            type="date"
            defaultValue={movement.date}
            required
            onChange={() => {
              fieldErrors.clearField('date')
              setOperationalError('')
            }}
          />
        )}
      </FormField>
      <FormField label="Descrizione" id={fieldErrors.fieldId('label')} error={fieldErrors.errors.label}>
        {props => (
          <input
            {...props}
            name="label"
            defaultValue={movement.label}
            required
            maxLength={120}
            onChange={() => {
              fieldErrors.clearField('label')
              setOperationalError('')
            }}
          />
        )}
      </FormField>
      <FormField label={isLinkedTransfer && kind === 'transfer' ? 'Conto origine' : 'Conto'} id={fieldErrors.fieldId('account')}>
        {props => (
          <select
            {...props}
            name="account"
            value={account}
            onChange={e => {
              setAccount(e.target.value)
              fieldErrors.clearField('target')
              setOperationalError('')
            }}
          >
            {accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        )}
      </FormField>
      <FormField label="Tipo" id={fieldErrors.fieldId('kind')}>
        {props => (
          <select
            {...props}
            name="kind"
            value={kind}
            onChange={e => {
              const nextKind = e.target.value as Movement['kind']
              setKind(nextKind)
              if (isLinkedTransfer) {
                if (nextKind !== 'transfer') {
                  setAccount(movement.account)
                } else {
                  setAccount(initialSourceAccount)
                  setTarget(initialTargetAccount)
                }
              }
              fieldErrors.clearField('target')
              setOperationalError('')
            }}
          >
            <option value="expense">Spesa</option>
            <option value="income">Entrata</option>
            <option value="transfer">Trasferimento</option>
          </select>
        )}
      </FormField>
      {kind === 'transfer' && (
        <FormField
          label={isLinkedTransfer ? 'Conto destinazione' : 'Destinazione'}
          id={fieldErrors.fieldId('target')}
          error={fieldErrors.errors.target}
        >
          {props => (
            <select
              {...props}
              name="target"
              value={target}
              onChange={e => {
                setTarget(e.target.value)
                fieldErrors.clearField('target')
                setOperationalError('')
              }}
            >
              <option value="">Scegli conto</option>
              {accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          )}
        </FormField>
      )}
      {kind !== 'transfer' && categories.length > 0 && (
        <FormField label="Categoria" id={fieldErrors.fieldId('categoryId')}>
          {props => (
            <select
              {...props}
              name="categoryId"
              defaultValue={movement.categoryId && validCategoryIds.has(movement.categoryId) ? movement.categoryId : ''}
              onChange={() => setOperationalError('')}
            >
              <option value="">Senza categoria</option>
              {categories.map(option => (
                <option key={option.id} value={option.id}>{option.name}</option>
              ))}
            </select>
          )}
        </FormField>
      )}
      <FormField label="Importo in EUR" id={fieldErrors.fieldId('amount')} error={fieldErrors.errors.amount}>
        {props => (
          <input
            {...props}
            name="amount"
            defaultValue={formatCentsInput(Math.abs(movement.cents))}
            required
            inputMode="decimal"
            onChange={() => {
              fieldErrors.clearField('amount')
              setOperationalError('')
            }}
          />
        )}
      </FormField>
      <div className="form-submit-slot">
        <div className="inline-actions">
          <button className="connect" disabled={busy}>Salva</button>
          <button type="button" className="quiet-button" disabled={busy} onClick={onCancel}>Annulla</button>
        </div>
      </div>
      {isLinkedTransfer && kind !== 'transfer' && pair && (
        <p className="inline-edit-note">
          Cambiando tipo da Trasferimento, il movimento collegato su {accountName(pair.account)} verrà scollegato al salvataggio.
        </p>
      )}
    </form>
  )
}

function SpaceInlineEditForm({
  space,
  busy,
  onSubmit,
  onCancel,
}: {
  space: Space
  busy: boolean
  onSubmit: InlineCommitHandler
  onCancel: () => void
}) {
  const fieldErrors = useFieldErrors()
  const [operationalError, setOperationalError] = useState('')

  return (
    <form
      noValidate
      className="inline-edit-form"
      onSubmit={event => {
        event.preventDefault()
        const d = new FormData(event.currentTarget)
        const name = field(d, 'name')
        const member = field(d, 'member')
        const nextErrors: FieldErrors = {}
        if (!name) nextErrors.name = 'Inserisci il nome dello spazio.'
        if (!member) nextErrors.member = 'Inserisci il nome del partecipante.'
        if (Object.keys(nextErrors).length > 0) {
          setOperationalError('')
          fieldErrors.setErrors(nextErrors)
          return
        }
        fieldErrors.clearErrors()
        setOperationalError('')
        onSubmit(
          `Spazio "${space.name}" aggiornato.`,
          current => updateSpace(current, space.id, { name, member }),
          onCancel,
          setOperationalError,
        )
      }}
    >
      <FormErrorSummary
        errors={fieldErrors.errors}
        fieldLabels={spaceFieldLabels}
        fieldId={fieldErrors.fieldId}
        submitCount={fieldErrors.submitCount}
      />
      {operationalError && (
        <div className="operational-alert" role="alert">
          {operationalError}
        </div>
      )}
      <FormField label="Spazio" id={fieldErrors.fieldId('name')} error={fieldErrors.errors.name}>
        {props => (
          <input
            {...props}
            name="name"
            defaultValue={space.name}
            maxLength={80}
            required
            onChange={() => {
              fieldErrors.clearField('name')
              setOperationalError('')
            }}
          />
        )}
      </FormField>
      <FormField label="Partecipante" id={fieldErrors.fieldId('member')} error={fieldErrors.errors.member}>
        {props => (
          <input
            {...props}
            name="member"
            defaultValue={space.member}
            maxLength={80}
            required
            onChange={() => {
              fieldErrors.clearField('member')
              setOperationalError('')
            }}
          />
        )}
      </FormField>
      <div className="form-submit-slot">
        <div className="inline-actions">
          <button className="connect" disabled={busy}>Salva</button>
          <button type="button" className="quiet-button" disabled={busy} onClick={onCancel}>Annulla</button>
        </div>
      </div>
    </form>
  )
}

function SharedExpenseInlineEditForm({
  space,
  item,
  busy,
  onSubmit,
  onCancel,
}: {
  space: Space
  item: SharedExpense
  busy: boolean
  onSubmit: InlineCommitHandler
  onCancel: () => void
}) {
  const fieldErrors = useFieldErrors()
  const [operationalError, setOperationalError] = useState('')

  return (
    <form
      noValidate
      className="inline-edit-form"
      onSubmit={event => {
        event.preventDefault()
        const d = new FormData(event.currentTarget)
        const label = field(d, 'label')
        const parsedAmount = parseCentsField(field(d, 'amount'))
        const nextErrors: FieldErrors = {}
        if (!label) nextErrors.label = 'Inserisci una descrizione per la spesa.'
        if (!parsedAmount.ok) nextErrors.amount = parsedAmount.error
        else if (parsedAmount.value <= 0) nextErrors.amount = 'Inserisci un importo maggiore di zero.'
        if (Object.keys(nextErrors).length > 0) {
          setOperationalError('')
          fieldErrors.setErrors(nextErrors)
          return
        }
        const amount = parsedAmount.ok ? parsedAmount.value : 0
        const payer = field(d, 'payer') === 'me' ? 'me' : 'other'
        fieldErrors.clearErrors()
        setOperationalError('')
        onSubmit(
          'Spesa condivisa aggiornata.',
          current => updateSharedExpense(current, space.id, item.id, {
            label,
            cents: amount,
            payer,
          }),
          onCancel,
          setOperationalError,
        )
      }}
    >
      <FormErrorSummary
        errors={fieldErrors.errors}
        fieldLabels={expenseFieldLabels}
        fieldId={fieldErrors.fieldId}
        submitCount={fieldErrors.submitCount}
      />
      {operationalError && (
        <div className="operational-alert" role="alert">
          {operationalError}
        </div>
      )}
      <FormField label="Spesa" id={fieldErrors.fieldId('label')} error={fieldErrors.errors.label}>
        {props => (
          <input
            {...props}
            name="label"
            defaultValue={item.label}
            maxLength={120}
            required
            onChange={() => {
              fieldErrors.clearField('label')
              setOperationalError('')
            }}
          />
        )}
      </FormField>
      <FormField label="Importo in EUR" id={fieldErrors.fieldId('amount')} error={fieldErrors.errors.amount}>
        {props => (
          <input
            {...props}
            name="amount"
            defaultValue={formatCentsInput(item.cents)}
            required
            inputMode="decimal"
            onChange={() => {
              fieldErrors.clearField('amount')
              setOperationalError('')
            }}
          />
        )}
      </FormField>
      <FormField label="Pagato da" id={fieldErrors.fieldId('payer')}>
        {props => (
          <select
            {...props}
            name="payer"
            defaultValue={item.payer}
            onChange={() => setOperationalError('')}
          >
            <option value="me">Io</option>
            <option value="other">{space.member}</option>
          </select>
        )}
      </FormField>
      <div className="form-submit-slot">
        <div className="inline-actions">
          <button className="connect" disabled={busy}>Salva</button>
          <button type="button" className="quiet-button" disabled={busy} onClick={onCancel}>Annulla</button>
        </div>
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
  const { busy: localBusy, error, clearError, run: guardRun } = useAsyncGuard('Operazione non riuscita')
  const [from, setFrom] = useState('')
  const [through, setThrough] = useState('')
  const today = todayIsoDate()
  const [windowDays, setWindowDays] = useState<UpcomingWindowDays>(14)
  const [movementRecurring, setMovementRecurring] = useState(false)
  const [recFrequency, setRecFrequency] = useState<RecurringFrequency>('monthly')
  const [recDayOfMonth, setRecDayOfMonth] = useState(() => Number(today.slice(8, 10)) || 1)
  const [recWeekendShift, setRecWeekendShift] = useState<WeekendShift>('none')

  const [searchQuery, setSearchQuery] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('')
  const [selectedBudgetMonth, setSelectedBudgetMonth] = useState('')
  const [accountFilter, setAccountFilter] = useState('')
  const [kindFilter, setKindFilter] = useState<Movement['kind'] | ''>('')
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null)
  const [deletingAccountId, setDeletingAccountId] = useState<string | null>(null)
  const [reassignTargetId, setReassignTargetId] = useState<string>('')

  const [editingMovementId, setEditingMovementId] = useState<string | null>(null)
  const [selectedMovementIds, setSelectedMovementIds] = useState<string[]>([])
  const [bulkAccount, setBulkAccount] = useState('')
  const [bulkDate, setBulkDate] = useState('')

  const [editingSpaceId, setEditingSpaceId] = useState<string | null>(null)
  const [editingExpenseKey, setEditingExpenseKey] = useState<string | null>(null)
  const accountErrors = useFieldErrors()
  const movementErrors = useFieldErrors()
  const spaceErrors = useFieldErrors()

  const [prevPage, setPrevPage] = useState(page)
  if (prevPage !== page) {
    setPrevPage(page)
    clearError()
    setEditingAccountId(null)
    setDeletingAccountId(null)
    setEditingMovementId(null)
    setEditingSpaceId(null)
    setEditingExpenseKey(null)
    accountErrors.clearErrors()
    movementErrors.clearErrors()
    spaceErrors.clearErrors()
  }
  function resetFilters() {
    setSearchQuery('')
    setAccountFilter('')
    setKindFilter('')
    setFrom('')
    setThrough('')
    setCategoryFilter('')
  }
  const hasActiveFilters = Boolean(searchQuery || accountFilter || kindFilter || categoryFilter || from || through)

  function handleLock() {
    clearError()
    resetFilters()
    accountErrors.clearErrors()
    movementErrors.clearErrors()
    spaceErrors.clearErrors()
    setEditingAccountId(null)
    setDeletingAccountId(null)
    setEditingMovementId(null)
    setSelectedMovementIds([])
    setBulkAccount('')
    setBulkDate('')
    setEditingSpaceId(null)
    setEditingExpenseKey(null)
    setSelectedBudgetMonth('')
    onLock()
  }

  const busy = localBusy || saving
  const ledger = vault.ledger
  const accountNames = useMemo(() => buildAccountNames(ledger.accounts), [ledger.accounts])
  const { totals: accountMovementTotals, counts: accountMovementCounts } = useMemo(
    () => buildAccountMovementStats(ledger.movements),
    [ledger.movements],
  )
  const categories = useMemo(() => ledger.categories ?? [], [ledger.categories])
  const categoryMap = useMemo(() => buildCategoryMap(categories), [categories])
  const validCategoryIds = useMemo(() => new Set(categoryMap.keys()), [categoryMap])
  const effectiveCategoryFilter =
    page === 'Spese' && categoryFilter && (categoryFilter === UNCATEGORIZED_FILTER || validCategoryIds.has(categoryFilter))
      ? categoryFilter
      : ''
  const activeBudgetMonth = useMemo(
    () => selectedBudgetMonth || getDefaultBudgetMonth(ledger.movements, from, through),
    [selectedBudgetMonth, ledger.movements, from, through],
  )
  const monthlyBreakdown = useMemo(
    () => computeMonthlyCategoryBreakdown(ledger, activeBudgetMonth),
    [ledger, activeBudgetMonth],
  )
  const spaceById = useMemo(() => new Map(ledger.spaces.map(s => [s.id, s])), [ledger.spaces])
  const allSchedules = useMemo(() => getRecurringSchedules(ledger), [ledger])
  const dueSchedules = useMemo(
    () => deriveDueSchedules(allSchedules, today, windowDays),
    [allSchedules, today, windowDays],
  )
  const sharedDueSchedules = useMemo(
    () => deriveDueSchedules(allSchedules, today, windowDays, { scope: 'shared' }),
    [allSchedules, today, windowDays],
  )
  const { period, periodExpenses, sortedPeriod } = useMemo(
    () => derivePeriodMovements(ledger.movements, from, through, {
      query: searchQuery,
      accountId: accountFilter,
      kind: kindFilter,
      accountNames,
      categoryId: effectiveCategoryFilter,
      validCategoryIds,
    }),
    [ledger.movements, from, through, searchQuery, accountFilter, kindFilter, accountNames, effectiveCategoryFilter, validCategoryIds],
  )
  const accountName = (id: string) => accountNames.get(id) ?? 'Conto'
  const balance = (id: string, opening: number) => opening + (accountMovementTotals.get(id) ?? 0)
  const netWorth = useMemo(() => computeNetWorth(ledger, accountMovementTotals), [ledger, accountMovementTotals])

  const { visibleCount, showMore } = useIncrementalPagination(`${page}|${from}|${through}|${searchQuery}|${accountFilter}|${kindFilter}|${effectiveCategoryFilter}`, DEFAULT_PAGE_SIZE)
  const movementPage = paginateItems(sortedPeriod, visibleCount)

  const visibleSelectedIds = selectedMovementIds.filter(id => period.some(m => m.id === id))
  const allVisibleSelected = sortedPeriod.length > 0 && visibleSelectedIds.length === sortedPeriod.length
  const canLinkSelected = canLinkAsTransfer(ledger.movements, visibleSelectedIds)

  async function run(action: () => Promise<void>) {
    if (saving) return
    await guardRun(action)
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
  function handlePostSchedule(schedule: RecurringSchedule, amountCents: number, updateDefault: boolean) {
    void run(async () => {
      const result = postDueSchedule(vault.ledger, schedule.id, {
        amountCents,
        updateDefaultAmount: updateDefault,
      })
      if (!result.posted) {
        throw new Error(result.reason === 'already-posted'
          ? `La scadenza «${schedule.label}» risulta già registrata per questo ciclo.`
          : 'Impossibile registrare la scadenza selezionata.')
      }
      await onCommit(
        result.ledger,
        `Scadenza «${schedule.label}» registrata (${money(amountCents)}). Prossima scadenza: ${formatIsoDateIt(result.nextDueDate)}.`,
      )
    })
  }
  function handleSkipSchedule(schedule: RecurringSchedule) {
    void run(async () => {
      const next = skipDueSchedule(vault.ledger, schedule.id)
      const updated = getRecurringSchedules(next).find(s => s.id === schedule.id)
      await onCommit(
        next,
        updated
          ? `Scadenza «${schedule.label}» saltata. Prossima scadenza: ${formatIsoDateIt(updated.nextDueDate)}.`
          : `Scadenza «${schedule.label}» saltata.`,
      )
    })
  }
  function handleTogglePauseSchedule(schedule: RecurringSchedule) {
    void run(async () => {
      const next = togglePauseSchedule(vault.ledger, schedule.id)
      await onCommit(
        next,
        schedule.paused
          ? `Ricorrenza «${schedule.label}» riattivata.`
          : `Ricorrenza «${schedule.label}» messa in pausa.`,
      )
    })
  }
  function handleDeleteSchedule(schedule: RecurringSchedule) {
    void run(async () => {
      const next = deleteSchedule(vault.ledger, schedule.id)
      await onCommit(next, `Ricorrenza «${schedule.label}» eliminata.`)
    })
  }
  function handleUpdateSchedule(
    schedule: RecurringSchedule,
    updates: UpdateScheduleInput,
    onSuccess: () => void,
  ) {
    void run(async () => {
      const result = updateSchedule(vault.ledger, schedule.id, updates)
      if (!result.ok) {
        throw new Error(result.error)
      }
      await onCommit(
        result.ledger,
        `Ricorrenza «${result.schedule.label}» salvata (prossima scadenza: ${formatIsoDateIt(result.schedule.nextDueDate)}).`,
      )
      onSuccess()
    })
  }

  function commitInline(
    label: string,
    update: (current: Ledger) => Ledger,
    onSuccess: () => void,
    onError: (message: string) => void,
  ) {
    if (saving) return
    void guardRun(async () => {
      try {
        const next = update(vault.ledger)
        await onCommit(next, label)
        onSuccess()
      } catch (err) {
        onError(err instanceof Error ? err.message : 'Operazione non riuscita')
      }
    })
  }

  function mutate(label: string, update: (current: Ledger) => Ledger, onSuccess?: () => void) {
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

  function updateLedgerDirect(update: (current: Ledger) => Ledger, noticeMessage: string) {
    return run(async () => {
      const next = update(vault.ledger)
      if (next !== vault.ledger) await onCommit(next, noticeMessage)
    })
  }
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
        <button type="button" className="quiet-button" disabled={busy} onClick={handleLock}>Blocca archivio</button>
      </div>}
    </header>

    {displayError && <div className="status-banner status-error" role="alert">
      <span>{displayError}</span>
      <button type="button" className="quiet-button" onClick={() => { clearError(); onDismissStatus() }}>Chiudi</button>
    </div>}

    {statusNotice && <div className="status-banner status-notice" role="status">
      <span>{statusNotice}</span>
      <div className="status-banner-actions">
        {canUndo && <button type="button" className="quiet-button" disabled={busy} onClick={() => void onUndo()}>Annulla</button>}
        {canRedo && <button type="button" className="quiet-button" disabled={busy} onClick={() => void onRedo()}>Ripristina</button>}
        <button type="button" className="quiet-button" onClick={onDismissStatus}>Chiudi</button>
      </div>
    </div>}

    <>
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
      {page === 'Panoramica' && <UpcomingSchedulesPanel
        dueItems={dueSchedules}
        allSchedules={allSchedules}
        windowDays={windowDays}
        onWindowDaysChange={setWindowDays}
        today={today}
        accountName={accountName}
        categoryMap={categoryMap}
        spaceById={spaceById}
        money={money}
        signedMoney={signedMoney}
        busy={busy}
        compact
        onNavigateSpese={onNavigate ? () => onNavigate('Spese') : undefined}
        onPost={handlePostSchedule}
        onSkip={handleSkipSchedule}
        onTogglePause={handleTogglePauseSchedule}
        onDelete={handleDeleteSchedule}
      />}
      {(page === 'Conti' || page === 'Panoramica') && <div className="investment-accounts">
        {ledger.accounts.map(a => {
          const movementCount = accountMovementCounts.get(a.id) ?? 0
          const otherAccounts = ledger.accounts.filter(other => other.id !== a.id)
          const isEditing = editingAccountId === a.id
          const isDeleting = deletingAccountId === a.id
          const providerOptions = PROVIDERS.includes(a.provider) ? PROVIDERS : [a.provider, ...PROVIDERS]
          return <article className="panel investment-panel account-card" key={a.id}>
            {isEditing ? (
              <AccountInlineEditForm
                account={a}
                providerOptions={providerOptions}
                busy={busy}
                onSubmit={commitInline}
                onCancel={() => setEditingAccountId(null)}
              />
            ) : <>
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
            clearError()
            accountErrors.setErrors(nextErrors)
            return
          }
          const opening = parsedOpening.ok ? parsedOpening.value : 0
          accountErrors.clearErrors()
          saveLedger(
            form,
            'Conto aggiunto.',
            current => addAccount(current, { name, provider: field(d, 'provider'), opening }),
            () => accountErrors.clearErrors(),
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
        categories={categories}
        payeeRules={ledger.payeeRules}
        busy={busy}
        onConfirmImport={params => run(async () => {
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
      {page === 'Spese' && <UpcomingSchedulesPanel
        dueItems={dueSchedules}
        allSchedules={allSchedules}
        windowDays={windowDays}
        onWindowDaysChange={setWindowDays}
        today={today}
        accountName={accountName}
        accounts={ledger.accounts}
        categories={categories}
        categoryMap={categoryMap}
        spaceById={spaceById}
        money={money}
        signedMoney={signedMoney}
        busy={busy}
        onPost={handlePostSchedule}
        onSkip={handleSkipSchedule}
        onTogglePause={handleTogglePauseSchedule}
        onDelete={handleDeleteSchedule}
        onUpdate={handleUpdateSchedule}
      />}
      {(page === 'Spese' || page === 'Panoramica') && monthlyBreakdown && (
        <MonthlyBudgetPanel
          breakdown={monthlyBreakdown}
          selectedMonth={activeBudgetMonth}
          onChangeMonth={setSelectedBudgetMonth}
          onNavigateToSpese={page === 'Panoramica' && onNavigate ? () => onNavigate('Spese') : undefined}
        />
      )}
      {page === 'Spese' && (
        <CategoryManagementPanel
          ledger={ledger}
          activeMonth={activeBudgetMonth}
          busy={busy}
          onUpdateLedger={updateLedgerDirect}
        />
      )}
      {(page === 'Spese' || page === 'Panoramica') && <article className="panel investment-panel"><h2>Movimenti personali</h2>
        <p className="movements-summary">
          Uscite nel periodo {formatCents(periodExpenses)} · {movementPage.hasMore
            ? `Mostrati ${movementPage.shown} di ${movementPage.total} movimenti`
            : `${movementPage.total} movimenti`}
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
          {page === 'Spese' && categories.length > 0 && (
            <label className="history-filter-select">
              <span>Categoria</span>
              <select
                aria-label="Filtra movimenti per categoria"
                value={effectiveCategoryFilter}
                onChange={e => setCategoryFilter(e.target.value)}
              >
                <option value="">Tutte le categorie</option>
                <option value={UNCATEGORIZED_FILTER}>Senza categoria</option>
                {categories.map(cat => (
                  <option key={cat.id} value={cat.id}>{cat.name}</option>
                ))}
              </select>
            </label>
          )}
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
          const rawCategoryId = field(d, 'categoryId')
          const categoryId = kind !== 'transfer' && rawCategoryId && validCategoryIds.has(rawCategoryId) ? rawCategoryId : undefined
          const nextErrors: FieldErrors = {}
          if (kind === 'transfer' && (!target || target === account)) {
            nextErrors.target = 'Scegli un conto di destinazione diverso.'
          }
          if (!date) nextErrors.date = 'Seleziona una data.'
          if (!label) nextErrors.label = 'Inserisci una descrizione per il movimento.'
          if (!parsedAmount.ok) nextErrors.amount = parsedAmount.error
          else if (parsedAmount.value <= 0) nextErrors.amount = 'Inserisci un importo maggiore di zero.'
          if (Object.keys(nextErrors).length > 0) {
            clearError()
            movementErrors.setErrors(nextErrors)
            return
          }
          const amount = parsedAmount.ok ? parsedAmount.value : 0
          movementErrors.clearErrors()
          if (movementRecurring) {
            const schedule = createPersonalSchedule({
              label,
              cents: amount,
              kind,
              account,
              targetAccount: kind === 'transfer' ? target : undefined,
              categoryId: kind !== 'transfer' ? categoryId : undefined,
              startDate: date,
              frequency: recFrequency,
              dayOfMonth: recDayOfMonth,
              weekendShift: recWeekendShift,
            })
            saveLedger(
              form,
              `Ricorrenza «${label}» salvata (prossima scadenza: ${formatIsoDateIt(schedule.nextDueDate)}).`,
              current => addRecurringSchedule(current, schedule),
              () => {
                movementErrors.clearErrors()
                setMovementRecurring(false)
              },
            )
            return
          }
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
              categoryId: categoryId || undefined,
            }),
            () => movementErrors.clearErrors(),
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
          <FormField label="Categoria (facoltativa)" id={movementErrors.fieldId('categoryId')}>
            {props => (
              <select {...props} name="categoryId" defaultValue="">
                <option value="">Senza categoria</option>
                {categories.map(cat => (
                  <option key={cat.id} value={cat.id}>{cat.name}</option>
                ))}
              </select>
            )}
          </FormField>
          <FormField label="Data" id={movementErrors.fieldId('date')} error={movementErrors.errors.date}>
            {props => (
              <input
                {...props}
                name="date"
                type="date"
                defaultValue={today}
                required
                onChange={e => {
                  movementErrors.clearField('date')
                  if (isValidIsoDate(e.target.value)) {
                    setRecDayOfMonth(Number(e.target.value.slice(8, 10)) || 1)
                  }
                }}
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
            <button className="connect" disabled={busy}>
              {movementRecurring ? 'Salva ricorrenza' : 'Registra movimento'}
            </button>
          </div>
          <RecurringFields
            enabled={movementRecurring}
            onToggle={setMovementRecurring}
            frequency={recFrequency}
            onFrequencyChange={setRecFrequency}
            dayOfMonth={recDayOfMonth}
            onDayOfMonthChange={setRecDayOfMonth}
            weekendShift={recWeekendShift}
            onWeekendShiftChange={setRecWeekendShift}
            idPrefix="movement"
          />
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

        {movementPage.total > 0 && <>
          <p>Mostrati {movementPage.shown} di {movementPage.total} movimenti</p>
          <ul className="ledger-list">
            {movementPage.items.map(m => {
              const pair = findTransferPair(ledger.movements, m)
              const cat = m.categoryId ? categoryMap.get(m.categoryId) : undefined
              const isEditing = editingMovementId === m.id
              const isSelected = visibleSelectedIds.includes(m.id)
              return <li key={m.id} className={isSelected ? 'ledger-row ledger-row-selected' : 'ledger-row'}>
                {isEditing ? (
                  <MovementInlineEditForm
                    movement={m}
                    pair={pair}
                    accounts={ledger.accounts}
                    categories={categories}
                    validCategoryIds={validCategoryIds}
                    accountName={accountName}
                    busy={busy}
                    onSubmit={commitInline}
                    onCancel={() => setEditingMovementId(null)}
                  />
                ) : <>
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
                      {!pair && m.kind === 'transfer' && <span className="category-pill transfer-tag">Trasferimento</span>}
                      {m.importBatchId && <span className="ledger-badge ledger-badge-muted">CSV</span>}
                      {m.kind !== 'transfer' && (page === 'Spese' && categories.length > 0 ? (
                        <select
                          className="movement-category-select"
                          aria-label={`Categoria per ${m.label} del ${m.date}`}
                          disabled={busy}
                          value={cat ? cat.id : ''}
                          onChange={e => {
                            const nextCategoryId = e.target.value || undefined
                            void updateLedgerDirect(
                              current => assignMovementCategory(current, m.id, nextCategoryId),
                              'Categoria del movimento aggiornata.',
                            )
                          }}
                        >
                          <option value="">Senza categoria</option>
                          {categories.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
                        </select>
                      ) : cat ? <CategoryBadge category={cat} /> : null)}
                    </span>
                  </div>
                  <div className="inline-actions">
                    <button
                      type="button"
                      className="quiet-button"
                      disabled={busy}
                      onClick={() => setEditingMovementId(m.id)}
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
              clearError()
              spaceErrors.setErrors(nextErrors)
              return
            }
            spaceErrors.clearErrors()
            saveLedger(
              form,
              'Spazio condiviso creato.',
              current => addSpace(current, { name, member }),
              () => spaceErrors.clearErrors(),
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
          const spaceSchedules = allSchedules.filter(s => s.scope === 'shared' && s.spaceId === space.id)
          const spaceDueMap = new Map(
            deriveDueSchedules(spaceSchedules, today, windowDays, { scope: 'shared', spaceId: space.id })
              .map(item => [item.schedule.id, item.status]),
          )
          const isEditingSpace = editingSpaceId === space.id
          return <article key={space.id} className="panel investment-panel">
            {isEditingSpace ? (
              <SpaceInlineEditForm
                space={space}
                busy={busy}
                onSubmit={commitInline}
                onCancel={() => setEditingSpaceId(null)}
              />
            ) : <div className="card-header">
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

            <SpaceExpenseForm space={space} busy={busy} today={today} onSave={saveLedger} />

            {spaceSchedules.length > 0 && (
              <div className="space-recurring-block">
                <h3><Icon name="repeat" size={15} /> Spese ricorrenti dello spazio</h3>
                {spaceSchedules.map(schedule => (
                  <RecurringScheduleRow
                    key={schedule.id}
                    schedule={schedule}
                    status={spaceDueMap.get(schedule.id)}
                    today={today}
                    accountName={accountName}
                    spaceById={spaceById}
                    money={money}
                    signedMoney={signedMoney}
                    busy={busy}
                    onPost={handlePostSchedule}
                    onSkip={handleSkipSchedule}
                    onTogglePause={handleTogglePauseSchedule}
                    onDelete={handleDeleteSchedule}
                    onUpdate={handleUpdateSchedule}
                  />
                ))}
              </div>
            )}

            <ul className="ledger-list">
              {space.expenses.map(item => {
                const key = `${space.id}:${item.id}`
                const isEditingExpense = editingExpenseKey === key
                return <li key={item.id} className="ledger-row">
                  {isEditingExpense ? (
                    <SharedExpenseInlineEditForm
                      space={space}
                      item={item}
                      busy={busy}
                      onSubmit={commitInline}
                      onCancel={() => setEditingExpenseKey(null)}
                    />
                  ) : <>
                    <span>{item.date ? `${item.date} · ` : ''}{item.label} · {money(item.cents)} · {item.payer === 'me' ? 'Io' : space.member}</span>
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
        budgetMonth: activeBudgetMonth,
        dueSchedules: page === 'Condivisi' ? sharedDueSchedules : dueSchedules,
      })} />}

      {page === 'Profilo' && <article className="panel investment-panel">
        <h2>Accesso e sincronizzazione</h2>
        <p>Archivio locale sbloccato. Accesso Google, Drive e inviti remoti sono in preparazione.</p>
        <p>Per ripristinare la copia servono il file e la stessa passphrase.</p>
        <button type="button" className="quiet-button" disabled={busy} onClick={() => {
          const backup = import.meta.env.MODE === 'demo' ? null : encryptedBackup()
          if (!backup) return
          const url = URL.createObjectURL(new Blob([backup], { type: 'application/json' }))
          const link = document.createElement('a')
          link.href = url
          link.download = 'finance-tracker-cifrato.json'
          link.click()
          setTimeout(() => URL.revokeObjectURL(url), 1000)
        }}>Esporta copia cifrata</button>
      </article>}
    </>
  </div>
}
