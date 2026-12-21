import { useState } from 'react'
import { FormField } from './FormField'
import { Icon } from './Icon'
import type { RecurringFrequency, RecurringSchedule, Space, WeekendShift } from './ledgerVault'
import { useFieldErrors } from './useFieldErrors'
import {
  formatCentsInput,
  formatDueRelativeLabel,
  formatFrequencyLabel,
  scheduleSignedCents,
} from './recurringSchedules'
import type { DueScheduleItem, UpcomingWindowDays } from './recurringSchedules'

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
  accountName,
  spaceById,
  money,
  signedMoney,
  busy,
  compact = false,
  onPost,
  onSkip,
  onTogglePause,
  onDelete,
}: {
  schedule: RecurringSchedule
  status?: DueScheduleItem['status']
  today: string
  accountName: (id: string) => string
  spaceById: Map<string, Space>
  money: (cents: number) => string
  signedMoney: (cents: number) => string
  busy: boolean
  compact?: boolean
  onPost: (schedule: RecurringSchedule, amountCents: number, updateDefault: boolean) => void
  onSkip: (schedule: RecurringSchedule) => void
  onTogglePause?: (schedule: RecurringSchedule) => void
  onDelete?: (schedule: RecurringSchedule) => void
}) {
  const defaultInput = formatCentsInput(schedule.cents)
  const [amountInput, setAmountInput] = useState(defaultInput)
  const [lastDefaultCents, setLastDefaultCents] = useState(schedule.cents)
  const [updateDefault, setUpdateDefault] = useState(false)
  const amountErrors = useFieldErrors()

  if (lastDefaultCents !== schedule.cents) {
    setLastDefaultCents(schedule.cents)
    setAmountInput(defaultInput)
    setUpdateDefault(false)
    amountErrors.clearAll()
  }

  const parsedInline = parseScheduleAmountCents(amountInput)
  const isModified = parsedInline.ok && parsedInline.value !== schedule.cents
  const signedCents = scheduleSignedCents(schedule)

  const contextLabel = schedule.scope === 'personal'
    ? schedule.kind === 'transfer' && schedule.targetAccount
      ? `${accountName(schedule.account)} → ${accountName(schedule.targetAccount)}`
      : accountName(schedule.account)
    : (() => {
        const space = spaceById.get(schedule.spaceId)
        const payerLabel = schedule.payer === 'me' ? 'Io' : (space?.member ?? 'Altro')
        return `${space?.name ?? 'Spazio condiviso'} · ${payerLabel}`
      })()

  const dueText = formatDueRelativeLabel(schedule.nextDueDate, today)

  function handlePostClick() {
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
    <div className={`recurring-row recurring-queue-row${status === 'overdue' ? ' is-overdue' : ''}${schedule.paused ? ' is-paused' : ''}`}>
      <div className="recurring-row-info">
        <div className="recurring-row-title-line">
          <strong>{schedule.label}</strong>
          {status === 'overdue' && !schedule.paused && <span className="recurring-badge recurring-badge-overdue">Scaduta</span>}
          {schedule.paused && <span className="recurring-badge recurring-badge-paused">In pausa</span>}
        </div>
        <small>
          {contextLabel} · {formatFrequencyLabel(schedule.frequency)} · {dueText}
        </small>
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
          <FormField
            compact
            hideLabel
            label={`Importo per ${schedule.label}`}
            id={amountErrors.fieldId('amount')}
            error={amountErrors.errors.amount}
          >
            {props => (
              <input
                {...props}
                type="text"
                inputMode="decimal"
                className="recurring-amount-input"
                value={amountInput}
                onChange={e => {
                  setAmountInput(e.target.value)
                  amountErrors.clearField('amount')
                }}
                disabled={busy}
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
                disabled={busy}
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
}: {
  title?: string
  dueItems: DueScheduleItem[]
  allSchedules: RecurringSchedule[]
  windowDays: UpcomingWindowDays
  onWindowDaysChange: (days: UpcomingWindowDays) => void
  today: string
  accountName: (id: string) => string
  spaceById: Map<string, Space>
  money: (cents: number) => string
  signedMoney: (cents: number) => string
  busy: boolean
  compact?: boolean
  onNavigateSpese?: () => void
  onPost: (schedule: RecurringSchedule, amountCents: number, updateDefault: boolean) => void
  onSkip: (schedule: RecurringSchedule) => void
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
              accountName={accountName}
              spaceById={spaceById}
              money={money}
              signedMoney={signedMoney}
              busy={busy}
              compact={compact}
              onPost={onPost}
              onSkip={onSkip}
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
                accountName={accountName}
                spaceById={spaceById}
                money={money}
                signedMoney={signedMoney}
                busy={busy}
                onPost={onPost}
                onSkip={onSkip}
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
