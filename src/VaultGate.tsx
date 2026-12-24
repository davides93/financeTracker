import { useReducer, useRef } from 'react'
import type { RefObject, SubmitEvent } from 'react'
import { FormField } from './FormField'
import { hasVault, resetVault, unlockVault } from './ledgerVault'
import { nativeStorage } from './vaultStorage'
import {
  confirmResetWorkflow,
  createInitialVaultGateState,
  getAccessSubmitLabel,
  getResetConfirmLabel,
  getRestoreSubmitLabel,
  submitAccessWorkflow,
  submitRestoreWorkflow,
  vaultGateReducer,
} from './vaultGateState'
import type { BackupFileLike, VaultGateState, VaultMode } from './vaultGateState'
import './PrivateLedger.css'

type Vault = Awaited<ReturnType<typeof unlockVault>>

export type VaultGateViewProps = {
  state: VaultGateState
  nativeStorage: boolean
  fileInputRef?: RefObject<HTMLInputElement | null>
  onSwitchMode: (mode: VaultMode) => void
  onPassphraseChange: (value: string) => void
  onConfirmPassphraseChange: (value: string) => void
  onToggleShowPassphrase: () => void
  onToggleShowConfirmPassphrase: () => void
  onAccessSubmit: (event: SubmitEvent<HTMLFormElement>) => void
  onBackupFileChange: (file: BackupFileLike | null) => void
  onClearBackupFile: () => void
  onBackupPassphraseChange: (value: string) => void
  onToggleShowBackupPassphrase: () => void
  onConfirmReplaceChange: (checked: boolean) => void
  onRestoreSubmit: (event: SubmitEvent<HTMLFormElement>) => void
  onRequestReset: () => void
  onCancelReset: () => void
  onConfirmReset: () => void
}

function VaultAlerts({ error, notice }: { error: string; notice: string }) {
  return (
    <>
      {error && (
        <div className="vault-alert" role="alert">
          <svg
            className="vault-alert-icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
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
    </>
  )
}

export function VaultGateView({
  state,
  nativeStorage: isNativeStorage,
  fileInputRef,
  onSwitchMode,
  onPassphraseChange,
  onConfirmPassphraseChange,
  onToggleShowPassphrase,
  onToggleShowConfirmPassphrase,
  onAccessSubmit,
  onBackupFileChange,
  onClearBackupFile,
  onBackupPassphraseChange,
  onToggleShowBackupPassphrase,
  onConfirmReplaceChange,
  onRestoreSubmit,
  onRequestReset,
  onCancelReset,
  onConfirmReset,
}: VaultGateViewProps) {
  const busy = state.activeOp !== null
  const restoreDisabled = busy || !state.backupFile || (state.vaultExists && !state.confirmReplace)

  return (
    <div className="vault-gate">
      <header className="topbar vault-gate-header">
        <div>
          <h1>Accesso archivio</h1>
          <p>
            {isNativeStorage
              ? 'Archivio cifrato nel database locale del dispositivo'
              : 'Archivio personale cifrato su questo browser'}
          </p>
        </div>
      </header>

      <section className="panel vault-gate-card">
        <div className="vault-tabs" role="tablist" aria-label="Modalità di accesso archivio">
          <button
            type="button"
            role="tab"
            aria-selected={state.mode === 'access'}
            className={state.mode === 'access' ? 'vault-tab active' : 'vault-tab'}
            disabled={busy}
            onClick={() => onSwitchMode('access')}
          >
            {state.vaultExists ? 'Sblocca archivio' : 'Crea archivio'}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={state.mode === 'restore'}
            className={state.mode === 'restore' ? 'vault-tab active' : 'vault-tab'}
            disabled={busy}
            onClick={() => onSwitchMode('restore')}
          >
            Ripristina da copia
          </button>
        </div>

        {state.mode === 'access' ? (
          <>
            <div className="vault-gate-intro">
              <h2>{state.vaultExists ? 'Sblocca archivio' : 'Crea archivio privato'}</h2>
              <p>
                Conserva la passphrase. Puoi esportare una copia cifrata dal Profilo. La sincronizzazione
                automatica è in preparazione.
              </p>
            </div>

            <form className="vault-gate-form" noValidate onSubmit={onAccessSubmit}>
              <div className={state.vaultExists ? 'vault-fields-single' : 'vault-fields-grid'}>
                <FormField id="vault-passphrase" label="Passphrase" hint="Almeno 12 caratteri."
                  error={state.errorField === 'passphrase' ? state.error : undefined}
                >
                  {props => <div className="vault-password-wrap">
                    <input
                      {...props}
                      name="password"
                      type={state.showPassphrase ? 'text' : 'password'}
                      value={state.passphrase}
                      onChange={e => onPassphraseChange(e.target.value)}
                      minLength={12}
                      required
                      autoComplete={state.vaultExists ? 'current-password' : 'new-password'}
                      disabled={busy}
                    />
                    <button
                      type="button"
                      className="vault-visibility-toggle"
                      onClick={onToggleShowPassphrase}
                      aria-pressed={state.showPassphrase}
                      aria-controls="vault-passphrase"
                      disabled={busy}
                    >
                      {state.showPassphrase ? 'Nascondi' : 'Mostra'}
                    </button>
                  </div>}
                </FormField>

                {!state.vaultExists && (
                  <FormField id="vault-confirm-passphrase" label="Conferma passphrase" error={state.errorField === 'confirmPassphrase' ? state.error : undefined}>
                    {props => <div className="vault-password-wrap">
                      <input
                        {...props}
                        name="confirmPassword"
                        type={state.showConfirmPassphrase ? 'text' : 'password'}
                        value={state.confirmPassphrase}
                        onChange={e => onConfirmPassphraseChange(e.target.value)}
                        autoComplete="new-password"
                        disabled={busy}
                      />
                      <button
                        type="button"
                        className="vault-visibility-toggle"
                        onClick={onToggleShowConfirmPassphrase}
                        aria-pressed={state.showConfirmPassphrase}
                        aria-controls="vault-confirm-passphrase"
                        disabled={busy}
                      >
                        {state.showConfirmPassphrase ? 'Nascondi' : 'Mostra'}
                      </button>
                    </div>}
                  </FormField>
                )}
              </div>

              <VaultAlerts error={state.error} notice={state.notice} />

              <div className="vault-submit-row">
                <button className="connect vault-submit" type="submit" disabled={busy}>
                  {getAccessSubmitLabel(state.vaultExists, state.activeOp)}
                </button>
              </div>
            </form>
          </>
        ) : (
          <>
            <div className="vault-gate-intro">
              <h2>Ripristina da copia cifrata</h2>
              <p>
                {state.vaultExists
                  ? 'Il file viene decifrato e verificato prima di sostituire i dati locali.'
                  : 'Seleziona una copia cifrata esportata da Orizzonte e inserisci la sua passphrase per ripristinare l’archivio.'}
              </p>
            </div>

            <form className="vault-gate-form" noValidate onSubmit={onRestoreSubmit}>
              <FormField id="vault-backup-file" label="Copia cifrata (.json)"
                hint="Seleziona un file .json esportato dal Profilo di Orizzonte."
                error={state.errorField === 'backupFile' ? state.error : undefined}
              >
                {props => <div className="vault-file-box">
                  <input
                    ref={fileInputRef}
                    {...props}
                    name="backup"
                    type="file"
                    accept=".json,application/json"
                    disabled={busy}
                    onChange={e => onBackupFileChange(e.target.files?.[0] ?? null)}
                  />
                  {state.backupFile && (
                    <button
                      type="button"
                      className="vault-clear-file"
                      disabled={busy}
                      onClick={onClearBackupFile}
                    >
                      Rimuovi
                    </button>
                  )}
                </div>}
              </FormField>

              <FormField id="vault-backup-passphrase" label="Passphrase della copia cifrata" hint="Almeno 12 caratteri." error={state.errorField === 'backupPassphrase' ? state.error : undefined}>
                {props => <div className="vault-password-wrap">
                  <input
                    {...props}
                    name="backupPassword"
                    type={state.showBackupPassphrase ? 'text' : 'password'}
                    value={state.backupPassphrase}
                    onChange={e => onBackupPassphraseChange(e.target.value)}
                    autoComplete="off"
                    disabled={busy}
                  />
                  <button
                    type="button"
                    className="vault-visibility-toggle"
                    onClick={onToggleShowBackupPassphrase}
                    aria-pressed={state.showBackupPassphrase}
                    aria-controls="vault-backup-passphrase"
                    disabled={busy}
                  >
                    {state.showBackupPassphrase ? 'Nascondi' : 'Mostra'}
                  </button>
                </div>}
              </FormField>

              {state.vaultExists && (
                <label className="vault-confirm-check">
                  <input
                    type="checkbox"
                    aria-invalid={state.errorField === 'confirmReplace' && !!state.error || undefined}
                    aria-describedby={state.errorField === 'confirmReplace' && state.error ? 'vault-confirm-replace-error' : undefined}
                    checked={state.confirmReplace}
                    onChange={e => onConfirmReplaceChange(e.target.checked)}
                    disabled={busy}
                  />
                  <span>
                    Confermo di voler sostituire l’archivio locale esistente. I dati non esportati andranno persi.
                  </span>
                </label>
              )}
              {state.errorField === 'confirmReplace' && state.error && (
                <p id="vault-confirm-replace-error" className="form-field-error">{state.error}</p>
              )}

              <VaultAlerts error={state.error} notice={state.notice} />

              <div className="vault-submit-row">
                <button className="connect vault-submit vault-submit-full" type="submit" disabled={restoreDisabled}>
                  {getRestoreSubmitLabel(state.vaultExists, state.activeOp)}
                </button>
              </div>
            </form>

            {state.vaultExists && (
              <>
                <hr className="vault-divider" />
                <div className="vault-danger-zone">
                  <h3>Azzera archivio locale</h3>
                  <p>
                    {isNativeStorage
                      ? 'Elimina definitivamente i dati cifrati su questo dispositivo.'
                      : 'Elimina definitivamente i dati cifrati su questo browser.'}
                  </p>
                  {state.confirmResetOpen ? (
                    <>
                      <p className="vault-danger-warning">
                        Questa operazione non può essere annullata. I dati locali non esportati andranno persi.
                      </p>
                      <div className="vault-danger-actions">
                        <button
                          type="button"
                          className="vault-danger-button"
                          disabled={busy}
                          onClick={onConfirmReset}
                        >
                          {getResetConfirmLabel(state.activeOp)}
                        </button>
                        <button
                          type="button"
                          className="vault-danger-cancel"
                          disabled={busy}
                          onClick={onCancelReset}
                        >
                          Annulla
                        </button>
                      </div>
                    </>
                  ) : (
                    <div className="vault-danger-actions">
                      <button
                        type="button"
                        className="vault-danger-button"
                        disabled={busy}
                        onClick={onRequestReset}
                      >
                        Azzera archivio locale
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}
          </>
        )}
      </section>
    </div>
  )
}

export function VaultGate({ onUnlock }: { onUnlock: (vault: Vault) => void }) {
  const [state, dispatch] = useReducer(vaultGateReducer, undefined, () => createInitialVaultGateState(hasVault()))
  const lockedRef = useRef(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  function clearFileInput() {
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const runContext = {
    getState: () => state,
    dispatch,
    isLocked: () => lockedRef.current,
    setLocked: (value: boolean) => {
      lockedRef.current = value
    },
    unlockVault,
    resetVault,
    onUnlock,
    onInputsCleared: clearFileInput,
  }

  function handleAccessSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    void submitAccessWorkflow(runContext)
  }

  function handleRestoreSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    void submitRestoreWorkflow(runContext)
  }

  return (
    <VaultGateView
      state={state}
      nativeStorage={nativeStorage}
      fileInputRef={fileInputRef}
      onSwitchMode={mode => dispatch({ type: 'switchMode', mode })}
      onPassphraseChange={value => dispatch({ type: 'setPassphrase', value })}
      onConfirmPassphraseChange={value => dispatch({ type: 'setConfirmPassphrase', value })}
      onToggleShowPassphrase={() => dispatch({ type: 'toggleShowPassphrase' })}
      onToggleShowConfirmPassphrase={() => dispatch({ type: 'toggleShowConfirmPassphrase' })}
      onAccessSubmit={handleAccessSubmit}
      onBackupFileChange={file => dispatch({ type: 'setBackupFile', file })}
      onClearBackupFile={() => {
        dispatch({ type: 'setBackupFile', file: null })
        clearFileInput()
      }}
      onBackupPassphraseChange={value => dispatch({ type: 'setBackupPassphrase', value })}
      onToggleShowBackupPassphrase={() => dispatch({ type: 'toggleShowBackupPassphrase' })}
      onConfirmReplaceChange={checked => dispatch({ type: 'setConfirmReplace', checked })}
      onRestoreSubmit={handleRestoreSubmit}
      onRequestReset={() => dispatch({ type: 'requestReset' })}
      onCancelReset={() => dispatch({ type: 'cancelReset' })}
      onConfirmReset={() => {
        void confirmResetWorkflow(runContext)
      }}
    />
  )
}
