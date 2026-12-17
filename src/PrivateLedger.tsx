import { nativeStorage } from './vaultStorage'
import { applyImportBatch, rollbackImportBatch } from './historyImport'
import { CsvImportWizard } from './CsvImportWizard'
import { LocalCopilot } from './LocalCopilot'
import { PaginatedList } from './PaginatedList'
import { useId, useMemo, useRef, useState } from 'react'
import { formatCents } from './formatters'
import { encryptedBackup } from './ledgerVault'
import type { Account, AccountClassification, AccountSubtype, Ledger, Movement, Space, unlockVault } from './ledgerVault'
import { buildAccountMovementTotals, buildAccountNames, buildPrivateLedgerCopilotContext, derivePeriodMovements } from './privateLedgerDerivations'
import {
  ACCOUNT_CLASSIFICATION_LABELS,
  ACCOUNT_SUBTYPE_LABELS,
  computeNetWorth,
  defaultClassificationForProvider,
  formatIsoDateIt,
  getAccountClassification,
  spaceNetBalanceCents,
} from './netWorth'
import type { InvestmentAccountSummary, NetWorthSummary, NetWorthTrendPoint } from './netWorth'
import { FormErrorSummary, FormField } from './FormField'
import { useFieldErrors } from './useFieldErrors'
import type { FieldErrors } from './useFieldErrors'
import './PrivateLedger.css'

type Vault = Awaited<ReturnType<typeof unlockVault>>
const money = formatCents
const signedMoney = (cents: number) => (cents > 0 ? `+${money(cents)}` : money(cents))
const pctFormatter = new Intl.NumberFormat('it-IT', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const signedPct = (pct: number) => {
  const formatted = pctFormatter.format(Math.abs(pct))
  if (pct > 0) return `+${formatted}%`
  if (pct < 0) return `-${formatted}%`
  return `${formatted}%`
}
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
function formatTrendProvenance(netWorth: NetWorthSummary): string {
  const notes: string[] = []
  if (netWorth.trend.hasConstantInvestments) notes.push('investimenti')
  if (netWorth.trend.hasConstantSharedSpaces) notes.push('spazi condivisi')
  if (notes.length === 0) return 'Calcolato da movimenti registrati'
  return `Calcolato da movimenti registrati · ${notes.join(' e ')} al valore attuale`
}
function formatLiabilityDetail(netWorth: NetWorthSummary, accounts: readonly Account[]): string {
  const parts: string[] = []
  if (netWorth.liabilityAccountCount > 0) {
    const liabilityAccounts = accounts.filter(a => getAccountClassification(a) === 'liability')
    const allCards = liabilityAccounts.length > 0 && liabilityAccounts.every(a => a.subtype === 'credit_card')
    const noun = allCards
      ? (netWorth.liabilityAccountCount === 1 ? 'carta' : 'carte')
      : (netWorth.liabilityAccountCount === 1 ? 'conto' : 'conti')
    const providers = netWorth.liabilityAccountProviders.length > 0
      ? ` · ${netWorth.liabilityAccountProviders.join(', ')}`
      : ''
    parts.push(`${netWorth.liabilityAccountCount} ${noun}${providers}`)
  }
  if (netWorth.overdraftAccountCount > 0) {
    parts.push(
      netWorth.overdraftAccountCount === 1
        ? '1 conto in scoperto'
        : `${netWorth.overdraftAccountCount} conti in scoperto`,
    )
  }
  if (netWorth.negativeSharedSpaceCount > 0) {
    parts.push(
      netWorth.negativeSharedSpaceCount === 1
        ? '1 spazio condiviso da saldare'
        : `${netWorth.negativeSharedSpaceCount} spazi condivisi da saldare`,
    )
  }
  return parts.length > 0 ? parts.join(' · ') : 'Nessuna passività registrata'
}
function buildSparklineGeometry(points: readonly NetWorthTrendPoint[]) {
  const padX = 8
  const width = 260
  const topY = 8
  const bottomY = 58
  const baselineY = 64
  const spanX = width - padX * 2
  const values = points.map(p => p.netWorthCents)
  const minVal = Math.min(...values)
  const maxVal = Math.max(...values)
  const range = maxVal - minVal
  const coords = points.map((p, idx) => {
    const x = points.length > 1 ? padX + (idx / (points.length - 1)) * spanX : width / 2
    const y = range === 0
      ? (topY + bottomY) / 2
      : bottomY - ((p.netWorthCents - minVal) / range) * (bottomY - topY)
    return { x: Number(x.toFixed(2)), y: Number(y.toFixed(2)) }
  })
  let linePath = `M ${coords[0].x} ${coords[0].y}`
  for (let i = 0; i < coords.length - 1; i++) {
    const p0 = coords[Math.max(0, i - 1)]
    const p1 = coords[i]
    const p2 = coords[i + 1]
    const p3 = coords[Math.min(coords.length - 1, i + 2)]
    const cp1x = Number((p1.x + (p2.x - p0.x) / 6).toFixed(2))
    const cp1y = Number(Math.min(bottomY + 2, Math.max(topY - 2, p1.y + (p2.y - p0.y) / 6)).toFixed(2))
    const cp2x = Number((p2.x - (p3.x - p1.x) / 6).toFixed(2))
    const cp2y = Number(Math.min(bottomY + 2, Math.max(topY - 2, p2.y - (p3.y - p1.y) / 6)).toFixed(2))
    linePath += ` C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${p2.x} ${p2.y}`
  }
  const first = coords[0]
  const last = coords[coords.length - 1]
  const areaPath = `${linePath} L ${last.x} ${baselineY} L ${first.x} ${baselineY} Z`
  return { linePath, areaPath, last }
}
function NetWorthSparkline({ points }: { points: readonly NetWorthTrendPoint[] }) {
  const gradientId = useId()
  if (points.length < 2) {
    return (
      <div className="net-worth-trend-empty" aria-label="Andamento patrimonio non ancora disponibile">
        <strong>Andamento mensile</strong>
        <span>Registra movimenti in almeno 2 mesi per visualizzare la tendenza.</span>
      </div>
    )
  }
  const { linePath, areaPath, last } = buildSparklineGeometry(points)
  return (
    <div className="net-worth-sparkline">
      <svg
        className="net-worth-sparkline-svg"
        viewBox="0 0 260 72"
        role="img"
        aria-label={`Andamento patrimonio ultimi ${points.length} mesi`}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="#7BA08A" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#7BA08A" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        <path d={areaPath} fill={`url(#${gradientId})`} />
        <path d={linePath} fill="none" stroke="#1F4D36" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx={last.x} cy={last.y} r="3" fill="#1F4D36" />
      </svg>
      <div className="net-worth-sparkline-months" aria-hidden="true">
        {points.map(point => <span key={point.month}>{point.label}</span>)}
      </div>
    </div>
  )
}
function parseCents(value: string): { ok: true; value: number } | { ok: false; error: string } {
  const normalized = value.replace(',', '.')
  if (!/^-?\d{1,9}(\.\d{1,2})?$/.test(normalized)) {
    return { ok: false, error: 'Inserisci un importo con al massimo due decimali.' }
  }
  return { ok: true, value: Math.round(Number(normalized) * 100) }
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
  page: string; vault: Vault; onUnlock: (vault: Vault) => void; onLock: () => void; onNavigate?: (page: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const locked = useRef(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [from, setFrom] = useState('')
  const [through, setThrough] = useState('')
  const [newProvider, setNewProvider] = useState('ING')
  const [newClassification, setNewClassification] = useState<AccountClassification>('asset')
  const [newSubtype, setNewSubtype] = useState<AccountSubtype>('checking')
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null)
  const [editClassification, setEditClassification] = useState<AccountClassification>('asset')
  const [editSubtype, setEditSubtype] = useState<AccountSubtype>('checking')
  const [prevPage, setPrevPage] = useState(page)
  if (prevPage !== page) {
    setPrevPage(page)
    setError('')
    setNotice('')
    setEditingAccountId(null)
  }
  function handleLock() {
    setError('')
    setNotice('')
    setFrom('')
    setThrough('')
    setEditingAccountId(null)
    onLock()
  }
  const accountErrors = useFieldErrors()
  const movementErrors = useFieldErrors()
  const spaceErrors = useFieldErrors()
  const ledger = vault.ledger
  const accountNames = useMemo(() => buildAccountNames(ledger.accounts), [ledger.accounts])
  const accountMovementTotals = useMemo(() => buildAccountMovementTotals(ledger.movements), [ledger.movements])
  const { period, periodExpenses, sortedPeriod } = useMemo(
    () => derivePeriodMovements(ledger.movements, from, through),
    [ledger.movements, from, through],
  )
  const accountName = (id: string) => accountNames.get(id) ?? 'Conto'
  const balance = (id: string, opening: number) => opening + (accountMovementTotals.get(id) ?? 0)
  const netWorth = useMemo(() => computeNetWorth(ledger), [ledger])
  const assetsBarPct = netWorth.allocation.bankPct + netWorth.allocation.investmentsPct + netWorth.allocation.sharedPct
  const hasTrend = netWorth.trend.points.length >= 2 && netWorth.trend.momChangeCents !== null
  async function run(action: () => Promise<void>) {
    if (locked.current) return
    locked.current = true
    setBusy(true); setError(''); setNotice('')
    try { await action() } catch (err) { setError(err instanceof Error ? err.message : 'Operazione non riuscita') }
    finally { locked.current = false; setBusy(false) }
  }
  function saveLedger(form: HTMLFormElement, update: (current: Ledger) => Ledger, onSuccess?: () => void) {
    void run(async () => {
      const next = update(vault.ledger)
      await vault.save(next, vault.ledger)
      onUnlock({ ...vault, ledger: next })
      form.reset()
      onSuccess?.()
      setNotice('Salvato nell’archivio privato.')
    })
  }
  function handleProviderChange(provider: string) {
    setNewProvider(provider)
    const defaults = defaultClassificationForProvider(provider)
    setNewClassification(defaults.classification)
    setNewSubtype(defaults.subtype)
  }
  function handleNewClassificationChange(classification: AccountClassification) {
    setNewClassification(classification)
    if (classification === 'liability' && (newSubtype === 'checking' || newSubtype === 'savings')) {
      setNewSubtype('credit_card')
    } else if (classification === 'asset' && (newSubtype === 'credit_card' || newSubtype === 'loan')) {
      setNewSubtype('checking')
    }
  }
  function startReclassify(account: Account) {
    const classification = getAccountClassification(account)
    setEditingAccountId(account.id)
    setEditClassification(classification)
    setEditSubtype(account.subtype ?? (classification === 'liability' ? 'credit_card' : 'checking'))
  }
  function handleEditClassificationChange(classification: AccountClassification) {
    setEditClassification(classification)
    if (classification === 'liability' && (editSubtype === 'checking' || editSubtype === 'savings')) {
      setEditSubtype('credit_card')
    } else if (classification === 'asset' && (editSubtype === 'credit_card' || editSubtype === 'loan')) {
      setEditSubtype('checking')
    }
  }
  return <div className="investment private-ledger">
    <header className="topbar"><div><h1>{page}</h1><p>{nativeStorage ? 'Archivio cifrato nel database locale del dispositivo' : 'Archivio personale cifrato su questo browser'}</p></div><button className="quiet-button" disabled={busy} onClick={handleLock}>Blocca archivio</button></header>
    {error && <p role="alert" className="operational-alert">{error}</p>}{notice && <p role="status">{notice}</p>}
      {page === 'Panoramica' && <section className="panel investment-panel net-worth-card" aria-label="Patrimonio netto totale">
        <div className="net-worth-top">
          <div className="net-worth-header">
            <h2 className="net-worth-label">Patrimonio netto totale</h2>
            <strong className="net-worth-total">{money(netWorth.totalNetWorthCents)}</strong>
            {hasTrend && netWorth.trend.momChangeCents !== null && (
              <p className={`net-worth-delta${netWorth.trend.momChangeCents > 0 ? ' positive' : netWorth.trend.momChangeCents < 0 ? ' negative' : ''}`}>
                <span>
                  {signedMoney(netWorth.trend.momChangeCents)}
                  {netWorth.trend.momChangePct !== null ? ` (${signedPct(netWorth.trend.momChangePct)})` : ''}
                </span>
                <span className="net-worth-delta-period">rispetto al mese scorso</span>
              </p>
            )}
            <p className="net-worth-subtitle">
              {hasTrend
                ? formatTrendProvenance(netWorth)
                : 'Aggiornato da conti, investimenti e spazi condivisi'}
            </p>
          </div>
          <div className="net-worth-sparkline-wrap">
            <NetWorthSparkline points={netWorth.trend.points} />
          </div>
        </div>
        <div
          className="net-worth-bar-wrap"
          role="img"
          aria-label={
            netWorth.allocation.liabilitiesPct > 0
              ? 'Ripartizione attività e passività: Liquidità conti, Investimenti, Spazi condivisi e Passività'
              : 'Ripartizione patrimonio: Liquidità conti, Investimenti, Spazi condivisi'
          }
        >
          {assetsBarPct <= 0 && netWorth.allocation.liabilitiesPct <= 0 && (
            <div className="net-worth-bar-empty" />
          )}
          {assetsBarPct > 0 && (
            <div className="net-worth-bar-assets" style={{ flex: `${assetsBarPct} 1 0%` }}>
              {netWorth.allocation.bankPct > 0 && <div
                className="net-worth-segment net-worth-segment-bank"
                style={{ flex: `${netWorth.allocation.bankPct} 1 0%` }}
                title={`Liquidità conti: ${money(netWorth.bankCashCents)}`}
              />}
              {netWorth.allocation.investmentsPct > 0 && <div
                className="net-worth-segment net-worth-segment-investments"
                style={{ flex: `${netWorth.allocation.investmentsPct} 1 0%` }}
                title={`Investimenti: ${money(netWorth.investmentsCents)}`}
              />}
              {netWorth.allocation.sharedPct > 0 && <div
                className="net-worth-segment net-worth-segment-shared"
                style={{ flex: `${netWorth.allocation.sharedPct} 1 0%` }}
                title={`Spazi condivisi: ${signedMoney(netWorth.sharedAssetsCents)}`}
              />}
            </div>
          )}
          {netWorth.allocation.liabilitiesPct > 0 && (
            <div
              className="net-worth-segment-liabilities"
              style={{ flex: `${netWorth.allocation.liabilitiesPct} 1 0%` }}
              title={`Passività: ${money(-netWorth.liabilitiesCents)}`}
            />
          )}
        </div>
        <div className="net-worth-breakdown">
          <div className="net-worth-assets-zone">
            <p className="net-worth-zone-label">Attività · {money(netWorth.totalAssetsCents)}</p>
            <div className="net-worth-assets-grid">
              <div className="net-worth-pillar">
                <h3><span className="net-worth-dot net-worth-dot-bank" aria-hidden="true" />Liquidità conti</h3>
                <strong className="net-worth-pillar-value">{money(netWorth.bankCashCents)}</strong>
                <p className="net-worth-pillar-detail">
                  {netWorth.assetAccountCount > 0
                    ? `${netWorth.assetAccountCount} ${netWorth.assetAccountCount === 1 ? 'conto' : 'conti'}${netWorth.assetAccountProviders.length > 0 ? ` · ${netWorth.assetAccountProviders.join(', ')}` : ''}`
                    : <>Nessun conto attivo · {onNavigate ? <button type="button" className="inline-nav-link" onClick={() => onNavigate('Conti')}>Aggiungi in Conti</button> : 'aggiungi in Conti'}</>}
                </p>
              </div>
              <div className="net-worth-pillar">
                <h3><span className="net-worth-dot net-worth-dot-investments" aria-hidden="true" />Investimenti</h3>
                <strong className="net-worth-pillar-value">{money(netWorth.investmentsCents)}</strong>
                <p className="net-worth-pillar-detail">
                  {netWorth.hasPortfolio
                    ? formatInvestmentDetails(netWorth.investmentAccounts)
                    : <>Nessun rapporto importato · {onNavigate ? <button type="button" className="inline-nav-link" onClick={() => onNavigate('Portafoglio')}>Importa in Portafoglio</button> : 'importa in Portafoglio'}</>}
                </p>
              </div>
              <div className="net-worth-pillar">
                <h3><span className="net-worth-dot net-worth-dot-shared" aria-hidden="true" />Spazi condivisi</h3>
                <strong className={`net-worth-pillar-value${netWorth.sharedAssetsCents > 0 ? ' positive' : ''}`}>
                  {netWorth.sharedAssetsCents > 0 ? `+${money(netWorth.sharedAssetsCents)}` : money(0)}
                </strong>
                <p className="net-worth-pillar-detail">
                  {netWorth.sharedSpaceCount > 0
                    ? `${netWorth.sharedSpaceCount} ${netWorth.sharedSpaceCount === 1 ? 'spazio attivo' : 'spazi attivi'}${netWorth.sharedLiabilitiesCents > 0 ? ' · saldo negativo in Passività' : ''}`
                    : <>Nessuno spazio attivo · {onNavigate ? <button type="button" className="inline-nav-link" onClick={() => onNavigate('Condivisi')}>Crea in Condivisi</button> : 'crea in Condivisi'}</>}
                </p>
              </div>
            </div>
          </div>
          <div className="net-worth-liabilities-zone">
            <div className={`net-worth-liabilities-box${netWorth.liabilitiesCents === 0 ? ' is-zero' : ''}`}>
              <h3><span className="net-worth-dot net-worth-dot-liabilities" aria-hidden="true" />Passività</h3>
              <strong className="net-worth-liabilities-value">
                {netWorth.liabilitiesCents > 0 ? money(-netWorth.liabilitiesCents) : money(0)}
              </strong>
              <p className="net-worth-pillar-detail">{formatLiabilityDetail(netWorth, ledger.accounts)}</p>
            </div>
          </div>
        </div>
      </section>}
      {(page === 'Conti' || page === 'Panoramica') && <div className="investment-accounts">
        {ledger.accounts.map(a => {
          const bal = balance(a.id, a.opening)
          const classification = getAccountClassification(a)
          const isLiability = classification === 'liability'
          const isEditing = page === 'Conti' && editingAccountId === a.id
          return (
            <article className="panel investment-panel" key={a.id}>
              <div className="account-card-header">
                <h2>{a.name}</h2>
                {page === 'Conti' && !isEditing && (
                  <button
                    type="button"
                    className="quiet-button account-reclassify-btn"
                    disabled={busy}
                    onClick={() => startReclassify(a)}
                  >
                    Riclassifica
                  </button>
                )}
              </div>
              <strong className={`investment-total${isLiability || bal < 0 ? ' negative' : ''}`}>{formatCents(bal)}</strong>
              <p className={isLiability ? 'account-meta-liability' : 'account-meta'}>
                {a.provider}
                {a.subtype ? ` · ${ACCOUNT_SUBTYPE_LABELS[a.subtype]}` : ''}
                {' · '}
                {ACCOUNT_CLASSIFICATION_LABELS[classification]}
              </p>
              {isEditing && (
                <form
                  className="account-reclassify-form"
                  onSubmit={event => {
                    event.preventDefault()
                    void run(async () => {
                      const next: Ledger = {
                        ...vault.ledger,
                        accounts: vault.ledger.accounts.map(acc =>
                          acc.id === a.id
                            ? { ...acc, classification: editClassification, subtype: editSubtype }
                            : acc,
                        ),
                      }
                      await vault.save(next, vault.ledger)
                      onUnlock({ ...vault, ledger: next })
                      setEditingAccountId(null)
                      setNotice(`Classificazione di "${a.name}" aggiornata.`)
                    })
                  }}
                >
                  <div className="account-reclassify-fields">
                    <label>
                      Classificazione
                      <select
                        value={editClassification}
                        onChange={e => handleEditClassificationChange(e.target.value as AccountClassification)}
                      >
                        <option value="asset">Attività</option>
                        <option value="liability">Passività</option>
                      </select>
                    </label>
                    <label>
                      Tipo
                      <select
                        value={editSubtype}
                        onChange={e => setEditSubtype(e.target.value as AccountSubtype)}
                      >
                        <option value="checking">Conto corrente</option>
                        <option value="savings">Conto deposito</option>
                        <option value="credit_card">Carta di credito</option>
                        <option value="loan">Prestito / Mutuo</option>
                        <option value="other">Altro</option>
                      </select>
                    </label>
                  </div>
                  <div className="account-reclassify-actions">
                    <button type="submit" className="connect" disabled={busy}>Salva</button>
                    <button type="button" className="quiet-button" disabled={busy} onClick={() => setEditingAccountId(null)}>Annulla</button>
                  </div>
                </form>
              )}
            </article>
          )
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
        const provider = newProvider
        const classification = newClassification
        const subtype = newSubtype
        accountErrors.clearAll()
        saveLedger(
          form,
          current => ({
            ...current,
            accounts: [...current.accounts, { id: crypto.randomUUID(), name, provider, opening, classification, subtype }],
          }),
          () => {
            accountErrors.clearAll()
            setNewProvider('ING')
            setNewClassification('asset')
            setNewSubtype('checking')
          },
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
            <select
              {...props}
              name="provider"
              value={newProvider}
              onChange={e => handleProviderChange(e.target.value)}
            >
              <option value="ING">ING</option>
              <option value="Revolut">Revolut</option>
              <option value="American Express">American Express</option>
              <option value="Altro">Altro</option>
            </select>
          )}
        </FormField>
        <FormField label="Classificazione" id={accountErrors.fieldId('classification')}>
          {props => (
            <select
              {...props}
              name="classification"
              value={newClassification}
              onChange={e => handleNewClassificationChange(e.target.value as AccountClassification)}
            >
              <option value="asset">Attività</option>
              <option value="liability">Passività</option>
            </select>
          )}
        </FormField>
        <FormField label="Tipo" id={accountErrors.fieldId('subtype')}>
          {props => (
            <select
              {...props}
              name="subtype"
              value={newSubtype}
              onChange={e => setNewSubtype(e.target.value as AccountSubtype)}
            >
              <option value="checking">Conto corrente</option>
              <option value="savings">Conto deposito</option>
              <option value="credit_card">Carta di credito</option>
              <option value="loan">Prestito / Mutuo</option>
              <option value="other">Altro</option>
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
            <>
              <input
                {...props}
                name="opening"
                defaultValue="0"
                required
                inputMode="decimal"
                onChange={() => accountErrors.clearField('opening')}
              />
              {newClassification === 'liability' && (
                <p className="account-opening-hint">Per un debito esistente inserisci un valore negativo (es. -1920).</p>
              )}
            </>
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
            current => {
              const movement: Movement = { id: crypto.randomUUID(), account, date, label, kind, cents: kind === 'income' ? amount : -amount }
              const movements = [...current.movements, movement]
              if (kind === 'transfer') {
                movements.push({ ...movement, id: crypto.randomUUID(), account: target, cents: amount })
              }
              return { ...current, movements }
            },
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
        {ledger.movements.length === 0 && <p>Nessun movimento registrato.</p>}
        <PaginatedList
          items={sortedPeriod}
          resetKey={`${page}|${from}|${through}`}
          getKey={m => m.id}
          renderItem={m => <>{m.date} · {m.label} · {accountName(m.account)} · {formatCents(m.cents)}</>}
        />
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
          const net = spaceNetBalanceCents(space)
          return <article key={space.id} className="panel investment-panel"><h2>{space.name}</h2><p>{net === 0 ? 'Saldo in pari' : net > 0 ? `${space.member} ti deve ${money(net)}` : `Devi ${money(-net)} a ${space.member}`}</p>
            <SpaceExpenseForm space={space} busy={busy} onSave={saveLedger} />
            <ul>{space.expenses.map(item => <li key={item.id}>{item.label} · {money(item.cents)} · {item.payer === 'me' ? 'Io' : space.member}</li>)}</ul>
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
  </div>
}
