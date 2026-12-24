import { nativeStorage } from './vaultStorage'
import { LocalCopilot } from './LocalCopilot'
import { PaginatedList } from './PaginatedList'
import { useState } from 'react'
import { formatEur, formatIsoDateIt, formatPac } from './formatters'
import { parsePortfolioReport } from './portfolioReport'
import type { Report } from './portfolioReport'
import {
  computeHoldingMetrics,
  parseDecimalInput,
  mergeImportedReport,
  newManualAccountId,
  ownsReportEntry,
  removeImportedAccount,
  updateManualAccounts,
  validateManualAccountInput,
  validateManualHoldingInput,
} from './manualPortfolio'
import type { ManualHolding, ManualPortfolioAccount, PacFrequency } from './manualPortfolio'
import { computeCostBasisMetrics, roundCents } from './revolutPricing'
import { FormErrorSummary, FormField } from './FormField'
import { useAsyncGuard } from './useAsyncGuard'
import { useFieldErrors } from './useFieldErrors'
import './Portfolio.css'

const percent = new Intl.NumberFormat('it-IT', { style: 'percent', maximumFractionDigits: 2 })
const signedPercent = new Intl.NumberFormat('it-IT', { style: 'percent', maximumFractionDigits: 2, signDisplay: 'exceptZero' })
const quantityFormat = new Intl.NumberFormat('it-IT', { maximumFractionDigits: 6 })
const todayIso = () => new Date().toISOString().slice(0, 10)
const labels: Record<string, string> = { directa: 'Directa', revolut: 'Revolut', esempio: 'Esempio', avverso: 'Avverso', favorevole: 'Favorevole', invariato: 'Rendimento zero' }

const reportFieldLabels: Record<string, string> = { report: 'Rapporto JSON' }
const directaFieldLabels: Record<string, string> = { directa: 'CSV Directa' }
const accountFieldLabels: Record<string, string> = {
  name: 'Nome conto',
  as_of: 'Data valutazione',
  cash_eur: 'Liquidità (€)',
  pac_frequency: 'Frequenza PAC',
  pac_amount_eur: 'Importo PAC (€)',
}
const holdingFieldLabels: Record<string, string> = {
  symbol: 'Simbolo / Ticker',
  name: 'Nome titolo',
  quantity: 'Quantità',
  average_cost_eur: 'Prezzo medio (€)',
  current_price_eur: 'Prezzo attuale (€)',
}

type AccountFormDraft = {
  mode: 'create' | 'edit'
  accountId?: string
  name: string
  as_of: string
  cash_eur: string
  pac_frequency: PacFrequency
  pac_amount_eur: string
}

type HoldingFormDraft = {
  mode: 'create' | 'edit'
  accountId: string
  holdingId?: string
  symbol: string
  name: string
  quantity: string
  average_cost_eur: string
  current_price_eur: string
}

type PendingDelete =
  | { kind: 'account'; accountId: string; label: string }
  | { kind: 'holding'; accountId: string; holdingId: string; label: string }

function newAccountDraft(): AccountFormDraft {
  return {
    mode: 'create',
    name: '',
    as_of: todayIso(),
    cash_eur: '0',
    pac_frequency: 'none',
    pac_amount_eur: '0',
  }
}

function editAccountDraft(account: ManualPortfolioAccount): AccountFormDraft {
  return {
    mode: 'edit',
    accountId: account.id,
    name: account.name,
    as_of: account.as_of,
    cash_eur: String(account.cash_eur),
    pac_frequency: account.pac_frequency,
    pac_amount_eur: String(account.pac_amount_eur),
  }
}

function newHoldingDraft(accountId: string): HoldingFormDraft {
  return {
    mode: 'create',
    accountId,
    symbol: '',
    name: '',
    quantity: '',
    average_cost_eur: '',
    current_price_eur: '',
  }
}

function editHoldingDraft(accountId: string, holding: ManualHolding): HoldingFormDraft {
  return {
    mode: 'edit',
    accountId,
    holdingId: holding.id,
    symbol: holding.symbol,
    name: holding.name,
    quantity: String(holding.quantity),
    average_cost_eur: String(holding.average_cost_eur),
    current_price_eur: String(holding.current_price_eur),
  }
}

function pnlClassName(value: number | undefined): string {
  if (value === undefined || value === 0) return ''
  return value > 0 ? 'positive' : 'negative'
}

function formatSignedEur(value: number): string {
  const formatted = formatEur(Math.abs(value))
  if (value > 0) return `+${formatted}`
  if (value < 0) return `-${formatted}`
  return formatEur(0)
}

export function Portfolio({ showForecast, report, manualAccounts = [], save, saveManualPortfolio, onNavigate }: {
  showForecast: boolean
  report?: Report
  manualAccounts?: ManualPortfolioAccount[]
  save: (report: Report, manualAccounts?: ManualPortfolioAccount[]) => Promise<void>
  saveManualPortfolio?: (manualAccounts: ManualPortfolioAccount[], report: Report | undefined) => Promise<void>
  onNavigate?: (page: string) => void
}) {
  const [preview, setPreview] = useState<Report>()
  const { busy, error, clearError, run } = useAsyncGuard('Importazione non riuscita.')
  const [selected, setSelected] = useState('esempio')
  const [directaOpen, setDirectaOpen] = useState(false)
  const [accountDraft, setAccountDraft] = useState<AccountFormDraft | null>(null)
  const [holdingDraft, setHoldingDraft] = useState<HoldingFormDraft | null>(null)
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null)
  const [prevShowForecast, setPrevShowForecast] = useState(showForecast)
  if (prevShowForecast !== showForecast) {
    setPrevShowForecast(showForecast)
    clearError()
    setDirectaOpen(false)
    setAccountDraft(null)
    setHoldingDraft(null)
    setPendingDelete(null)
  }
  const reportErrors = useFieldErrors()
  const directaErrors = useFieldErrors()
  const accountErrors = useFieldErrors()
  const holdingErrors = useFieldErrors()

  function saveImported(imported: Report) {
    const merged = mergeImportedReport(imported, report, manualAccounts)
    return save(merged.report, merged.manualAccounts.length ? merged.manualAccounts : undefined)
  }

  function importReport(read: () => Promise<string>, previewOnly = false) {
    return run(async () => {
      const next = parsePortfolioReport(await read())
      if (previewOnly) setPreview(next)
      else { await saveImported(next); setPreview(undefined) }
    })
  }

  function persistManual(nextManualAccounts: ManualPortfolioAccount[], onSuccess: () => void) {
    if (!saveManualPortfolio) return
    void run(async () => {
      const next = updateManualAccounts(manualAccounts, nextManualAccounts, report)
      await saveManualPortfolio(next.manualAccounts, next.report)
      onSuccess()
    }, { fallbackError: 'Salvataggio del portafoglio manuale non riuscito.' })
  }

  function submitAccountForm(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!accountDraft) return
    const parsedCash = parseDecimalInput(accountDraft.cash_eur)
    const parsedPac = accountDraft.pac_frequency === 'none' ? 0 : parseDecimalInput(accountDraft.pac_amount_eur)
    const input = {
      name: accountDraft.name.trim(),
      as_of: accountDraft.as_of.trim(),
      cash_eur: parsedCash,
      pac_frequency: accountDraft.pac_frequency,
      pac_amount_eur: parsedPac,
    }
    const validationErrors = validateManualAccountInput(input)
    if (Object.keys(validationErrors).length > 0) {
      clearError()
      accountErrors.setErrors(validationErrors)
      return
    }
    accountErrors.clearErrors()
    const nextManualAccounts = accountDraft.mode === 'create'
      ? [
          ...manualAccounts,
          {
            id: newManualAccountId(),
            name: input.name,
            as_of: input.as_of,
            cash_eur: roundCents(input.cash_eur),
            pac_frequency: input.pac_frequency,
            pac_amount_eur: input.pac_frequency === 'none' ? 0 : roundCents(input.pac_amount_eur),
            holdings: [],
          },
        ]
      : manualAccounts.map(account =>
          account.id === accountDraft.accountId
            ? {
                ...account,
                name: input.name,
                as_of: input.as_of,
                cash_eur: roundCents(input.cash_eur),
                pac_frequency: input.pac_frequency,
                pac_amount_eur: input.pac_frequency === 'none' ? 0 : roundCents(input.pac_amount_eur),
              }
            : account,
        )
    persistManual(nextManualAccounts, () => {
      setAccountDraft(null)
      accountErrors.clearErrors()
    })
  }

  function submitHoldingForm(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!holdingDraft) return
    const input = {
      symbol: holdingDraft.symbol.trim().toUpperCase(),
      name: holdingDraft.name.trim(),
      quantity: parseDecimalInput(holdingDraft.quantity),
      average_cost_eur: parseDecimalInput(holdingDraft.average_cost_eur),
      current_price_eur: parseDecimalInput(holdingDraft.current_price_eur),
    }
    const validationErrors = validateManualHoldingInput(input)
    if (Object.keys(validationErrors).length > 0) {
      clearError()
      holdingErrors.setErrors(validationErrors)
      return
    }
    holdingErrors.clearErrors()
    const nextHolding: ManualHolding = {
      id: holdingDraft.mode === 'edit' && holdingDraft.holdingId ? holdingDraft.holdingId : crypto.randomUUID(),
      symbol: input.symbol,
      name: input.name,
      quantity: input.quantity,
      average_cost_eur: input.average_cost_eur,
      current_price_eur: input.current_price_eur,
    }
    const nextManualAccounts = manualAccounts.map(account => {
      if (account.id !== holdingDraft.accountId) return account
      const holdings = holdingDraft.mode === 'create'
        ? [...account.holdings, nextHolding]
        : account.holdings.map(h => (h.id === nextHolding.id ? nextHolding : h))
      return { ...account, holdings }
    })
    persistManual(nextManualAccounts, () => {
      setHoldingDraft(null)
      holdingErrors.clearErrors()
    })
  }

  function confirmDelete() {
    if (!pendingDelete) return
    const target = pendingDelete
    if (report && target.kind === 'account' && !manualById.has(target.accountId)) {
      if (!saveManualPortfolio) return
      void run(async () => {
        const next = removeImportedAccount(target.accountId, report, manualAccounts)
        await saveManualPortfolio(next.manualAccounts, next.report)
        setPendingDelete(null)
      }, { fallbackError: 'Eliminazione del conto non riuscita.' })
      return
    }
    const nextManualAccounts = target.kind === 'account'
      ? manualAccounts.filter(account => account.id !== target.accountId)
      : manualAccounts.map(account =>
          account.id === target.accountId
            ? { ...account, holdings: account.holdings.filter(h => h.id !== target.holdingId) }
            : account,
        )
    persistManual(nextManualAccounts, () => {
      setPendingDelete(null)
      if (target.kind === 'account' && accountDraft?.accountId === target.accountId) setAccountDraft(null)
      if (holdingDraft?.accountId === target.accountId && (target.kind === 'account' || holdingDraft.holdingId === target.holdingId)) {
        setHoldingDraft(null)
      }
    })
  }

  const manualById = new Map(manualAccounts.filter(account => ownsReportEntry(report, account)).map(account => [account.id, account]))
  const accounts = Object.entries(report?.config.accounts ?? {})
  const scenarioKey = report && Object.hasOwn(report.results, selected) ? selected : Object.keys(report?.results ?? {})[0]
  const scenario = report?.results[scenarioKey]
  const initialCents = accounts.reduce((sum, [, account]) => sum + Math.round(account.initial_eur * 100), 0)
  const initial = initialCents / 100

  const accountsWithCostBasis = accounts.filter(([, account]) => account.cost_basis_eur !== undefined)
  const hasAnyCostBasis = accountsWithCostBasis.length > 0
  const hasPartialCostBasis = hasAnyCostBasis && accountsWithCostBasis.length < accounts.length
  const totalCostBasis = hasAnyCostBasis
    ? roundCents(accountsWithCostBasis.reduce((sum, [, account]) => sum + (account.cost_basis_eur ?? 0), 0))
    : undefined
  const totalMarketForCostBasis = hasAnyCostBasis
    ? roundCents(accountsWithCostBasis.reduce((sum, [, account]) => sum + account.initial_eur, 0))
    : undefined
  const totalPerformance = totalCostBasis !== undefined && totalMarketForCostBasis !== undefined
    ? computeCostBasisMetrics(totalMarketForCostBasis, totalCostBasis)
    : undefined

  const path = scenario?.path ?? []
  const max = Math.max(1, ...path.map(p => Math.max(p.total_eur, p.capital_without_returns_eur)))
  const line = (key: 'total_eur' | 'capital_without_returns_eur') => path.map((p, i) =>
    `${16 + i * 568 / Math.max(1, path.length - 1)},${186 - p[key] * 166 / max}`
  ).join(' ')

  return <div className="investment">
    <header className="topbar"><div><h1>{showForecast ? 'Previsioni' : 'Portafoglio'}</h1><p>Rapporto salvato nell’archivio privato</p></div></header>

    {!showForecast && saveManualPortfolio && <article className="panel investment-panel">
      <div className="panel-heading">
        <div>
          <h2>Portafoglio manuale</h2>
          <p>Gestisci conti, titoli, costo di carico, liquidità e PAC direttamente nell’archivio cifrato, senza script esterni.</p>
        </div>
        {accountDraft?.mode !== 'create' && (
          <button
            type="button"
            className="connect"
            disabled={busy}
            onClick={() => {
              accountErrors.clearErrors()
              setHoldingDraft(null)
              setPendingDelete(null)
              setAccountDraft(newAccountDraft())
            }}
          >
            Nuovo conto manuale
          </button>
        )}
      </div>

      {accountDraft?.mode === 'create' && (
        <form noValidate className="manual-form" onSubmit={submitAccountForm}>
          <h3>Nuovo conto manuale</h3>
          <FormErrorSummary
            errors={accountErrors.errors}
            fieldLabels={accountFieldLabels}
            fieldId={accountErrors.fieldId}
            submitCount={accountErrors.submitCount}
          />
          <div className="manual-form-grid">
            <FormField label="Nome conto" id={accountErrors.fieldId('name')} error={accountErrors.errors.name}>
              {props => (
                <input
                  {...props}
                  type="text"
                  name="name"
                  placeholder="es. Directa ETF"
                  value={accountDraft.name}
                  disabled={busy}
                  onChange={e => {
                    setAccountDraft(d => d ? { ...d, name: e.target.value } : d)
                    accountErrors.clearField('name')
                  }}
                />
              )}
            </FormField>
            <FormField label="Data valutazione" id={accountErrors.fieldId('as_of')} error={accountErrors.errors.as_of}>
              {props => (
                <input
                  {...props}
                  type="date"
                  name="as_of"
                  value={accountDraft.as_of}
                  disabled={busy}
                  onChange={e => {
                    setAccountDraft(d => d ? { ...d, as_of: e.target.value } : d)
                    accountErrors.clearField('as_of')
                  }}
                />
              )}
            </FormField>
            <FormField label="Liquidità (€)" id={accountErrors.fieldId('cash_eur')} error={accountErrors.errors.cash_eur}>
              {props => (
                <input
                  {...props}
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  min="0"
                  name="cash_eur"
                  value={accountDraft.cash_eur}
                  disabled={busy}
                  onChange={e => {
                    setAccountDraft(d => d ? { ...d, cash_eur: e.target.value } : d)
                    accountErrors.clearField('cash_eur')
                  }}
                />
              )}
            </FormField>
            <FormField label="Frequenza PAC" id={accountErrors.fieldId('pac_frequency')} error={accountErrors.errors.pac_frequency}>
              {props => (
                <select
                  {...props}
                  name="pac_frequency"
                  value={accountDraft.pac_frequency}
                  disabled={busy}
                  onChange={e => {
                    const freq = e.target.value as PacFrequency
                    setAccountDraft(d => d ? { ...d, pac_frequency: freq, pac_amount_eur: freq === 'none' ? '0' : d.pac_amount_eur } : d)
                    accountErrors.clearField('pac_frequency')
                    accountErrors.clearField('pac_amount_eur')
                  }}
                >
                  <option value="none">Nessun PAC</option>
                  <option value="monthly">Mensile</option>
                  <option value="weekly">Settimanale</option>
                </select>
              )}
            </FormField>
            {accountDraft.pac_frequency !== 'none' && (
              <FormField label="Importo PAC (€)" id={accountErrors.fieldId('pac_amount_eur')} error={accountErrors.errors.pac_amount_eur}>
                {props => (
                  <input
                    {...props}
                    type="number"
                    inputMode="decimal"
                    step="0.01"
                    min="0"
                    name="pac_amount_eur"
                    value={accountDraft.pac_amount_eur}
                    disabled={busy}
                    onChange={e => {
                      setAccountDraft(d => d ? { ...d, pac_amount_eur: e.target.value } : d)
                      accountErrors.clearField('pac_amount_eur')
                    }}
                  />
                )}
              </FormField>
            )}
          </div>
          <div className="manual-actions">
            <button type="submit" className="connect" disabled={busy}>Salva conto</button>
            <button type="button" className="quiet-button" disabled={busy} onClick={() => { setAccountDraft(null); accountErrors.clearErrors() }}>Annulla</button>
          </div>
        </form>
      )}
    </article>}

    {error && <p role="alert" className="operational-alert">{error}</p>}
    {!report && <p>Nessun rapporto nell’archivio. Crea un conto manuale oppure carica un rapporto da Portafoglio.</p>}
    {report && <>
      {!showForecast && <>
        <article className="panel investment-panel">
          <h2>Totale investimenti</h2>
          <strong className="investment-total">{formatEur(initial)}</strong>
          <div className="portfolio-metrics">
            <div className="portfolio-metric">
              <span>Costo di carico</span>
              <strong>{totalCostBasis !== undefined ? formatEur(totalCostBasis) : 'Non disponibile'}</strong>
            </div>
            <div className="portfolio-metric">
              <span>Plus/minusvalenza non realizzata</span>
              <strong className={pnlClassName(totalPerformance?.unrealized_gain_eur)}>
                {totalPerformance !== undefined ? formatSignedEur(totalPerformance.unrealized_gain_eur) : 'Non disponibile'}
              </strong>
            </div>
            <div className="portfolio-metric">
              <span>Rendimento</span>
              <strong className={pnlClassName(totalPerformance?.return_pct)}>
                {totalPerformance?.return_pct !== undefined ? signedPercent.format(totalPerformance.return_pct) : 'Non disponibile'}
              </strong>
            </div>
          </div>
          {hasPartialCostBasis && <p className="portfolio-note">Costo di carico e P&amp;L calcolati sui soli conti con dati di acquisto disponibili.</p>}
          <p>Somma delle ultime valorizzazioni dei soli conti di investimento. Conti bancari e spazi condivisi sono riepilogati in {onNavigate ? <button type="button" className="inline-nav-link" onClick={() => onNavigate('Panoramica')}>Panoramica</button> : 'Panoramica'}.</p>
        </article>

        <div className="investment-accounts">{accounts.map(([key, account]) => {
          const manual = manualById.get(key)
          const accountTitle = account.label ?? labels[key] ?? key
          const pacText = formatPac(account)
          const isEditingThisAccount = accountDraft?.mode === 'edit' && accountDraft.accountId === key
          const isEditingHoldingHere = holdingDraft?.accountId === key
          const deleteTargetHere = pendingDelete && pendingDelete.accountId === key ? pendingDelete : null

          return <article className={`panel investment-panel${manual ? ' manual-account-card' : ''}`} key={key}>
            <div className="account-card-head">
              <div>
                <h2>{accountTitle}</h2>
                <strong className="investment-total">{formatEur(account.initial_eur)}</strong>
              </div>
              {manual && saveManualPortfolio && (
                <div className="manual-actions">
                  <button
                    type="button"
                    className="quiet-button"
                    disabled={busy}
                    onClick={() => {
                      holdingErrors.clearErrors()
                      setAccountDraft(null)
                      setPendingDelete(null)
                      setHoldingDraft(newHoldingDraft(manual.id))
                    }}
                  >
                    Aggiungi titolo
                  </button>
                  <button
                    type="button"
                    className="quiet-button"
                    disabled={busy}
                    onClick={() => {
                      accountErrors.clearErrors()
                      setHoldingDraft(null)
                      setPendingDelete(null)
                      setAccountDraft(editAccountDraft(manual))
                    }}
                  >
                    Modifica conto
                  </button>
                  <button
                    type="button"
                    className="quiet-button danger-button"
                    disabled={busy}
                    onClick={() => {
                      setAccountDraft(null)
                      setHoldingDraft(null)
                      setPendingDelete({ kind: 'account', accountId: manual.id, label: manual.name })
                    }}
                  >
                    Elimina
                  </button>
                </div>
              )}
              {!manual && saveManualPortfolio && (
                <div className="manual-actions">
                  <button
                    type="button"
                    className="quiet-button danger-button"
                    disabled={busy}
                    onClick={() => {
                      setAccountDraft(null)
                      setHoldingDraft(null)
                      setPendingDelete({ kind: 'account', accountId: key, label: accountTitle })
                    }}
                  >
                    Elimina
                  </button>
                </div>
              )}
            </div>

            <p>{key === 'revolut' ? 'Stima' : 'Valorizzazione'} al {formatIsoDateIt(account.as_of)} · {pacText}</p>
            {manual && <p>Liquidità: <strong>{formatEur(manual.cash_eur)}</strong></p>}

            <div className="account-metrics">
              <span>Costo di carico: <strong>{account.cost_basis_eur !== undefined ? formatEur(account.cost_basis_eur) : 'Non disponibile'}</strong></span>
              <span>P&amp;L: <strong className={pnlClassName(account.unrealized_gain_eur)}>{account.unrealized_gain_eur !== undefined ? formatSignedEur(account.unrealized_gain_eur) : 'Non disponibile'}</strong></span>
              <span>Rendimento: <strong className={pnlClassName(account.return_pct)}>{account.return_pct !== undefined ? signedPercent.format(account.return_pct) : 'Non disponibile'}</strong></span>
            </div>

            {deleteTargetHere && (
              <div role="alert" className="delete-confirm-box">
                <p>
                  {deleteTargetHere.kind === 'account' && !manual
                    ? `Confermi l’eliminazione del conto «${deleteTargetHere.label}» dal portafoglio? Tornerà se importi un rapporto che lo contiene.`
                    : deleteTargetHere.kind === 'account'
                    ? `Confermi l’eliminazione del conto «${deleteTargetHere.label}» e di tutti i suoi titoli?`
                    : `Confermi l’eliminazione del titolo «${deleteTargetHere.label}»?`}
                </p>
                <div className="manual-actions">
                  <button type="button" className="connect danger-solid" disabled={busy} onClick={confirmDelete}>Conferma eliminazione</button>
                  <button type="button" className="quiet-button" disabled={busy} onClick={() => setPendingDelete(null)}>Annulla</button>
                </div>
              </div>
            )}

            {isEditingThisAccount && accountDraft && (
              <form noValidate className="manual-form" onSubmit={submitAccountForm}>
                <h3>Modifica conto</h3>
                <FormErrorSummary
                  errors={accountErrors.errors}
                  fieldLabels={accountFieldLabels}
                  fieldId={accountErrors.fieldId}
                  submitCount={accountErrors.submitCount}
                />
                <div className="manual-form-grid">
                  <FormField label="Nome conto" id={accountErrors.fieldId('name')} error={accountErrors.errors.name}>
                    {props => (
                      <input
                        {...props}
                        type="text"
                        name="name"
                        value={accountDraft.name}
                        disabled={busy}
                        onChange={e => {
                          setAccountDraft(d => d ? { ...d, name: e.target.value } : d)
                          accountErrors.clearField('name')
                        }}
                      />
                    )}
                  </FormField>
                  <FormField label="Data valutazione" id={accountErrors.fieldId('as_of')} error={accountErrors.errors.as_of}>
                    {props => (
                      <input
                        {...props}
                        type="date"
                        name="as_of"
                        value={accountDraft.as_of}
                        disabled={busy}
                        onChange={e => {
                          setAccountDraft(d => d ? { ...d, as_of: e.target.value } : d)
                          accountErrors.clearField('as_of')
                        }}
                      />
                    )}
                  </FormField>
                  <FormField label="Liquidità (€)" id={accountErrors.fieldId('cash_eur')} error={accountErrors.errors.cash_eur}>
                    {props => (
                      <input
                        {...props}
                        type="number"
                        inputMode="decimal"
                        step="0.01"
                        min="0"
                        name="cash_eur"
                        value={accountDraft.cash_eur}
                        disabled={busy}
                        onChange={e => {
                          setAccountDraft(d => d ? { ...d, cash_eur: e.target.value } : d)
                          accountErrors.clearField('cash_eur')
                        }}
                      />
                    )}
                  </FormField>
                  <FormField label="Frequenza PAC" id={accountErrors.fieldId('pac_frequency')} error={accountErrors.errors.pac_frequency}>
                    {props => (
                      <select
                        {...props}
                        name="pac_frequency"
                        value={accountDraft.pac_frequency}
                        disabled={busy}
                        onChange={e => {
                          const freq = e.target.value as PacFrequency
                          setAccountDraft(d => d ? { ...d, pac_frequency: freq, pac_amount_eur: freq === 'none' ? '0' : d.pac_amount_eur } : d)
                          accountErrors.clearField('pac_frequency')
                          accountErrors.clearField('pac_amount_eur')
                        }}
                      >
                        <option value="none">Nessun PAC</option>
                        <option value="monthly">Mensile</option>
                        <option value="weekly">Settimanale</option>
                      </select>
                    )}
                  </FormField>
                  {accountDraft.pac_frequency !== 'none' && (
                    <FormField label="Importo PAC (€)" id={accountErrors.fieldId('pac_amount_eur')} error={accountErrors.errors.pac_amount_eur}>
                      {props => (
                        <input
                          {...props}
                          type="number"
                          inputMode="decimal"
                          step="0.01"
                          min="0"
                          name="pac_amount_eur"
                          value={accountDraft.pac_amount_eur}
                          disabled={busy}
                          onChange={e => {
                            setAccountDraft(d => d ? { ...d, pac_amount_eur: e.target.value } : d)
                            accountErrors.clearField('pac_amount_eur')
                          }}
                        />
                      )}
                    </FormField>
                  )}
                </div>
                <div className="manual-actions">
                  <button type="submit" className="connect" disabled={busy}>Salva modifiche</button>
                  <button type="button" className="quiet-button" disabled={busy} onClick={() => { setAccountDraft(null); accountErrors.clearErrors() }}>Annulla</button>
                </div>
              </form>
            )}

            {isEditingHoldingHere && holdingDraft && (
              <form noValidate className="manual-form" onSubmit={submitHoldingForm}>
                <h3>{holdingDraft.mode === 'create' ? 'Aggiungi titolo' : 'Modifica titolo'}</h3>
                <FormErrorSummary
                  errors={holdingErrors.errors}
                  fieldLabels={holdingFieldLabels}
                  fieldId={holdingErrors.fieldId}
                  submitCount={holdingErrors.submitCount}
                />
                <div className="manual-form-grid">
                  <FormField label="Simbolo / Ticker" id={holdingErrors.fieldId('symbol')} error={holdingErrors.errors.symbol}>
                    {props => (
                      <input
                        {...props}
                        type="text"
                        name="symbol"
                        placeholder="es. VWCE"
                        value={holdingDraft.symbol}
                        disabled={busy}
                        onChange={e => {
                          setHoldingDraft(d => d ? { ...d, symbol: e.target.value } : d)
                          holdingErrors.clearField('symbol')
                        }}
                      />
                    )}
                  </FormField>
                  <FormField label="Nome titolo (opzionale)" id={holdingErrors.fieldId('name')} error={holdingErrors.errors.name}>
                    {props => (
                      <input
                        {...props}
                        type="text"
                        name="name"
                        placeholder="es. Vanguard FTSE All-World"
                        value={holdingDraft.name}
                        disabled={busy}
                        onChange={e => {
                          setHoldingDraft(d => d ? { ...d, name: e.target.value } : d)
                          holdingErrors.clearField('name')
                        }}
                      />
                    )}
                  </FormField>
                  <FormField label="Quantità" id={holdingErrors.fieldId('quantity')} error={holdingErrors.errors.quantity}>
                    {props => (
                      <input
                        {...props}
                        type="number"
                        inputMode="decimal"
                        step="any"
                        min="0"
                        name="quantity"
                        value={holdingDraft.quantity}
                        disabled={busy}
                        onChange={e => {
                          setHoldingDraft(d => d ? { ...d, quantity: e.target.value } : d)
                          holdingErrors.clearField('quantity')
                        }}
                      />
                    )}
                  </FormField>
                  <FormField label="Prezzo medio (€)" id={holdingErrors.fieldId('average_cost_eur')} error={holdingErrors.errors.average_cost_eur}>
                    {props => (
                      <input
                        {...props}
                        type="number"
                        inputMode="decimal"
                        step="any"
                        min="0"
                        name="average_cost_eur"
                        value={holdingDraft.average_cost_eur}
                        disabled={busy}
                        onChange={e => {
                          setHoldingDraft(d => d ? { ...d, average_cost_eur: e.target.value } : d)
                          holdingErrors.clearField('average_cost_eur')
                        }}
                      />
                    )}
                  </FormField>
                  <FormField label="Prezzo attuale (€)" id={holdingErrors.fieldId('current_price_eur')} error={holdingErrors.errors.current_price_eur}>
                    {props => (
                      <input
                        {...props}
                        type="number"
                        inputMode="decimal"
                        step="any"
                        min="0"
                        name="current_price_eur"
                        value={holdingDraft.current_price_eur}
                        disabled={busy}
                        onChange={e => {
                          setHoldingDraft(d => d ? { ...d, current_price_eur: e.target.value } : d)
                          holdingErrors.clearField('current_price_eur')
                        }}
                      />
                    )}
                  </FormField>
                </div>
                <div className="manual-actions">
                  <button type="submit" className="connect" disabled={busy}>Salva titolo</button>
                  <button type="button" className="quiet-button" disabled={busy} onClick={() => { setHoldingDraft(null); holdingErrors.clearErrors() }}>Annulla</button>
                </div>
              </form>
            )}

            {manual && (
              manual.holdings.length > 0 ? (
                <div className="holdings-table-wrap">
                  <table className="holdings-table">
                    <thead>
                      <tr>
                        <th>Titolo</th>
                        <th>Quantità</th>
                        <th>Prezzo medio</th>
                        <th>Prezzo attuale</th>
                        <th>Valore</th>
                        <th>Costo</th>
                        <th>P&amp;L</th>
                        <th>Rendimento</th>
                        <th>Azioni</th>
                      </tr>
                    </thead>
                    <tbody>
                      {manual.holdings.map(holding => {
                        const metrics = computeHoldingMetrics(holding)
                        return <tr key={holding.id}>
                          <td>
                            <strong>{holding.symbol}</strong>
                            {holding.name && <small className="holding-name">{holding.name}</small>}
                          </td>
                          <td>{quantityFormat.format(holding.quantity)}</td>
                          <td>{formatEur(holding.average_cost_eur)}</td>
                          <td>{formatEur(holding.current_price_eur)}</td>
                          <td>{formatEur(metrics.market_value_eur)}</td>
                          <td>{formatEur(metrics.cost_basis_eur)}</td>
                          <td className={pnlClassName(metrics.unrealized_gain_eur)}>{formatSignedEur(metrics.unrealized_gain_eur)}</td>
                          <td className={pnlClassName(metrics.return_pct)}>
                            {metrics.return_pct !== undefined ? signedPercent.format(metrics.return_pct) : 'Non disponibile'}
                          </td>
                          <td>
                            <div className="holding-row-actions">
                              <button
                                type="button"
                                className="quiet-button"
                                disabled={busy}
                                onClick={() => {
                                  holdingErrors.clearErrors()
                                  setAccountDraft(null)
                                  setPendingDelete(null)
                                  setHoldingDraft(editHoldingDraft(manual.id, holding))
                                }}
                              >
                                Modifica
                              </button>
                              <button
                                type="button"
                                className="quiet-button danger-button"
                                disabled={busy}
                                onClick={() => {
                                  setAccountDraft(null)
                                  setHoldingDraft(null)
                                  setPendingDelete({ kind: 'holding', accountId: manual.id, holdingId: holding.id, label: holding.symbol })
                                }}
                              >
                                Elimina
                              </button>
                            </div>
                          </td>
                        </tr>
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="portfolio-note">Nessun titolo registrato in questo conto. Usa «Aggiungi titolo» per inserirne uno.</p>
              )
            )}
          </article>
        })}</div>

        {report.directa_history && <details className="panel investment-panel" onToggle={event => setDirectaOpen(event.currentTarget.open)}>
          <summary>Storico Directa · {report.directa_history.movements.length} movimenti</summary>
          <p>Valorizzazioni dal {formatIsoDateIt(report.directa_history.from)} al {formatIsoDateIt(report.directa_history.through)}.</p>
          {directaOpen && <PaginatedList
            items={report.directa_history.movements}
            resetKey={report.directa_history}
            getKey={(_, index) => index}
            renderItem={m => <>{formatIsoDateIt(m.date)} · {m.description} · {formatEur(m.amount)}</>}
          />}
        </details>}
        {report.audit.snapshot_cash_difference_eur !== null && report.audit.snapshot_cash_difference_eur !== 0 && <p>Da riconciliare: {formatEur(report.audit.snapshot_cash_difference_eur)} di differenza di liquidità tra PDF e CSV Directa.</p>}
    </>}
      {scenario && <article className="panel investment-panel">
        <div className="panel-heading"><div><h2>Scenari a cinque anni</h2><p>Ipotesi di rendimento con i PAC configurati</p></div>
          <label>Scenario <select aria-label="Scenario" value={scenarioKey} onChange={event => setSelected(event.target.value)}>{Object.keys(report.results).map(key => <option key={key} value={key}>{labels[key] ?? key}</option>)}</select></label>
        </div>
        <strong className="investment-total">{formatEur(scenario.final.total_eur)}</strong><p>Valore ipotetico al {formatIsoDateIt(scenario.final.date)} · {Object.entries(scenario.rates).map(([key, rate]) => `${report.config.accounts[key]?.label ?? labels[key] ?? key} ${percent.format(rate)} annuo`).join(' · ')}</p>
        <svg viewBox="0 0 600 200" role="img" aria-label="Andamento dello scenario e del capitale con rendimento zero">
          <polyline points={line('capital_without_returns_eur')} fill="none" stroke="#737b89" strokeWidth="2" strokeDasharray="6 4" />
          <polyline points={line('total_eur')} fill="none" stroke="#157463" strokeWidth="3" />
        </svg>
        <p>Linea tratteggiata · Capitale iniziale e versamenti senza rendimento ({formatEur(scenario.final.capital_without_returns_eur)})</p>
        <p>Scenari deterministici prima delle imposte personali. Il modello AI rimane in sperimentazione.</p>
      </article>}
      <LocalCopilot key={showForecast ? 'forecast' : 'portfolio'} context={JSON.stringify({
        ...(!showForecast && { conti: accounts, totale: initial, costoDiCarico: totalCostBasis, plusMinusvalenza: totalPerformance?.unrealized_gain_eur, rendimento: totalPerformance?.return_pct }),
        scenario: scenarioKey,
        ipotesi: scenario?.rates,
        risultatoIpotetico: scenario?.final,
      })} />
    </>}

    {!showForecast && <article className="panel investment-panel">
      <h2>Importa rapporto investimenti</h2>
      <p>Carica il file JSON esportato dal programma desktop Directa e Revolut. Il nuovo file aggiorna i conti che contiene; i conti manuali e gli altri conti restano.</p>
      <form noValidate onSubmit={event => {
        event.preventDefault()
        const file = new FormData(event.currentTarget).get('report')
        if (!(file instanceof File) || !file.size) {
          clearError()
          reportErrors.setFieldError('report', 'Seleziona un file JSON.')
          return
        }
        if (file.size > 3_000_000) {
          clearError()
          reportErrors.setFieldError('report', 'Seleziona un rapporto JSON fino a 3 MB.')
          return
        }
        reportErrors.clearErrors()
        void run(async () => {
          let next: Report
          try {
            next = parsePortfolioReport(await file.text())
          } catch (err) {
            reportErrors.setFieldError('report', err instanceof Error ? err.message : 'Rapporto JSON non valido.')
            return
          }
          await saveImported(next)
          setPreview(undefined)
          reportErrors.clearErrors()
        })
      }}>
        <FormErrorSummary
          errors={reportErrors.errors}
          fieldLabels={reportFieldLabels}
          fieldId={reportErrors.fieldId}
          submitCount={reportErrors.submitCount}
        />
        <FormField label="Rapporto JSON" id={reportErrors.fieldId('report')} error={reportErrors.errors.report}>
          {props => (
            <input
              {...props}
              name="report"
              type="file"
              accept=".json,application/json"
              required
              onChange={() => reportErrors.clearField('report')}
            />
          )}
        </FormField>
        <div className="form-submit-slot">
          <button className="connect" disabled={busy}>Salva rapporto</button>
        </div>
      </form>
      <button className="quiet-button" disabled={busy || nativeStorage} onClick={() => void importReport(async () => {
        const response = await fetch('/api/portfolio')
        if (!response.ok) throw new Error('Sincronizzazione dal computer non disponibile. Verifica che il programma desktop sia avviato.')
        return response.text()
      })}>Sincronizza dal computer</button>
    </article>}
    {!showForecast && <article className="panel investment-panel">
      <h2>Importa CSV patrimoniale Directa</h2>{nativeStorage && <p>L’analisi diretta del CSV Directa è disponibile solo nella versione browser collegata al computer. Da qui puoi importare il rapporto JSON o un backup cifrato.</p>}
      <p>Usa il file PatrimonioTotale esportato da Directa. L’anteprima aggiorna Directa mantenendo la stima Revolut e i piani di accumulo salvati.</p>
      <form noValidate onSubmit={event => {
        event.preventDefault()
        const file = new FormData(event.currentTarget).get('directa')
        setPreview(undefined)
        if (!(file instanceof File) || !file.size) {
          clearError()
          directaErrors.setFieldError('directa', 'Seleziona un file CSV Directa.')
          return
        }
        if (file.size > 2_000_000) {
          clearError()
          directaErrors.setFieldError('directa', 'Seleziona un CSV fino a 2 MB.')
          return
        }
        directaErrors.clearErrors()
        void importReport(async () => {
          const response = await fetch('/api/directa-preview', {
            method: 'POST', headers: { 'Content-Type': 'text/csv' }, body: await file.arrayBuffer(),
          })
          if (!response.ok) throw new Error('Verifica il formato del file PatrimonioTotale e che il servizio sul computer sia attivo.')
          return response.text()
        }, true)
      }}>
        <FormErrorSummary
          errors={directaErrors.errors}
          fieldLabels={directaFieldLabels}
          fieldId={directaErrors.fieldId}
          submitCount={directaErrors.submitCount}
          actionLabel="continuare"
        />
        <FormField label="CSV Directa" id={directaErrors.fieldId('directa')} error={directaErrors.errors.directa}>
          {props => (
            <input
              {...props}
              type="file"
              name="directa"
              accept=".csv,text/csv"
              required
              onChange={() => directaErrors.clearField('directa')}
            />
          )}
        </FormField>
        <div className="form-submit-slot">
          <button className="connect" disabled={busy || nativeStorage}>Analizza CSV Directa</button>
        </div>
      </form>
      {preview?.directa_history && <div>
        <p>Anteprima · Directa {formatEur(preview.config.accounts.directa.initial_eur)} al {formatIsoDateIt(preview.directa_history.through)} · {preview.directa_history.valuations} valorizzazioni · {preview.directa_history.movements.length} movimenti</p>
        <button className="connect" disabled={busy} onClick={() => {
          const payload = { ...preview, config: { ...preview.config, currency: 'EUR' } }
          void importReport(async () => JSON.stringify(payload))
        }}>Conferma aggiornamento Directa</button>
        <button className="quiet-button" disabled={busy} onClick={() => setPreview(undefined)}>Scarta anteprima</button>
      </div>}
    </article>}
  </div>
}
