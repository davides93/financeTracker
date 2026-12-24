import type { FormEvent } from 'react'
import { useState } from 'react'
import { CategoryBadge } from './CategoriesBudgetsSection'
import { accountCurrency, isValidIsoDate } from './formatters'
import { FormField } from './FormField'
import { Icon } from './Icon'
import type {
  Account,
  Category,
  RecurringFrequency,
  RecurringSchedule,
  SharedExpense,
  Space,
  WeekendShift,
} from './ledgerVault'
import { useFieldErrors } from './useFieldErrors'
import {
  formatCentsInput,
  formatDueRelativeLabel,
  formatFrequencyLabel,
  scheduleSignedCents,
} from './recurringSchedules'
import { LOCAL_PARTICIPANT_ID, normalizeSpace, resolveSchedulePayer } from './sharedSpaces'
import type { DueScheduleItem, UpcomingWindowDays, UpdateScheduleInput } from './recurringSchedules'

function parseScheduleAmountCents(
  value: string,
): { ok: true; value: number } | { ok: false; error: string } {
  const normalized = value.trim().replace(',', '.')
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(normalized)) {
    return { ok: false, error: 'Inserisci un importo positivo con al massimo due decimali.' }
  }
  const cents = Math.round(Number(normalized) * 100)
  if (cents <= 0) {
    return { ok: false, error: 'Inserisci un importo maggiore di zero.' }
  }
  return { ok: true, value: cents }
}

export function RecurringFields({
  enabled,
  onToggle,
  frequency,
  onFrequencyChange,
  dayOfMonth,
  onDayOfMonthChange,
  weekendShift,
  onWeekendShiftChange,
  startDate,
  onStartDateChange,
  showStartDate = false,
  idPrefix,
}: {
  enabled: boolean
  onToggle: (next: boolean) => void
  frequency: RecurringFrequency
  onFrequencyChange: (next: RecurringFrequency) => void
  dayOfMonth: number
  onDayOfMonthChange: (next: number) => void
  weekendShift: WeekendShift
  onWeekendShiftChange: (next: WeekendShift) => void
  startDate?: string
  onStartDateChange?: (next: string) => void
  showStartDate?: boolean
  idPrefix: string
}) {
  const supportsDayOfMonth =
    frequency === 'monthly' || frequency === 'quarterly' || frequency === 'yearly'

  return (
    <div className="recurring-form-row">
      <label className="recurring-toggle-label">
        <input type="checkbox" checked={enabled} onChange={(e) => onToggle(e.target.checked)} />
        <span>Rendi ricorrente</span>
      </label>
      {enabled && (
        <div className="recurring-inline-controls">
          {showStartDate && onStartDateChange && (
            <label className="recurring-inline-field" htmlFor={`${idPrefix}-start`}>
              <span>Prima scadenza</span>
              <input
                id={`${idPrefix}-start`}
                type="date"
                value={startDate ?? ''}
                onChange={(e) => onStartDateChange(e.target.value)}
                required
              />
            </label>
          )}
          <label className="recurring-inline-field" htmlFor={`${idPrefix}-freq`}>
            <span>Frequenza</span>
            <select
              id={`${idPrefix}-freq`}
              aria-label="Frequenza ricorrenza"
              value={frequency}
              onChange={(e) => onFrequencyChange(e.target.value as RecurringFrequency)}
            >
              <option value="weekly">Settimanale</option>
              <option value="biweekly">Ogni 2 settimane</option>
              <option value="monthly">Mensile</option>
              <option value="monthly-last">Ultimo del mese</option>
              <option value="quarterly">Trimestrale</option>
              <option value="yearly">Annuale</option>
            </select>
          </label>
          {supportsDayOfMonth && (
            <label className="recurring-inline-field" htmlFor={`${idPrefix}-day`}>
              <span>Giorno del mese</span>
              <select
                id={`${idPrefix}-day`}
                aria-label="Giorno del mese"
                value={dayOfMonth}
                onChange={(e) => onDayOfMonthChange(Number(e.target.value))}
              >
                {Array.from({ length: 31 }, (_, i) => i + 1).map((day) => (
                  <option key={day} value={day}>
                    {day}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="recurring-inline-field" htmlFor={`${idPrefix}-shift`}>
            <span>Se cade nel fine settimana</span>
            <select
              id={`${idPrefix}-shift`}
              aria-label="Regola fine settimana"
              value={weekendShift}
              onChange={(e) => onWeekendShiftChange(e.target.value as WeekendShift)}
            >
              <option value="none">Nessuno spostamento</option>
              <option value="previous">Giorno lavorativo precedente</option>
              <option value="next">Giorno lavorativo successivo</option>
            </select>
          </label>
        </div>
      )}
    </div>
  )
}

function resolvePayerId(space: Space | undefined, payer: string): string {
  return (space && resolveSchedulePayer(space, payer)?.id) ?? ''
}

export function RecurringScheduleRow({
  schedule,
  status,
  today,
  accountName,
  accounts,
  categories = [],
  categoryMap,
  spaceById,
  money,
  signedMoney,
  busy,
  compact = false,
  onPost,
  onSkip,
  onTogglePause,
  onDelete,
  onUpdate,
}: {
  schedule: RecurringSchedule
  status?: DueScheduleItem['status']
  today: string
  accountName: (id: string) => string
  accounts?: Account[]
  categories?: Category[]
  categoryMap?: Map<string, Category>
  spaceById: Map<string, Space>
  money: (cents: number, currency?: string) => string
  signedMoney: (cents: number, currency?: string) => string
  busy: boolean
  compact?: boolean
  onPost: (schedule: RecurringSchedule, amountCents: number, updateDefault: boolean) => void
  onSkip: (schedule: RecurringSchedule) => void
  onTogglePause?: (schedule: RecurringSchedule) => void
  onDelete?: (schedule: RecurringSchedule) => void
  onUpdate?: (
    schedule: RecurringSchedule,
    updates: UpdateScheduleInput,
    onSuccess: () => void,
  ) => void
}) {
  const space = schedule.scope === 'shared' ? spaceById.get(schedule.spaceId) : undefined
  const accountList = accounts ?? []
  const currencyOf = (accountId?: string) =>
    accountCurrency(accountList.find((acc) => acc.id === accountId))
  // Without the account list a missing account cannot be told apart from an unknown one.
  const accountExists = (accountId?: string) =>
    !accounts || accounts.some((acc) => acc.id === accountId)
  const defaultInput = formatCentsInput(schedule.cents)
  const [amountInput, setAmountInput] = useState(defaultInput)
  const [lastDefaultCents, setLastDefaultCents] = useState(schedule.cents)
  const [updateDefault, setUpdateDefault] = useState(false)
  const amountErrors = useFieldErrors()
  const [editing, setEditing] = useState(false)
  const [editLabel, setEditLabel] = useState(schedule.label)
  const [editAmount, setEditAmount] = useState(defaultInput)
  const [editCategoryId, setEditCategoryId] = useState(
    schedule.scope === 'personal' && schedule.kind !== 'transfer'
      ? (schedule.categoryId ?? '')
      : '',
  )
  const [editAccount, setEditAccount] = useState(
    schedule.scope === 'personal' ? schedule.account : '',
  )
  const [editTargetAccount, setEditTargetAccount] = useState(
    schedule.scope === 'personal' ? (schedule.targetAccount ?? '') : '',
  )
  const [editPayer, setEditPayer] = useState<SharedExpense['payer']>(
    schedule.scope === 'shared' ? resolvePayerId(space, schedule.payer) : LOCAL_PARTICIPANT_ID,
  )
  const [editFrequency, setEditFrequency] = useState<RecurringFrequency>(schedule.frequency)
  const [editDayOfMonth, setEditDayOfMonth] = useState<number>(
    schedule.dayOfMonth ??
      (Number((schedule.baseDueDate ?? schedule.nextDueDate).slice(8, 10)) || 1),
  )
  const [editWeekendShift, setEditWeekendShift] = useState<WeekendShift>(schedule.weekendShift)
  const [editStartDate, setEditStartDate] = useState(schedule.baseDueDate ?? schedule.nextDueDate)
  const [editError, setEditError] = useState('')

  if (lastDefaultCents !== schedule.cents) {
    setLastDefaultCents(schedule.cents)
    setAmountInput(defaultInput)
    setUpdateDefault(false)
    amountErrors.clearAll()
  }

  const parsedInline = parseScheduleAmountCents(amountInput)
  const isModified = parsedInline.ok && parsedInline.value !== schedule.cents
  const signedCents = scheduleSignedCents(schedule)
  const category =
    schedule.scope === 'personal' && schedule.kind !== 'transfer' && schedule.categoryId
      ? categoryMap?.get(schedule.categoryId)
      : undefined

  const isMissingAccount = schedule.scope === 'personal' && !accountExists(schedule.account)
  const isMissingTargetAccount =
    schedule.scope === 'personal' &&
    schedule.kind === 'transfer' &&
    !accountExists(schedule.targetAccount)
  const isMissingSpace = schedule.scope === 'shared' && !space
  const orphanBadgeText = isMissingAccount
    ? 'Conto mancante'
    : isMissingTargetAccount
      ? 'Destinazione mancante'
      : isMissingSpace
        ? 'Spazio mancante'
        : null
  const orphanHint = isMissingSpace
    ? 'Lo spazio collegato non esiste più: elimina la ricorrenza'
    : 'Correggi il collegamento con Modifica prima di registrare'

  const currency = currencyOf(schedule.scope === 'personal' ? schedule.account : undefined)
  const contextLabel =
    schedule.scope === 'personal'
      ? schedule.kind === 'transfer' && schedule.targetAccount
        ? `${accountName(schedule.account)} → ${accountName(schedule.targetAccount)}`
        : accountName(schedule.account)
      : (() => {
          const payerLabel =
            schedule.payer === LOCAL_PARTICIPANT_ID
              ? 'Io'
              : (space && resolveSchedulePayer(space, schedule.payer)?.name) ||
                'Pagante non identificato'
          return `${space?.name ?? 'Spazio condiviso'} · ${payerLabel}`
        })()

  const dueText = formatDueRelativeLabel(schedule.nextDueDate, today)
  const editSupportsDayOfMonth =
    editFrequency === 'monthly' || editFrequency === 'quarterly' || editFrequency === 'yearly'

  function openEdit() {
    const anchorDate = schedule.baseDueDate ?? schedule.nextDueDate
    setEditLabel(schedule.label)
    setEditAmount(formatCentsInput(schedule.cents))
    setEditCategoryId(
      schedule.scope === 'personal' &&
        schedule.kind !== 'transfer' &&
        schedule.categoryId &&
        categoryMap?.has(schedule.categoryId)
        ? schedule.categoryId
        : '',
    )
    setEditAccount(schedule.scope === 'personal' && !isMissingAccount ? schedule.account : '')
    setEditTargetAccount(
      schedule.scope === 'personal' && !isMissingTargetAccount
        ? (schedule.targetAccount ?? '')
        : '',
    )
    setEditPayer(
      schedule.scope === 'shared' ? resolvePayerId(space, schedule.payer) : LOCAL_PARTICIPANT_ID,
    )
    setEditFrequency(schedule.frequency)
    setEditDayOfMonth(schedule.dayOfMonth ?? (Number(anchorDate.slice(8, 10)) || 1))
    setEditWeekendShift(schedule.weekendShift)
    setEditStartDate(anchorDate)
    setEditError('')
    setEditing(true)
  }

  function handleEditSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!onUpdate) return
    const trimmedLabel = editLabel.trim()
    if (!trimmedLabel) {
      setEditError('Inserisci una descrizione per la ricorrenza.')
      return
    }
    const parsed = parseScheduleAmountCents(editAmount)
    if (!parsed.ok) {
      setEditError(parsed.error)
      return
    }
    if (!isValidIsoDate(editStartDate)) {
      setEditError('Seleziona una data valida per la prossima scadenza.')
      return
    }
    if (schedule.scope === 'personal') {
      if (!editAccount) {
        setEditError('Seleziona un conto valido.')
        return
      }
      if (
        schedule.kind === 'transfer' &&
        (!editTargetAccount || editTargetAccount === editAccount)
      ) {
        setEditError('Scegli un conto di destinazione diverso.')
        return
      }
    }
    setEditError('')
    const updates: UpdateScheduleInput = {
      label: trimmedLabel,
      cents: parsed.value,
      startDate: editStartDate,
      frequency: editFrequency,
      dayOfMonth: editSupportsDayOfMonth ? editDayOfMonth : undefined,
      weekendShift: editWeekendShift,
      ...(schedule.scope === 'personal'
        ? {
            kind: schedule.kind,
            account: editAccount,
            ...(schedule.kind === 'transfer'
              ? { targetAccount: editTargetAccount }
              : { categoryId: editCategoryId || undefined }),
          }
        : { payer: editPayer }),
    }
    onUpdate(schedule, updates, () => {
      setEditing(false)
      setEditError('')
    })
  }

  function handlePostClick() {
    if (orphanBadgeText) return
    const parsed = parseScheduleAmountCents(amountInput)
    if (!parsed.ok) {
      const nextErrors = { amount: parsed.error }
      amountErrors.setErrors(nextErrors)
      queueMicrotask(() => amountErrors.focusFirstInvalid(nextErrors))
      return
    }
    amountErrors.clearAll()
    onPost(schedule, parsed.value, isModified && updateDefault)
  }

  return (
    <div
      className={`recurring-row recurring-queue-row${status === 'overdue' ? ' is-overdue' : ''}${schedule.paused ? ' is-paused' : ''}`}
    >
      <div className="recurring-row-info">
        <div className="recurring-row-title-line">
          <strong>{schedule.label}</strong>
          {category && <CategoryBadge category={category} />}
          {orphanBadgeText && (
            <span className="recurring-badge recurring-badge-warning">{orphanBadgeText}</span>
          )}
          {status === 'overdue' && !schedule.paused && (
            <span className="recurring-badge recurring-badge-overdue">Scaduta</span>
          )}
          {schedule.paused && (
            <span className="recurring-badge recurring-badge-paused">In pausa</span>
          )}
        </div>
        <small>
          {contextLabel} · {formatFrequencyLabel(schedule.frequency)} · {dueText}
        </small>
        {!compact && isModified && (
          <label className="recurring-update-default">
            <input
              type="checkbox"
              checked={updateDefault}
              onChange={(e) => setUpdateDefault(e.target.checked)}
            />
            <span>Aggiorna importo predefinito ({money(parsedInline.value, currency)})</span>
          </label>
        )}
      </div>
      <div className="recurring-row-actions">
        <b
          className={schedule.scope === 'personal' && schedule.kind === 'income' ? 'positive' : ''}
        >
          {signedMoney(signedCents, currency)}
        </b>
        {!compact && !schedule.paused && (
          <FormField
            compact
            hideLabel
            label={`Importo per ${schedule.label}`}
            id={amountErrors.fieldId('amount')}
            error={amountErrors.errors.amount}
          >
            {(props) => (
              <input
                {...props}
                type="text"
                inputMode="decimal"
                className="recurring-amount-input"
                value={amountInput}
                onChange={(e) => {
                  setAmountInput(e.target.value)
                  amountErrors.clearField('amount')
                }}
                disabled={busy || orphanBadgeText !== null}
              />
            )}
          </FormField>
        )}
        <div className="recurring-button-group">
          {!schedule.paused && (
            <>
              <button
                type="button"
                className="connect recurring-btn-primary"
                disabled={busy || orphanBadgeText !== null}
                title={orphanBadgeText ? orphanHint : undefined}
                onClick={handlePostClick}
              >
                Registra
              </button>
              <button
                type="button"
                className="quiet-button recurring-btn-secondary"
                disabled={busy}
                onClick={() => {
                  amountErrors.clearAll()
                  onSkip(schedule)
                }}
              >
                Salta
              </button>
            </>
          )}
          {!compact && onUpdate && !editing && !isMissingSpace && (
            <button
              type="button"
              className="quiet-button recurring-btn-secondary"
              disabled={busy}
              onClick={openEdit}
            >
              Modifica
            </button>
          )}
          {!compact && onTogglePause && (
            <button
              type="button"
              className="quiet-button recurring-btn-subtle"
              disabled={busy}
              onClick={() => {
                amountErrors.clearAll()
                onTogglePause(schedule)
              }}
            >
              {schedule.paused ? 'Riprendi' : 'Pausa'}
            </button>
          )}
          {!compact && onDelete && (
            <button
              type="button"
              className="quiet-button recurring-btn-danger"
              disabled={busy}
              onClick={() => onDelete(schedule)}
            >
              Elimina
            </button>
          )}
        </div>
      </div>
      {!compact && onUpdate && editing && (
        <form
          className="recurring-edit-panel"
          noValidate
          aria-label={`Modifica ricorrenza ${schedule.label}`}
          onSubmit={handleEditSubmit}
        >
          <div className="recurring-edit-grid">
            <label className="recurring-edit-field">
              <span>Descrizione</span>
              <input
                type="text"
                maxLength={120}
                value={editLabel}
                onChange={(e) => {
                  setEditLabel(e.target.value)
                  if (editError) setEditError('')
                }}
                disabled={busy}
                required
              />
            </label>
            <label className="recurring-edit-field">
              <span>
                Importo in {currencyOf(schedule.scope === 'personal' ? editAccount : undefined)}
              </span>
              <input
                type="text"
                inputMode="decimal"
                value={editAmount}
                onChange={(e) => {
                  setEditAmount(e.target.value)
                  if (editError) setEditError('')
                }}
                disabled={busy}
                required
              />
            </label>
            {schedule.scope === 'personal' ? (
              schedule.kind === 'transfer' ? (
                <>
                  <label className="recurring-edit-field">
                    <span>Conto origine</span>
                    <select
                      value={editAccount}
                      onChange={(e) => {
                        setEditAccount(e.target.value)
                        if (editError) setEditError('')
                      }}
                      disabled={busy}
                    >
                      {!editAccount && <option value="">Scegli conto</option>}
                      {accountList.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          {acc.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="recurring-edit-field">
                    <span>Conto destinazione</span>
                    <select
                      value={editTargetAccount}
                      onChange={(e) => {
                        setEditTargetAccount(e.target.value)
                        if (editError) setEditError('')
                      }}
                      disabled={busy}
                    >
                      <option value="">Scegli conto</option>
                      {accountList.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          {acc.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              ) : (
                <>
                  <label className="recurring-edit-field">
                    <span>Categoria</span>
                    <select
                      value={editCategoryId}
                      onChange={(e) => setEditCategoryId(e.target.value)}
                      disabled={busy}
                    >
                      <option value="">Senza categoria</option>
                      {categories.map((cat) => (
                        <option key={cat.id} value={cat.id}>
                          {cat.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="recurring-edit-field">
                    <span>Conto</span>
                    <select
                      value={editAccount}
                      onChange={(e) => {
                        setEditAccount(e.target.value)
                        if (editError) setEditError('')
                      }}
                      disabled={busy}
                    >
                      {!editAccount && <option value="">Scegli conto</option>}
                      {accountList.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          {acc.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              )
            ) : (
              <label className="recurring-edit-field">
                <span>Pagato da</span>
                <select
                  value={editPayer}
                  onChange={(e) => setEditPayer(e.target.value)}
                  disabled={busy}
                >
                  {!editPayer && <option value="">Scegli chi paga</option>}
                  {(space ? normalizeSpace(space).participants : []).map((participant) => (
                    <option key={participant.id} value={participant.id}>
                      {participant.id === LOCAL_PARTICIPANT_ID ? 'Io' : participant.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <div className="recurring-edit-grid">
            <label className="recurring-edit-field">
              <span>Frequenza</span>
              <select
                value={editFrequency}
                onChange={(e) => setEditFrequency(e.target.value as RecurringFrequency)}
                disabled={busy}
              >
                <option value="weekly">Settimanale</option>
                <option value="biweekly">Ogni 2 settimane</option>
                <option value="monthly">Mensile</option>
                <option value="monthly-last">Ultimo del mese</option>
                <option value="quarterly">Trimestrale</option>
                <option value="yearly">Annuale</option>
              </select>
            </label>
            {editSupportsDayOfMonth && (
              <label className="recurring-edit-field">
                <span>Giorno del mese</span>
                <select
                  value={editDayOfMonth}
                  onChange={(e) => setEditDayOfMonth(Number(e.target.value))}
                  disabled={busy}
                >
                  {Array.from({ length: 31 }, (_, i) => i + 1).map((day) => (
                    <option key={day} value={day}>
                      {day}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="recurring-edit-field">
              <span>Fine settimana</span>
              <select
                value={editWeekendShift}
                onChange={(e) => setEditWeekendShift(e.target.value as WeekendShift)}
                disabled={busy}
              >
                <option value="none">Nessuno spostamento</option>
                <option value="previous">Giorno lavorativo precedente</option>
                <option value="next">Giorno lavorativo successivo</option>
              </select>
            </label>
            <label className="recurring-edit-field">
              <span>Prossima scadenza</span>
              <input
                type="date"
                value={editStartDate}
                onChange={(e) => {
                  const next = e.target.value
                  setEditStartDate(next)
                  if (isValidIsoDate(next)) {
                    setEditDayOfMonth(Number(next.slice(8, 10)) || 1)
                  }
                  if (editError) setEditError('')
                }}
                disabled={busy}
                required
              />
            </label>
          </div>
          {editError && (
            <p className="form-field-error" role="alert">
              {editError}
            </p>
          )}
          <div className="recurring-edit-actions">
            <button
              type="button"
              className="quiet-button recurring-btn-secondary"
              disabled={busy}
              onClick={() => {
                setEditing(false)
                setEditError('')
              }}
            >
              Annulla
            </button>
            <button type="submit" className="connect recurring-btn-primary" disabled={busy}>
              Salva
            </button>
          </div>
        </form>
      )}
    </div>
  )
}

export function UpcomingSchedulesPanel({
  title = 'Scadenze in arrivo',
  dueItems,
  allSchedules,
  windowDays,
  onWindowDaysChange,
  today,
  accountName,
  accounts,
  categories = [],
  categoryMap,
  spaceById,
  money,
  signedMoney,
  busy,
  compact = false,
  onNavigateSpese,
  onPost,
  onSkip,
  onTogglePause,
  onDelete,
  onUpdate,
}: {
  title?: string
  dueItems: DueScheduleItem[]
  allSchedules: RecurringSchedule[]
  windowDays: UpcomingWindowDays
  onWindowDaysChange: (days: UpcomingWindowDays) => void
  today: string
  accountName: (id: string) => string
  accounts?: Account[]
  categories?: Category[]
  categoryMap?: Map<string, Category>
  spaceById: Map<string, Space>
  money: (cents: number, currency?: string) => string
  signedMoney: (cents: number, currency?: string) => string
  busy: boolean
  compact?: boolean
  onNavigateSpese?: () => void
  onPost: (schedule: RecurringSchedule, amountCents: number, updateDefault: boolean) => void
  onSkip: (schedule: RecurringSchedule) => void
  onTogglePause: (schedule: RecurringSchedule) => void
  onDelete: (schedule: RecurringSchedule) => void
  onUpdate?: (
    schedule: RecurringSchedule,
    updates: UpdateScheduleInput,
    onSuccess: () => void,
  ) => void
}) {
  const visibleDue = compact ? dueItems.slice(0, 4) : dueItems
  const overdueCount = dueItems.filter((item) => item.status === 'overdue').length
  const dueIds = new Set(dueItems.map((item) => item.schedule.id))
  const otherSchedules = allSchedules.filter((s) => !dueIds.has(s.id))

  return (
    <section className="panel investment-panel recurring recurring-panel" aria-label={title}>
      <div className="panel-heading recurring-panel-heading">
        <h2>
          <Icon name="repeat" size={17} />
          <span>{title}</span>
          {overdueCount > 0 && (
            <span className="recurring-badge recurring-badge-overdue">
              {overdueCount} {overdueCount === 1 ? 'scaduta' : 'scadute'}
            </span>
          )}
        </h2>
        <div className="recurring-heading-controls">
          <select
            className="recurring-window-select"
            aria-label="Finestra temporale scadenze"
            value={windowDays}
            onChange={(e) => onWindowDaysChange(Number(e.target.value) as UpcomingWindowDays)}
          >
            <option value={7}>Prossimi 7 giorni</option>
            <option value={14}>Prossimi 14 giorni</option>
            <option value={30}>Prossimi 30 giorni</option>
          </select>
          {compact && onNavigateSpese && (
            <button type="button" className="inline-nav-link" onClick={onNavigateSpese}>
              Gestisci in Spese
            </button>
          )}
        </div>
      </div>

      {allSchedules.length === 0 ? (
        <p className="recurring-empty">
          {compact ? (
            <>
              Nessuna scadenza ricorrente configurata.{' '}
              {onNavigateSpese && (
                <button type="button" className="inline-nav-link" onClick={onNavigateSpese}>
                  Attiva «Rendi ricorrente» in Spese
                </button>
              )}
            </>
          ) : (
            'Nessuna scadenza ricorrente configurata. Attiva «Rendi ricorrente» nel modulo «Movimenti personali» per programmare affitto, bollette o stipendio.'
          )}
        </p>
      ) : visibleDue.length === 0 ? (
        <p className="recurring-empty">Nessuna scadenza nei prossimi {windowDays} giorni.</p>
      ) : (
        <div className="recurring-list">
          {visibleDue.map((item) => (
            <RecurringScheduleRow
              key={item.schedule.id}
              schedule={item.schedule}
              status={item.status}
              today={today}
              accountName={accountName}
              accounts={accounts}
              categories={categories}
              categoryMap={categoryMap}
              spaceById={spaceById}
              money={money}
              signedMoney={signedMoney}
              busy={busy}
              compact={compact}
              onPost={onPost}
              onSkip={onSkip}
              onTogglePause={onTogglePause}
              onDelete={onDelete}
              onUpdate={compact ? undefined : onUpdate}
            />
          ))}
          {compact && dueItems.length > visibleDue.length && onNavigateSpese && (
            <p className="recurring-more-note">
              +{dueItems.length - visibleDue.length} altre scadenze in arrivo ·{' '}
              <button type="button" className="inline-nav-link" onClick={onNavigateSpese}>
                Vedi tutte in Spese
              </button>
            </p>
          )}
        </div>
      )}

      {!compact && otherSchedules.length > 0 && (
        <details className="recurring-all-details">
          <summary>Altre ricorrenze programmate o in pausa ({otherSchedules.length})</summary>
          <div className="recurring-list">
            {otherSchedules.map((schedule) => (
              <RecurringScheduleRow
                key={schedule.id}
                schedule={schedule}
                today={today}
                accountName={accountName}
                accounts={accounts}
                categories={categories}
                categoryMap={categoryMap}
                spaceById={spaceById}
                money={money}
                signedMoney={signedMoney}
                busy={busy}
                onPost={onPost}
                onSkip={onSkip}
                onTogglePause={onTogglePause}
                onDelete={onDelete}
                onUpdate={onUpdate}
              />
            ))}
          </div>
        </details>
      )}
    </section>
  )
}
