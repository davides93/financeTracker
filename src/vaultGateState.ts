export type VaultMode = 'access' | 'restore'
export type VaultOperation = 'unlock' | 'create' | 'restore' | 'reset' | null

export type BackupFileLike = {
  name: string
  size: number
  text(): Promise<string>
}

export type VaultField =
  'passphrase' | 'confirmPassphrase' | 'backupFile' | 'backupPassphrase' | 'confirmReplace'
export type VaultFieldErrors = Partial<Record<VaultField, string>>

export type VaultGateState = {
  vaultExists: boolean
  mode: VaultMode
  passphrase: string
  confirmPassphrase: string
  showPassphrase: boolean
  showConfirmPassphrase: boolean
  backupPassphrase: string
  showBackupPassphrase: boolean
  backupFile: BackupFileLike | null
  confirmReplace: boolean
  confirmResetOpen: boolean
  activeOp: VaultOperation
  error: string
  fieldErrors: VaultFieldErrors
  submitCount: number
  notice: string
}

export type VaultGateAction =
  | { type: 'switchMode'; mode: VaultMode }
  | { type: 'setPassphrase'; value: string }
  | { type: 'setConfirmPassphrase'; value: string }
  | { type: 'toggleShowPassphrase' }
  | { type: 'toggleShowConfirmPassphrase' }
  | { type: 'setBackupPassphrase'; value: string }
  | { type: 'toggleShowBackupPassphrase' }
  | { type: 'setBackupFile'; file: BackupFileLike | null }
  | { type: 'setConfirmReplace'; checked: boolean }
  | { type: 'requestReset' }
  | { type: 'cancelReset' }
  | { type: 'vaultMissing' }
  | { type: 'setFieldErrors'; errors: VaultFieldErrors }
  | { type: 'startOperation'; op: Exclude<VaultOperation, null> }
  | { type: 'operationSucceeded'; clearVaultExists?: boolean; notice?: string }
  | { type: 'operationFailed'; op: Exclude<VaultOperation, null>; message: string }

// The desktop database accepts archives up to this size (src-tauri/src/vault.rs).
export const MAX_BACKUP_BYTES = 50_000_000
export const MIN_PASSPHRASE_LENGTH = 12

export function createInitialVaultGateState(
  vaultExists: boolean,
  mode: VaultMode = 'access',
): VaultGateState {
  return {
    vaultExists,
    mode,
    passphrase: '',
    confirmPassphrase: '',
    showPassphrase: false,
    showConfirmPassphrase: false,
    backupPassphrase: '',
    showBackupPassphrase: false,
    backupFile: null,
    confirmReplace: false,
    confirmResetOpen: false,
    activeOp: null,
    error: '',
    fieldErrors: {},
    submitCount: 0,
    notice: '',
  }
}

function withoutErrors(errors: VaultFieldErrors, ...fields: VaultField[]): VaultFieldErrors {
  const next = { ...errors }
  for (const field of fields) delete next[field]
  return next
}

function withClearedInputs(state: VaultGateState): VaultGateState {
  return {
    ...state,
    passphrase: '',
    confirmPassphrase: '',
    showPassphrase: false,
    showConfirmPassphrase: false,
    backupPassphrase: '',
    showBackupPassphrase: false,
    backupFile: null,
    confirmReplace: false,
  }
}

export function vaultGateReducer(state: VaultGateState, action: VaultGateAction): VaultGateState {
  switch (action.type) {
    case 'switchMode':
      if (state.activeOp !== null || state.mode === action.mode) return state
      return {
        ...state,
        mode: action.mode,
        // The file field starts empty again, so the copy and its passphrase must not stay behind it.
        backupFile: null,
        backupPassphrase: '',
        showBackupPassphrase: false,
        confirmReplace: false,
        confirmResetOpen: false,
        error: '',
        fieldErrors: {},
        notice: '',
      }
    case 'setPassphrase':
      return {
        ...state,
        passphrase: action.value,
        error: '',
        fieldErrors: withoutErrors(state.fieldErrors, 'passphrase', 'confirmPassphrase'),
        notice: '',
      }
    case 'setConfirmPassphrase':
      return {
        ...state,
        confirmPassphrase: action.value,
        error: '',
        fieldErrors: withoutErrors(state.fieldErrors, 'confirmPassphrase'),
        notice: '',
      }
    case 'toggleShowPassphrase':
      return { ...state, showPassphrase: !state.showPassphrase }
    case 'toggleShowConfirmPassphrase':
      return { ...state, showConfirmPassphrase: !state.showConfirmPassphrase }
    case 'setBackupPassphrase':
      return {
        ...state,
        backupPassphrase: action.value,
        error: '',
        fieldErrors: withoutErrors(state.fieldErrors, 'backupPassphrase'),
        notice: '',
      }
    case 'toggleShowBackupPassphrase':
      return { ...state, showBackupPassphrase: !state.showBackupPassphrase }
    case 'setBackupFile':
      return {
        ...state,
        backupFile: action.file,
        error: '',
        fieldErrors: withoutErrors(state.fieldErrors, 'backupFile'),
        notice: '',
      }
    case 'setConfirmReplace':
      return {
        ...state,
        confirmReplace: action.checked,
        error: '',
        fieldErrors: withoutErrors(state.fieldErrors, 'confirmReplace'),
      }
    case 'requestReset':
      if (state.activeOp !== null || !state.vaultExists) return state
      return { ...state, confirmResetOpen: true, error: '', fieldErrors: {}, notice: '' }
    case 'cancelReset':
      if (state.activeOp !== null) return state
      return { ...state, confirmResetOpen: false, error: '' }
    case 'vaultMissing':
      return {
        ...withClearedInputs(state),
        vaultExists: false,
        mode: 'access',
        confirmResetOpen: false,
        fieldErrors: {},
        error:
          'L’archivio non è più su questo dispositivo: forse è stato azzerato in un’altra scheda. Puoi ripristinare una copia cifrata o creare un nuovo archivio.',
        notice: '',
      }
    case 'setFieldErrors':
      return {
        ...state,
        error: '',
        fieldErrors: action.errors,
        submitCount: state.submitCount + 1,
        notice: '',
      }
    case 'startOperation':
      return { ...state, activeOp: action.op, error: '', fieldErrors: {}, notice: '' }
    case 'operationSucceeded': {
      const cleared = withClearedInputs(state)
      if (action.clearVaultExists) {
        return {
          ...cleared,
          vaultExists: false,
          mode: 'access',
          confirmResetOpen: false,
          activeOp: null,
          error: '',
          notice: action.notice ?? '',
        }
      }
      return {
        ...cleared,
        confirmResetOpen: false,
        activeOp: null,
        error: '',
        notice: action.notice ?? '',
      }
    }
    case 'operationFailed':
      return {
        ...state,
        activeOp: null,
        confirmReplace: action.op === 'restore' ? false : state.confirmReplace,
        error: action.message,
        notice: '',
      }
  }
}

export function validateAccessSubmission(
  state: Pick<VaultGateState, 'vaultExists' | 'passphrase' | 'confirmPassphrase'>,
): VaultFieldErrors {
  const errors: VaultFieldErrors = {}
  if (state.passphrase.length < MIN_PASSPHRASE_LENGTH) {
    errors.passphrase = 'La passphrase deve contenere almeno 12 caratteri.'
  }
  if (!state.vaultExists && state.passphrase !== state.confirmPassphrase) {
    errors.confirmPassphrase =
      'Le due passphrase non coincidono. Controlla entrambi i campi prima di continuare.'
  }
  return errors
}

export function validateRestoreSubmission(
  state: Pick<VaultGateState, 'vaultExists' | 'backupFile' | 'backupPassphrase' | 'confirmReplace'>,
): VaultFieldErrors {
  const errors: VaultFieldErrors = {}
  if (!state.backupFile) {
    errors.backupFile = 'Seleziona un file di backup .json prima di procedere.'
  } else if (state.backupFile.size > MAX_BACKUP_BYTES) {
    errors.backupFile = 'Il file di backup supera il limite di 50 MB.'
  }
  if (state.backupPassphrase.length < MIN_PASSPHRASE_LENGTH) {
    errors.backupPassphrase = 'Inserisci la passphrase della copia cifrata (almeno 12 caratteri).'
  }
  if (state.vaultExists && !state.confirmReplace) {
    errors.confirmReplace = 'Conferma prima di sostituire l’archivio locale esistente.'
  }
  return errors
}

export function getAccessSubmitLabel(vaultExists: boolean, activeOp: VaultOperation): string {
  if (activeOp === 'unlock') return 'Sblocco in corso…'
  if (activeOp === 'create') return 'Creazione archivio…'
  return vaultExists ? 'Sblocca archivio' : 'Crea archivio'
}

export function getRestoreSubmitLabel(vaultExists: boolean, activeOp: VaultOperation): string {
  if (activeOp === 'restore') return 'Decifratura in corso…'
  return vaultExists ? 'Sostituisci da copia cifrata' : 'Ripristina da copia cifrata'
}

export function getResetConfirmLabel(activeOp: VaultOperation): string {
  if (activeOp === 'reset') return 'Azzeramento in corso…'
  return 'Conferma azzeramento definitivo'
}

export type VaultGateDispatch = (action: VaultGateAction) => void

export type VaultUnlockFn<TVault> = (
  password: string,
  backup?: string,
  options?: { replace?: boolean },
) => Promise<TVault>

export type VaultResetFn = () => Promise<void>

export type VaultGateRunContext<TVault> = {
  getState: () => VaultGateState
  dispatch: VaultGateDispatch
  isLocked: () => boolean
  setLocked: (value: boolean) => void
  unlockVault: VaultUnlockFn<TVault>
  resetVault: VaultResetFn
  /** Whether an archive is stored right now: another tab may have reset it. */
  hasVault?: () => boolean
  onUnlock: (vault: TVault) => void
  onInputsCleared?: () => void
}

async function runExclusive<TVault>(
  ctx: VaultGateRunContext<TVault>,
  op: Exclude<VaultOperation, null>,
  work: () => Promise<void>,
) {
  if (ctx.isLocked()) return
  ctx.setLocked(true)
  ctx.dispatch({ type: 'startOperation', op })
  try {
    await work()
  } catch (err) {
    ctx.dispatch({
      type: 'operationFailed',
      op,
      message: err instanceof Error ? err.message : 'Operazione non riuscita.',
    })
  } finally {
    ctx.setLocked(false)
  }
}

export async function submitAccessWorkflow<TVault>(ctx: VaultGateRunContext<TVault>) {
  const state = ctx.getState()
  const errors = validateAccessSubmission(state)
  if (Object.keys(errors).length > 0) {
    ctx.dispatch({ type: 'setFieldErrors', errors })
    return
  }
  // Without this, unlocking an archive that is gone would quietly create an empty one.
  if (state.vaultExists && ctx.hasVault && !ctx.hasVault()) {
    ctx.dispatch({ type: 'vaultMissing' })
    return
  }
  const op = state.vaultExists ? 'unlock' : 'create'
  const { passphrase } = state
  await runExclusive(ctx, op, async () => {
    const unlocked = await ctx.unlockVault(passphrase)
    ctx.dispatch({ type: 'operationSucceeded' })
    ctx.onInputsCleared?.()
    ctx.onUnlock(unlocked)
  })
}

export async function submitRestoreWorkflow<TVault>(ctx: VaultGateRunContext<TVault>) {
  const state = ctx.getState()
  const errors = validateRestoreSubmission(state)
  if (Object.keys(errors).length > 0) {
    ctx.dispatch({ type: 'setFieldErrors', errors })
    return
  }
  const { backupFile, backupPassphrase, vaultExists } = state
  if (!backupFile) return
  await runExclusive(ctx, 'restore', async () => {
    const backupText = await backupFile.text()
    const unlocked = await ctx.unlockVault(backupPassphrase, backupText, { replace: vaultExists })
    ctx.dispatch({ type: 'operationSucceeded' })
    ctx.onInputsCleared?.()
    ctx.onUnlock(unlocked)
  })
}

export async function confirmResetWorkflow<TVault>(ctx: VaultGateRunContext<TVault>) {
  const state = ctx.getState()
  if (!state.vaultExists || !state.confirmResetOpen) return
  await runExclusive(ctx, 'reset', async () => {
    await ctx.resetVault()
    ctx.dispatch({
      type: 'operationSucceeded',
      clearVaultExists: true,
      notice:
        'Archivio locale azzerato. Ora puoi creare un nuovo archivio o ripristinare una copia cifrata.',
    })
    ctx.onInputsCleared?.()
  })
}
