import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { hasVault, resetVault, unlockVault } from './ledgerVault'
import { nativeStorage } from './vaultStorage'
import './PrivateLedger.css'

type Vault = Awaited<ReturnType<typeof unlockVault>>

export function VaultGate({ onUnlock, onStartDemo }: { onUnlock: (vault: Vault) => void; onStartDemo?: () => void }) {
  const [vaultExists, setVaultExists] = useState(() => hasVault())
  const [passphrase, setPassphrase] = useState('')
  const [confirmPassphrase, setConfirmPassphrase] = useState('')
  const [showPassphrase, setShowPassphrase] = useState(false)
  const [showConfirmPassphrase, setShowConfirmPassphrase] = useState(false)
  const [backupFile, setBackupFile] = useState<File | null>(null)
  const [recoveryOpen, setRecoveryOpen] = useState(false)
  const [confirmDestructive, setConfirmDestructive] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const locked = useRef(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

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
    setError('')
    setNotice('')
    try {
      await action()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Operazione non riuscita.')
    } finally {
      locked.current = false
      setBusy(false)
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (passphrase.length < 12) {
      setError('La passphrase deve contenere almeno 12 caratteri.')
      setNotice('')
      return
    }
    if (!vaultExists && passphrase !== confirmPassphrase) {
      setError('Le due passphrase non coincidono. Controlla entrambi i campi prima di continuare.')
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
    if (!backupFile) {
      setError('Seleziona un file di backup .json prima di procedere.')
      setNotice('')
      return
    }
    if (vaultExists && !confirmDestructive) {
      setError('Conferma prima di sostituire l’archivio locale esistente.')
      setNotice('')
      return
    }
    if (backupFile.size > 10_000_000) {
      setError('Il file di backup supera il limite di 10 MB.')
      setNotice('')
      return
    }
    if (passphrase.length < 12) {
      setError('Inserisci nel campo Passphrase la passphrase della copia cifrata (almeno 12 caratteri).')
      setNotice('')
      return
    }
    void run(async () => {
      const unlocked = await unlockVault(passphrase, await backupFile.text(), { replace: vaultExists })
      clearInputs()
      onUnlock(unlocked)
    })
  }

  function handleResetVault() {
    if (!confirmDestructive) {
      setError('Conferma prima di azzerare l’archivio locale.')
      setNotice('')
      return
    }
    void run(async () => {
      await resetVault()
      clearInputs()
      setRecoveryOpen(false)
      setVaultExists(false)
      setNotice('Archivio locale azzerato. Ora puoi creare un nuovo archivio o ripristinare una copia cifrata.')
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
          <h2>{vaultExists ? 'Sblocca archivio' : 'Crea archivio privato'}</h2>
          <p>Conserva la passphrase. Puoi esportare una copia cifrata dal Profilo. La sincronizzazione automatica è in preparazione.</p>
        </div>

        <form className="vault-gate-form" noValidate onSubmit={handleSubmit}>
          <div className={vaultExists ? 'vault-fields-single' : 'vault-fields-grid'}>
            <div className="vault-field">
              <label htmlFor="vault-passphrase">Passphrase</label>
              <div className="vault-password-wrap">
                <input
                  id="vault-passphrase"
                  name="password"
                  type={showPassphrase ? 'text' : 'password'}
                  value={passphrase}
                  onChange={e => setPassphrase(e.target.value)}
                  minLength={12}
                  required
                  aria-describedby="vault-passphrase-hint"
                  autoComplete={vaultExists ? 'current-password' : 'new-password'}
                  disabled={busy}
                />
                <button
                  type="button"
                  className="vault-visibility-toggle"
                  onClick={() => setShowPassphrase(v => !v)}
                  aria-pressed={showPassphrase}
                  aria-controls="vault-passphrase"
                  disabled={busy}
                >
                  {showPassphrase ? 'Nascondi' : 'Mostra'}
                </button>
              </div>
              <p id="vault-passphrase-hint" className="vault-field-hint">Almeno 12 caratteri.</p>
            </div>

            {!vaultExists && (
              <div className="vault-field">
                <label htmlFor="vault-confirm-passphrase">Conferma passphrase</label>
                <div className="vault-password-wrap">
                  <input
                    id="vault-confirm-passphrase"
                    name="confirmPassword"
                    type={showConfirmPassphrase ? 'text' : 'password'}
                    value={confirmPassphrase}
                    onChange={e => setConfirmPassphrase(e.target.value)}
                    autoComplete="new-password"
                    disabled={busy}
                  />
                  <button
                    type="button"
                    className="vault-visibility-toggle"
                    onClick={() => setShowConfirmPassphrase(v => !v)}
                    aria-pressed={showConfirmPassphrase}
                    aria-controls="vault-confirm-passphrase"
                    disabled={busy}
                  >
                    {showConfirmPassphrase ? 'Nascondi' : 'Mostra'}
                  </button>
                </div>
              </div>
            )}
          </div>

          {error && (
            <div className="vault-alert" role="alert">
              <svg className="vault-alert-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="8" x2="12" y2="12" />
                <line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
              <span>{error}</span>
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
            onClick={() => setRecoveryOpen(open => !open)}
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
              <div className="vault-file-field">
                <label htmlFor="vault-backup-file">Ripristina da copia cifrata (.json)</label>
                <div className="vault-file-row">
                  <input
                    ref={fileInputRef}
                    id="vault-backup-file"
                    name="backup"
                    type="file"
                    accept=".json,application/json"
                    aria-describedby="vault-backup-file-hint"
                    disabled={busy}
                    onChange={e => {
                      setBackupFile(e.target.files?.[0] ?? null)
                      setError('')
                    }}
                  />
                  {backupFile && (
                    <button
                      type="button"
                      className="vault-clear-file"
                      disabled={busy}
                      onClick={() => {
                        setBackupFile(null)
                        if (fileInputRef.current) fileInputRef.current.value = ''
                      }}
                    >
                      Rimuovi
                    </button>
                  )}
                </div>
                <p id="vault-backup-file-hint" className="vault-field-hint">
                  {vaultExists
                    ? 'Inserisci la passphrase della copia cifrata nel campo sopra: il file viene decifrato e verificato prima di sostituire i dati locali.'
                    : 'Inserisci la passphrase della copia cifrata nel campo Passphrase sopra e poi avvia il ripristino.'}
                </p>
              </div>

              {vaultExists && (
                <label className="vault-confirm-check">
                  <input
                    type="checkbox"
                    checked={confirmDestructive}
                    onChange={e => setConfirmDestructive(e.target.checked)}
                    disabled={busy}
                  />
                  <span>Confermo di voler sostituire o azzerare l’archivio locale esistente. I dati non esportati andranno persi.</span>
                </label>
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
