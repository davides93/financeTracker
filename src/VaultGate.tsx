import { useId, useRef, useState } from 'react'
import type { SubmitEvent } from 'react'
import { FormErrorSummary, FormField } from './FormField'
import { hasVault, resetVault, unlockVault } from './ledgerVault'
import { useFocusHandoff } from './useFocusHandoff'
import { useFieldErrors } from './useFieldErrors'
import type { FieldErrors } from './useFieldErrors'
import { nativeStorage } from './vaultStorage'
import './PrivateLedger.css'

type Vault = Awaited<ReturnType<typeof unlockVault>>

const vaultFieldLabels: Record<string, string> = {
  passphrase: 'Passphrase',
  confirmPassphrase: 'Conferma passphrase',
  backupFile: 'Ripristina da copia cifrata (.json)',
  confirmDestructive: 'Conferma azione',
}

export function VaultGate({ onUnlock, focusHeading, onFocusHandled, onStartDemo }: {
  onUnlock: (vault: Vault) => void
  focusHeading?: boolean
  onStartDemo?: () => void
  onFocusHandled?: () => void
}) {
  const [vaultExists, setVaultExists] = useState(() => hasVault())
  const [passphrase, setPassphrase] = useState('')
  const [confirmPassphrase, setConfirmPassphrase] = useState('')
  const [showPassphrase, setShowPassphrase] = useState(false)
  const [showConfirmPassphrase, setShowConfirmPassphrase] = useState(false)
  const [backupFile, setBackupFile] = useState<File | null>(null)
  const [recoveryOpen, setRecoveryOpen] = useState(false)
  const [confirmDestructive, setConfirmDestructive] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const locked = useRef(false)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const headingFocusHandoff = useFocusHandoff({
    targetRef: headingRef,
    ready: !busy,
    active: focusHeading,
    onHandled: onFocusHandled,
  })
  const vaultErrors = useFieldErrors()
  const confirmDestructiveErrorId = useId()

  const passphraseId = vaultErrors.fieldId('passphrase')
  const confirmPassphraseId = vaultErrors.fieldId('confirmPassphrase')
  const backupFileId = vaultErrors.fieldId('backupFile')
  const confirmDestructiveId = vaultErrors.fieldId('confirmDestructive')

  function clearInputs() {
    setPassphrase('')
    setConfirmPassphrase('')
    setShowPassphrase(false)
    setShowConfirmPassphrase(false)
    setBackupFile(null)
    setConfirmDestructive(false)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  async function run(action: () => Promise<void>) {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    vaultErrors.clearAll()
    setNotice('')
    try {
      await action()
    } catch (err) {
      vaultErrors.setOperationalError(err instanceof Error ? err.message : 'Operazione non riuscita.')
    } finally {
      locked.current = false
      setBusy(false)
    }
  }

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    const nextErrors: FieldErrors = {}
    if (passphrase.length < 12) {
      nextErrors.passphrase = 'La passphrase deve contenere almeno 12 caratteri.'
    }
    if (!vaultExists && passphrase !== confirmPassphrase) {
      nextErrors.confirmPassphrase = 'Le due passphrase non coincidono. Controlla entrambi i campi prima di continuare.'
    }
    if (Object.keys(nextErrors).length > 0) {
      vaultErrors.setOperationalError('')
      vaultErrors.setErrors(nextErrors)
      setNotice('')
      return
    }
    void run(async () => {
      const unlocked = await unlockVault(passphrase)
      clearInputs()
      onUnlock(unlocked)
    })
  }

  function handleRestoreBackup() {
    const nextErrors: FieldErrors = {}
    if (!backupFile) {
      nextErrors.backupFile = 'Seleziona un file di backup .json prima di procedere.'
    } else if (backupFile.size > 10_000_000) {
      nextErrors.backupFile = 'Il file di backup supera il limite di 10 MB.'
    }
    if (vaultExists && !confirmDestructive) {
      nextErrors.confirmDestructive = 'Conferma prima di sostituire l’archivio locale esistente.'
    }
    if (passphrase.length < 12) {
      nextErrors.passphrase = 'Inserisci nel campo Passphrase la passphrase della copia cifrata (almeno 12 caratteri).'
    }
    if (Object.keys(nextErrors).length > 0) {
      vaultErrors.setOperationalError('')
      vaultErrors.setErrors(nextErrors)
      setNotice('')
      return
    }
    if (!backupFile) return
    void run(async () => {
      const unlocked = await unlockVault(passphrase, await backupFile.text(), { replace: vaultExists })
      clearInputs()
      onUnlock(unlocked)
    })
  }

  function handleResetVault() {
    if (!confirmDestructive) {
      vaultErrors.setOperationalError('')
      vaultErrors.setFieldError('confirmDestructive', 'Conferma prima di azzerare l’archivio locale.')
      setNotice('')
      return
    }
    void run(async () => {
      await resetVault()
      clearInputs()
      setRecoveryOpen(false)
      setVaultExists(false)
      headingFocusHandoff.arm()
      setNotice('Archivio locale azzerato. Ora puoi creare un nuovo archivio o ripristinare una copia cifrata.')
    })
  }

  function toggleRecoveryPanel() {
    setRecoveryOpen(open => {
      if (open) {
        vaultErrors.clearField('backupFile')
        vaultErrors.clearField('confirmDestructive')
      }
      return !open
    })
  }

  return (
    <div className="vault-gate">
      <header className="topbar vault-gate-header">
        <div>
          <h1>Accesso archivio</h1>
          <p>{nativeStorage ? 'Archivio cifrato nel database locale del dispositivo' : 'Archivio personale cifrato su questo browser'}</p>
        </div>
      </header>

      <section className="panel vault-gate-card">
        <div className="vault-gate-intro">
          <h2 ref={headingRef} tabIndex={-1}>{vaultExists ? 'Sblocca archivio' : 'Crea archivio privato'}</h2>
          <p>Conserva la passphrase. Puoi esportare una copia cifrata dal Profilo. La sincronizzazione automatica è in preparazione.</p>
        </div>

        <form className="vault-gate-form" noValidate onSubmit={handleSubmit}>
          <FormErrorSummary
            errors={vaultErrors.errors}
            fieldLabels={vaultFieldLabels}
            fieldId={vaultErrors.fieldId}
            submitCount={vaultErrors.submitCount}
            actionLabel="continuare"
          />

          <div className={vaultExists ? 'vault-fields-single' : 'vault-fields-grid'}>
            <FormField
              label="Passphrase"
              id={passphraseId}
              error={vaultErrors.errors.passphrase}
              hint="Almeno 12 caratteri."
            >
              {props => (
                <div className="vault-password-wrap">
                  <input
                    {...props}
                    name="password"
                    type={showPassphrase ? 'text' : 'password'}
                    value={passphrase}
                    onChange={e => {
                      setPassphrase(e.target.value)
                      vaultErrors.clearField('passphrase')
                    }}
                    minLength={12}
                    required
                    autoComplete={vaultExists ? 'current-password' : 'new-password'}
                    disabled={busy}
                  />
                  <button
                    type="button"
                    className="vault-visibility-toggle"
                    onClick={() => setShowPassphrase(v => !v)}
                    aria-label={showPassphrase ? 'Nascondi passphrase' : 'Mostra passphrase'}
                    aria-controls={props.id}
                    disabled={busy}
                  >
                    {showPassphrase ? 'Nascondi' : 'Mostra'}
                  </button>
                </div>
              )}
            </FormField>

            {!vaultExists && (
              <FormField
                label="Conferma passphrase"
                id={confirmPassphraseId}
                error={vaultErrors.errors.confirmPassphrase}
              >
                {props => (
                  <div className="vault-password-wrap">
                    <input
                      {...props}
                      name="confirmPassword"
                      type={showConfirmPassphrase ? 'text' : 'password'}
                      value={confirmPassphrase}
                      onChange={e => {
                        setConfirmPassphrase(e.target.value)
                        vaultErrors.clearField('confirmPassphrase')
                      }}
                      autoComplete="new-password"
                      disabled={busy}
                    />
                    <button
                      type="button"
                      className="vault-visibility-toggle"
                      onClick={() => setShowConfirmPassphrase(v => !v)}
                      aria-label={showConfirmPassphrase ? 'Nascondi conferma passphrase' : 'Mostra conferma passphrase'}
                      aria-controls={props.id}
                      disabled={busy}
                    >
                      {showConfirmPassphrase ? 'Nascondi' : 'Mostra'}
                    </button>
                  </div>
                )}
              </FormField>
            )}
          </div>

          {vaultErrors.operationalError && (
            <div className="vault-alert" role="alert">
              <svg className="vault-alert-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="8" x2="12" y2="12" />
                <line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
              <span>{vaultErrors.operationalError}</span>
            </div>
          )}

          {notice && (
            <div className="vault-notice" role="status">
              <span>{notice}</span>
            </div>
          )}

          <div className="vault-submit-row">
            <button className="connect vault-submit" type="submit" disabled={busy}>
              {vaultExists ? 'Sblocca archivio' : 'Crea archivio'}
            </button>
          </div>
        </form>

        {onStartDemo && (
          <>
            <hr className="vault-divider" />
            <div className="vault-demo-row">
              <div className="vault-demo-copy">
                <h3>Oppure prova Orizzonte subito</h3>
                <p>Esplora Panoramica, Conti, Spese e Portafoglio con dati di esempio in memoria. Nulla viene salvato sul dispositivo.</p>
              </div>
              <button
                type="button"
                className="vault-demo-button"
                disabled={busy}
                onClick={onStartDemo}
              >
                Esplora con dati di esempio
              </button>
            </div>
          </>
        )}

        <hr className="vault-divider" />

        <div className="vault-recovery">
          <button
            type="button"
            className="vault-recovery-toggle"
            aria-expanded={recoveryOpen}
            aria-controls="vault-recovery-panel"
            onClick={toggleRecoveryPanel}
          >
            <span>{vaultExists ? 'Recupero archivio' : 'Hai già una copia cifrata o vuoi ripristinare?'}</span>
            <svg
              className={recoveryOpen ? 'vault-chevron open' : 'vault-chevron'}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </button>

          {recoveryOpen && (
            <div className="vault-recovery-panel" id="vault-recovery-panel">
              <FormField
                label="Ripristina da copia cifrata (.json)"
                id={backupFileId}
                error={vaultErrors.errors.backupFile}
                hint={
                  vaultExists
                    ? 'Inserisci la passphrase della copia cifrata nel campo sopra: il file viene decifrato e verificato prima di sostituire i dati locali.'
                    : 'Inserisci la passphrase della copia cifrata nel campo Passphrase sopra e poi avvia il ripristino.'
                }
              >
                {props => (
                  <div className="vault-file-row">
                    <input
                      {...props}
                      ref={fileInputRef}
                      name="backup"
                      type="file"
                      accept=".json,application/json"
                      disabled={busy}
                      onChange={e => {
                        setBackupFile(e.target.files?.[0] ?? null)
                        vaultErrors.clearField('backupFile')
                        vaultErrors.setOperationalError('')
                      }}
                    />
                    {backupFile && (
                      <button
                        type="button"
                        className="vault-clear-file"
                        disabled={busy}
                        onClick={() => {
                          setBackupFile(null)
                          vaultErrors.clearField('backupFile')
                          if (fileInputRef.current) fileInputRef.current.value = ''
                        }}
                      >
                        Rimuovi
                      </button>
                    )}
                  </div>
                )}
              </FormField>

              {vaultExists && (
                <div className={vaultErrors.errors.confirmDestructive ? 'vault-confirm-field vault-confirm-field-invalid' : 'vault-confirm-field'}>
                  <label className="vault-confirm-check" htmlFor={confirmDestructiveId}>
                    <input
                      id={confirmDestructiveId}
                      type="checkbox"
                      checked={confirmDestructive}
                      aria-invalid={vaultErrors.errors.confirmDestructive ? true : undefined}
                      aria-describedby={vaultErrors.errors.confirmDestructive ? confirmDestructiveErrorId : undefined}
                      onChange={e => {
                        setConfirmDestructive(e.target.checked)
                        vaultErrors.clearField('confirmDestructive')
                      }}
                      disabled={busy}
                    />
                    <span>Confermo di voler sostituire o azzerare l’archivio locale esistente. I dati non esportati andranno persi.</span>
                  </label>
                  {vaultErrors.errors.confirmDestructive && (
                    <p id={confirmDestructiveErrorId} className="form-field-error">
                      {vaultErrors.errors.confirmDestructive}
                    </p>
                  )}
                </div>
              )}

              <div className="vault-recovery-actions">
                <button
                  type="button"
                  className="quiet-button"
                  disabled={busy || !backupFile || (vaultExists && !confirmDestructive)}
                  onClick={handleRestoreBackup}
                >
                  {vaultExists ? 'Sostituisci da copia cifrata' : 'Ripristina da copia cifrata'}
                </button>

                {vaultExists && (
                  <button
                    type="button"
                    className="vault-reset-link"
                    disabled={busy || !confirmDestructive}
                    onClick={handleResetVault}
                  >
                    Azzera archivio locale
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  )
}
