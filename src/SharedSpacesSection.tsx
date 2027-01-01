import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  DEFAULT_CURRENCY,
  accountCurrency,
  formatCents,
  formatIsoDateIt,
  isValidIsoDate,
} from './formatters'
import { DestructiveConfirm } from './DestructiveConfirm'
import { FormErrorSummary, FormField } from './FormField'
import type {
  Account,
  Ledger,
  Movement,
  RecurringFrequency,
  SharedExpense,
  Space,
  SplitMode,
  WeekendShift,
} from './ledgerVault'
import { deleteSpace } from './ledgerOperations'
import { RecurringFields } from './RecurringQueue'
import { addRecurringSchedule, createSharedSchedule } from './recurringSchedules'
import {
  LEGACY_OTHER_PARTICIPANT_ID,
  LOCAL_PARTICIPANT_ID,
  addSpaceParticipant,
  calculateEqualSplits,
  calculatePercentageSplits,
  computeSpaceBalances,
  createSpace,
  deleteSharedExpense,
  exportSpaceCsv,
  exportSpaceText,
  normalizeSpace,
  parseParticipantNames,
  parsePercentageBps,
  participantNameById,
  recordSettlement,
  recordSharedExpense,
  resolveExpenseSplits,
  todayIsoDate,
  updateSharedSpace,
  validateExactSplits,
  voidSettlement,
} from './sharedSpaces'
import type { SimplifiedTransfer } from './sharedSpaces'
import { useFieldErrors } from './useFieldErrors'
import { useFocusHandoff } from './useFocusHandoff'
import type { FieldErrors } from './useFieldErrors'

const money = formatCents
const signedMoney = (cents: number) => (cents > 0 ? `+${money(cents)}` : money(cents))

const splitModeLabels: Record<SplitMode, string> = {
  equal: 'Parti uguali',
  exact: 'Importi esatti',
  percentage: 'Percentuali',
}

function parsePositiveCents(
  value: string,
): { ok: true; value: number } | { ok: false; error: string } {
  const normalized = value.trim().replace(',', '.')
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(normalized)) {
    return { ok: false, error: 'Inserisci un importo valido con al massimo due decimali.' }
  }
  const cents = Math.round(Number(normalized) * 100)
  if (cents <= 0) {
    return { ok: false, error: 'Inserisci un importo maggiore di zero.' }
  }
  return { ok: true, value: cents }
}

function parseNonNegativeCents(
  value: string,
): { ok: true; value: number } | { ok: false; error: string } {
  const trimmed = value.trim()
  if (!trimmed) return { ok: true, value: 0 }
  const normalized = trimmed.replace(',', '.')
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(normalized)) {
    return { ok: false, error: 'Inserisci un importo valido (massimo due decimali).' }
  }
  return { ok: true, value: Math.round(Number(normalized) * 100) }
}

function centsToInputValue(cents: number): string {
  return (cents / 100).toFixed(2)
}

function slugifyFileName(name: string): string {
  const cleaned = name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return cleaned || 'spazio-condiviso'
}

function triggerDownload(content: string, fileName: string, mimeType: string) {
  const url = URL.createObjectURL(new Blob([content], { type: mimeType }))
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function buildEqualPercentageDefaults(participantIds: readonly string[]): Record<string, string> {
  if (participantIds.length === 0) return {}
  const base = Math.floor(10_000 / participantIds.length)
  const remainder = 10_000 % participantIds.length
  const map: Record<string, string> = {}
  participantIds.forEach((id, index) => {
    const bps = base + (index < remainder ? 1 : 0)
    map[id] = (bps / 100).toFixed(2).replace(/\.00$/, '')
  })
  return map
}

const createSpaceFieldLabels: Record<string, string> = {
  name: 'Spazio',
  members: 'Partecipanti',
}

const expenseFieldLabels: Record<string, string> = {
  date: 'Data',
  label: 'Descrizione',
  amount: 'Importo in EUR',
  splits: 'Ripartizione',
}

const settlementFieldLabels: Record<string, string> = {
  date: 'Data',
  parties: 'Partecipanti',
  amount: 'Importo in EUR',
}

type SaveLedgerFn = (
  update: (current: Ledger) => Ledger,
  noticeText?: string,
  onSuccess?: () => void,
) => void

function SpaceCard({
  space,
  accounts,
  movements,
  busy,
  onSaveLedger,
  onNotice,
  renderSpaceSchedules,
}: {
  space: Space
  accounts: readonly Account[]
  movements: readonly Movement[]
  busy: boolean
  onSaveLedger: SaveLedgerFn
  onNotice: (message: string) => void
  renderSpaceSchedules?: (spaceId: string) => ReactNode
}) {
  const normalized = useMemo(() => normalizeSpace(space), [space])
  const summary = useMemo(() => computeSpaceBalances(normalized), [normalized])
  const movementIdSet = useMemo(() => new Set(movements.map((m) => m.id)), [movements])
  const accountNameById = useMemo(() => new Map(accounts.map((a) => [a.id, a.name])), [accounts])

  const [editingSpace, setEditingSpace] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const deleteSpaceRef = useRef<HTMLButtonElement>(null)
  const deleteFocusHandoff = useFocusHandoff({
    targetRef: deleteSpaceRef,
    ready: !confirmingDelete && !busy,
  })
  const [editingExpenseId, setEditingExpenseId] = useState<string | null>(null)
  const editingExpense = normalized.expenses.find((e) => e.id === editingExpenseId)
  const [activeTab, setActiveTab] = useState<'expense' | 'settlement'>('expense')
  const expenseLabelRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (editingExpenseId && activeTab === 'expense') expenseLabelRef.current?.focus()
  }, [editingExpenseId, activeTab])
  const editingLinkedMovement = movements.find((m) => m.id === editingExpense?.linkedMovementId)
  const hasLinkedMovements = [...normalized.expenses, ...normalized.settlements].some(
    (entry) => entry.linkedMovementId && movementIdSet.has(entry.linkedMovementId),
  )
  const legacyParticipant = normalized.participants.find(
    (p) => p.id === LEGACY_OTHER_PARTICIPANT_ID,
  )

  // Add participant state
  const [newParticipant, setNewParticipant] = useState('')
  const [participantError, setParticipantError] = useState('')

  // Expense form state
  const expenseErrors = useFieldErrors()
  const [expDate, setExpDate] = useState(() => todayIsoDate())
  const [expLabel, setExpLabel] = useState('')
  const [expAmount, setExpAmount] = useState('')
  const [expPayer, setExpPayer] = useState(LOCAL_PARTICIPANT_ID)
  const [splitMode, setSplitMode] = useState<SplitMode>('equal')
  const [equalSelected, setEqualSelected] = useState<Record<string, boolean>>({})
  const [exactInputs, setExactInputs] = useState<Record<string, string>>({})
  const [pctInputs, setPctInputs] = useState<Record<string, string>>({})
  const [linkExpMovement, setLinkExpMovement] = useState(false)
  const [expAccountId, setExpAccountId] = useState(accounts[0]?.id ?? '')
  const [isRecurring, setIsRecurring] = useState(false)
  const [frequency, setFrequency] = useState<RecurringFrequency>('monthly')
  const [dayOfMonth, setDayOfMonth] = useState(() => Number(todayIsoDate().slice(8, 10)))
  const [weekendShift, setWeekendShift] = useState<WeekendShift>('none')

  // Settlement form state
  const settlementErrors = useFieldErrors()
  const defaultOtherId =
    normalized.participants.find((p) => p.id !== LOCAL_PARTICIPANT_ID)?.id ?? LOCAL_PARTICIPANT_ID
  const [setDate, setSetDate] = useState(() => todayIsoDate())
  const [setFrom, setSetFrom] = useState(defaultOtherId)
  const [setTo, setSetTo] = useState(LOCAL_PARTICIPANT_ID)
  const [setAmount, setSetAmount] = useState('')
  const [setNote, setSetNote] = useState('')
  const [linkSetMovement, setLinkSetMovement] = useState(false)
  const [setAccountId, setSetAccountId] = useState(accounts[0]?.id ?? '')

  // Inline confirmation state for deleting/voiding entries linked to personal movements
  const [confirmExpenseId, setConfirmExpenseId] = useState<string | null>(null)
  const [confirmSettlementId, setConfirmSettlementId] = useState<string | null>(null)

  const effectiveExpAccountId = accounts.some((a) => a.id === expAccountId)
    ? expAccountId
    : (accounts[0]?.id ?? '')
  const effectiveSetAccountId = accounts.some((a) => a.id === setAccountId)
    ? setAccountId
    : (accounts[0]?.id ?? '')

  const isParticipantChecked = (id: string) => equalSelected[id] ?? true

  const parsedExpTotal = useMemo(() => {
    const parsed = parsePositiveCents(expAmount)
    return parsed.ok ? parsed.value : null
  }, [expAmount])

  const liveSplitPreview = useMemo(() => {
    if (parsedExpTotal === null) return null
    if (splitMode === 'equal') {
      const selectedIds = normalized.participants
        .filter((p) => equalSelected[p.id] ?? true)
        .map((p) => p.id)
      const res = calculateEqualSplits(parsedExpTotal, selectedIds, expPayer)
      return res.ok ? res.splits : null
    }
    if (splitMode === 'exact') {
      const shares: { participantId: string; cents: number }[] = []
      for (const p of normalized.participants) {
        const parsed = parseNonNegativeCents(exactInputs[p.id] ?? '')
        if (!parsed.ok) return null
        shares.push({ participantId: p.id, cents: parsed.value })
      }
      const res = validateExactSplits(parsedExpTotal, shares)
      return res.ok ? res.splits : null
    }
    const pctEntries: { participantId: string; percentageBps: number }[] = []
    for (const p of normalized.participants) {
      const parsed = parsePercentageBps(pctInputs[p.id] ?? '0')
      if (!parsed.ok) return null
      pctEntries.push({ participantId: p.id, percentageBps: parsed.value })
    }
    const res = calculatePercentageSplits(parsedExpTotal, pctEntries, expPayer)
    return res.ok ? res.splits : null
  }, [
    parsedExpTotal,
    splitMode,
    normalized.participants,
    equalSelected,
    expPayer,
    exactInputs,
    pctInputs,
  ])

  const myPreviewShareCents = useMemo(
    () => liveSplitPreview?.find((s) => s.participantId === LOCAL_PARTICIPANT_ID)?.cents ?? null,
    [liveSplitPreview],
  )

  const exactRunningSum = useMemo(() => {
    let sum = 0
    for (const p of normalized.participants) {
      const parsed = parseNonNegativeCents(exactInputs[p.id] ?? '')
      if (parsed.ok) sum += parsed.value
    }
    return sum
  }, [normalized.participants, exactInputs])

  const pctRunningBps = useMemo(() => {
    let sum = 0
    for (const p of normalized.participants) {
      const parsed = parsePercentageBps(pctInputs[p.id] ?? '0')
      if (parsed.ok) sum += parsed.value
    }
    return sum
  }, [normalized.participants, pctInputs])

  function handleSplitModeChange(nextMode: SplitMode) {
    setSplitMode(nextMode)
    expenseErrors.clearField('splits')
    if (nextMode === 'percentage') {
      const hasAny = normalized.participants.some((p) => (pctInputs[p.id] ?? '').trim() !== '')
      if (!hasAny) {
        setPctInputs(buildEqualPercentageDefaults(normalized.participants.map((p) => p.id)))
      }
    }
    if (nextMode === 'exact' && parsedExpTotal !== null) {
      const hasAny = normalized.participants.some((p) => (exactInputs[p.id] ?? '').trim() !== '')
      if (!hasAny) {
        const eq = calculateEqualSplits(
          parsedExpTotal,
          normalized.participants.map((p) => p.id),
          expPayer,
        )
        if (eq.ok) {
          setExactInputs(
            Object.fromEntries(eq.splits.map((s) => [s.participantId, centsToInputValue(s.cents)])),
          )
        }
      }
    }
  }

  function handlePrefillSettlement(transfer: SimplifiedTransfer) {
    setActiveTab('settlement')
    setSetFrom(transfer.fromParticipantId)
    setSetTo(transfer.toParticipantId)
    setSetAmount(centsToInputValue(transfer.cents))
    setSetDate(todayIsoDate())
    setSetNote('')
    settlementErrors.clearAll()
  }

  function handleAddParticipant(event: React.FormEvent) {
    event.preventDefault()
    const result = addSpaceParticipant(normalized, newParticipant)
    if (!result.ok) {
      setParticipantError(result.error)
      return
    }
    setParticipantError('')
    onSaveLedger(
      (current) => ({
        ...current,
        spaces: current.spaces.map((s) => (s.id === normalized.id ? result.space : s)),
      }),
      `Partecipante «${result.participant.name}» aggiunto a ${normalized.name}.`,
      () => setNewParticipant(''),
    )
  }

  function resetExpenseForm() {
    setEditingExpenseId(null)
    setExpDate(todayIsoDate())
    setExpLabel('')
    setExpAmount('')
    setExpPayer(LOCAL_PARTICIPANT_ID)
    setSplitMode('equal')
    setExactInputs({})
    setPctInputs({})
    setEqualSelected({})
    setLinkExpMovement(false)
    setIsRecurring(false)
    expenseErrors.clearAll()
  }

  function setExpenseDate(next: string) {
    setExpDate(next)
    if (isValidIsoDate(next)) setDayOfMonth(Number(next.slice(8, 10)))
    expenseErrors.clearField('date')
  }

  function editExpense(expense: SharedExpense) {
    const splits = resolveExpenseSplits(expense, normalized.participants)
    const selectedIds = new Set(splits.map((s) => s.participantId))
    setEditingExpenseId(expense.id)
    setIsRecurring(false)
    setExpDate(expense.date ?? '')
    setExpLabel(expense.label)
    setExpAmount(centsToInputValue(expense.cents))
    setExpPayer(expense.payer)
    setSplitMode(expense.splitMode ?? 'equal')
    setEqualSelected(
      Object.fromEntries(normalized.participants.map((p) => [p.id, selectedIds.has(p.id)])),
    )
    setExactInputs(
      Object.fromEntries(splits.map((s) => [s.participantId, centsToInputValue(s.cents)])),
    )
    setPctInputs(
      expense.splitMode === 'percentage'
        ? Object.fromEntries(
            splits.map((s) => [s.participantId, ((s.percentageBps ?? 0) / 100).toFixed(2)]),
          )
        : {},
    )
    setLinkExpMovement(
      Boolean(expense.linkedMovementId && movementIdSet.has(expense.linkedMovementId)),
    )
    setConfirmExpenseId(null)
    expenseErrors.clearAll()
    setActiveTab('expense')
  }

  function handleSaveExpense(event: React.FormEvent) {
    event.preventDefault()
    const nextErrors: FieldErrors = {}
    const trimmedLabel = expLabel.trim()
    const parsedAmount = parsePositiveCents(expAmount)

    if (!expDate && (!editingExpense || editingExpense.date || linkExpMovement))
      nextErrors.date = 'Seleziona una data.'
    else if (expDate && !isValidIsoDate(expDate)) nextErrors.date = 'Inserisci una data valida.'
    if (!trimmedLabel) nextErrors.label = 'Inserisci una descrizione per la spesa.'
    if (!parsedAmount.ok) nextErrors.amount = parsedAmount.error

    if (isRecurring) {
      if (!isValidIsoDate(expDate))
        nextErrors.date = 'Seleziona una data valida per la prima scadenza.'
      if (Object.keys(nextErrors).length > 0 || !parsedAmount.ok) {
        expenseErrors.setErrors(nextErrors)
        return
      }
      const schedule = createSharedSchedule({
        spaceId: normalized.id,
        label: trimmedLabel,
        cents: parsedAmount.value,
        payer: expPayer,
        startDate: expDate,
        frequency,
        dayOfMonth,
        weekendShift,
      })
      expenseErrors.clearAll()
      onSaveLedger(
        (current) => addRecurringSchedule(current, schedule),
        `Spesa ricorrente «${trimmedLabel}» salvata (prossima scadenza: ${formatIsoDateIt(schedule.nextDueDate)}).`,
        resetExpenseForm,
      )
      return
    }

    let resolvedSplits = null as ReturnType<typeof calculateEqualSplits> | null
    if (parsedAmount.ok) {
      if (splitMode === 'equal') {
        const selectedIds = normalized.participants
          .filter((p) => equalSelected[p.id] ?? true)
          .map((p) => p.id)
        resolvedSplits = calculateEqualSplits(parsedAmount.value, selectedIds, expPayer)
      } else if (splitMode === 'exact') {
        const shares: { participantId: string; cents: number }[] = []
        let parseErr = ''
        for (const p of normalized.participants) {
          const parsed = parseNonNegativeCents(exactInputs[p.id] ?? '')
          if (!parsed.ok) {
            parseErr = `${p.name}: ${parsed.error}`
            break
          }
          shares.push({ participantId: p.id, cents: parsed.value })
        }
        resolvedSplits = parseErr
          ? { ok: false, error: parseErr }
          : validateExactSplits(parsedAmount.value, shares)
      } else {
        const entries: { participantId: string; percentageBps: number }[] = []
        let parseErr = ''
        for (const p of normalized.participants) {
          const parsed = parsePercentageBps(pctInputs[p.id] ?? '0')
          if (!parsed.ok) {
            parseErr = `${p.name}: ${parsed.error}`
            break
          }
          entries.push({ participantId: p.id, percentageBps: parsed.value })
        }
        resolvedSplits = parseErr
          ? { ok: false, error: parseErr }
          : calculatePercentageSplits(parsedAmount.value, entries, expPayer)
      }

      if (resolvedSplits && !resolvedSplits.ok) {
        nextErrors.splits = resolvedSplits.error
      }
    }

    if (
      Object.keys(nextErrors).length > 0 ||
      !parsedAmount.ok ||
      !resolvedSplits ||
      !resolvedSplits.ok
    ) {
      expenseErrors.setErrors(nextErrors)
      return
    }

    const finalSplits = resolvedSplits.splits
    const shouldLink =
      linkExpMovement &&
      Boolean(effectiveExpAccountId) &&
      (expPayer === LOCAL_PARTICIPANT_ID ||
        finalSplits.some((s) => s.participantId === LOCAL_PARTICIPANT_ID && s.cents > 0))
    expenseErrors.clearAll()
    onSaveLedger(
      (current) =>
        recordSharedExpense(current, {
          spaceId: normalized.id,
          expenseId: editingExpenseId ?? undefined,
          date: expDate || undefined,
          label: trimmedLabel,
          cents: parsedAmount.value,
          payer: expPayer,
          splitMode,
          splits: finalSplits,
          linkAccountId: shouldLink ? effectiveExpAccountId : undefined,
        }),
      editingExpense
        ? 'Spesa condivisa aggiornata.'
        : shouldLink
          ? 'Spesa condivisa salvata e collegata ai movimenti personali.'
          : 'Spesa condivisa salvata.',
      resetExpenseForm,
    )
  }

  function handleRecordSettlement(event: React.FormEvent) {
    event.preventDefault()
    const nextErrors: FieldErrors = {}
    const parsedAmount = parsePositiveCents(setAmount)
    if (!setDate) nextErrors.date = 'Seleziona una data.'
    else if (!isValidIsoDate(setDate)) nextErrors.date = 'Inserisci una data valida.'
    if (setFrom === setTo)
      nextErrors.parties = 'Chi paga e chi riceve devono essere due partecipanti diversi.'
    if (!parsedAmount.ok) nextErrors.amount = parsedAmount.error

    if (Object.keys(nextErrors).length > 0 || !parsedAmount.ok) {
      settlementErrors.setErrors(nextErrors)
      return
    }

    const involvesMe = setFrom === LOCAL_PARTICIPANT_ID || setTo === LOCAL_PARTICIPANT_ID
    const shouldLink = linkSetMovement && involvesMe && Boolean(effectiveSetAccountId)
    settlementErrors.clearAll()
    onSaveLedger(
      (current) =>
        recordSettlement(current, {
          spaceId: normalized.id,
          date: setDate,
          fromParticipantId: setFrom,
          toParticipantId: setTo,
          cents: parsedAmount.value,
          note: setNote,
          linkAccountId: shouldLink ? effectiveSetAccountId : undefined,
        }),
      shouldLink
        ? 'Regolamento registrato e collegato ai movimenti personali.'
        : 'Regolamento registrato.',
      () => {
        setSetAmount('')
        setSetNote('')
        setLinkSetMovement(false)
        settlementErrors.clearAll()
      },
    )
  }

  const sortedExpenses = useMemo(() => {
    return [...normalized.expenses].reverse()
  }, [normalized.expenses])

  const sortedSettlements = useMemo(() => {
    return [...normalized.settlements].reverse()
  }, [normalized.settlements])

  const settlementInvolvesMe = setFrom === LOCAL_PARTICIPANT_ID || setTo === LOCAL_PARTICIPANT_ID

  return (
    <article className="panel investment-panel shared-space-card">
      <div className="space-card-header">
        <div>
          <h2>{normalized.name}</h2>
          <div className="space-participants" aria-label="Partecipanti dello spazio">
            {normalized.participants.map((p) => (
              <span key={p.id} className={`space-chip${p.isLocal ? ' space-chip-local' : ''}`}>
                {p.name}
                {p.isLocal ? ' (tu)' : ''}
              </span>
            ))}
          </div>
        </div>
        <div className="space-export-actions">
          <button
            type="button"
            className="quiet-button"
            disabled={busy}
            onClick={() => {
              const csv = exportSpaceCsv(normalized)
              triggerDownload(
                csv,
                `${slugifyFileName(normalized.name)}.csv`,
                'text/csv;charset=utf-8',
              )
              onNotice(`Esportato CSV per «${normalized.name}».`)
            }}
          >
            Esporta CSV
          </button>
          <button
            type="button"
            className="quiet-button"
            disabled={busy}
            onClick={() => {
              const text = exportSpaceText(normalized, money)
              triggerDownload(
                text,
                `${slugifyFileName(normalized.name)}.txt`,
                'text/plain;charset=utf-8',
              )
              onNotice(`Esportato riepilogo testuale per «${normalized.name}».`)
            }}
          >
            Esporta testo
          </button>
        </div>
      </div>

      {editingSpace ? (
        <form
          className="inline-edit-form"
          onSubmit={(event) => {
            event.preventDefault()
            const data = new FormData(event.currentTarget)
            onSaveLedger(
              (current) =>
                updateSharedSpace(current, normalized.id, {
                  name: String(data.get('name') ?? ''),
                  legacyMember: legacyParticipant ? String(data.get('member') ?? '') : undefined,
                }),
              'Spazio condiviso aggiornato.',
              () => setEditingSpace(false),
            )
          }}
        >
          <label>
            Spazio
            <input name="name" defaultValue={normalized.name} maxLength={80} required />
          </label>
          {legacyParticipant && (
            <label>
              Partecipante
              <input name="member" defaultValue={legacyParticipant.name} maxLength={80} required />
            </label>
          )}
          <div className="inline-actions">
            <button type="submit" className="connect" disabled={busy}>
              Salva spazio
            </button>
            <button
              type="button"
              className="quiet-button"
              disabled={busy}
              onClick={() => setEditingSpace(false)}
            >
              Annulla
            </button>
          </div>
        </form>
      ) : confirmingDelete ? (
        <DestructiveConfirm
          title={`Eliminare lo spazio «${normalized.name}»?`}
          description={
            <p>
              Spese, regolamenti e saldi dello spazio vengono eliminati.
              {hasLinkedMovements
                ? ' I movimenti collegati restano in Spese come movimenti normali; quelli a 0,00 € vengono rimossi.'
                : ''}
            </p>
          }
          confirmLabel="Elimina spazio"
          cancelLabel="Annulla"
          busy={busy}
          onConfirm={() =>
            onSaveLedger(
              (current) => deleteSpace(current, normalized.id),
              hasLinkedMovements
                ? 'Spazio condiviso eliminato. I movimenti collegati restano in Spese come movimenti normali; quelli a 0,00 € sono stati rimossi.'
                : 'Spazio condiviso eliminato.',
            )
          }
          onCancel={() => {
            deleteFocusHandoff.arm()
            setConfirmingDelete(false)
          }}
        />
      ) : (
        <div className="inline-actions">
          <button
            type="button"
            className="quiet-button"
            disabled={busy}
            onClick={() => setEditingSpace(true)}
          >
            Modifica spazio
          </button>
          <button
            type="button"
            className="quiet-button danger-button"
            disabled={busy}
            ref={deleteSpaceRef}
            onClick={() => setConfirmingDelete(true)}
          >
            Elimina spazio
          </button>
        </div>
      )}

      <form className="space-add-member-form" noValidate onSubmit={handleAddParticipant}>
        <label className="space-inline-label">
          <span>Aggiungi partecipante</span>
          <input
            value={newParticipant}
            maxLength={80}
            placeholder="Es. Marco"
            onChange={(e) => {
              setNewParticipant(e.target.value)
              if (participantError) setParticipantError('')
            }}
          />
        </label>
        <button type="submit" className="quiet-button" disabled={busy}>
          Aggiungi
        </button>
        {participantError && (
          <p role="alert" className="space-inline-error">
            {participantError}
          </p>
        )}
      </form>

      <div className="space-balances-panel">
        <p
          className={`space-my-balance${summary.myNetCents > 0 ? ' positive' : summary.myNetCents < 0 ? ' negative' : ''}`}
        >
          {summary.myNetCents === 0
            ? 'Il tuo saldo è in pari'
            : summary.myNetCents > 0
              ? `Devi ricevere ${money(summary.myNetCents)}`
              : `Devi ${money(-summary.myNetCents)}`}
        </p>

        <div className="space-balance-grid">
          {summary.balances.map((b) => (
            <div key={b.participantId} className="space-balance-pill">
              <span>{b.name}</span>
              <strong className={b.cents > 0 ? 'positive' : b.cents < 0 ? 'negative' : ''}>
                {signedMoney(b.cents)}
              </strong>
            </div>
          ))}
        </div>

        <div className="space-transfers">
          <h3>Pagamenti suggeriti</h3>
          {summary.simplifiedTransfers.length === 0 ? (
            <p className="space-muted">Tutti i saldi sono in pari.</p>
          ) : (
            <ul className="space-transfer-list">
              {summary.simplifiedTransfers.map((transfer) => (
                <li
                  key={`${transfer.fromParticipantId}-${transfer.toParticipantId}`}
                  className="space-transfer-item"
                >
                  <span>
                    <strong>{transfer.fromName}</strong> deve{' '}
                    <strong>{money(transfer.cents)}</strong> a <strong>{transfer.toName}</strong>
                  </span>
                  <button
                    type="button"
                    className="quiet-button"
                    disabled={busy}
                    onClick={() => handlePrefillSettlement(transfer)}
                  >
                    Regola
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="space-tabs" role="tablist" aria-label={`Azioni per ${normalized.name}`}>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'expense'}
          className={`space-tab${activeTab === 'expense' ? ' active' : ''}`}
          onClick={() => setActiveTab('expense')}
        >
          Nuova spesa
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'settlement'}
          className={`space-tab${activeTab === 'settlement' ? ' active' : ''}`}
          onClick={() => setActiveTab('settlement')}
        >
          Registra regolamento
        </button>
      </div>

      {activeTab === 'expense' && (
        <form className="space-entry-form" noValidate onSubmit={handleSaveExpense}>
          <FormErrorSummary
            errors={expenseErrors.errors}
            fieldLabels={expenseFieldLabels}
            fieldId={expenseErrors.fieldId}
            submitCount={expenseErrors.submitCount}
          />
          <div className="space-form-grid">
            <FormField
              label={isRecurring ? 'Prima scadenza' : 'Data'}
              id={expenseErrors.fieldId('date')}
              error={expenseErrors.errors.date}
            >
              {(props) => (
                <input
                  {...props}
                  type="date"
                  value={expDate}
                  required={!editingExpense || Boolean(editingExpense.date) || linkExpMovement}
                  onChange={(e) => setExpenseDate(e.target.value)}
                />
              )}
            </FormField>
            <FormField
              label="Descrizione"
              id={expenseErrors.fieldId('label')}
              error={expenseErrors.errors.label}
            >
              {(props) => (
                <input
                  {...props}
                  ref={expenseLabelRef}
                  value={expLabel}
                  maxLength={120}
                  required
                  placeholder="Es. Cena pizzeria"
                  onChange={(e) => {
                    setExpLabel(e.target.value)
                    expenseErrors.clearField('label')
                  }}
                />
              )}
            </FormField>
            <FormField
              label="Importo in EUR"
              id={expenseErrors.fieldId('amount')}
              error={expenseErrors.errors.amount}
            >
              {(props) => (
                <input
                  {...props}
                  value={expAmount}
                  required
                  inputMode="decimal"
                  placeholder="0,00"
                  onChange={(e) => {
                    setExpAmount(e.target.value)
                    expenseErrors.clearField('amount')
                    expenseErrors.clearField('splits')
                  }}
                />
              )}
            </FormField>
            <FormField label="Pagato da" id={expenseErrors.fieldId('payer')}>
              {(props) => (
                <select {...props} value={expPayer} onChange={(e) => setExpPayer(e.target.value)}>
                  {normalized.participants.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}
            </FormField>
            {!isRecurring && (
              <FormField label="Modalità di divisione" id={expenseErrors.fieldId('splitMode')}>
                {(props) => (
                  <select
                    {...props}
                    value={splitMode}
                    onChange={(e) => handleSplitModeChange(e.target.value as SplitMode)}
                  >
                    <option value="equal">Parti uguali</option>
                    <option value="exact">Importi esatti</option>
                    <option value="percentage">Percentuali</option>
                  </select>
                )}
              </FormField>
            )}
          </div>

          {isRecurring ? (
            <p className="space-muted">
              Le spese ricorrenti sono divise in parti uguali tra i partecipanti presenti alla
              registrazione di ogni scadenza.
            </p>
          ) : (
            <div className="space-splits-box" id={expenseErrors.fieldId('splits')}>
              <div className="space-splits-header">
                <strong>Ripartizione ({splitModeLabels[splitMode]})</strong>
                {splitMode === 'exact' && parsedExpTotal !== null && (
                  <span
                    className={
                      exactRunningSum === parsedExpTotal ? 'space-status-ok' : 'space-status-warn'
                    }
                  >
                    Somma: {money(exactRunningSum)} / {money(parsedExpTotal)}
                  </span>
                )}
                {splitMode === 'percentage' && (
                  <span
                    className={pctRunningBps === 10_000 ? 'space-status-ok' : 'space-status-warn'}
                  >
                    Totale: {(pctRunningBps / 100).toFixed(2).replace(/\.00$/, '')}% / 100%
                  </span>
                )}
              </div>

              {splitMode === 'equal' && (
                <div className="space-equal-list">
                  {normalized.participants.map((p) => {
                    const checked = isParticipantChecked(p.id)
                    const share = liveSplitPreview?.find((s) => s.participantId === p.id)
                    return (
                      <label key={p.id} className="space-equal-row">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            setEqualSelected((prev) => ({ ...prev, [p.id]: e.target.checked }))
                            expenseErrors.clearField('splits')
                          }}
                        />
                        <span>{p.name}</span>
                        {share && (
                          <strong className="space-share-preview">{money(share.cents)}</strong>
                        )}
                      </label>
                    )
                  })}
                </div>
              )}

              {splitMode === 'exact' && (
                <div className="space-custom-splits">
                  {normalized.participants.map((p) => (
                    <label key={p.id} className="space-custom-split-row">
                      <span>{p.name}</span>
                      <input
                        inputMode="decimal"
                        placeholder="0,00"
                        value={exactInputs[p.id] ?? ''}
                        onChange={(e) => {
                          setExactInputs((prev) => ({ ...prev, [p.id]: e.target.value }))
                          expenseErrors.clearField('splits')
                        }}
                      />
                    </label>
                  ))}
                </div>
              )}

              {splitMode === 'percentage' && (
                <div className="space-custom-splits">
                  {normalized.participants.map((p) => {
                    const share = liveSplitPreview?.find((s) => s.participantId === p.id)
                    return (
                      <label key={p.id} className="space-custom-split-row">
                        <span>
                          {p.name} {share ? `(${money(share.cents)})` : ''}
                        </span>
                        <div className="space-pct-wrap">
                          <input
                            inputMode="decimal"
                            placeholder="0"
                            value={pctInputs[p.id] ?? ''}
                            onChange={(e) => {
                              setPctInputs((prev) => ({ ...prev, [p.id]: e.target.value }))
                              expenseErrors.clearField('splits')
                            }}
                          />
                          <span>%</span>
                        </div>
                      </label>
                    )
                  })}
                </div>
              )}

              {expenseErrors.errors.splits && (
                <p role="alert" className="space-inline-error">
                  {expenseErrors.errors.splits}
                </p>
              )}
            </div>
          )}

          {accounts.length > 0 && !isRecurring && (
            <div className="space-link-box">
              <label className="csv-checkbox">
                <input
                  type="checkbox"
                  checked={linkExpMovement}
                  disabled={
                    Boolean(editingLinkedMovement) ||
                    (expPayer !== LOCAL_PARTICIPANT_ID && myPreviewShareCents === 0)
                  }
                  onChange={(e) => setLinkExpMovement(e.target.checked)}
                />
                <span>
                  Registra il movimento in Spese
                  {myPreviewShareCents !== null
                    ? ` (quota personale ${money(myPreviewShareCents)})`
                    : ''}
                </span>
              </label>
              {linkExpMovement && !editingLinkedMovement && (
                <label className="space-account-select">
                  <span>Conto personale</span>
                  <select
                    value={effectiveExpAccountId}
                    onChange={(e) => setExpAccountId(e.target.value)}
                  >
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          )}

          {!editingExpense && (
            <RecurringFields
              enabled={isRecurring}
              onToggle={(next) => {
                setIsRecurring(next)
                expenseErrors.clearAll()
              }}
              frequency={frequency}
              onFrequencyChange={setFrequency}
              dayOfMonth={dayOfMonth}
              onDayOfMonthChange={setDayOfMonth}
              weekendShift={weekendShift}
              onWeekendShiftChange={setWeekendShift}
              idPrefix={`space-${normalized.id}`}
            />
          )}

          <div className="form-submit-slot">
            <button type="submit" className="connect" disabled={busy}>
              {editingExpense
                ? 'Salva spesa'
                : isRecurring
                  ? 'Salva spesa ricorrente'
                  : 'Aggiungi spesa'}
            </button>
            {editingExpense && (
              <button
                type="button"
                className="quiet-button"
                disabled={busy}
                onClick={resetExpenseForm}
              >
                Annulla modifica
              </button>
            )}
          </div>
        </form>
      )}

      {activeTab === 'settlement' && (
        <form className="space-entry-form" noValidate onSubmit={handleRecordSettlement}>
          <FormErrorSummary
            errors={settlementErrors.errors}
            fieldLabels={settlementFieldLabels}
            fieldId={settlementErrors.fieldId}
            submitCount={settlementErrors.submitCount}
          />
          <div className="space-form-grid">
            <FormField
              label="Data"
              id={settlementErrors.fieldId('date')}
              error={settlementErrors.errors.date}
            >
              {(props) => (
                <input
                  {...props}
                  type="date"
                  value={setDate}
                  required
                  onChange={(e) => {
                    setSetDate(e.target.value)
                    settlementErrors.clearField('date')
                  }}
                />
              )}
            </FormField>
            <FormField
              label="Chi paga"
              id={settlementErrors.fieldId('parties')}
              error={settlementErrors.errors.parties}
            >
              {(props) => (
                <select
                  {...props}
                  value={setFrom}
                  onChange={(e) => {
                    setSetFrom(e.target.value)
                    settlementErrors.clearField('parties')
                  }}
                >
                  {normalized.participants.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}
            </FormField>
            <FormField label="Chi riceve" id={settlementErrors.fieldId('to')}>
              {(props) => (
                <select
                  {...props}
                  value={setTo}
                  onChange={(e) => {
                    setSetTo(e.target.value)
                    settlementErrors.clearField('parties')
                  }}
                >
                  {normalized.participants.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}
            </FormField>
            <FormField
              label="Importo in EUR"
              id={settlementErrors.fieldId('amount')}
              error={settlementErrors.errors.amount}
            >
              {(props) => (
                <input
                  {...props}
                  value={setAmount}
                  required
                  inputMode="decimal"
                  placeholder="0,00"
                  onChange={(e) => {
                    setSetAmount(e.target.value)
                    settlementErrors.clearField('amount')
                  }}
                />
              )}
            </FormField>
            <FormField label="Nota (opzionale)" id={settlementErrors.fieldId('note')}>
              {(props) => (
                <input
                  {...props}
                  value={setNote}
                  maxLength={120}
                  placeholder="Es. Bonifico, Satispay"
                  onChange={(e) => setSetNote(e.target.value)}
                />
              )}
            </FormField>
          </div>

          {accounts.length > 0 && settlementInvolvesMe && (
            <div className="space-link-box">
              <label className="csv-checkbox">
                <input
                  type="checkbox"
                  checked={linkSetMovement}
                  onChange={(e) => setLinkSetMovement(e.target.checked)}
                />
                <span>
                  {setTo === LOCAL_PARTICIPANT_ID
                    ? 'Registra il rimborso ricevuto come entrata in Spese'
                    : 'Registra il regolamento inviato come uscita in Spese'}
                </span>
              </label>
              {linkSetMovement && (
                <label className="space-account-select">
                  <span>Conto personale</span>
                  <select
                    value={effectiveSetAccountId}
                    onChange={(e) => setSetAccountId(e.target.value)}
                  >
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          )}

          <div className="form-submit-slot">
            <button type="submit" className="connect" disabled={busy}>
              Registra regolamento
            </button>
          </div>
        </form>
      )}

      {renderSpaceSchedules?.(normalized.id)}

      <div className="space-history-section">
        <h3>Spese condivise ({sortedExpenses.length})</h3>
        {sortedExpenses.length === 0 ? (
          <p className="space-muted">Nessuna spesa registrata in questo spazio.</p>
        ) : (
          <ul className="space-entry-list">
            {sortedExpenses.map((expense) => {
              const payerName = participantNameById(normalized, expense.payer)
              const splits = resolveExpenseSplits(expense, normalized.participants)
              const hasActiveLink = Boolean(
                expense.linkedMovementId && movementIdSet.has(expense.linkedMovementId),
              )
              const onlyMyShare =
                hasActiveLink &&
                movements.find((m) => m.id === expense.linkedMovementId)?.cents === 0
              const linkedAccName = expense.linkedAccountId
                ? accountNameById.get(expense.linkedAccountId)
                : undefined
              const mode = expense.splitMode ?? 'equal'
              return (
                <li key={expense.id} className="space-entry-item">
                  <div className="space-entry-main">
                    <div className="space-entry-title">
                      {expense.date && <span className="space-entry-date">{expense.date}</span>}
                      <strong>{expense.label}</strong>
                      <span>· {money(expense.cents)}</span>
                      <span className="space-mode-badge">{splitModeLabels[mode]}</span>
                      {hasActiveLink && (
                        <span className="space-link-badge">
                          Collegata a Spese{linkedAccName ? ` (${linkedAccName})` : ''}
                        </span>
                      )}
                    </div>
                    <div className="space-entry-detail">
                      Pagato da {payerName} · Quote:{' '}
                      {splits
                        .map(
                          (s) =>
                            `${participantNameById(normalized, s.participantId)} ${money(s.cents)}`,
                        )
                        .join(', ')}
                    </div>
                  </div>
                  <div className="space-entry-actions">
                    <button
                      type="button"
                      className="quiet-button"
                      disabled={busy}
                      aria-label={`Modifica spesa ${expense.label}`}
                      onClick={() => editExpense(expense)}
                    >
                      Modifica
                    </button>
                    <button
                      type="button"
                      className="rollback-button"
                      disabled={busy}
                      onClick={() => {
                        if (hasActiveLink) {
                          setConfirmExpenseId(expense.id)
                        } else {
                          onSaveLedger(
                            (current) =>
                              deleteSharedExpense(current, normalized.id, expense.id, false),
                            `Spesa «${expense.label}» eliminata.`,
                          )
                        }
                      }}
                    >
                      Elimina
                    </button>
                  </div>
                  {confirmExpenseId === expense.id && (
                    <div className="space-confirm-bar" role="alert">
                      <p>
                        {onlyMyShare
                          ? 'Ha pagato un altro: il movimento collegato in Spese è a 0,00 € e contiene solo la tua quota. Eliminando la spesa viene rimosso anche il movimento.'
                          : 'Questa spesa è collegata a un movimento personale in Spese. Vuoi rimuovere anche il movimento collegato? Se lo mantieni diventa un movimento normale, contato per intero.'}
                      </p>
                      <div className="space-confirm-actions">
                        <button
                          type="button"
                          className="rollback-button"
                          disabled={busy}
                          onClick={() => {
                            setConfirmExpenseId(null)
                            onSaveLedger(
                              (current) =>
                                deleteSharedExpense(current, normalized.id, expense.id, true),
                              `Spesa «${expense.label}» e movimento collegato eliminati.`,
                            )
                          }}
                        >
                          Elimina entrambi
                        </button>
                        {!onlyMyShare && (
                          <button
                            type="button"
                            className="quiet-button"
                            disabled={busy}
                            onClick={() => {
                              setConfirmExpenseId(null)
                              onSaveLedger(
                                (current) =>
                                  deleteSharedExpense(current, normalized.id, expense.id, false),
                                `Spesa «${expense.label}» eliminata (movimento personale mantenuto).`,
                              )
                            }}
                          >
                            Mantieni movimento personale
                          </button>
                        )}
                        <button
                          type="button"
                          className="quiet-button"
                          onClick={() => setConfirmExpenseId(null)}
                        >
                          Annulla
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </div>

      {sortedSettlements.length > 0 && (
        <div className="space-history-section">
          <h3>Regolamenti ({sortedSettlements.length})</h3>
          <ul className="space-entry-list">
            {sortedSettlements.map((settlement) => {
              const fromName = participantNameById(normalized, settlement.fromParticipantId)
              const toName = participantNameById(normalized, settlement.toParticipantId)
              const isVoided = Boolean(settlement.voidedAt)
              const hasActiveLink = Boolean(
                settlement.linkedMovementId && movementIdSet.has(settlement.linkedMovementId),
              )
              const linkedAccName = settlement.linkedAccountId
                ? accountNameById.get(settlement.linkedAccountId)
                : undefined
              return (
                <li
                  key={settlement.id}
                  className={`space-entry-item${isVoided ? ' space-entry-voided' : ''}`}
                >
                  <div className="space-entry-main">
                    <div className="space-entry-title">
                      <span className="space-entry-date">{settlement.date}</span>
                      <strong>
                        {fromName} → {toName}
                      </strong>
                      <span>· {money(settlement.cents)}</span>
                      {isVoided ? (
                        <span className="space-void-badge">Annullato</span>
                      ) : (
                        <span className="space-mode-badge">Regolamento</span>
                      )}
                      {hasActiveLink && !isVoided && (
                        <span className="space-link-badge">
                          Collegato a Spese{linkedAccName ? ` (${linkedAccName})` : ''}
                        </span>
                      )}
                    </div>
                    {settlement.note && (
                      <div className="space-entry-detail">Nota: {settlement.note}</div>
                    )}
                  </div>
                  {!isVoided && (
                    <div className="space-entry-actions">
                      <button
                        type="button"
                        className="rollback-button"
                        disabled={busy}
                        onClick={() => {
                          if (hasActiveLink) {
                            setConfirmSettlementId(settlement.id)
                          } else {
                            onSaveLedger(
                              (current) =>
                                voidSettlement(current, normalized.id, settlement.id, false),
                              'Regolamento annullato e saldo ripristinato.',
                            )
                          }
                        }}
                      >
                        Annulla regolamento
                      </button>
                    </div>
                  )}
                  {confirmSettlementId === settlement.id && (
                    <div className="space-confirm-bar" role="alert">
                      <p>
                        Questo regolamento è collegato a un movimento personale in Spese. Vuoi
                        rimuovere anche il movimento collegato? Se lo mantieni diventa un movimento
                        normale, contato per intero.
                      </p>
                      <div className="space-confirm-actions">
                        <button
                          type="button"
                          className="rollback-button"
                          disabled={busy}
                          onClick={() => {
                            setConfirmSettlementId(null)
                            onSaveLedger(
                              (current) =>
                                voidSettlement(current, normalized.id, settlement.id, true),
                              'Regolamento annullato e movimento collegato rimosso.',
                            )
                          }}
                        >
                          Annulla e rimuovi movimento
                        </button>
                        <button
                          type="button"
                          className="quiet-button"
                          disabled={busy}
                          onClick={() => {
                            setConfirmSettlementId(null)
                            onSaveLedger(
                              (current) =>
                                voidSettlement(current, normalized.id, settlement.id, false),
                              'Regolamento annullato (movimento personale mantenuto).',
                            )
                          }}
                        >
                          Mantieni movimento personale
                        </button>
                        <button
                          type="button"
                          className="quiet-button"
                          onClick={() => setConfirmSettlementId(null)}
                        >
                          Chiudi
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </article>
  )
}

export function SharedSpacesSection({
  ledger,
  busy,
  onSaveLedger,
  onNotice,
  renderSpaceSchedules,
}: {
  ledger: Ledger
  busy: boolean
  onSaveLedger: SaveLedgerFn
  onNotice: (message: string) => void
  renderSpaceSchedules?: (spaceId: string) => ReactNode
}) {
  const spaceErrors = useFieldErrors()
  const [spaceName, setSpaceName] = useState('')
  const [membersInput, setMembersInput] = useState('')
  // Shared amounts are in EUR: a movement on an account in another currency would be wrong.
  const euroAccounts = useMemo(
    () => ledger.accounts.filter((a) => accountCurrency(a) === DEFAULT_CURRENCY),
    [ledger.accounts],
  )

  return (
    <>
      <article className="panel investment-panel">
        <h2>Spazi condivisi locali</h2>
        <p>
          Gestisci spese condivise tra due o più partecipanti con divisione uguale, importi esatti o
          percentuali, semplificazione dei debiti, regolamenti reversibili e collegamento opzionale
          ai movimenti personali.
        </p>
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            const trimmedName = spaceName.trim()
            const parsedMembers = parseParticipantNames(membersInput)
            const nextErrors: FieldErrors = {}
            if (!trimmedName) nextErrors.name = 'Inserisci il nome dello spazio.'
            if (!parsedMembers.ok) nextErrors.members = parsedMembers.error
            if (Object.keys(nextErrors).length > 0 || !parsedMembers.ok) {
              spaceErrors.setErrors(nextErrors)
              return
            }
            spaceErrors.clearAll()
            const created = createSpace(trimmedName, parsedMembers.names)
            onSaveLedger(
              (current) => ({ ...current, spaces: [...current.spaces, created] }),
              `Spazio «${created.name}» creato con ${created.participants.length} partecipanti.`,
              () => {
                setSpaceName('')
                setMembersInput('')
                spaceErrors.clearAll()
              },
            )
          }}
        >
          <FormErrorSummary
            errors={spaceErrors.errors}
            fieldLabels={createSpaceFieldLabels}
            fieldId={spaceErrors.fieldId}
            submitCount={spaceErrors.submitCount}
          />
          <FormField
            label="Spazio"
            id={spaceErrors.fieldId('name')}
            error={spaceErrors.errors.name}
          >
            {(props) => (
              <input
                {...props}
                name="name"
                value={spaceName}
                maxLength={80}
                required
                placeholder="Es. Casa, Cena amici, Viaggio"
                onChange={(e) => {
                  setSpaceName(e.target.value)
                  spaceErrors.clearField('name')
                }}
              />
            )}
          </FormField>
          <FormField
            label="Partecipanti oltre a te (separati da virgola)"
            id={spaceErrors.fieldId('members')}
            error={spaceErrors.errors.members}
          >
            {(props) => (
              <input
                {...props}
                name="members"
                value={membersInput}
                maxLength={240}
                required
                placeholder="Es. Alex, Sam, Sara"
                onChange={(e) => {
                  setMembersInput(e.target.value)
                  spaceErrors.clearField('members')
                }}
              />
            )}
          </FormField>
          <div className="form-submit-slot">
            <button type="submit" className="connect" disabled={busy}>
              Crea spazio
            </button>
          </div>
        </form>
      </article>

      {ledger.spaces.map((space) => (
        <SpaceCard
          key={space.id}
          space={space}
          accounts={euroAccounts}
          movements={ledger.movements}
          busy={busy}
          onSaveLedger={onSaveLedger}
          onNotice={onNotice}
          renderSpaceSchedules={renderSpaceSchedules}
        />
      ))}
    </>
  )
}
