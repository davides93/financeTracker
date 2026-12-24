import type { SubmitEvent } from 'react'
import { useState } from 'react'
import { CategoryBadge } from './CategoriesBudgetsSection'
import { isValidIsoDate } from './formatters'
import { Icon } from './Icon'
import type { Account, Category, RecurringFrequency, RecurringSchedule, SharedExpense, Space, WeekendShift } from './ledgerVault'
import {
  formatCentsInput,
  formatDueRelativeLabel,
  formatFrequencyLabel,
  scheduleSignedCents,
} from './recurringSchedules'
import type { DueScheduleItem, UpcomingWindowDays, UpdateSchedulePatch } from './recurringSchedules'

function parseScheduleAmountCents(value: string): { ok: true; value: number } | { ok: false; error: string } {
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
  const supportsDayOfMonth = frequency === 'monthly' || frequency === 'quarterly' || frequency === 'yearly'

  return (
    <div className="recurring-form-row">
      <label className="recurring-toggle-label">
        <input
          type="checkbox"
          checked={enabled}
          onChange={e => onToggle(e.target.checked)}
        />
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
                onChange={e => onStartDateChange(e.target.value)}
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
              onChange={e => onFrequencyChange(e.target.value as RecurringFrequency)}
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
                onChange={e => onDayOfMonthChange(Number(e.target.value))}
              >
                {Array.from({ length: 31 }, (_, i) => i + 1).map(day => (
                  <option key={day} value={day}>{day}</option>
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
              onChange={e => onWeekendShiftChange(e.target.value as WeekendShift)}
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

export function RecurringScheduleRow({
  schedule,
  status,
  today,
  accounts,
  accountName,
  categories,
  categoryMap,
  spaceById,
  money,
  signedMoney,
  busy,
  compact = false,
  onPost,
  onSkip,
  onUpdate,
  onTogglePause,
  onDelete,
}: {
  schedule: RecurringSchedule
  status?: DueScheduleItem['status']
  today: string
  accounts?: readonly Account[]
  accountName: (id: string) => string
  categories?: readonly Category[]
  categoryMap?: ReadonlyMap<string, Category>
  spaceById: Map<string, Space>
  money: (cents: number) => string
  signedMoney: (cents: number) => string
  busy: boolean
  compact?: boolean
  onPost: (schedule: RecurringSchedule, amountCents: number, updateDefault: boolean) => void
  onSkip: (schedule: RecurringSchedule) => void
  onUpdate?: (schedule: RecurringSchedule, patch: UpdateSchedulePatch, onSuccess?: () => void) => void
  onTogglePause?: (schedule: RecurringSchedule) => void
  onDelete?: (schedule: RecurringSchedule) => void
}) {
  const defaultInput = formatCentsInput(schedule.cents)
  const [amountInput, setAmountInput] = useState(defaultInput)
  const [lastDefaultCents, setLastDefaultCents] = useState(schedule.cents)
  const [updateDefault, setUpdateDefault] = useState(false)
  const [rowError, setRowError] = useState('')
  const [isEditing, setIsEditing] = useState(false)
  const [editLabel, setEditLabel] = useState(schedule.label)
  const [editAmount, setEditAmount] = useState(defaultInput)
  const [editAccount, setEditAccount] = useState(schedule.scope === 'personal' ? schedule.account : '')
  const [editTargetAccount, setEditTargetAccount] = useState(
    schedule.scope === 'personal' ? (schedule.targetAccount ?? '') : '',
  )
  const [editCategoryId, setEditCategoryId] = useState(
    schedule.scope === 'personal' && schedule.kind !== 'transfer' ? (schedule.categoryId ?? '') : '',
  )
  const [editPayer, setEditPayer] = useState<SharedExpense['payer']>(
    schedule.scope === 'shared' ? schedule.payer : 'me',
  )
  const [editFrequency, setEditFrequency] = useState<RecurringFrequency>(schedule.frequency)
  const [editDayOfMonth, setEditDayOfMonth] = useState<number>(
    schedule.dayOfMonth ?? (Number((schedule.baseDueDate ?? schedule.nextDueDate).slice(8, 10)) || 1),
  )
  const [editNextDueDate, setEditNextDueDate] = useState(schedule.baseDueDate ?? schedule.nextDueDate)
  const [editWeekendShift, setEditWeekendShift] = useState<WeekendShift>(schedule.weekendShift)
  const [editError, setEditError] = useState('')

  if (lastDefaultCents !== schedule.cents) {
    setLastDefaultCents(schedule.cents)
    setAmountInput(defaultInput)
    setUpdateDefault(false)
    setRowError('')
  }

  const parsedInline = parseScheduleAmountCents(amountInput)
  const isModified = parsedInline.ok && parsedInline.value !== schedule.cents
  const signedCents = scheduleSignedCents(schedule)
  const category =
    schedule.scope === 'personal' && schedule.kind !== 'transfer' && schedule.categoryId
      ? categoryMap?.get(schedule.categoryId)
      : undefined
  const space = schedule.scope === 'shared' ? spaceById.get(schedule.spaceId) : undefined

  const accountIds = accounts ? new Set(accounts.map(a => a.id)) : null
  const isMissingAccount =
    schedule.scope === 'personal' && accountIds !== null && !accountIds.has(schedule.account)
  const isMissingTargetAccount =
    schedule.scope === 'personal' &&
    schedule.kind === 'transfer' &&
    accountIds !== null &&
    (!schedule.targetAccount || !accountIds.has(schedule.targetAccount))
  const isMissingSpace = schedule.scope === 'shared' && !spaceById.has(schedule.spaceId)
  const isOrphaned = isMissingAccount || isMissingTargetAccount || isMissingSpace
  const orphanBadgeText = isMissingAccount
    ? 'Conto mancante'
    : isMissingTargetAccount
      ? 'Destinazione mancante'
      : isMissingSpace
        ? 'Spazio mancante'
        : null

  const contextLabel = schedule.scope === 'personal'
    ? schedule.kind === 'transfer' && schedule.targetAccount
      ? `${accountName(schedule.account)} → ${accountName(schedule.targetAccount)}`
      : accountName(schedule.account)
    : (() => {
        const payerLabel = schedule.payer === 'me' ? 'Io' : (space?.member ?? 'Altro')
        return `${space?.name ?? 'Spazio condiviso'} · ${payerLabel}`
      })()

  const dueText = formatDueRelativeLabel(schedule.nextDueDate, today)
  const editSupportsDayOfMonth =
    editFrequency === 'monthly' || editFrequency === 'quarterly' || editFrequency === 'yearly'

  function openEditor() {
    setEditLabel(schedule.label)
    setEditAmount(formatCentsInput(schedule.cents))
    if (schedule.scope === 'personal') {
      const validAcc = accountIds === null || accountIds.has(schedule.account) ? schedule.account : ''
      const validTarget =
        schedule.targetAccount && (accountIds === null || accountIds.has(schedule.targetAccount))
          ? schedule.targetAccount
          : ''
      setEditAccount(validAcc)
      setEditTargetAccount(validTarget)
      setEditCategoryId(
        schedule.kind !== 'transfer' && schedule.categoryId && (!categoryMap || categoryMap.has(schedule.categoryId))
          ? schedule.categoryId
          : '',
      )
    } else {
      setEditPayer(schedule.payer)
    }
    const anchor = schedule.baseDueDate ?? schedule.nextDueDate
    setEditFrequency(schedule.frequency)
    setEditDayOfMonth(schedule.dayOfMonth ?? (Number(anchor.slice(8, 10)) || 1))
    setEditNextDueDate(anchor)
    setEditWeekendShift(schedule.weekendShift)
    setEditError('')
    setIsEditing(true)
  }

  function handlePostClick() {
    if (isOrphaned) return
    const parsed = parseScheduleAmountCents(amountInput)
    if (!parsed.ok) {
      setRowError(parsed.error)
      return
    }
    setRowError('')
    onPost(schedule, parsed.value, isModified && updateDefault)
  }

  function handleEditSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!onUpdate) return
    const trimmedLabel = editLabel.trim()
    if (!trimmedLabel) {
      setEditError('Inserisci una descrizione per la ricorrenza.')
      return
    }
    const parsedAmount = parseScheduleAmountCents(editAmount)
    if (!parsedAmount.ok) {
      setEditError(parsedAmount.error)
      return
    }
    if (!isValidIsoDate(editNextDueDate)) {
      setEditError('Seleziona una data valida per la prossima scadenza.')
      return
    }
    let parsedDayOfMonth: number | undefined
    if (editSupportsDayOfMonth) {
      if (!Number.isInteger(editDayOfMonth) || editDayOfMonth < 1 || editDayOfMonth > 31) {
        setEditError('Inserisci un giorno del mese compreso tra 1 e 31.')
        return
      }
      parsedDayOfMonth = editDayOfMonth
    }
    if (schedule.scope === 'personal') {
      if (!editAccount) {
        setEditError('Seleziona un conto valido.')
        return
      }
      if (schedule.kind === 'transfer' && (!editTargetAccount || editTargetAccount === editAccount)) {
        setEditError('Scegli un conto di destinazione diverso.')
        return
      }
    }

    setEditError('')
    const patch: UpdateSchedulePatch = {
      label: trimmedLabel,
      cents: parsedAmount.value,
      frequency: editFrequency,
      ...(editSupportsDayOfMonth ? { dayOfMonth: parsedDayOfMonth } : {}),
      weekendShift: editWeekendShift,
      nextDueDate: editNextDueDate,
      ...(schedule.scope === 'personal'
        ? {
            account: editAccount,
            ...(schedule.kind === 'transfer'
              ? { targetAccount: editTargetAccount }
              : { categoryId: editCategoryId || null }),
          }
        : { payer: editPayer }),
    }
    onUpdate(schedule, patch, () => {
      setIsEditing(false)
      setEditError('')
    })
  }

  if (isEditing && !compact && onUpdate) {
    const idPrefix = `edit-schedule-${schedule.id}`
    return (
      <div className="recurring-row recurring-queue-row">
        <form
          className="recurring-edit-panel"
          aria-label={`Modifica ricorrenza ${schedule.label}`}
          onSubmit={handleEditSubmit}
          noValidate
        >
          <div className="recurring-edit-grid">
            <label className="recurring-edit-field" htmlFor={`${idPrefix}-label`}>
              <span>Descrizione</span>
              <input
                id={`${idPrefix}-label`}
                type="text"
                maxLength={120}
                value={editLabel}
                onChange={e => {
                  setEditLabel(e.target.value)
                  if (editError) setEditError('')
                }}
                disabled={busy}
                required
              />
            </label>
            <label className="recurring-edit-field" htmlFor={`${idPrefix}-amount`}>
              <span>Importo in EUR</span>
              <input
                id={`${idPrefix}-amount`}
                type="text"
                inputMode="decimal"
                value={editAmount}
                onChange={e => {
                  setEditAmount(e.target.value)
                  if (editError) setEditError('')
                }}
                disabled={busy}
                required
              />
            </label>
            {schedule.scope === 'personal' ? (
              <>
                <label className="recurring-edit-field" htmlFor={`${idPrefix}-account`}>
                  <span>{schedule.kind === 'transfer' ? 'Conto origine' : 'Conto'}</span>
                  <select
                    id={`${idPrefix}-account`}
                    value={editAccount}
                    onChange={e => {
                      setEditAccount(e.target.value)
                      if (editError) setEditError('')
                    }}
                    disabled={busy}
                  >
                    {!editAccount && <option value="">Seleziona conto</option>}
                    {(accounts ?? []).map(a => (
                      <option key={a.id} value={a.id}>{a.name}</option>
                    ))}
                  </select>
                </label>
                {schedule.kind === 'transfer' ? (
                  <label className="recurring-edit-field" htmlFor={`${idPrefix}-target`}>
                    <span>Conto destinazione</span>
                    <select
                      id={`${idPrefix}-target`}
                      value={editTargetAccount}
                      onChange={e => {
                        setEditTargetAccount(e.target.value)
                        if (editError) setEditError('')
                      }}
                      disabled={busy}
                    >
                      {!editTargetAccount && <option value="">Seleziona conto</option>}
                      {(accounts ?? []).map(a => (
                        <option key={a.id} value={a.id}>{a.name}</option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <label className="recurring-edit-field" htmlFor={`${idPrefix}-category`}>
                    <span>Categoria</span>
                    <select
                      id={`${idPrefix}-category`}
                      value={editCategoryId}
                      onChange={e => {
                        setEditCategoryId(e.target.value)
                        if (editError) setEditError('')
                      }}
                      disabled={busy}
                    >
                      <option value="">Senza categoria</option>
                      {(categories ?? []).map(cat => (
                        <option key={cat.id} value={cat.id}>{cat.name}</option>
                      ))}
                    </select>
                  </label>
                )}
              </>
            ) : (
              <label className="recurring-edit-field" htmlFor={`${idPrefix}-payer`}>
                <span>Pagato da</span>
                <select
                  id={`${idPrefix}-payer`}
                  value={editPayer}
                  onChange={e => setEditPayer(e.target.value === 'me' ? 'me' : 'other')}
                  disabled={busy}
                >
                  <option value="me">Io</option>
                  <option value="other">{space?.member ?? 'Altro'}</option>
                </select>
              </label>
            )}
            <label className="recurring-edit-field" htmlFor={`${idPrefix}-freq`}>
              <span>Frequenza</span>
              <select
                id={`${idPrefix}-freq`}
                value={editFrequency}
                onChange={e => setEditFrequency(e.target.value as RecurringFrequency)}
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
              <label className="recurring-edit-field" htmlFor={`${idPrefix}-day`}>
                <span>Giorno del mese</span>
                <select
                  id={`${idPrefix}-day`}
                  value={editDayOfMonth}
                  onChange={e => {
                    setEditDayOfMonth(Number(e.target.value))
                    if (editError) setEditError('')
                  }}
                  disabled={busy}
                >
                  {Array.from({ length: 31 }, (_, i) => i + 1).map(day => (
                    <option key={day} value={day}>{day}</option>
                  ))}
                </select>
              </label>
            )}
            <label className="recurring-edit-field" htmlFor={`${idPrefix}-due`}>
              <span>Prossima scadenza</span>
              <input
                id={`${idPrefix}-due`}
                type="date"
                value={editNextDueDate}
                onChange={e => {
                  const next = e.target.value
                  setEditNextDueDate(next)
                  if (isValidIsoDate(next)) {
                    setEditDayOfMonth(Number(next.slice(8, 10)) || 1)
                  }
                  if (editError) setEditError('')
                }}
                disabled={busy}
                required
              />
            </label>
            <label className="recurring-edit-field" htmlFor={`${idPrefix}-weekend`}>
              <span>Fine settimana</span>
              <select
                id={`${idPrefix}-weekend`}
                value={editWeekendShift}
                onChange={e => setEditWeekendShift(e.target.value as WeekendShift)}
                disabled={busy}
              >
                <option value="none">Nessuno spostamento</option>
                <option value="previous">Giorno lavorativo precedente</option>
                <option value="next">Giorno lavorativo successivo</option>
              </select>
            </label>
          </div>
          {editError && <p className="recurring-row-error" role="alert">{editError}</p>}
          <div className="recurring-edit-actions">
            <button
              type="button"
              className="quiet-button recurring-btn-secondary"
              disabled={busy}
              onClick={() => {
                setIsEditing(false)
                setEditError('')
              }}
            >
              Annulla
            </button>
            <button
              type="submit"
              className="connect recurring-btn-primary"
              disabled={busy}
            >
              Salva modifiche
            </button>
          </div>
        </form>
      </div>
    )
  }

  return (
    <div className={`recurring-row recurring-queue-row${status === 'overdue' ? ' is-overdue' : ''}${schedule.paused ? ' is-paused' : ''}`}>
      <div className="recurring-row-info">
        <div className="recurring-row-title-line">
          <strong>{schedule.label}</strong>
          {category && <CategoryBadge category={category} />}
          {orphanBadgeText && <span className="recurring-badge recurring-badge-warning">{orphanBadgeText}</span>}
          {status === 'overdue' && !schedule.paused && <span className="recurring-badge recurring-badge-overdue">Scaduta</span>}
          {schedule.paused && <span className="recurring-badge recurring-badge-paused">In pausa</span>}
        </div>
        <small>
          {contextLabel} · {formatFrequencyLabel(schedule.frequency)} · {dueText}
        </small>
        {rowError && <p className="recurring-row-error" role="alert">{rowError}</p>}
        {!compact && isModified && (
          <label className="recurring-update-default">
            <input
              type="checkbox"
              checked={updateDefault}
              onChange={e => setUpdateDefault(e.target.checked)}
            />
            <span>Aggiorna importo predefinito ({money(parsedInline.value)})</span>
          </label>
        )}
      </div>
      <div className="recurring-row-actions">
        <b className={schedule.scope === 'personal' && schedule.kind === 'income' ? 'positive' : ''}>
          {signedMoney(signedCents)}
        </b>
        {!compact && !schedule.paused && (
          <input
            type="text"
            inputMode="decimal"
            className="recurring-amount-input"
            aria-label={`Importo per ${schedule.label}`}
            value={amountInput}
            onChange={e => {
              setAmountInput(e.target.value)
              if (rowError) setRowError('')
            }}
            disabled={busy || isOrphaned}
          />
        )}
        <div className="recurring-button-group">
          {!schedule.paused && (
            <>
              <button
                type="button"
                className="connect recurring-btn-primary"
                disabled={busy || isOrphaned}
                title={orphanBadgeText ? 'Correggi il collegamento con Modifica prima di registrare' : undefined}
                onClick={handlePostClick}
              >
                Registra
              </button>
              <button
                type="button"
                className="quiet-button recurring-btn-secondary"
                disabled={busy}
                onClick={() => onSkip(schedule)}
              >
                Salta
              </button>
            </>
          )}
          {!compact && onUpdate && !isMissingSpace && (
            <button
              type="button"
              className="quiet-button recurring-btn-secondary"
              disabled={busy}
              onClick={openEditor}
            >
              Modifica
            </button>
          )}
          {!compact && onTogglePause && (
            <button
              type="button"
              className="quiet-button recurring-btn-subtle"
              disabled={busy}
              onClick={() => onTogglePause(schedule)}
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
  accounts,
  accountName,
  categories,
  categoryMap,
  spaceById,
  money,
  signedMoney,
  busy,
  compact = false,
  onNavigateSpese,
  onPost,
  onSkip,
  onUpdate,
  onTogglePause,
  onDelete,
}: {
  title?: string
  dueItems: DueScheduleItem[]
  allSchedules: RecurringSchedule[]
  windowDays: UpcomingWindowDays
  onWindowDaysChange: (days: UpcomingWindowDays) => void
  today: string
  accounts?: readonly Account[]
  accountName: (id: string) => string
  categories?: readonly Category[]
  categoryMap?: ReadonlyMap<string, Category>
  spaceById: Map<string, Space>
  money: (cents: number) => string
  signedMoney: (cents: number) => string
  busy: boolean
  compact?: boolean
  onNavigateSpese?: () => void
  onPost: (schedule: RecurringSchedule, amountCents: number, updateDefault: boolean) => void
  onSkip: (schedule: RecurringSchedule) => void
  onUpdate?: (schedule: RecurringSchedule, patch: UpdateSchedulePatch, onSuccess?: () => void) => void
  onTogglePause: (schedule: RecurringSchedule) => void
  onDelete: (schedule: RecurringSchedule) => void
}) {
  const visibleDue = compact ? dueItems.slice(0, 4) : dueItems
  const overdueCount = dueItems.filter(item => item.status === 'overdue').length
  const dueIds = new Set(dueItems.map(item => item.schedule.id))
  const otherSchedules = allSchedules.filter(s => !dueIds.has(s.id))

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
            onChange={e => onWindowDaysChange(Number(e.target.value) as UpcomingWindowDays)}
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
          {compact
            ? (
              <>
                Nessuna scadenza ricorrente configurata.{' '}
                {onNavigateSpese && (
                  <button type="button" className="inline-nav-link" onClick={onNavigateSpese}>
                    Attiva «Rendi ricorrente» in Spese
                  </button>
                )}
              </>
            )
            : 'Nessuna scadenza ricorrente configurata. Attiva «Rendi ricorrente» nel modulo «Movimenti personali» per programmare affitto, bollette o stipendio.'}
        </p>
      ) : visibleDue.length === 0 ? (
        <p className="recurring-empty">
          Nessuna scadenza nei prossimi {windowDays} giorni.
        </p>
      ) : (
        <div className="recurring-list">
          {visibleDue.map(item => (
            <RecurringScheduleRow
              key={item.schedule.id}
              schedule={item.schedule}
              status={item.status}
              today={today}
              accounts={accounts}
              accountName={accountName}
              categories={categories}
              categoryMap={categoryMap}
              spaceById={spaceById}
              money={money}
              signedMoney={signedMoney}
              busy={busy}
              compact={compact}
              onPost={onPost}
              onSkip={onSkip}
              onUpdate={compact ? undefined : onUpdate}
              onTogglePause={onTogglePause}
              onDelete={onDelete}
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
          <summary>
            Altre ricorrenze programmate o in pausa ({otherSchedules.length})
          </summary>
          <div className="recurring-list">
            {otherSchedules.map(schedule => (
              <RecurringScheduleRow
                key={schedule.id}
                schedule={schedule}
                today={today}
                accounts={accounts}
                accountName={accountName}
                categories={categories}
                categoryMap={categoryMap}
                spaceById={spaceById}
                money={money}
                signedMoney={signedMoney}
                busy={busy}
                onPost={onPost}
                onSkip={onSkip}
                onUpdate={onUpdate}
                onTogglePause={onTogglePause}
                onDelete={onDelete}
              />
            ))}
          </div>
        </details>
      )}
    </section>
  )
}
