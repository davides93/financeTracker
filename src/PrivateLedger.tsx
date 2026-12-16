import { nativeStorage } from './vaultStorage'
import { applyImportBatch, rollbackImportBatch } from './historyImport'
import { CsvImportWizard } from './CsvImportWizard'
import { LocalCopilot } from './LocalCopilot'
import { PaginatedList } from './PaginatedList'
import { useMemo, useRef, useState } from 'react'
import { formatCents } from './formatters'
import {
  encryptedBackup,
  hasVault,
  MAX_BACKUP_BYTES,
  MIN_PASSPHRASE_LENGTH,
  resetVault,
  unlockVault,
  VaultError,
} from './ledgerVault'
import type { Ledger, Movement, Space } from './ledgerVault'
import { exportAccountsCsv, exportMovementsCsv, exportReadableJson } from './ledgerExport'
import { buildAccountMovementTotals, buildAccountNames, buildPrivateLedgerCopilotContext, derivePeriodMovements } from './privateLedgerDerivations'
import { computeNetWorth, formatIsoDateIt, spaceNetBalanceCents } from './netWorth'
import type { InvestmentAccountSummary } from './netWorth'
import { FormErrorSummary, FormField } from './FormField'
import { useFieldErrors } from './useFieldErrors'
import type { FieldErrors } from './useFieldErrors'
import './PrivateLedger.css'

type Vault = Awaited<ReturnType<typeof unlockVault>>
type PlainExportKind = 'movements-csv' | 'accounts-csv' | 'json'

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
function downloadFile(filename: string, content: string, mimeType: string) {
  const url = URL.createObjectURL(new Blob([content], { type: mimeType }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
const plainExportLabels: Record<PlainExportKind, string> = {
  'movements-csv': 'CSV movimenti',
  'accounts-csv': 'CSV conti',
  json: 'JSON leggibile',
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
  const [from, setFrom] = useState('')
  const [through, setThrough] = useState('')
  const [confirmOverwrite, setConfirmOverwrite] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)
  const [pendingPlainExport, setPendingPlainExport] = useState<PlainExportKind>()
  const [prevPage, setPrevPage] = useState(page)
  const [hasSession, setHasSession] = useState(Boolean(vault))
  if (prevPage !== page) {
    setPrevPage(page)
    setError('')
    setNotice('')
    setPendingPlainExport(undefined)
  }
  if (hasSession !== Boolean(vault)) {
    setHasSession(Boolean(vault))
    if (!vault) {
      setError('')
      setNotice('')
      setFrom('')
      setThrough('')
      setPendingPlainExport(undefined)
      setConfirmOverwrite(false)
      setConfirmReset(false)
    }
  }
  function handleLock() {
    setError('')
    setNotice('')
    setFrom('')
    setThrough('')
    setPendingPlainExport(undefined)
    setConfirmOverwrite(false)
    setConfirmReset(false)
    onLock()
  }
  const accountErrors = useFieldErrors()
  const movementErrors = useFieldErrors()
  const spaceErrors = useFieldErrors()
  const ledger = vault?.ledger
  const vaultExists = !ledger && hasVault()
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
    setBusy(true); setError(''); setNotice('')
    try { await action() } catch (err) { setError(err instanceof Error ? err.message : 'Operazione non riuscita') }
    finally { locked.current = false; setBusy(false) }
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
  function executePlainExport(kind: PlainExportKind) {
    if (!ledger) return
    if (kind === 'movements-csv') {
      downloadFile('finance-tracker-movimenti.csv', exportMovementsCsv(ledger), 'text/csv;charset=utf-8')
      setNotice('CSV dei movimenti esportato in chiaro.')
    } else if (kind === 'accounts-csv') {
      downloadFile('finance-tracker-conti.csv', exportAccountsCsv(ledger), 'text/csv;charset=utf-8')
      setNotice('CSV dei conti esportato in chiaro.')
    } else {
      downloadFile('finance-tracker-leggibile.json', exportReadableJson(ledger), 'application/json;charset=utf-8')
      setNotice('JSON leggibile dell’archivio esportato in chiaro.')
    }
    setPendingPlainExport(undefined)
  }
  return <div className="investment private-ledger">
    <header className="topbar"><div><h1>{page}</h1><p>{nativeStorage ? 'Archivio cifrato nel database locale del dispositivo' : 'Archivio personale cifrato su questo browser'}</p></div>{vault && <button className="quiet-button" disabled={busy} onClick={handleLock}>Blocca archivio</button>}</header>
    {error && <p className="vault-alert" role="alert">{error}</p>}{notice && <p className="vault-status" role="status">{notice}</p>}
    {!ledger ? (
      !vaultExists ? <div className="vault-stack">
        <article className="panel investment-panel">
          <h2>Crea archivio privato</h2>
          <p>Scegli una passphrase di almeno {MIN_PASSPHRASE_LENGTH} caratteri e confermala per evitare errori di battitura. Puoi esportare una copia cifrata dal Profilo.</p>
          <form onSubmit={event => {
            event.preventDefault()
            const form = event.currentTarget
            const data = new FormData(form)
            const password = String(data.get('password') ?? '')
            const confirmPassword = String(data.get('confirmPassword') ?? '')
            void run(async () => {
              if (password.length < MIN_PASSPHRASE_LENGTH) {
                throw new VaultError('PASSPHRASE_TOO_SHORT', `La passphrase deve contenere almeno ${MIN_PASSPHRASE_LENGTH} caratteri.`)
              }
              if (password !== confirmPassword) {
                throw new VaultError('PASSPHRASE_MISMATCH', 'Le due passphrase non coincidono. Controlla e riprova.')
              }
              const unlocked = await unlockVault(password)
              form.reset()
              onUnlock(unlocked)
            })
          }}>
            <label>Passphrase<input type="password" name="password" minLength={MIN_PASSPHRASE_LENGTH} required autoComplete="new-password" /></label>
            <label>Conferma passphrase<input type="password" name="confirmPassword" minLength={MIN_PASSPHRASE_LENGTH} required autoComplete="new-password" /></label>
            <button className="connect" disabled={busy}>Crea archivio</button>
          </form>
        </article>
        <article className="panel investment-panel">
          <h2>Ripristina da copia cifrata</h2>
          <p>Hai già un file di backup cifrato? Caricalo qui con la sua passphrase originale.</p>
          <form onSubmit={event => {
            event.preventDefault()
            const form = event.currentTarget
            const data = new FormData(form)
            const password = String(data.get('password') ?? '')
            const backup = data.get('backup')
            void run(async () => {
              if (!(backup instanceof File) || !backup.size) {
                throw new VaultError('MALFORMED_BACKUP', 'Seleziona un file di backup cifrato (.json).')
              }
              if (backup.size > MAX_BACKUP_BYTES) {
                throw new VaultError('BACKUP_TOO_LARGE', 'Il file di backup supera il limite di 10 MB.')
              }
              const unlocked = await unlockVault(password, await backup.text())
              form.reset()
              onUnlock(unlocked)
            })
          }}>
            <label>Copia cifrata (.json)<input type="file" name="backup" accept=".json,application/json" required /></label>
            <label>Passphrase del backup<input type="password" name="password" required autoComplete="current-password" /></label>
            <button className="quiet-button" disabled={busy}>Ripristina archivio</button>
          </form>
        </article>
      </div> : <div className="vault-stack">
        <article className="panel investment-panel">
          <h2>Sblocca archivio</h2>
          <p>Conserva la passphrase. Puoi esportare una copia cifrata dal Profilo. La sincronizzazione automatica è in preparazione.</p>
          <form onSubmit={event => {
            event.preventDefault()
            const form = event.currentTarget
            const data = new FormData(form)
            const password = String(data.get('password') ?? '')
            void run(async () => {
              const unlocked = await unlockVault(password)
              form.reset()
              onUnlock(unlocked)
            })
          }}>
            <label>Passphrase<input type="password" name="password" required autoComplete="current-password" /></label>
            <button className="connect" disabled={busy}>Sblocca</button>
          </form>
        </article>
        <details className="panel investment-panel vault-recovery">
          <summary>Recupero archivio locale (ripristino da backup o azzeramento)</summary>
          <p className="vault-warning">Attenzione: le operazioni di recupero sovrascrivono o eliminano definitivamente l’archivio cifrato salvato su questo dispositivo.</p>
          <div className="vault-recovery-section">
            <h3>Sostituisci da copia cifrata</h3>
            <p>Carica una copia cifrata valida per sostituire l’archivio locale bloccato.</p>
            <form onSubmit={event => {
              event.preventDefault()
              const form = event.currentTarget
              const data = new FormData(form)
              const password = String(data.get('password') ?? '')
              const backup = data.get('backup')
              void run(async () => {
                if (!confirmOverwrite) {
                  throw new Error('Conferma la sovrascrittura dell’archivio locale prima di procedere.')
                }
                if (!(backup instanceof File) || !backup.size) {
                  throw new VaultError('MALFORMED_BACKUP', 'Seleziona un file di backup cifrato (.json).')
                }
                if (backup.size > MAX_BACKUP_BYTES) {
                  throw new VaultError('BACKUP_TOO_LARGE', 'Il file di backup supera il limite di 10 MB.')
                }
                const unlocked = await unlockVault(password, await backup.text(), { overwrite: true })
                form.reset()
                setConfirmOverwrite(false)
                setConfirmReset(false)
                onUnlock(unlocked)
              })
            }}>
              <label>Copia cifrata (.json)<input type="file" name="backup" accept=".json,application/json" required /></label>
              <label>Passphrase del backup<input type="password" name="password" required autoComplete="current-password" /></label>
              <label className="vault-checkbox">
                <input type="checkbox" checked={confirmOverwrite} onChange={e => setConfirmOverwrite(e.target.checked)} />
                <span>Confermo di voler sovrascrivere definitivamente l’archivio locale attuale.</span>
              </label>
              <button className="danger-button" disabled={busy || !confirmOverwrite}>Sostituisci e ripristina</button>
            </form>
          </div>
          <div className="vault-recovery-section">
            <h3>Azzera archivio locale</h3>
            <p>Se hai dimenticato la passphrase e non hai una copia cifrata, puoi eliminare l’archivio locale e ripartire da zero.</p>
            {!confirmReset ? (
              <button type="button" className="quiet-button" disabled={busy} onClick={() => setConfirmReset(true)}>Azzera archivio locale</button>
            ) : (
              <div className="vault-confirm-box">
                <p><strong>Conferma eliminazione definitiva:</strong> tutti i dati cifrati presenti su questo dispositivo saranno rimossi in modo irreversibile.</p>
                <div className="vault-actions">
                  <button type="button" className="danger-button" disabled={busy} onClick={() => void run(async () => {
                    await resetVault()
                    setConfirmReset(false)
                    setConfirmOverwrite(false)
                    setNotice('Archivio locale azzerato. Ora puoi creare un nuovo archivio o ripristinare una copia cifrata.')
                  })}>Conferma azzeramento definitivo</button>
                  <button type="button" className="quiet-button" disabled={busy} onClick={() => setConfirmReset(false)}>Annulla</button>
                </div>
              </div>
            )}
          </div>
        </details>
      </div>
    ) : <>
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
        {ledger.accounts.map(a => <article className="panel investment-panel" key={a.id}><h2>{a.name}</h2><strong className="investment-total">{formatCents(balance(a.id, a.opening))}</strong><p>{a.provider} · saldo da movimenti registrati</p></article>)}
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
              <option>ING</option>
              <option>Revolut</option>
              <option>American Express</option>
              <option>Altro</option>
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
      {page === 'Profilo' && <div className="vault-stack">
        <article className="panel investment-panel">
          <h2>Backup ed esportazione</h2>
          <p>Archivio locale sbloccato. Accesso Google, Drive e inviti remoti sono in preparazione.</p>
          <p>Per ripristinare la copia cifrata servono il file e la stessa passphrase.</p>
          <div className="vault-actions">
            <button type="button" className="connect" disabled={busy} onClick={() => {
              const backup = encryptedBackup()
              if (!backup) return
              downloadFile('finance-tracker-cifrato.json', backup, 'application/json')
              setNotice('Copia cifrata esportata.')
            }}>Esporta copia cifrata</button>
          </div>
          <div className="vault-export-plain">
            <h3>Esportazione leggibile (non cifrata)</h3>
            <p className="vault-warning">Attenzione: i file CSV e JSON leggibili non sono cifrati. Chiunque abbia accesso al file potrà leggere conti, saldi e movimenti in chiaro.</p>
            <div className="vault-actions">
              <button type="button" className="quiet-button" disabled={busy} onClick={() => setPendingPlainExport('movements-csv')}>Esporta CSV movimenti</button>
              <button type="button" className="quiet-button" disabled={busy} onClick={() => setPendingPlainExport('accounts-csv')}>Esporta CSV conti</button>
              <button type="button" className="quiet-button" disabled={busy} onClick={() => setPendingPlainExport('json')}>Esporta JSON</button>
            </div>
            {pendingPlainExport && <div className="vault-confirm-box">
              <p><strong>Conferma esportazione in chiaro:</strong> stai per scaricare un file <strong>non cifrato</strong> ({plainExportLabels[pendingPlainExport]}) sul tuo dispositivo.</p>
              <div className="vault-actions">
                <button type="button" className="danger-button" disabled={busy} onClick={() => executePlainExport(pendingPlainExport)}>Conferma download non cifrato</button>
                <button type="button" className="quiet-button" disabled={busy} onClick={() => setPendingPlainExport(undefined)}>Annulla</button>
              </div>
            </div>}
          </div>
        </article>
        <article className="panel investment-panel">
          <h2>Cambia passphrase</h2>
          <p className="vault-tip">Consiglio: esporta prima una copia cifrata di sicurezza qui sopra nel caso tu voglia tornare alla versione precedente.</p>
          <form onSubmit={event => {
            event.preventDefault()
            if (!vault) return
            const form = event.currentTarget
            const data = new FormData(form)
            const currentPassword = String(data.get('currentPassword') ?? '')
            const nextPassword = String(data.get('nextPassword') ?? '')
            const confirmNextPassword = String(data.get('confirmNextPassword') ?? '')
            void run(async () => {
              await vault.changePassphrase(currentPassword, nextPassword, confirmNextPassword)
              form.reset()
              setNotice('Passphrase aggiornata e archivio ricifrato. Usa la nuova passphrase al prossimo accesso.')
            })
          }}>
            <label>Passphrase attuale<input type="password" name="currentPassword" required autoComplete="current-password" /></label>
            <label>Nuova passphrase<input type="password" name="nextPassword" minLength={MIN_PASSPHRASE_LENGTH} required autoComplete="new-password" /></label>
            <label>Conferma nuova passphrase<input type="password" name="confirmNextPassword" minLength={MIN_PASSPHRASE_LENGTH} required autoComplete="new-password" /></label>
            <button className="connect" disabled={busy}>Aggiorna passphrase</button>
          </form>
        </article>
      </div>}
    </>}
  </div>
}
